/**
 * Snapshot build + cloud upload.
 *
 * Local: every file becomes a content-addressed plaintext blob (deduplicated
 * across snapshots) and one manifest records the mapping.
 * Cloud: only blobs the server does not already hold are sealed and uploaded.
 */
import { readFileSync, rmSync, statSync } from 'node:fs'
import { join, posix } from 'node:path'
import { KDF_DEFAULTS, deriveKey, newSalt, sealFile, sha256Buffer } from './crypto.js'
import { effectivePassphrase } from './config.js'
import { GRACE_MINUTES_DEFAULT } from './policy.js'
import { LocalStore } from './store.js'
import { activeScopes, collectFiles, inspectDsh } from './stats.js'
import { isoLocal, makeProgress, snapshotId } from './util.js'
import { hostname } from 'node:os'

/** Manifest metadata shared by local and cloud copies. */
function manifestHeader({ id, kind, paths, files, stats, scopes, encryption }) {
  const now = new Date()
  const bytes = files.reduce((sum, file) => sum + file.size, 0)
  return {
    version: 1,
    id,
    kind,
    createdAt: isoLocal(now),
    createdAtMs: now.getTime(),
    host: hostname(),
    dshHome: paths.home,
    profile: paths.profile,
    scopes,
    stats: { files: files.length, bytes, ...stats },
    encryption,
    files: [],
    totals: { newBlobs: 0, reusedBlobs: 0, uploadedBytes: 0 },
  }
}

/**
 * Build one snapshot.
 * @returns {Promise<{manifest:object, upload:object|null}>}
 */
export async function createSnapshot({
  paths, config, store, transport, kind = 'manual', upload = false,
  prune = true, keepExtra = null, cloudPruneOptions = null,
  isAborted = () => false, onProgress, log = () => {},
}) {
  const progress = makeProgress(onProgress)
  store.ensure()

  progress('scan', 2, '扫描内容集')
  const files = collectFiles(paths, config, log)
  if (files.length === 0) throw new Error('内容集为空：请检查 scopes 配置或 DSH_HOME')

  let id = snapshotId()
  for (let attempt = 2; store.readManifest(id); attempt += 1) {
    id = snapshotId() + '-' + attempt
  }

  let encryption = { enabled: false }
  if (upload && config.encryption.enabled) {
    const passphrase = String(config.encryption.passphrase ?? '')
    if (!passphrase) {
      // A missing passphrase must not cost tonight's local snapshot: keep it local
      // and say so, instead of throwing the whole backup away.
      log('已开启云端加密但未设置恢复口令：本次只生成本地快照，不上传')
      upload = false
    } else {
      // salt 必须跨快照稳定：blob 按内容哈希共享，换 salt 等于换密钥，
      // 已存在的 blob 会在新清单下解不开。
      encryption = { enabled: true, ...KDF_DEFAULTS, salt: ensureKdfSalt(config) }
    }
  }

  progress('hash', 5, '读取并哈希文件')
  const entries = []
  const skipped = []
  let reused = 0
  let added = 0
  let processed = 0
  let volatile = 0
  for (const file of files) {
    if (isAborted()) {
      const error = new Error('任务已中止（看门狗判定无进展，或用户取消）')
      error.status = 499
      error.aborted = true
      throw error
    }
    let buffer
    let mtimeMs = file.mtimeMs
    try {
      // One read decides both hash and stored bytes. Hashing the path and then
      // copying it would race with a live session that appends between the two.
      buffer = readFileSync(file.abs)
      const after = statSync(file.abs)
      if (after.size !== buffer.length) {
        // The file grew while we were reading it: take it once more so the copy is
        // a consistent point-in-time view instead of a torn prefix.
        buffer = readFileSync(file.abs)
        volatile += 1
      }
      mtimeMs = after.mtimeMs || mtimeMs
    } catch (error) {
      // A file locked or removed by a running session must not cost the snapshot.
      skipped.push({ p: file.rel, error: error.message })
      continue
    }
    const sha = sha256Buffer(buffer)
    const existed = store.hasBlob(sha)
    if (!existed) store.writeBlobBuffer(sha, buffer)
    if (existed) reused += 1
    else added += 1
    entries.push({ p: file.rel, h: sha, s: buffer.length, m: Math.floor(mtimeMs / 1000) })
    processed += 1
    if (processed % 25 === 0 || processed === files.length) {
      progress('hash', 5 + (processed / files.length) * 45, '哈希 ' + processed + '/' + files.length)
    }
  }

  const stats = inspectDsh(paths)
  const manifest = manifestHeader({ id, kind, paths, files, stats, scopes: activeScopes(files), encryption })
  manifest.files = entries
  manifest.totals.newBlobs = added
  manifest.totals.reusedBlobs = reused
  manifest.totals.volatile = volatile
  if (skipped.length > 0) manifest.skipped = skipped.slice(0, 200)
  store.writeManifest(manifest)
  log('快照 ' + id + ' 已落本地：' + entries.length + ' 个文件，新增 blob ' + added +
    '，复用 ' + reused + (volatile > 0 ? '，读时变化 ' + volatile : '') +
    (skipped.length > 0 ? '，跳过 ' + skipped.length + ' 个不可读文件' : ''))

  let uploadResult = null
  if (upload) {
    uploadResult = await uploadSnapshotWithRetry({ config, store, transport, manifest, onProgress, cloudPruneOptions, log })
    manifest.totals.uploadedBytes = uploadResult.uploadedBytes
    store.writeManifest(manifest)
  }

  progress('manifest', 96, '清理超期快照')
  // 恢复流程里的安全快照必须传 prune:false：此刻本地 store 里刚下好的云端 blob
  // 还没有任何本地清单引用，gc 会把它们当垃圾删掉（历史上正是这条把恢复变成 17% 成功率）。
  const localPrune = prune ? store.prune(config.localRetention, keepExtra) : { deleted: [], freedBytes: 0 }
  if (localPrune.deleted.length > 0) log('本地清理：' + localPrune.deleted.join(', '))
  progress('done', 100, '完成')
  return { manifest, upload: uploadResult, prune: { local: localPrune } }
}

