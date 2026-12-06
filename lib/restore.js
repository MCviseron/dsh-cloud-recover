/**
 * Restore half: verification, one-click apply and the plain tar.gz export.
 *
 * Applying never deletes anything: entries are written over the current state,
 * after a fresh pre-restore snapshot makes the previous state recoverable.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statfsSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createSnapshot } from './archive.js'
import { deriveKey, openBuffer, sha256Buffer } from './crypto.js'
import { collectFiles, countActiveSessions } from './stats.js'
import { writeTarGz } from './tar.js'
import { makeProgress, safeJoin } from './util.js'

/**
 * 解密用的密钥环。
 *
 * blob 按内容哈希共享，所以同一个 blob 可能是在**另一份快照**的 salt 下封的
 * （0.1.8 之前每份快照各自 newSalt()，于是新快照引用旧 blob 时必然解不开）。
 * 这里把清单自己的 salt 放第一位，再依次尝试其它已知 salt，
 * 既保证正常情况零开销，又能救回历史上混了 salt 的云端数据。
 */
function makeKeyRing(manifest, passphrase, extraSalts = []) {
  if (!manifest.encryption?.enabled) return null
  const secret = String(passphrase ?? '')
  if (!secret) throw new Error('该快照在云端加密，需要恢复口令')
  const salts = []
  const own = manifest.encryption.salt
  if (own) salts.push(own)
  for (const salt of extraSalts) {
    if (salt && !salts.includes(salt)) salts.push(salt)
  }
  if (salts.length === 0) return null
  const params = { N: manifest.encryption.N, r: manifest.encryption.r, p: manifest.encryption.p }
  const entries = salts.map((salt) => ({ salt, key: deriveKey(secret, salt, params) }))
  return {
    primarySalt: entries[0].salt,
    saltCount: entries.length,
    /** @returns {{plain: Buffer, salt: string}} */
    open(sealed) {
      let lastError = null
      for (const entry of entries) {
        try {
          return { plain: openBuffer(entry.key, sealed), salt: entry.salt }
        } catch (error) {
          lastError = error
        }
      }
      throw lastError ?? new Error('解密失败')
    },
  }
}

/** Bytes that still have to come over the wire for this snapshot. */
export function missingDownloadBytes({ store, manifest }) {
  const sizeBySha = new Map()
  for (const entry of manifest.files ?? []) {
    if (!sizeBySha.has(entry.h)) sizeBySha.set(entry.h, entry.s ?? 0)
  }
  let bytes = 0
  let blobs = 0
  for (const [sha, size] of sizeBySha) {
    if (store.hasBlob(sha)) continue
    bytes += size
    blobs += 1
  }
  return { bytes, blobs }
}

/** Free space on the volume that will receive the blobs. */
export function freeBytesAt(target) {
  try {
    const stat = statfsSync(target)
    return stat.bsize * stat.bfree
  } catch {
    return null
  }
}

/**
 * Refuse to start a restore that cannot fit. Cheap, and it turns "跑到一半磁盘满"
 * into a clear error before anything is written.
 */
export function ensureDownloadSpace({ store, manifest, dataDir, marginBytes = 64 * 1024 * 1024 }) {
  const need = missingDownloadBytes({ store, manifest })
  if (need.bytes === 0) return { need, free: null, ok: true }
  const free = freeBytesAt(dataDir)
  if (free === null) return { need, free: null, ok: true }
  if (free < need.bytes + marginBytes) {
    const error = new Error('磁盘空间不足：还需要下载 ' + (need.bytes / 1048576).toFixed(1) + ' MB（' + need.blobs +
      ' 个 blob），数据目录所在磁盘只剩 ' + (free / 1048576).toFixed(1) + ' MB，至少还要留 ' +
      (marginBytes / 1048576).toFixed(0) + ' MB 余量。请先清理磁盘或迁移数据目录。')
    error.status = 507
    error.code = 'ENOSPC_PREFLIGHT'
    throw error
  }
  return { need, free, ok: true }
}

export async function loadManifest({ store, transport, id, where }) {
  if (where === 'local') {
    const manifest = store.readManifest(id)
    if (!manifest) throw new Error('本地没有该快照：' + id)
    return manifest
  }
  await transport.connect()
  const text = await transport.readFile(transport.snapshotPath(id))
  if (!text) throw new Error('云端没有该快照：' + id)
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('云端清单损坏：' + id)
  }
}

