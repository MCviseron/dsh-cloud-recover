/**
 * 修复"陈旧的、用已经失传的 salt 封的"云端 blob。
 *
 * 场景：0.1.7 及之前每份快照各用自己的 salt，而 blob 按内容共享；某些更早期快照的
 * 清单被保留策略清掉之后，它上传的那些 blob 就再也找不到能解开的 salt 了。
 *
 * 办法：这些 blob 的内容在本机仍然存在（快照清单里记着路径）。只要本机文件的内容哈希
 * 仍然等于该 blob 的哈希，就能用**当前的**密钥重新封一份覆盖上去；覆盖之后，
 * 新老清单都能通过"多 salt 回退"读到它（新 salt 在 knownSalts 里）。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deriveKey, openBuffer, sealBuffer, sha256Buffer } from './crypto.js'
import { loadManifest } from './restore.js'

function keyFor(config, manifest, passphrase, extraSalts) {
  const secret = String(passphrase || config.encryption?.passphrase || '')
  if (!secret) throw new Error('该快照在云端加密，需要口令')
  const salts = []
  const own = manifest.encryption?.salt
  if (own) salts.push(own)
  for (const salt of [config.encryption?.kdfSalt, ...(config.encryption?.knownSalts ?? []), ...extraSalts]) {
    if (salt && !salts.includes(salt)) salts.push(salt)
  }
  const params = { N: manifest.encryption?.N, r: manifest.encryption?.r, p: manifest.encryption?.p }
  return salts.map((salt) => ({ salt, key: deriveKey(secret, salt, params) }))
}

function tryOpenAny(ring, sealed) {
  for (const entry of ring) {
    try {
      return { plain: openBuffer(entry.key, sealed), salt: entry.salt }
    } catch {}
  }
  return null
}

/**
 * @returns {{ checked:number, broken:string[], repaired:string[], unrepairable:string[] }}
 */
export async function repairCloudBlobs({
  paths, config, store, transport, id, where = 'cloud', mode = 'dry-run',
  passphrase = '', extraSalts = [], olderThanMs = 0, onProgress = () => {}, log = () => {},
}) {
  const manifest = await loadManifest({ store, transport, id, where })
  const ring = keyFor(config, manifest, passphrase, extraSalts)
  if (ring.length === 0) throw new Error('该快照未加密，无需修复')

  // 同一份内容只修一次
  const bySha = new Map()
  for (const entry of manifest.files ?? []) {
    if (!bySha.has(entry.h)) bySha.set(entry.h, entry.p)
  }
  // 一次 readdir 拿到所有 blob 的 mtime，避免逐个 stat（8000 次 stat 要几分钟）
  const listing = new Map()
  const listingBySha = new Map()
  if (olderThanMs) {
    for (const sha of bySha.keys()) {
      const prefix = sha.slice(0, 2)
      if (listing.has(prefix)) {
        for (const [key, value] of listing.get(prefix)) if (!listingBySha.has(key)) listingBySha.set(key, value)
        continue
      }
      const bucket = await transport.bucketListing(prefix)
      listing.set(prefix, bucket)
      for (const [key, value] of bucket) if (!listingBySha.has(key)) listingBySha.set(key, value)
    }
  }
  const shas = olderThanMs
    ? [...bySha.keys()].filter((sha) => {
        const info = listingBySha.get(sha)
        return !info || info.mtimeSec * 1000 < olderThanMs
      })
    : [...bySha.keys()]
  log('待检查 ' + shas.length + ' / ' + bySha.size + ' 个 blob（按上传时间筛选）')
  const broken = []
  const repaired = []
  const unrepairable = []
  let checked = 0
  const scratch = mkdtempSync(join(tmpdir(), 'dcr-repair-'))

  try {
    for (const sha of shas) {
      checked += 1
      if (checked % 50 === 0) onProgress({ phase: 'scan', percent: (checked / shas.length) * 40, message: '检查 ' + checked + '/' + shas.length })
      const local = join(scratch, 'blob')
      try {
        await transport.download(transport.blobPath(sha), local)
      } catch (error) {
        unrepairable.push(sha + ': 下载失败 ' + error.message)
        continue
      }
      if (tryOpenAny(ring, readFileSync(local))) continue
      broken.push(sha)
      if (mode !== 'apply') continue

      // 本机还有这份内容吗？
      const source = join(paths.home, bySha.get(sha))
      if (!existsSync(source) || sha256Buffer(readFileSync(source)) !== sha) {
        unrepairable.push(sha + ': 本机文件内容已变或不在了（' + bySha.get(sha) + '）')
        continue
      }
      writeFileSync(local, sealBuffer(ring[0].key, readFileSync(source)))
      // 覆盖前先删旧 blob：SFTP v3 的 rename 不能覆盖已存在文件
      await transport.unlink(transport.blobPath(sha))
      await transport.upload(local, transport.blobPath(sha))
      repaired.push(sha)
      log('已重新加密并覆盖：' + sha.slice(0, 12) + '（' + bySha.get(sha) + '）')
      onProgress({ phase: 'repair', percent: 40 + (repaired.length / Math.max(broken.length, 1)) * 55, message: '已修复 ' + repaired.length + ' 个' })
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }

  return { checked, broken, repaired, unrepairable }
}