/**
 * The one KDF salt every encrypted snapshot shares. Generated on first use and
 * persisted so dedupe and decryption stay consistent.
 */
export function ensureKdfSalt(config) {
  const existing = String(config?.encryption?.kdfSalt ?? '')
  if (existing) return existing
  const salt = newSalt()
  if (config?.encryption) {
    config.encryption.kdfSalt = salt
    if (!Array.isArray(config.encryption.knownSalts)) config.encryption.knownSalts = []
    if (!config.encryption.knownSalts.includes(salt)) config.encryption.knownSalts.push(salt)
  }
  return salt
}

/** Everything a list row needs, without the per-file table. */
export function metaOf(manifest) {
  const { files, ...rest } = manifest
  return rest
}

/** 瞬时网络错误才重试；认证/配置/口令错重试无意义，直接抛。 */
const RETRYABLE_UPLOAD = /ENETUNREACH|EHOSTUNREACH|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETDOWN|EPIPE|EAI_AGAIN|socket hang up|SFTP session termination|Timed out|超时|connect ECONN/i
export function isRetryableUploadError(error) {
  const text = String(error?.code ?? '') + ' ' + String(error?.message ?? error ?? '')
  return RETRYABLE_UPLOAD.test(text)
}

/**
 * 带指数退避的上传重试。内容寻址 + 原子写使重试天然幂等：
 * 已传上的 blob 会被 bucketIndex 跳过，清单是 .part+rename 不会留半成品。
 */
