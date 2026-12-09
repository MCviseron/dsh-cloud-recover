/** Unit tests: path guards, config merge semantics, crypto round-trip, tar output. */
import { mkdtempSync, rmSync, utimesSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mergeConfig, redact, sanitise, nextRunAt, slotDue, parseClock } from '../lib/config.js'
import { deriveKey, newSalt, sealBuffer, openBuffer, sha256Buffer } from '../lib/crypto.js'
import { safeJoin, snapshotId, isoLocal } from '../lib/util.js'
import { writeTarGz } from '../lib/tar.js'
import { LocalStore } from '../lib/store.js'
import { Scheduler } from '../lib/scheduler.js'
import { ensureKdfSalt, isRetryableUploadError, metaOf, uploadSnapshotWithRetry } from '../lib/archive.js'
import { classifySnapshotFile } from '../lib/transport.js'

test('safeJoin refuses escapes', () => {
  const home = 'C:/Users/x/.dsh'
  assert.equal(safeJoin(home, 'sessions/a/b.zstd'), home + '/sessions/a/b.zstd')
  assert.throws(() => safeJoin(home, '../secret.txt'))
  assert.throws(() => safeJoin(home, '/etc/passwd'))
  assert.throws(() => safeJoin(home, 'sessions/../../x'))
})

test('secrets keep/clear semantics', () => {
  const base = sanitise({ remote: { host: 'h', password: 'old' }, encryption: { passphrase: 'old' } })
  const kept = mergeConfig(base, { remote: { password: '' }, encryption: { passphrase: '' } })
  assert.equal(kept.remote.password, 'old')
  assert.equal(kept.encryption.passphrase, 'old')
  const cleared = mergeConfig(base, { remote: { password: null }, encryption: { passphrase: '-' } })
  assert.equal(cleared.remote.password, '')
  assert.equal(cleared.encryption.passphrase, '')
})

test('redaction hides secrets but reports presence', () => {
  const config = sanitise({ remote: { password: 'pw' }, encryption: { passphrase: 'secret' } })
  const view = redact(config)
  assert.equal(view.remote.password, '')
  assert.equal(view.remote.passwordSet, true)
  assert.equal(view.encryption.passphrase, '')
  assert.equal(view.encryption.passphraseSet, true)
})

test('clock and schedule math', () => {
  assert.equal(parseClock('22:00'), 1320)
  const config = sanitise({ backupTime: '22:00', scheduleEnabled: true })
  const at = new Date(2026, 11, 3, 21, 0, 0).getTime()
  assert.equal(new Date(nextRunAt(config, at)).getHours(), 22)
  const after = new Date(2026, 11, 3, 23, 0, 0).getTime()
  assert.equal(new Date(nextRunAt(config, after)).getDate(), 4)
  assert.equal(slotDue(config, 0, new Date(2026, 11, 3, 22, 30, 0).getTime()), true)
  assert.equal(slotDue(config, new Date(2026, 11, 3, 22, 0, 10).getTime(), new Date(2026, 11, 3, 22, 30, 0).getTime()), false)
})

test('seal/open round trip and tamper detection', () => {
  const salt = newSalt()
  const key = deriveKey('正确口令', salt)
  const plain = Buffer.from('会话内容 session body ✓'.repeat(100))
  const sealed = sealBuffer(key, plain)
  assert.deepEqual(openBuffer(key, sealed), plain)
  assert.throws(() => openBuffer(deriveKey('错误口令', salt), sealed))
  const broken = Buffer.from(sealed)
  broken[broken.length - 1] ^= 0xff
  assert.throws(() => openBuffer(key, broken))
})

test('ids and iso stamps are local-time and stable', () => {
  const date = new Date(2026, 11, 3, 22, 0, 5)
  assert.equal(snapshotId(date), 'snap-20261203-220005')
  assert.match(isoLocal(date), /^2026-12-03T22:00:05\.\d{3}[+-]\d{2}:\d{2}$/)
})

