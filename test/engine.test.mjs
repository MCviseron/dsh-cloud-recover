/**
 * End-to-end engine test on a throwaway DSH home: snapshot → dedupe → materialise
 * → verify → apply. Nothing here touches a real ~/.dsh.
 */
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, existsSync } from 'node:fs'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { sanitise } from '../lib/config.js'
import { deriveKey, newSalt, openBuffer, sealBuffer, sha256Buffer } from '../lib/crypto.js'
import { repairCloudBlobs } from '../lib/repair.js'
import { Engine } from '../lib/engine.js'
import { createSnapshot } from '../lib/archive.js'
import { ensureDownloadSpace, missingDownloadBytes, restoreSnapshot } from '../lib/restore.js'
import { LocalStore } from '../lib/store.js'

function buildHome() {
  const root = mkdtempSync(join(tmpdir(), 'dcr-home-'))
  const home = join(root, '.dsh')
  const write = (rel, body) => {
    const abs = join(home, rel)
    mkdirSync(join(abs, '..'), { recursive: true })
    writeFileSync(abs, body)
  }
  write('sessions/--ws-one--/sess-1/session.v4.jsonl.zstd', Buffer.from('zstd-1'.repeat(200)))
  write('sessions/--ws-one--/sess-2/session.v4.jsonl.zstd', Buffer.from('zstd-2'.repeat(200)))
  write('sessions/--ws-two--/sess-3/session.v4.jsonl.zstd', Buffer.from('zstd-3'.repeat(200)))
  write('storages/workspace.json', JSON.stringify({ workspaces: 2 }))
  write('storages/schedule.json', JSON.stringify({ unit: { name: 'schedule' }, tables: { tasks: { a: {}, b: {}, c: {} } } }))
  write('profiles/desktop/package.json', JSON.stringify({ dependencies: { 'dsh-a': '1', 'dsh-b': '2' }, dsh: { profile: { bundles: ['x'] } } }))
  write('profiles/desktop/cordis.patch.yml', '- insert: []\n')
  write('profiles/desktop/node_modules/junk/index.js', 'module.exports = 1\n')
  write('.credentials.yaml', 'token: secret\n')
  write('task-board/board.json', '{"items":[]}\n')
  return { root, home, dataDir: join(root, 'data') }
}

const config = sanitise({
  scheduleEnabled: false,
  uploadEnabled: false,
  localRetention: 5,
  // 测试里绝不能真的触发重启：那会杀掉正在跑测试的 DSH 进程
  autoRestartAfterRestore: false,
  restorePruneExtraneous: false,
  scopes: { sessions: true, storages: true, profilesConfig: true, rootFiles: true, credentials: true, pluginData: true, attachments: false, skins: false, nodeModules: false, runtimes: false },
})

function waitJob(engine) {
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      const job = engine.job
      if (!job) return
      if (job.state === 'done') {
        clearInterval(timer)
        resolve(job.result)
      } else if (job.state === 'failed') {
        clearInterval(timer)
        reject(new Error(job.error))
      }
    }, 50)
  })
}