export async function uploadSnapshotWithRetry({
  config, store, transport, manifest, onProgress, cloudPruneOptions = null, log = () => {},
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const retries = Math.max(0, Number(config.uploadRetries ?? 3))
  const baseDelay = Math.max(1000, Number(config.uploadRetryDelayMs ?? 5000))
  let attempt = 0
  for (;;) {
    try {
      return await uploadSnapshot({ config, store, transport, manifest, onProgress, cloudPruneOptions, log })
    } catch (error) {
      if (attempt >= retries || !isRetryableUploadError(error)) throw error
      attempt += 1
      const delay = baseDelay * Math.pow(2, attempt - 1)
      log('上传失败（' + (error.message || error) + '），' + Math.round(delay / 1000) + ' 秒后第 ' + attempt + '/' + retries + ' 次重试…')
      try { transport.close() } catch {}
      await sleep(delay)
    }
  }
}

/** Seal + upload the blobs this snapshot needs that the server is missing. */
export async function uploadSnapshot({ config, store, transport, manifest, onProgress, cloudPruneOptions = null, log = () => {} }) {
  const progress = makeProgress(onProgress)
  if (!transport.configured) throw new Error('未配置远端主机，无法上传')
  progress('upload', 52, '连接远端')
  await transport.connect()
  await transport.ensureDir(transport.base)

  const unique = [...new Set(manifest.files.map((entry) => entry.h))]
  const key = manifest.encryption.enabled ? deriveKey(effectivePassphrase(config), manifest.encryption.salt, manifest.encryption) : null

  // One readdir per bucket beats one stat per blob when a snapshot holds hundreds of
  // small files.
  const prefixes = [...new Set(unique.map((sha) => sha.slice(0, 2)))]
  const present = new Map()
  for (const prefix of prefixes) {
    await transport.ensureDirCached(posix.join(transport.base, 'store', prefix))
    present.set(prefix, await transport.bucketIndex(prefix))
  }
  const missing = unique.filter((sha) => !present.get(sha.slice(0, 2))?.has(sha))

  let uploaded = 0
  let uploadedBytes = 0
  const skipped = unique.length - missing.length
  let cursor = 0
  const total = unique.length

  const uploadOne = async (sha) => {
    const localBlob = store.blobPath(sha)
    let source = localBlob
    let temp = ''
    if (key) {
      temp = join(store.root, '.seal-' + sha)
      sealFile(key, localBlob, temp)
      source = temp
    }
    try {
      await transport.upload(source, transport.blobPath(sha))
      uploaded += 1
      uploadedBytes += statSync(source).size
    } finally {
      if (temp) rmSync(temp, { force: true })
    }
  }

  const worker = async () => {
    while (cursor < missing.length) {
      const sha = missing[cursor]
      cursor += 1
      await uploadOne(sha)
      const done = uploaded + skipped
      if (done % 5 === 0 || done === total) {
        progress('upload', 52 + (done / total) * 40, '上传 ' + done + '/' + total)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, missing.length) }, worker))

  progress('manifest', 94, '写入云端清单')
  manifest.uploaded = { at: isoLocal(), bytes: uploadedBytes }
  await transport.writeFile(transport.snapshotPath(manifest.id), JSON.stringify(manifest, null, 2))
  // 侧栏列表只读这个小的旁路文件，避免每次都把 1.5 MB 的文件表拉下来
  await transport.writeFile(transport.metaPath(manifest.id), JSON.stringify(metaOf(manifest), null, 2))
  const cloudPrune = cloudPruneOptions
    ? await pruneCloud({ transport, config, log, ...cloudPruneOptions })
    : (log('云端清理已跳过：读不到云端保留策略'), { deleted: [], deletedBlobs: 0, skipped: true })
  log('云端上传完成：新传 ' + uploaded + ' 个 blob，跳过 ' + skipped + ' 个已存在')
  return { uploaded, skipped, uploadedBytes, prune: cloudPrune }
}

/** Keep the newest `cloudRetention` cloud snapshots and drop orphaned blobs. */
export async function pruneCloud({ transport, config, cloudRetention, graceMinutes, log = () => {} }) {
  const retention = Math.max(1, Number(cloudRetention ?? config.cloudRetention) || 1)
  // 宽限期：刚上传的快照绝不删除（防止 A 刚传、B 立刻按旧策略删掉它）
  const graceMs = Math.max(0, Number(graceMinutes ?? GRACE_MINUTES_DEFAULT)) * 60000
  const now = Date.now()
  const manifests = await transport.listFullManifests()
  // An empty listing must never be read as "delete everything": bail out and keep
  // the blobs unless we can see at least the snapshot we just wrote.
  if (manifests.length === 0) {
    log('云端清单为空，跳过清理以免误删')
    return { deleted: [], deletedBlobs: 0, skipped: true }
  }
  const protectedByGrace = new Set(
    graceMs > 0 ? manifests.filter((m) => Number(m.createdAtMs) > now - graceMs).map((m) => m.id) : [],
  )
  const eligible = manifests.filter((m) => !protectedByGrace.has(m.id))
  const dropped = eligible.slice(retention)
  const droppedIds = new Set(dropped.map((m) => m.id))
  for (const manifest of dropped) await transport.deleteSnapshot(manifest.id)
  const keep = new Set()
  for (const manifest of manifests) {
    if (droppedIds.has(manifest.id)) continue
    for (const entry of manifest.files ?? []) keep.add(entry.h)
  }
  let deletedBlobs = 0
  for (const sha of await transport.blobShas()) {
    if (keep.has(sha)) continue
    if (await transport.unlink(transport.blobPath(sha))) deletedBlobs += 1
  }
  if (dropped.length > 0 || deletedBlobs > 0) {
    log('云端清理：快照 ' + dropped.length + ' 份（保留 ' + retention + '，宽限 ' + Math.round(graceMs / 60000) + ' 分钟），孤立 blob ' + deletedBlobs + ' 个')
  }
  return { deleted: dropped.map((m) => m.id), deletedBlobs, retention, protectedByGrace: [...protectedByGrace] }
}
