/**
 * Local snapshot repository: content-addressed plaintext blobs plus one manifest
 * per snapshot. Local blobs stay unencrypted on purpose so a human can still
 * rebuild a snapshot by hand when the plugin itself is broken.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export class LocalStore {
  constructor(dataDir) {
    this.dataDir = dataDir
    this.root = join(dataDir, 'local')
    this.storeDir = join(this.root, 'store')
    this.snapDir = join(this.root, 'snapshots')
  }

  ensure() {
    mkdirSync(this.storeDir, { recursive: true })
    mkdirSync(this.snapDir, { recursive: true })
    return this
  }

  blobPath(sha) {
    return join(this.storeDir, sha.slice(0, 2), sha)
  }

  hasBlob(sha) {
    return existsSync(this.blobPath(sha))
  }

  /** Copy one source file in; no-op when the blob is already present. */
  putBlob(sha, absPath) {
    if (this.hasBlob(sha)) return false
    const target = this.blobPath(sha)
    mkdirSync(dirname(target), { recursive: true })
    const temp = target + '.part'
    copyFileSync(absPath, temp)
    renameSync(temp, target)
    return true
  }

  /** Store exactly the bytes that were hashed (no second read of a live file). */
  writeBlobBuffer(sha, buffer) {
    if (this.hasBlob(sha)) return false
    const target = this.blobPath(sha)
    mkdirSync(dirname(target), { recursive: true })
    const temp = target + '.part'
    writeFileSync(temp, buffer)
    renameSync(temp, target)
    return true
  }

  /**
   * Mark a blob as "used now". mtime doubles as the idle clock, so a blob you just
   * restored from gets a fresh TTL instead of being swept an hour after download.
   */
  touchBlob(sha, now = Date.now()) {
    try {
      const stamp = new Date(now)
      utimesSync(this.blobPath(sha), stamp, stamp)
      return true
    } catch {
      return false
    }
  }

  /** True while something is being downloaded into the store ('.download-*.part'). */
  hasInFlightDownload() {
    if (!existsSync(this.storeDir)) return false
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const abs = join(dir, entry.name)
        if (entry.isDirectory()) {
          if (walk(abs)) return true
        } else if (entry.name.startsWith('.download-') && entry.name.endsWith('.part')) {
          return true
        }
      }
      return false
    }
    return walk(this.storeDir) || (existsSync(this.root) && readdirSync(this.root).some((name) => name.startsWith('.download-')))
  }

  readBlob(sha) {
    return readFileSync(this.blobPath(sha))
  }

  snapshotPath(id) {
    return join(this.snapDir, id + '.json')
  }

  writeManifest(manifest) {
    mkdirSync(this.snapDir, { recursive: true })
    writeFileSync(this.snapshotPath(manifest.id), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  }

  readManifest(id) {
    const file = this.snapshotPath(id)
    if (!existsSync(file)) return null
    try {
      return JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      return null
    }
  }

  /** Newest first. */
  listManifests() {
    if (!existsSync(this.snapDir)) return []
    const out = []
    for (const name of readdirSync(this.snapDir)) {
      if (!name.endsWith('.json')) continue
      const manifest = this.readManifest(name.slice(0, -5))
      if (manifest) out.push(manifest)
    }
    return out.sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0))
  }

  deleteSnapshot(id) {
    rmSync(this.snapshotPath(id), { force: true })
    return this.gc()
  }

  blobShas() {
    const out = []
    if (!existsSync(this.storeDir)) return out
    for (const bucket of readdirSync(this.storeDir, { withFileTypes: true })) {
      if (!bucket.isDirectory()) continue
      for (const file of readdirSync(join(this.storeDir, bucket.name))) {
        if (file.endsWith('.part')) continue
        out.push(file)
      }
    }
    return out
  }

  /** Every content hash referenced by the snapshots we still hold locally. */
  keepShas() {
    const keep = new Set()
    for (const manifest of this.listManifests()) {
      for (const entry of manifest.files ?? []) keep.add(entry.h)
    }
    return keep
  }

  /**
   * Blobs that exist only because something downloaded them for verification or a
   * restore — no local snapshot references them. `mtime` doubles as "downloaded at".
   */
  temporaryBlobs(keep = this.keepShas()) {
    const out = []
    for (const sha of this.blobShas()) {
      if (keep.has(sha)) continue
      try {
        const info = statSync(this.blobPath(sha))
        out.push({ sha, size: info.size, mtimeMs: info.mtimeMs })
      } catch {}
    }
    return out
  }

  /** Delete temporary blobs older than `olderThanMs`. Never touches manifests or the cloud. */
  sweepTemporary({ keep = this.keepShas(), olderThanMs, now = Date.now() } = {}) {
    let deleted = 0
    let freedBytes = 0
    for (const blob of this.temporaryBlobs(keep)) {
      if (now - blob.mtimeMs < olderThanMs) continue
      try {
        rmSync(this.blobPath(blob.sha), { force: true })
        deleted += 1
        freedBytes += blob.size
      } catch {}
    }
    return { deleted, freedBytes }
  }

  /**
   * Drop blobs no surviving manifest references.
   *
   * `keepExtra` exists because "referenced by a local manifest" is NOT the same as
   * "needed right now": a restore prefetches cloud blobs into the store before writing
   * them, and those blobs have no local manifest pointing at them yet. A prune that
   * runs in between (e.g. the safety snapshot) would delete exactly the data being
   * restored.
   */
  gc(keepExtra = null) {
    const keep = this.keepShas()
    if (keepExtra) for (const sha of keepExtra) keep.add(sha)
    let freed = 0
    let deleted = 0
    for (const sha of this.blobShas()) {
      if (keep.has(sha)) continue
      try {
        freed += statSync(this.blobPath(sha)).size
        rmSync(this.blobPath(sha), { force: true })
        deleted += 1
      } catch {}
    }
    return { deleted, freedBytes: freed }
  }

  /** Keep the newest `retain` snapshots, delete the rest, then GC blobs. */
  prune(retain, keepExtra = null) {
    const manifests = this.listManifests()
    const dropped = manifests.slice(Math.max(1, retain))
    for (const manifest of dropped) rmSync(this.snapshotPath(manifest.id), { force: true })
    const gc = this.gc(keepExtra)
    return { deleted: dropped.map((m) => m.id), freedBytes: gc.freedBytes }
  }

  bytesOnDisk() {
    let bytes = 0
    const walk = (dir) => {
      if (!existsSync(dir)) return
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const abs = join(dir, entry.name)
        if (entry.isDirectory()) walk(abs)
        else {
          try {
            bytes += statSync(abs).size
          } catch {}
        }
      }
    }
    walk(this.root)
    return bytes
  }
}