let fetchSeq = 0

function stoppedError() {
  const error = new Error('任务已中止（看门狗判定无进展，或用户取消）')
  error.status = 499
  error.aborted = true
  return error
}

/** Fetch one blob's plaintext, verifying its content hash on every path. */
async function fetchBlob({ store, transport, keyRing, sha, tally }) {
  if (store.hasBlob(sha)) {
    const cached = store.readBlob(sha)
    if (sha256Buffer(cached) === sha) {
      // 读命中即视为"用过"：把 mtime 推到当前，TTL 从最后一次使用开始算。
      // 节流到 60 秒，避免一次性校验上万文件时写两万次 mtime。
      try {
        if (Date.now() - statSync(store.blobPath(sha)).mtimeMs > 60000) store.touchBlob(sha)
      } catch {}
      return cached
    }
    rmSync(store.blobPath(sha), { force: true })
  }
  if (!transport || !transport.configured) throw new Error('缺少 blob 且未配置远端：' + sha)
  await transport.connect()
  mkdirSync(store.root, { recursive: true })
  // 每个下载用独立临时文件：任务被判超时后循环可能仍在跑，而新任务会同时下载
  // 同一批 blob——共用文件名时，一方的 finally 会删掉对方正在写的 .part。
  const temp = join(store.root, '.download-' + sha + '-' + process.pid + '-' + (fetchSeq += 1) + '.part')
  try {
    await transport.download(transport.blobPath(sha), temp)
    let plain
    if (keyRing) {
      const opened = keyRing.open(readFileSync(temp))
      if (opened.salt !== keyRing.primarySalt && tally) tally.legacyBlobs += 1
      plain = opened.plain
    } else {
      plain = readFileSync(temp)
    }
    if (sha256Buffer(plain) !== sha) throw new Error('blob 校验失败：' + sha)
    const target = store.blobPath(sha)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, plain)
    return plain
  } finally {
    rmSync(temp, { force: true })
  }
}

/**
 * @param {{mode:'dry-run'|'apply', verify?:boolean}} options
 */