test('tar.gz export is readable by the system tar', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dcr-tar-'))
  try {
    const a = join(dir, 'a.txt')
    const b = join(dir, 'b.bin')
    writeFileSync(a, 'hello tar\n')
    writeFileSync(b, Buffer.alloc(1500, 7))
    const out = join(dir, 'out.tar.gz')
    await writeTarGz([
      { name: 'sessions/one/a.txt', size: 10, mtime: 1796300000, path: a },
      { name: 'storages/b.bin', size: 1500, mtime: 1796300000, path: b },
    ], out)
    const listing = execFileSync('tar', ['-tzf', out], { encoding: 'utf8' })
    assert.match(listing, /sessions\/one\/a\.txt/)
    assert.match(listing, /storages\/b\.bin/)
    const extracted = join(dir, 'x')
    execFileSync('tar', ['-xzf', out, '-C', dir])
    assert.equal(readFileSync(join(dir, 'storages', 'b.bin')).length, 1500)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('scheduler never starts a second run while one is still in flight', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dcr-sched-'))
  try {
    let calls = 0
    let release
    const gate = new Promise((resolve) => {
      release = resolve
    })
    const scheduler = new Scheduler({
      // 00:00 保证"今天这一拍"在任何时刻都已经过去，测试不依赖真实时钟
      dataDir: dir,
      getConfig: () => ({ enabled: true, scheduleEnabled: true, backupTime: '00:00', catchUp: true }),
      onRun: async () => {
        calls += 1
        await gate
        return { snapshot: { id: 'snap-test' } }
      },
      log: () => {},
    })
    const first = scheduler.tick()
    for (let i = 0; i < 50 && calls === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 5))
    assert.equal(calls, 1, '第一拍已经开始')
    await scheduler.tick()
    assert.equal(calls, 1, '任务在跑时第二拍不得再起一次')
    release()
    await first
    assert.equal(scheduler.state.lastResult.snapshot, 'snap-test', '成功记录里带上了快照 id')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the KDF salt is generated once and then reused across snapshots', () => {
  const config = sanitise({})
  assert.equal(config.encryption.kdfSalt, '', '默认没有 salt')
  const first = ensureKdfSalt(config)
  assert.ok(first && first.length > 10)
  assert.equal(config.encryption.kdfSalt, first)
  assert.equal(ensureKdfSalt(config), first, '第二次必须复用同一个 salt（否则共享 blob 解不开）')
  assert.equal(ensureKdfSalt(sanitise({ encryption: { kdfSalt: 'fixed-salt' } })), 'fixed-salt')
  // 生成的 salt 必须同时进 knownSalts，否则清单被清理后就解不开老 blob
  assert.deepEqual(config.encryption.knownSalts, [first])
})

function fakeUploadTransport({ failConnectTimes = 0, connectError = 'connect ENETUNREACH 1.2.3.4:22' } = {}) {
  const state = { connectCalls: 0, uploaded: [] }
  return {
    state,
    configured: true,
    base: '/fake',
    async connect() {
      state.connectCalls += 1
      if (state.connectCalls <= failConnectTimes) {
        const e = new Error(connectError)
        if (/ENETUNREACH/.test(connectError)) e.code = 'ENETUNREACH'
        throw e
      }
    },
    async ensureDir() {},
    async ensureDirCached() {},
    async bucketIndex() { return new Set() },
    blobPath: (s) => '/fake/' + s,
    snapshotPath: (id) => '/fake/' + id + '.json',
    metaPath: (id) => '/fake/' + id + '.meta',
    async upload(src, dst) { state.uploaded.push(dst); return dst },
    async writeFile() { return true },
    async listFullManifests() { return [] },
    async blobShas() { return [] },
    async unlink() { return true },
    close() {},
  }
}

test('only transient network errors are retryable', () => {
  assert.equal(isRetryableUploadError(Object.assign(new Error('connect ENETUNREACH'), { code: 'ENETUNREACH' })), true)
  assert.equal(isRetryableUploadError(new Error('ECONNRESET socket hang up')), true)
  assert.equal(isRetryableUploadError(new Error('SFTP session termination')), true)
  assert.equal(isRetryableUploadError(new Error('解密失败：口令错误')), false)
  assert.equal(isRetryableUploadError(new Error('All configured authentication methods failed')), false)
})

test('upload retries transient failures with backoff then succeeds', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dcr-retry-'))
  try {
    const store = new LocalStore(dir).ensure()
    const file = join(dir, 'f')
    writeFileSync(file, 'hello')
    const sha = sha256Buffer(Buffer.from('hello'))
    store.putBlob(sha, file)
    const manifest = { id: 'snap-r', encryption: { enabled: false }, files: [{ p: 'f', h: sha, s: 5 }] }
    const transport = fakeUploadTransport({ failConnectTimes: 2 })
    const sleeps = []
    const result = await uploadSnapshotWithRetry({
      config: { uploadRetries: 3, uploadRetryDelayMs: 1000, encryption: { passphrase: '' } },
      store, transport, manifest, log: () => {}, sleep: async (ms) => { sleeps.push(ms) },
    })
    assert.equal(transport.state.connectCalls, 3, '前两次断网，第三次成功')
    assert.deepEqual(sleeps, [1000, 2000], '指数退避 1s、2s')
    assert.equal(result.uploaded, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('upload does not retry non-transient errors and gives up after retries', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dcr-retry2-'))
  try {
    const store = new LocalStore(dir).ensure()
    const manifest = { id: 'snap-r2', encryption: { enabled: false }, files: [] }
    const authFail = fakeUploadTransport({ failConnectTimes: 99, connectError: 'All configured authentication methods failed' })
    await assert.rejects(
      () => uploadSnapshotWithRetry({ config: { uploadRetries: 3, uploadRetryDelayMs: 1000 }, store, transport: authFail, manifest, log: () => {}, sleep: async () => {} }),
      /authentication/,
    )
    assert.equal(authFail.state.connectCalls, 1, '认证错不重试')

    const netFail = fakeUploadTransport({ failConnectTimes: 99 })
    await assert.rejects(
      () => uploadSnapshotWithRetry({ config: { uploadRetries: 1, uploadRetryDelayMs: 1000 }, store, transport: netFail, manifest, log: () => {}, sleep: async () => {} }),
      /ENETUNREACH/,
    )
    assert.equal(netFail.state.connectCalls, 2, 'retries=1 → 共 2 次尝试后放弃')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('snapshot files are classified without producing duplicate rows', () => {
  assert.deepEqual(classifySnapshotFile('snap-1.json'), { kind: 'manifest', id: 'snap-1' })
  assert.deepEqual(classifySnapshotFile('snap-1.meta'), { kind: 'meta', id: 'snap-1' })
  assert.deepEqual(classifySnapshotFile('snap-1.meta.json'), { kind: 'meta', id: 'snap-1' }, '早期构建写的旁路文件也必须当旁路，否则同一快照显示两行')
  assert.equal(classifySnapshotFile('snap-1.json.part'), null, '半成品不得参与列举')
  assert.equal(classifySnapshotFile('notes.txt'), null)
})

test('list sidecar drops the file table but keeps what rows need', () => {
  // 用接近真实的规模：11k 个文件条目，正是"列表要拉 1.5MB"的来源
  const files = Array.from({ length: 2000 }, (_, index) => ({ p: 'sessions/ws/s' + index + '/session.v4.jsonl.zstd', h: 'a'.repeat(64), s: 1234, m: 1 }))
  const manifest = {
    id: 'snap-x', kind: 'auto', createdAt: '2026-12-05T00:00:00.000+08:00', createdAtMs: 1,
    stats: { files: files.length, bytes: 10, sessions: 3, plugins: 4 },
    encryption: { enabled: true }, uploaded: { at: 'now', bytes: 9 },
    files,
  }
  const meta = metaOf(manifest)
  assert.equal(meta.files, undefined, '不得包含文件表')
  assert.deepEqual(meta.stats, manifest.stats)
  assert.equal(meta.encryption.enabled, true)
  assert.equal(meta.id, 'snap-x')
  const metaSize = JSON.stringify(meta).length
  const fullSize = JSON.stringify(manifest).length
  assert.ok(metaSize < fullSize * 0.01, '旁路文件应小于完整清单的 1%（实测 ' + metaSize + ' vs ' + fullSize + ' 字节）')
})

test('TTL is configured in hours and old minute configs migrate upward', () => {
  assert.equal(sanitise({}).blobCacheTtlHours, 1, '默认 1 小时')
  assert.equal(sanitise({ blobCacheTtlHours: 12 }).blobCacheTtlHours, 12)
  assert.equal(sanitise({ blobCacheTtlHours: 0 }).blobCacheTtlHours, 1, '下限 1 小时')
  assert.equal(sanitise({ blobCacheTtlHours: 9999 }).blobCacheTtlHours, 720, '上限 720 小时')
  // 旧配置（矿钟）向上取整迁移
  assert.equal(sanitise({ blobCacheTtlMinutes: 90 }).blobCacheTtlHours, 2)
  assert.equal(sanitise({ blobCacheTtlMinutes: 5 }).blobCacheTtlHours, 1)
  assert.equal(sanitise({ blobCacheTtlMinutes: 90 }).blobCacheTtlMinutes, undefined, '旧键不保留')
})

test('reading a blob refreshes its idle clock, and in-flight downloads block the sweep', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dcr-touch-'))
  try {
    const store = new LocalStore(dir).ensure()
    const file = join(dir, 'src')
    writeFileSync(file, 'cached blob')
    const sha = sha256Buffer(Buffer.from('cached blob'))
    store.putBlob(sha, file)
    const old = new Date(Date.now() - 5 * 3600 * 1000)
    utimesSync(store.blobPath(sha), old, old)
    assert.equal(store.temporaryBlobs().length, 1)

    // 读一次 = 用过 → 空闲计时重置，不该再被当成过期
    store.touchBlob(sha)
    assert.equal(store.sweepTemporary({ olderThanMs: 3600000 }).deleted, 0)
    assert.ok(store.hasBlob(sha))

    // 有正在下载的临时文件时，engine 层会整轮跳过（这里验证判定本身）
    writeFileSync(join(store.storeDir, '.download-abc.part'), 'partial')
    assert.equal(store.hasInFlightDownload(), true)
    rmSync(join(store.storeDir, '.download-abc.part'))
    assert.equal(store.hasInFlightDownload(), false)

    // 再等过了 TTL 就该清掉
    utimesSync(store.blobPath(sha), old, old)
    assert.equal(store.sweepTemporary({ olderThanMs: 3600000 }).deleted, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('temporary blobs are swept only when unreferenced AND past the TTL', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dcr-sweep-'))
  try {
    const store = new LocalStore(dir).ensure()
    const put = (content) => {
      const file = join(dir, 'src-' + content)
      writeFileSync(file, content)
      const sha = sha256Buffer(Buffer.from(content))
      store.putBlob(sha, file)
      return sha
    }
    const referenced = put('referenced-by-snapshot')
    const oldOrphan = put('downloaded-long-ago')
    const freshOrphan = put('downloaded-just-now')
    store.writeManifest({ id: 'snap-1', createdAtMs: 1, files: [{ p: 'a', h: referenced }] })
    const old = new Date(Date.now() - 3 * 60 * 60 * 1000)
    utimesSync(store.blobPath(oldOrphan), old, old)

    assert.equal(store.temporaryBlobs().length, 2, '两个孤儿 blob（不含被引用的那个）')
    const result = store.sweepTemporary({ olderThanMs: 60 * 60 * 1000 })
    assert.equal(result.deleted, 1, '只删过期那个')
    assert.ok(result.freedBytes > 0)
    assert.equal(store.hasBlob(oldOrphan), false, '过期孤儿被清掉')
    assert.ok(store.hasBlob(freshOrphan), '未过期的临时 blob 不动（可能正要用于恢复）')
    assert.ok(store.hasBlob(referenced), '本地快照引用的 blob 绝不能删')
    assert.equal(store.listManifests().length, 1, '快照清单未受影响')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('local store dedupes blobs and prunes orphans', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dcr-store-'))
  try {
    const store = new LocalStore(dir).ensure()
    const file = join(dir, 'payload.txt')
    writeFileSync(file, 'blob content')
    const sha = sha256Buffer(readFileSync(file))
    assert.equal(store.putBlob(sha, file), true)
    assert.equal(store.putBlob(sha, file), false)
    store.writeManifest({ id: 'snap-1', createdAtMs: 1, files: [{ p: 'x', h: sha }] })
    assert.equal(store.listManifests().length, 1)
    assert.equal(store.blobShas().length, 1)
    store.prune(1)
    store.writeManifest({ id: 'snap-2', createdAtMs: 2, files: [] })
    store.prune(1)
    assert.equal(store.listManifests()[0].id, 'snap-2')
    assert.equal(store.blobShas().length, 0, 'unreferenced blob is collected')
    assert.equal(existsSync(store.blobPath(sha)), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
