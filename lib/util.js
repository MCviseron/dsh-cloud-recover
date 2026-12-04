/** Small shared helpers: local-time ids, byte formatting, path guards. */
import { posix } from 'node:path'

export function pad(value) {
  return String(value).padStart(2, '0')
}

/** 'snap-YYYYMMDD-HHMMSS' in local time. */
export function snapshotId(date = new Date()) {
  return 'snap-' + date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate()) +
    '-' + pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds())
}

/** ISO-8601 with the machine's UTC offset, e.g. 2026-12-03T22:00:03.120+08:00. */
export function isoLocal(date = new Date()) {
  const offset = -date.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const abs = Math.abs(offset)
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
    'T' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds()) +
    '.' + String(date.getMilliseconds()).padStart(3, '0') + sign + pad(Math.floor(abs / 60)) + ':' + pad(abs % 60)
}

export function formatBytes(bytes) {
  const value = Number(bytes) || 0
  if (value < 1024) return value + ' B'
  const units = ['KB', 'MB', 'GB', 'TB']
  let size = value / 1024
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit += 1
  }
  return size.toFixed(size >= 10 ? 0 : 1) + ' ' + units[unit]
}

/**
 * Resolve a manifest path inside the DSH home. Throws when the entry would
 * escape it — a manifest is untrusted input once it comes back from a server.
 */
export function safeJoin(home, relPath) {
  const normal = posix.normalize(String(relPath).replace(/\\/g, '/'))
  if (normal.startsWith('/') || normal === '..' || normal.startsWith('../')) {
    throw new Error('清单包含越界路径：' + relPath)
  }
  return posix.join(home.replace(/\\/g, '/'), normal)
}

/** Stable, human-sized progress helper for the sidebar. */
export function makeProgress(onProgress) {
  return (phase, percent, message) => {
    try {
      onProgress?.({ phase, percent: Math.max(0, Math.min(100, Math.round(percent))), message })
    } catch {}
  }
}