export async function restoreSnapshot({
  paths, config, store, transport, id, where, mode, passphrase, verify = true,
  acknowledgeActiveSessions = false, activeWindowMinutes = 10, liveSessionsAtApply = null,
  extraSalts = [], isAborted = () => false, onProgress, log = () => {},
}) {
  const progress = makeProgress(onProgress)
  progress('download', 2, '读取清单')
  const manifest = await loadManifest({ store, transport, id, where })
  const passSecret = passphrase || config.encryption?.passphrase || ''
  const candidateSalts = [...extraSalts, config.encryption?.kdfSalt].filter(Boolean)
  const keyRing = makeKeyRing(manifest, passSecret, candidateSalts)
  const tally = { legacyBlobs: 0 }
  if (keyRing && keyRing.saltCount > 1) log('解密将按 ' + keyRing.saltCount + ' 个已知 salt 依次尝试（历史 salt 混用兼容）')
  const entries = manifest.files ?? []
  const unique = [...new Set(entries.map((entry) => entry.h))]

  if (mode === 'dry-run') {
    const missing = []

    if (!verify) {
      // Presence-only check: one readdir per 2-hex bucket beats one stat per blob,
      // which is what makes this the seconds-level check the sidebar offers.
      progress('verify', 10, '核对 blob 是否齐全')
      const remote = Boolean(transport?.configured)
      if (remote) await transport.connect()
      const needRemote = unique.filter((sha) => !store.hasBlob(sha))
      const present = new Map()
      if (remote) {
        const prefixes = [...new Set(needRemote.map((sha) => sha.slice(0, 2)))]
        for (const prefix of prefixes) {
          present.set(prefix, await transport.bucketIndex(prefix))
        }
      }
      for (const sha of needRemote) {
        if (!remote || !present.get(sha.slice(0, 2))?.has(sha)) missing.push(sha)
      }
      progress('done', 100, '快检完成')
      return {
        mode,
        quick: true,
        snapshot: manifest.id,
        files: entries.length,
        blobs: unique.length,
        verified: unique.length - missing.length,
        missing,
        bytes: entries.reduce((sum, entry) => sum + (entry.s ?? 0), 0),
        stats: manifest.stats ?? {},
      }
    }

    let verified = 0
    let processed = 0
    for (const sha of unique) {
      if (isAborted()) throw stoppedError()
      processed += 1
      try {
        await fetchBlob({ store, transport, keyRing, sha, tally })
        verified += 1
      } catch (error) {
        missing.push(sha + ' (' + error.message + ')')
      }
      if (processed % 5 === 0 || processed === unique.length) {
        progress('verify', 5 + (processed / unique.length) * 90, '校验 ' + processed + '/' + unique.length)
      }
    }
    progress('done', 100, '校验完成')
    return {
      mode,
      snapshot: manifest.id,
      files: entries.length,
      blobs: unique.length,
      verified,
      missing,
      bytes: entries.reduce((sum, entry) => sum + (entry.s ?? 0), 0),
      legacyBlobs: tally.legacyBlobs,
      stats: manifest.stats ?? {},
    }
  }

  // 写盘之前的两道闸门：会话还在被写？磁盘够不够？
  const liveSessions = liveSessionsAtApply ?? countActiveSessions(paths, activeWindowMinutes * 60 * 1000).active
  if (liveSessions > 0) {
    // 不拦截，只提醒：恢复完成后必须重启 DSH，否则这些会话会从旧偏移继续追加。
    log('提示：检测到 ' + liveSessions + ' 个会话在最近 ' + activeWindowMinutes +
      ' 分钟内仍有写入；恢复完成后请立即重启 DSH，否则这些会话文件可能被追加写坏。')
  }
  const space = ensureDownloadSpace({ store, manifest, dataDir: paths.dataDir })
  if (space.need.bytes > 0) {
    log('预下载 ' + (space.need.bytes / 1048576).toFixed(1) + ' MB（' + space.need.blobs + ' 个 blob），磁盘可用 ' +
      (space.free === null ? '未知' : (space.free / 1048576).toFixed(1) + ' MB'))
  }

  // 阶段 A：把所有 blob 取到本地并逐个校验——这一步**不碰 ~/.dsh**。
  // 网络在这里断掉只会白下一点，不会留下半个恢复好的 DSH。
  progress('download', 3, '预下载全部 blob 到本地缓存（不写 ~/.dsh）')
  const prefetchFailed = []
  let prefetched = 0
  for (const sha of unique) {
    if (isAborted()) throw stoppedError()
    prefetched += 1
    try {
      await fetchBlob({ store, transport, keyRing, sha, tally })
    } catch (error) {
      prefetchFailed.push(sha + ': ' + error.message)
    }
    if (prefetched % 5 === 0 || prefetched === unique.length) {
      progress('download', 3 + (prefetched / unique.length) * 42, '下载 ' + prefetched + '/' + unique.length)
    }
  }
  if (prefetchFailed.length > 0) {
    progress('done', 100, '下载阶段失败，~/.dsh 未被改动')
    const error = new Error('下载/校验阶段失败，**未改动 ~/.dsh**（' + prefetchFailed.length + '/' + unique.length +
      ' 个 blob 有问题）：' + prefetchFailed.slice(0, 3).join('；'))
    error.status = 502
    throw error
  }

  // 阶段 B：此刻才写盘，先落安全快照
  // 安全快照可选：全量扫描 + 落盘要几十秒，还可能在 localRetention 边界触发本地清理
  let safety = null
  if (config.preRestoreSnapshot !== false) {
    progress('safety', 47, '先做一份 pre-restore 快照')
    safety = await createSnapshot({
    paths, config, store, transport: null, kind: 'pre-restore', upload: false,
      // 绝不能在这里 gc：阶段 A 预下载的 blob 此刻没有任何本地清单引用，
      // 一次 prune 就会把它们全删掉，阶段 C 随即 ENOENT。
      prune: false,
      keepExtra: unique,
      onProgress: (info) => progress('safety', 47 + info.percent * 0.08, '安全快照：' + info.message),
      log,
    })
  } else {
    progress('safety', 47, '已关闭安全快照')
    log('已跳过 pre-restore 快照（配置 preRestoreSnapshot=false）')
  }

  const written = []
  const failed = []
  let processed = 0
  for (const entry of entries) {
    if (isAborted()) throw stoppedError()
    processed += 1
    try {
      const target = safeJoin(paths.home, entry.p)
      // 阶段 C：只读本地已校验过的 blob，不再触碰网络
      const plain = store.readBlob(entry.h)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, plain)
      if (entry.m) utimesSync(target, new Date(), new Date(entry.m * 1000))
      written.push(entry.p)
    } catch (error) {
      failed.push(entry.p + ': ' + error.message)
    }
    if (processed % 20 === 0 || processed === entries.length) {
      progress('extract', 55 + (processed / entries.length) * 40, '回填 ' + processed + '/' + entries.length)
    }
  }
  // 恢复是"覆盖式"的：不清理的话，快照里没有的旧文件会留在原地，
  // 表现就是"工作区没了、会话还在、还被折叠成未分组"。移入回收目录而不是删掉。
  let extraneous = { moved: 0, trashDir: null }
  if (config.restorePruneExtraneous !== false) {
    progress('extract', 97, '移出快照中不存在的文件')
    extraneous = moveExtraneousToTrash({ paths, config, manifest, dataDir: paths.dataDir, log })
  }

  progress('done', 100, '回填完成')
  log('恢复 ' + manifest.id + '：写入 ' + written.length + ' 个文件，失败 ' + failed.length +
    (tally.legacyBlobs > 0 ? '，其中 ' + tally.legacyBlobs + ' 个 blob 用了历史 salt 解密' : ''))
  // 光有计数没法排查：把前若干条失败原因写进日志（旧的 9367 个失败就是这样被藏掉的）
  for (const line of failed.slice(0, 20)) log('  失败：' + line)
  if (failed.length > 20) log('  …另有 ' + (failed.length - 20) + ' 个失败未逐条列出')
  return {
    mode,
    snapshot: manifest.id,
    restored: written.length,
    failed: failed.slice(0, 50),
    failedCount: failed.length,
    preRestoreSnapshot: safety?.manifest?.id ?? null,
    extraneousMoved: extraneous.moved,
    extraneousTrash: extraneous.trashDir,
    restartRequired: true,
    liveSessions,
    legacyBlobs: tally.legacyBlobs,
    stats: manifest.stats ?? {},
  }
}