test('snapshot, dedupe, materialise, verify and apply on a fixture home', async () => {
  const fixture = buildHome()
  try {
    const engine = new Engine({ paths: { home: fixture.home, dataDir: fixture.dataDir, profile: 'desktop' }, config, log: () => {} })

    engine.startBackup({ kind: 'manual', upload: false })
    const first = await waitJob(engine)
    const id = first.snapshot.id
    assert.match(id, /^snap-\d{8}-\d{6}/)
    assert.equal(first.snapshot.sessions, 3)
    assert.equal(first.snapshot.tasks, 3)
    assert.equal(first.snapshot.plugins, 2)
    assert.equal(first.snapshot.workspaces, 2)

    const manifest = engine.store.readManifest(id)
    const paths = manifest.files.map((entry) => entry.p)
    assert.ok(paths.includes('sessions/--ws-one--/sess-1/session.v4.jsonl.zstd'), 'session file captured')
    assert.ok(paths.includes('storages/schedule.json'), 'automation tasks captured')
    assert.ok(paths.includes('.credentials.yaml'), 'credentials captured when enabled')
    assert.ok(!paths.some((p) => p.includes('node_modules')), 'node_modules excluded by default')
    assert.ok(!paths.some((p) => p.startsWith('data/')), 'plugin data dir never backs itself up')

    // A second run must reuse every blob it already holds.
    engine.startBackup({ kind: 'manual', upload: false })
    const second = await waitJob(engine)
    const reusedManifest = engine.store.readManifest(second.snapshot.id)
    assert.equal(reusedManifest.totals.newBlobs, 0)
    assert.equal(reusedManifest.totals.reusedBlobs, manifest.files.length)
    assert.equal(engine.localSnapshots().length, 2)

    // materialise → a real tar.gz listing must contain a session path.
    const exported = await engine.materialize({ id })
    const listing = execFileSync('tar', ['-tzf', exported.path], { encoding: 'utf8' })
    assert.match(listing, /sessions\/--ws-one--\/sess-1\/session\.v4\.jsonl\.zstd/)
    assert.ok(exported.bytes > 0)

    // dry-run verification against the local store.
    engine.startRestore({ id, where: 'local', mode: 'dry-run', verify: true })
    const verified = await waitJob(engine)
    assert.equal(verified.missing.length, 0)
    assert.equal(verified.verified, verified.blobs)

    // apply: delete a file, restore it, and require a pre-restore safety snapshot.
    const victim = join(fixture.home, 'storages', 'schedule.json')
    rmSync(victim)
    assert.equal(existsSync(victim), false)
    engine.startRestore({ id, where: 'local', mode: 'apply', confirm: 'RESTORE', acknowledgeActiveSessions: true })
    const applied = await waitJob(engine)
    assert.equal(applied.restartRequired, true)
    assert.ok(applied.preRestoreSnapshot)
    assert.ok(existsSync(victim), 'file came back')
    assert.match(readFileSync(victim, 'utf8'), /"tasks"/)
    assert.equal(applied.failedCount, 0)
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('a session file appended during the snapshot keeps hash == stored bytes', async () => {
  const fixture = buildHome()
  try {
    const engine = new Engine({ paths: { home: fixture.home, dataDir: fixture.dataDir, profile: 'desktop' }, config, log: () => {} })
    const live = join(fixture.home, 'sessions', '--ws-one--', 'sess-1', 'session.v4.jsonl.zstd')
    writeFileSync(live, Buffer.alloc(256 * 1024, 3))
    let writing = true
    const appender = setInterval(() => {
      if (!writing) return
      try {
        appendFileSync(live, Buffer.alloc(64 * 1024, 9))
      } catch {}
    }, 2)
    try {
      engine.startBackup({ kind: 'manual', upload: false })
      const result = await waitJob(engine)
      const manifest = engine.store.readManifest(result.snapshot.id)
      const entry = manifest.files.find((item) => item.p.endsWith('sess-1/session.v4.jsonl.zstd'))
      assert.ok(entry, 'the live file is still part of the snapshot')
      assert.ok(manifest.files.length > 0)
      for (const item of manifest.files) {
        const stored = engine.store.readBlob(item.h)
        assert.equal(stored.length, item.s, 'recorded size matches stored bytes: ' + item.p)
        assert.equal(sha256Buffer(stored), item.h, 'recorded hash matches stored bytes: ' + item.p)
      }
    } finally {
      writing = false
      clearInterval(appender)
    }
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('data directory can be migrated without losing or deleting the source', async () => {
  const fixture = buildHome()
  const moved = fixture.root + '-moved'
  try {
    const engine = new Engine({ paths: { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }, config, log: () => {} })
    engine.startBackup({ kind: 'manual', upload: false })
    const result = await waitJob(engine)
    assert.equal(engine.store.listManifests().length, 1)
    const summary = engine.migrateDataDir(moved)
    assert.equal(summary.restartRequired, true)
    assert.equal(summary.oldKept, true)
    assert.ok(summary.copied.includes('local'))
    assert.ok(existsSync(join(moved, 'local', 'snapshots', result.snapshot.id + '.json')), 'manifest copied')
    assert.ok(existsSync(join(fixture.dataDir, 'local', 'snapshots', result.snapshot.id + '.json')), 'source kept')
    assert.equal(engine.getConfig().dataDir, moved)
    assert.throws(() => engine.migrateDataDir(join(fixture.home, 'inside')), /不能放在/)
    assert.throws(() => engine.migrateDataDir(moved), /已有|相同/)
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
    rmSync(moved, { recursive: true, force: true })
  }
})

test('emergency guard reports a sudden loss and stays silent when disabled', () => {
  const fixture = buildHome()
  try {
    const engine = new Engine({ paths: { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }, config, log: () => {} })
    // A baseline manifest claiming the pre-loss state.
    engine.store.writeManifest({
      id: 'snap-20260101-000000', createdAtMs: Date.now() - 86400000, createdAt: '2026-01-01T00:00:00.000+08:00',
      files: [], stats: { files: 1, bytes: 1, sessions: 251, plugins: 18, tasks: 10 },
    })
    engine.applyConfig({ ...config, emergencyGuard: false })
    assert.equal(engine.guardTick(), null, 'disabled guard does nothing')

    engine.applyConfig({ ...config, emergencyGuard: true })
    rmSync(join(fixture.home, 'sessions'), { recursive: true, force: true })
    rmSync(join(fixture.home, 'profiles', 'desktop', 'package.json'))
    const state = engine.guardTick()
    assert.ok(state, 'guard fired')
    assert.ok(state.reasons.length >= 2, 'sessions and profile both reported: ' + JSON.stringify(state.reasons))
    assert.equal(state.baselineId, 'snap-20260101-000000')
    assert.equal(engine.guardTick(), null, 'rate limited for 30 minutes')
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('restore writes nothing into ~/.dsh when the network dies during prefetch', async () => {
  const fixture = buildHome()
  try {
    const engine = new Engine({ paths: { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }, config, log: () => {} })
    engine.startBackup({ kind: 'manual', upload: false })
    const snap = await waitJob(engine)
    const manifest = engine.store.readManifest(snap.snapshot.id)

    // 清掉本地 blob 并换成一个"下载必然失败"的远端：模拟校验到 7% 时断网
    rmSync(join(fixture.dataDir, 'local', 'store'), { recursive: true, force: true })
    engine.store.ensure()
    const victim = join(fixture.home, 'storages', 'schedule.json')
    const before = readFileSync(victim, 'utf8')
    const fakeTransport = {
      configured: true,
      async connect() {},
      async download() {
        throw new Error('模拟断网')
      },
      snapshotPath: (id) => '/fake/snapshots/' + id + '.json',
      async readFile() {
        return JSON.stringify(manifest)
      },
      bucketIndex: async () => new Set(),
      blobExists: async () => false,
      blobPath: (sha) => '/fake/' + sha,
      close() {},
    }

    await assert.rejects(
      () => restoreSnapshot({
        paths: { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' },
        config,
        store: engine.store,
        transport: fakeTransport,
        id: manifest.id,
        where: 'cloud',
        mode: 'apply',
        passphrase: '',
        acknowledgeActiveSessions: true,
        log: () => {},
      }),
      /未改动|下载/,
      '下载阶段失败必须抛出，而不是继续回填',
    )
    assert.equal(readFileSync(victim, 'utf8'), before, '~/.dsh 里的文件不得被改动')
    assert.equal(engine.store.listManifests().filter((m) => m.kind === 'pre-restore').length, 0, '失败时不该留下 pre-restore 快照')
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('restore needs no network once every blob is local', async () => {
  const fixture = buildHome()
  try {
    const engine = new Engine({ paths: { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }, config, log: () => {} })
    engine.startBackup({ kind: 'manual', upload: false })
    const snap = await waitJob(engine)
    rmSync(join(fixture.home, 'storages', 'schedule.json'))
    const explodingTransport = {
      configured: true,
      async connect() {
        throw new Error('本地已有全部 blob，不应联网')
      },
      async download() {
        throw new Error('不应联网')
      },
      bucketIndex: async () => {
        throw new Error('不应联网')
      },
      blobPath: (sha) => '/fake/' + sha,
      close() {},
    }
    const result = await restoreSnapshot({
      paths: { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' },
      config,
      store: engine.store,
      transport: explodingTransport,
      id: snap.snapshot.id,
      where: 'local',
      mode: 'apply',
      passphrase: '',
      acknowledgeActiveSessions: true,
      log: () => {},
    })
    assert.equal(result.failedCount, 0)
    assert.ok(existsSync(join(fixture.home, 'storages', 'schedule.json')), '文件回来了')
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('apply proceeds while sessions are being written to, and says how many', async () => {
  const fixture = buildHome()
  try {
    const engine = new Engine({ paths: { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }, config, log: () => {} })
    engine.startBackup({ kind: 'manual', upload: false })
    const snap = await waitJob(engine)
    const result = await restoreSnapshot({
      paths: { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' },
      config, store: engine.store, transport: null,
      id: snap.snapshot.id, where: 'local', mode: 'apply', passphrase: '', log: () => {},
    })
    assert.ok(result.liveSessions >= 1, '必须如实报告当时有会话在写')
    assert.equal(result.restartRequired, true, '并且要求恢复后重启 DSH')
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('disk-space preflight reports how much is missing', () => {
  const fixture = buildHome()
  try {
    const store = new LocalStore(fixture.dataDir).ensure()
    const manifest = {
      id: 'snap-space', files: [
        { p: 'a', h: 'a'.repeat(64), s: 10 },
        { p: 'b', h: 'b'.repeat(64), s: 20 },
        { p: 'c', h: 'a'.repeat(64), s: 10 },
      ],
    }
    const need = missingDownloadBytes({ store, manifest })
    assert.deepEqual(need, { bytes: 30, blobs: 2 }, '同一个 hash 只算一次')
    assert.equal(ensureDownloadSpace({ store, manifest, dataDir: fixture.dataDir }).ok, true)
    assert.throws(
      () => ensureDownloadSpace({ store, manifest, dataDir: fixture.dataDir, marginBytes: Number.MAX_SAFE_INTEGER }),
      (error) => error.status === 507 && /磁盘空间不足/.test(error.message),
    )
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('the running job can be cancelled and the slot is freed', async () => {
  const fixture = buildHome()
  try {
    const engine = new Engine({ paths: { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }, config, log: () => {} })
    engine.startJob('backup', () => new Promise(() => {}))
    const cancelled = engine.cancelJob('测试中止')
    assert.equal(cancelled.state, 'cancelled')
    assert.match(cancelled.error, /测试中止/)
    assert.ok(engine.startJob('backup', async () => ({ snapshot: { id: 'snap-ok' } })), '任务槽已释放')
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('temporary-blob sweep skips while a job runs, and reports cache usage', () => {
  const fixture = buildHome()
  try {
    const engine = new Engine({ paths: { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }, config, log: () => {} })
    // 造一个"很久以前下载、没有任何本地快照引用"的 blob
    const store = engine.store
    const source = join(fixture.root, 'orphan.txt')
    writeFileSync(source, 'orphan blob')
    const sha = sha256Buffer(readFileSync(source))
    store.putBlob(sha, source)
    store.writeManifest({ id: 'snap-keep', createdAtMs: 1, files: [] })
    const old = new Date(Date.now() - 5 * 60 * 60 * 1000)
    utimesSync(store.blobPath(sha), old, old)

    const stats = engine.cacheStats()
    assert.equal(stats.temporaryBlobs, 1, '状态里能看到临时占用')
    assert.equal(stats.ttlHours, 1)

    engine.job = { state: 'running' }
    const skipped = engine.sweepTemporaryBlobs()
    assert.equal(skipped.skipped, 'job-running')
    assert.ok(store.hasBlob(sha), '任务在跑时不得删（可能在读）')

    engine.job = null
    const swept = engine.sweepTemporaryBlobs()
    assert.equal(swept.deleted, 1)
    assert.equal(store.hasBlob(sha), false, '空闲后按 TTL 清掉')
    assert.equal(store.listManifests().length, 1, '本地快照仍在')
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('a blob sealed under an older salt is recovered by the fallback key ring', async () => {
  const fixture = buildHome()
  try {
    const pass = 'correct horse battery staple'
    const saltOld = newSalt()
    const saltNew = newSalt()
    const body = Buffer.from('legacy blob content')
    const sha = sha256Buffer(body)
    const sealed = sealBuffer(deriveKey(pass, saltOld), body)
    const manifest = {
      version: 1, id: 'snap-legacy', kind: 'manual',
      createdAt: '2026-12-05T00:00:00.000+08:00', createdAtMs: 1, host: 'w',
      dshHome: fixture.home, profile: 'desktop', scopes: ['storages'],
      stats: { files: 1, bytes: body.length, sessions: 0, workspaces: 0, plugins: 0, bundles: 0, tasks: 0 },
      encryption: { enabled: true, N: 32768, r: 8, p: 1, salt: saltNew },
      files: [{ p: 'storages/legacy.json', h: sha, s: body.length, m: 1 }],
    }
    const store = new LocalStore(fixture.dataDir).ensure()
    const fake = {
      configured: true,
      async connect() {},
      snapshotPath: (id) => '/fake/snapshots/' + id + '.json',
      async readFile() { return JSON.stringify(manifest) },
      async download(remotePath, localPath) { writeFileSync(localPath, sealed) },
      async unlink() { return true },
      bucketIndex: async () => new Set(),
      blobExists: async () => true,
      blobPath: (s) => '/fake/' + s + '.dcr',
      close() {},
    }
    const paths = { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }
    const withPass = sanitise({ encryption: { enabled: true, passphrase: pass, kdfSalt: '' } })
    const base0 = { paths, config: withPass, store, transport: fake, id: manifest.id, where: 'cloud', mode: 'dry-run', verify: true, passphrase: pass, log: () => {} }

    const withoutFallback = await restoreSnapshot({ ...base0 })
    assert.equal(withoutFallback.missing.length, 1, '只拿清单自己的 salt 解不开历史 blob')
    assert.match(withoutFallback.missing[0], /解密失败/)

    const withFallback = await restoreSnapshot({ ...base0, extraSalts: [saltOld] })
    assert.equal(withFallback.missing.length, 0, '带上历史 salt 就能解开')
    assert.equal(withFallback.verified, 1)
    assert.equal(withFallback.legacyBlobs, 1, '统计里标出用了历史 salt')
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('a stale blob whose salt is lost can be re-sealed from the local file', async () => {
  const fixture = buildHome()
  try {
    const pass = 'pw'
    const lostSalt = newSalt()
    const nowSalt = newSalt()
    const body = Buffer.from('file content that still exists locally')
    const sha = sha256Buffer(body)
    const relative = 'storages/keep.json'
    const sealed = sealBuffer(deriveKey(pass, lostSalt), body)
    const manifest = {
      version: 1, id: 'snap-repair', kind: 'manual', createdAt: '2026-12-05T00:00:00.000+08:00', createdAtMs: 1,
      host: 'w', dshHome: fixture.home, profile: 'desktop', scopes: ['storages'],
      stats: { files: 1, bytes: body.length, sessions: 0, workspaces: 0, plugins: 0, bundles: 0, tasks: 0 },
      encryption: { enabled: true, N: 32768, r: 8, p: 1, salt: nowSalt },
      files: [{ p: relative, h: sha, s: body.length, m: 1 }],
    }
    writeFileSync(join(fixture.home, relative), body)
    const store = new LocalStore(fixture.dataDir).ensure()
    let uploaded = null
    const fake = {
      configured: true,
      async connect() {},
      snapshotPath: (id) => '/fake/snapshots/' + id + '.json',
      async readFile() { return JSON.stringify(manifest) },
      async download(remotePath, localPath) { writeFileSync(localPath, sealed) },
      async stat() { return { size: sealed.length, mtime: 1 } },
      async upload(localPath, remotePath) {
        // 修复函数返回前会清掉暂存目录，所以这里先把字节读出来
        uploaded = { bytes: readFileSync(localPath), remotePath }
        return remotePath
      },
      async unlink() { return true },
      bucketIndex: async () => new Set(),
      blobExists: async () => true,
      blobPath: (s) => '/fake/' + s + '.dcr',
      close() {},
    }
    const paths = { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }
    const config = sanitise({ encryption: { enabled: true, passphrase: pass, kdfSalt: nowSalt, knownSalts: [nowSalt] } })

    const dry = await repairCloudBlobs({ paths, config, store, transport: fake, id: manifest.id, where: 'cloud', mode: 'dry-run', passphrase: pass, log: () => {} })
    assert.equal(dry.broken.length, 1, '失传 salt 的 blob 应被认定为损坏')
    assert.equal(dry.repaired.length, 0, 'dry-run 不得改动云端')
    assert.equal(uploaded, null)

    const applied = await repairCloudBlobs({ paths, config, store, transport: fake, id: manifest.id, where: 'cloud', mode: 'apply', passphrase: pass, log: () => {} })
    assert.equal(applied.repaired.length, 1)
    assert.ok(uploaded, '必须真的重新上传')
    // 覆盖上去的必须是"当前密钥能解开、内容与哈希一致"的密文
    assert.equal(sha256Buffer(openBuffer(deriveKey(pass, nowSalt), uploaded.bytes)), sha)
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('two concurrent restores do not delete each other downloads', async () => {
  const fixture = buildHome()
  try {
    const pass = 'pw'
    const salt = newSalt()
    const bodies = [Buffer.from('alpha'), Buffer.from('beta')]
    const shas = bodies.map((body) => sha256Buffer(body))
    const sealed = new Map(bodies.map((body) => [sha256Buffer(body), sealBuffer(deriveKey(pass, salt), body)]))
    const manifest = {
      version: 1, id: 'snap-concurrent', kind: 'manual', createdAt: '2026-12-05T00:00:00.000+08:00', createdAtMs: 1,
      host: 'w', dshHome: fixture.home, profile: 'desktop', scopes: ['storages'],
      stats: { files: 2, bytes: 9, sessions: 0, workspaces: 0, plugins: 0, bundles: 0, tasks: 0 },
      encryption: { enabled: true, N: 32768, r: 8, p: 1, salt },
      files: shas.map((sha, index) => ({ p: 'storages/f' + index + '.json', h: sha, s: bodies[index].length, m: 1 })),
    }
    const store = new LocalStore(fixture.dataDir).ensure()
    const fake = {
      configured: true,
      async connect() {},
      snapshotPath: (id) => '/fake/snapshots/' + id + '.json',
      async readFile() { return JSON.stringify(manifest) },
      // 故意慢一点，让两个任务的下载重叠
      async download(remotePath, localPath) {
        await new Promise((resolve) => setTimeout(resolve, 20))
        writeFileSync(localPath, sealed.get(remotePath.replace('/fake/', '').replace('.dcr', '')))
      },
      async unlink() { return true },
      bucketIndex: async () => new Set(),
      blobExists: async () => true,
      blobPath: (s) => '/fake/' + s + '.dcr',
      close() {},
    }
    const paths = { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }
    const config = sanitise({ encryption: { enabled: true, passphrase: pass, kdfSalt: salt, knownSalts: [salt] } })
    const options = { paths, config, store, transport: fake, id: manifest.id, where: 'cloud', mode: 'dry-run', verify: true, passphrase: pass, log: () => {} }
    const [first, second] = await Promise.all([restoreSnapshot({ ...options }), restoreSnapshot({ ...options })])
    assert.equal(first.missing.length, 0, '第一个任务不该因为别人清掉 .part 而失败')
    assert.equal(second.missing.length, 0)
    assert.equal(first.verified, 2)
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('an aborted restore stops instead of running to completion', async () => {
  const fixture = buildHome()
  try {
    const pass = 'pw'
    const salt = newSalt()
    // 两个不同的 blob：第一轮通过、第二轮检查时已被判中止
    const bodies = [Buffer.from('gamma'), Buffer.from('delta')]
    const sealedMap = new Map(bodies.map((body) => [sha256Buffer(body), sealBuffer(deriveKey(pass, salt), body)]))
    const manifest = {
      version: 1, id: 'snap-abort', kind: 'manual', createdAt: '2026-12-05T00:00:00.000+08:00', createdAtMs: 1,
      host: 'w', dshHome: fixture.home, profile: 'desktop', scopes: ['storages'],
      stats: { files: 2, bytes: 10, sessions: 0, workspaces: 0, plugins: 0, bundles: 0, tasks: 0 },
      encryption: { enabled: true, N: 32768, r: 8, p: 1, salt },
      files: bodies.map((body, index) => ({ p: 'storages/g' + index + '.json', h: sha256Buffer(body), s: body.length, m: 1 })),
    }
    const store = new LocalStore(fixture.dataDir).ensure()
    const fake = {
      configured: true,
      async connect() {},
      snapshotPath: (id) => '/fake/snapshots/' + id + '.json',
      async readFile() { return JSON.stringify(manifest) },
      async download(remotePath, localPath) {
        writeFileSync(localPath, sealedMap.get(remotePath.replace('/fake/', '').replace('.dcr', '')))
      },
      async unlink() { return true },
      bucketIndex: async () => new Set(),
      blobExists: async () => true,
      blobPath: (s) => '/fake/' + s + '.dcr',
      close() {},
    }
    const paths = { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }
    const config = sanitise({ encryption: { enabled: true, passphrase: pass, kdfSalt: salt } })
    let calls = 0
    await assert.rejects(
      () => restoreSnapshot({
        paths, config, store, transport: fake, id: manifest.id, where: 'cloud',
        mode: 'dry-run', verify: true, passphrase: pass, log: () => {},
        isAborted: () => { calls += 1; return calls > 1 },
      }),
      (error) => {
        assert.equal(error.status, 499)
        assert.match(error.message, /中止/)
        return true
      },
    )
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('the active-session gate answers synchronously, and never blocks a dry-run', async () => {
  const fixture = buildHome()
  try {
    const engine = new Engine({ paths: { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }, config, log: () => {} })
    engine.startBackup({ kind: 'manual', upload: false })
    const snap = await waitJob(engine)
    const id = snap.snapshot.id

    // dry-run 全程只读：有活跃会话也必须能跑
    const dryJobId = engine.startRestore({ id, where: 'local', mode: 'dry-run' })
    assert.equal(typeof dryJobId, 'string', 'dry-run 不该被闸门拦住（startJob 返回 job id）')
    await waitJob(engine)

    // apply 不再被拦截：能起任务，并在结果里记录当时有多少会话在写
    const gatedId = engine.startRestore({ id, where: 'local', mode: 'apply', confirm: 'RESTORE' })
    assert.equal(typeof gatedId, 'string', '有活跃会话也必须允许 apply（实测这些文件不被锁）')
    const applied = await waitJob(engine)
    assert.equal(engine.job.state, 'done')
    assert.ok(applied.liveSessions >= 1, '结果里要带上"当时有 N 个会话在写"')

    // 显式确认后可以建任务
    const appliedId = engine.startRestore({ id, where: 'local', mode: 'apply', confirm: 'RESTORE', acknowledgeActiveSessions: true })
    assert.equal(typeof appliedId, 'string', '显式确认后应能建任务')
    await waitJob(engine)
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('the safety snapshot must not garbage-collect the blobs a restore just fetched', async () => {
  const fixture = buildHome()
  try {
    // 目标文件在本机不存在：它的 blob 只能来自远端，因此一定会被阶段 A 预下载，
    // 而它在本地没有任何清单引用——旧实现里安全快照的 prune 会把它当垃圾删掉。
    const body = Buffer.from('only-in-the-cloud')
    const sha = sha256Buffer(body)
    const relative = 'sessions/ws/recovered/session.v4.jsonl'
    const manifest = {
      version: 1, id: 'snap-gc-bug', kind: 'manual', createdAt: '2026-12-06T00:00:00.000+08:00', createdAtMs: 1,
      host: 'w', dshHome: fixture.home, profile: 'desktop', scopes: ['sessions'],
      stats: { files: 1, bytes: body.length, sessions: 1, workspaces: 0, plugins: 0, bundles: 0, tasks: 0 },
      encryption: { enabled: false },
      files: [{ p: relative, h: sha, s: body.length, m: 1 }],
    }
    const store = new LocalStore(fixture.dataDir).ensure()
    const fake = {
      configured: true,
      async connect() {},
      snapshotPath: (id) => '/fake/snapshots/' + id + '.json',
      async readFile() { return JSON.stringify(manifest) },
      async download(remotePath, localPath) { writeFileSync(localPath, body) },
      async unlink() { return true },
      bucketIndex: async () => new Set(),
      blobExists: async () => true,
      blobPath: (s) => '/fake/' + s + '.dcr',
      close() {},
    }
    const paths = { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }
    // localRetention 压到最小，让安全快照确实会走 prune 分支
    const config = sanitise({ localRetention: 1, encryption: { enabled: false } })
    const result = await restoreSnapshot({
      paths, config, store, transport: fake, id: manifest.id, where: 'cloud',
      mode: 'apply', confirm: 'RESTORE', verify: true, passphrase: '',
      acknowledgeActiveSessions: true, log: () => {},
    })
    assert.equal(result.failedCount, 0, '安全快照不得删掉刚预下载的 blob（否则这里会是 1）')
    assert.equal(readFileSync(join(fixture.home, relative), 'utf8'), body.toString(), '文件必须真的写出来')
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('the pre-restore snapshot can be switched off', async () => {
  const fixture = buildHome()
  try {
    const engine = new Engine({ paths: { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }, config, log: () => {} })
    engine.startBackup({ kind: 'manual', upload: false })
    const snap = await waitJob(engine)
    const paths = { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }
    const off = await restoreSnapshot({
      paths, config: sanitise({ ...config, preRestoreSnapshot: false }), store: engine.store, transport: null,
      id: snap.snapshot.id, where: 'local', mode: 'apply', confirm: 'RESTORE', passphrase: '', log: () => {},
    })
    assert.equal(off.preRestoreSnapshot, null, '关掉后不该再落安全快照')
    const before = engine.store.listManifests().filter((m) => m.kind === 'pre-restore').length
    assert.equal(before, 0, '本地不该新增 pre-restore 快照')

    const on = await restoreSnapshot({
      paths, config: sanitise({ ...config, preRestoreSnapshot: true }), store: engine.store, transport: null,
      id: snap.snapshot.id, where: 'local', mode: 'apply', confirm: 'RESTORE', passphrase: '', log: () => {},
    })
    assert.ok(on.preRestoreSnapshot, '打开时会返回安全快照 id')
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('files absent from the snapshot are moved to the trash, not deleted', async () => {
  const fixture = buildHome()
  try {
    const engine = new Engine({ paths: { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }, config, log: () => {} })
    engine.startBackup({ kind: 'manual', upload: false })
    const snap = await waitJob(engine)
    // 快照之后新增的文件：恢复时应被移入回收目录
    mkdirSync(join(fixture.home, 'sessions', 'ws', 's'), { recursive: true })
    const extra = join(fixture.home, 'sessions', 'ws', 's', 'only-after-snapshot.zstd')
    writeFileSync(extra, 'not in the snapshot')
    const paths = { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }
    const result = await restoreSnapshot({
      paths, config: sanitise({ ...config, restorePruneExtraneous: true, preRestoreSnapshot: false }),
      store: engine.store, transport: null, id: snap.snapshot.id, where: 'local',
      mode: 'apply', confirm: 'RESTORE', passphrase: '', log: () => {},
    })
    assert.ok(result.extraneousMoved >= 1, '应报告移走了文件')
    assert.equal(existsSync(extra), false, '原地不该再留着')
    assert.ok(result.extraneousTrash && existsSync(result.extraneousTrash), '必须落到回收目录（不是删除）')
    assert.ok(existsSync(join(result.extraneousTrash, 'sessions', 'ws', 's', 'only-after-snapshot.zstd')), '按相对路径归档')
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('a successful apply schedules the automatic restart when enabled', async () => {
  const fixture = buildHome()
  try {
    // 这条要打开自动重启，但把 restartDsh 换成桩，绝不真的去重启
    const autoConfig = sanitise({ ...config, autoRestartAfterRestore: true })
    const engine = new Engine({ paths: { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }, config: autoConfig, log: () => {} })
    engine.startBackup({ kind: 'manual', upload: false })
    const snap = await waitJob(engine)
    let called = 0
    engine.restartDsh = async () => { called += 1; return { exePath: 'stub.exe', started: true } }
    const paths = { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }
    // 走 engine 的作业路径，验证"成功后自动重启"这一步真的被接上
    engine.startRestore({ id: snap.snapshot.id, where: 'local', mode: 'apply', confirm: 'RESTORE' })
    const result = await waitJob(engine)
    assert.equal(called, 1, 'apply 成功后应自动安排重启')
    assert.ok(result.autoRestart, '结果里要带上重启信息')
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('cloud snapshot list is cached for 30s and invalidated by mutations', async () => {
  const fixture = buildHome()
  try {
    const cloudConfig = sanitise({ ...config, remote: { ...config.remote, host: 'fake.example', authMode: 'password' } })
    const engine = new Engine({ paths: { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }, config: cloudConfig, log: () => {} })
    let listCalls = 0
    const fake = {
      configured: true,
      base: '/fake',
      async connect() {},
      async listManifests() {
        listCalls += 1
        return [{ id: 'snap-1', kind: 'auto', createdAtMs: 1, files: [], stats: {} }]
      },
      async readFile() { return null },
      async deleteSnapshot(id) { return true },
      async listFullManifests() { return [] },
      async blobShas() { return [] },
      async unlink() { return false },
      snapshotPath: (id) => '/fake/' + id + '.json',
      metaPath: (id) => '/fake/' + id + '.meta',
      blobPath: (s) => '/fake/' + s,
      close() {},
    }
    engine.remoteTransport = fake
    const first = await engine.snapshotList()
    const second = await engine.snapshotList()
    assert.equal(listCalls, 1, '30 秒内的第二次读必须命中缓存')
    assert.deepEqual(first, second)
    await engine.deleteSnapshot({ id: 'snap-1', where: 'cloud' })
    await engine.snapshotList()
    assert.equal(listCalls, 2, '删除云端快照后缓存必须作废并重新拉取')
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('a backup with upload runs the cloud prune step instead of crashing', async () => {
  // 回归：0.1.16 把 cloudPruneOptions 的引用放进了 uploadSnapshot，参数却加在
  // createSnapshot 上——每次带上传的备份都会 ReferenceError，本地清理也永远跑不到。
  const fixture = buildHome()
  try {
    const store = new LocalStore(fixture.dataDir).ensure()
    let uploaded = 0
    const fake = {
      configured: true,
      base: '/fake',
      async connect() {},
      async ensureDir() {},
      async ensureDirCached() {},
      async bucketIndex() { return new Set() },
      async blobExists() { return false },
      blobPath: (sha) => '/fake/' + sha,
      snapshotPath: (id) => '/fake/' + id + '.json',
      metaPath: (id) => '/fake/' + id + '.meta',
      async upload() { uploaded += 1; return true },
      async writeFile() { return true },
      async unlink() { return true },
      // 给一份旧清单，让 pruneCloud 真的算一遍（空清单它会安全跳过，测不到这一步）
      async listFullManifests() { return [{ id: 'snap-old', createdAtMs: 1, files: [] }] },
      async blobShas() { return [] },
      async readFile() { return null },
      async freeBytes() { return 1e9 },
      close() {},
    }
    const result = await createSnapshot({
      paths: { home: fixture.home, dataDir: fixture.dataDir, configDir: fixture.dataDir, profile: 'desktop' },
      config: sanitise({ uploadEnabled: true, encryption: { enabled: false } }),
      store, transport: fake, kind: 'manual', upload: true,
      cloudPruneOptions: { cloudRetention: 3, graceMinutes: 30 },
      log: () => {},
    })
    assert.ok(uploaded >= 1, '必须真的上传了 blob')
    assert.ok(result.upload, '结果里要带上传信息')
    assert.equal(result.upload.prune.skipped, undefined, '给了策略值就必须真的跑云端清理')
    assert.deepEqual(result.upload.prune.deleted, [], '只有一份旧快照，不该删任何东西')
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('startUpload re-uploads an existing local snapshot and marks it uploaded', async () => {
  const fixture = buildHome()
  try {
    const engine = new Engine({ paths: { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }, config, log: () => {} })
    engine.startBackup({ kind: 'manual', upload: false })
    const snap = await waitJob(engine)
    const id = snap.snapshot.id
    assert.equal(engine.store.readManifest(id).uploaded, undefined, '起初仅本地')

    const uploaded = []
    engine.transport = () => ({
      configured: true,
      base: '/fake',
      async connect() {},
      async ensureDir() {},
      async ensureDirCached() {},
      async bucketIndex() { return new Set() },
      blobPath: (s) => '/fake/' + s,
      snapshotPath: (i) => '/fake/' + i + '.json',
      metaPath: (i) => '/fake/' + i + '.meta',
      async upload(src, dst) { uploaded.push(dst); return dst },
      async writeFile() { return true },
      async listFullManifests() { return [] },
      async blobShas() { return [] },
      async unlink() { return true },
      close() {},
    })
    engine.startUpload({ id })
    const result = await waitJob(engine)
    assert.ok(uploaded.length >= 1, '必须真的上传了 blob')
    assert.ok(result.upload, '结果带上传信息')
    assert.ok(engine.store.readManifest(id).uploaded, '本地清单应标记为已上传')
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('startUpload rejects an unknown snapshot with 404', () => {
  const fixture = buildHome()
  try {
    const engine = new Engine({ paths: { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }, config, log: () => {} })
    assert.throws(
      () => engine.startUpload({ id: 'snap-does-not-exist' }),
      (error) => { assert.equal(error.status, 404); return true },
    )
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('runScheduledBackup rejects when the backup job fails (not ok:true)', async () => {
  const fixture = buildHome()
  try {
    const engine = new Engine({ paths: { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }, config, log: () => {} })
    engine.startBackup = () => {
      engine.job = { state: 'failed', error: 'connect ENETUNREACH 模拟断网', result: null }
      return 'job-fail'
    }
    await assert.rejects(() => engine.runScheduledBackup(), /ENETUNREACH/, '失败必须 reject，不能 resolve null 被记成成功')
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('scheduler records ok:false on failure and ok:true with snapshot on success', async () => {
  const fixture = buildHome()
  try {
    const engine = new Engine({ paths: { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }, config, log: () => {} })
    const sched = engine.scheduler
    engine.applyConfig({ ...config, scheduleEnabled: true, backupTime: '00:00', catchUp: true })
    sched.state.lastRunAt = 0
    sched.onRun = () => Promise.reject(new Error('net down'))
    await sched.tick()
    assert.equal(sched.state.lastResult.ok, false, '失败必须记 ok:false')
    assert.match(sched.state.lastResult.error, /net down/)

    sched.state.lastRunAt = 0
    sched.onRun = () => Promise.resolve({ snapshot: { id: 'snap-ok' } })
    await sched.tick()
    assert.equal(sched.state.lastResult.ok, true)
    assert.equal(sched.state.lastResult.snapshot, 'snap-ok')
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('a job stuck with no progress is reaped so the slot frees up', async () => {
  const fixture = buildHome()
  try {
    const engine = new Engine({ paths: { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }, config, log: () => {} })
    engine.job = { type: 'backup', state: 'running', startedAt: Date.now() - 3600000, updatedAt: Date.now() - 3600000, percent: 7 }
    const reaped = engine.reapStaleJob()
    assert.ok(reaped, '超时任务应被判失败')
    assert.equal(reaped.state, 'failed')
    assert.match(reaped.error, /超时/)
    assert.ok(engine.startJob('backup', async () => ({ snapshot: { id: 'snap-again' } })), '任务槽应已释放')
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('apply without the RESTORE confirmation is refused', () => {
  const engine = new Engine({
    paths: { home: join(tmpdir(), 'dcr-none'), dataDir: join(tmpdir(), 'dcr-none-data'), profile: 'desktop' },
    config,
    log: () => {},
  })
  assert.throws(() => engine.startRestore({ id: 'snap-x', where: 'local', mode: 'apply', confirm: '' }), /RESTORE/)
})