/**
 * Move files that exist on disk but are absent from the snapshot into a trash
 * directory, so a restore really lands on "the state the snapshot describes".
 *
 * Uses the same scope enumeration as snapshotting, so anything outside the
 * configured content set (node_modules, attachments, runtimes…) is never touched.
 * Files are moved, not deleted — the trash path is returned and logged.
 */
export function moveExtraneousToTrash({ paths, config, manifest, dataDir, log = () => {} }) {
  const desired = new Set((manifest.files ?? []).map((entry) => String(entry.p).split('\\').join('/')))
  // 清单为空时绝不动手：那说明清单本身有问题，清空会毁掉用户数据
  if (desired.size === 0) return { moved: 0, trashDir: null }
  const current = collectFiles(paths, config)
  const trashDir = join(dataDir, 'restore-trash', manifest.id)
  let moved = 0
  for (const file of current) {
    if (desired.has(file.rel)) continue
    const target = join(trashDir, ...String(file.rel).split('/'))
    try {
      mkdirSync(dirname(target), { recursive: true })
      renameSync(file.abs, target)
      moved += 1
    } catch {
      try {
        copyFileSync(file.abs, target)
        rmSync(file.abs, { force: true })
        moved += 1
      } catch {}
    }
  }
  if (moved > 0) log('已把 ' + moved + ' 个快照中不存在的文件移入回收目录：' + trashDir)
  return { moved, trashDir: moved > 0 ? trashDir : null }
}

/** Rebuild one snapshot into a plain tar.gz (hand-recoverable export). */
export async function materializeSnapshot({ dataDir, store, manifest, outPath }) {
  const exportDir = join(dataDir, 'exports')
  mkdirSync(exportDir, { recursive: true })
  const target = outPath || join(exportDir, manifest.id + '.tar.gz')
  const entries = (manifest.files ?? []).map((entry) => {
    const path = store.blobPath(entry.h)
    if (!existsSync(path)) throw new Error('缺少 blob，无法导出：' + entry.p)
    return { name: entry.p, size: statSync(path).size, mtime: entry.m, path }
  })
  await writeTarGz(entries, target)
  return { path: target, bytes: statSync(target).size, files: entries.length }
}
