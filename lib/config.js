/**
 * Configuration, path resolution and time math for dsh-cloud-recover.
 * Every field the sidebar edits lives here; DEFAULT_CONFIG is the single source
 * of truth for defaults (docs/CONTRACT.md §2 mirrors it).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export const DEFAULT_CONFIG = {
  version: 1,
  enabled: true,
  port: 39070,
  token: '',
  scheduleEnabled: true,
  backupTime: '22:00',
  catchUp: true,
  localRetention: 14,
  cloudRetention: 30,
  uploadEnabled: true,
  // 上传遇瞬时网络错误（断网/不可达/重置）时的重试次数与首次退避毫秒（指数退避）
  uploadRetries: 3,
  uploadRetryDelayMs: 5000,
  scopes: {
    sessions: true,
    storages: true,
    profilesConfig: true,
    rootFiles: true,
    credentials: true,
    pluginData: true,
    attachments: false,
    skins: false,
    nodeModules: false,
    runtimes: false,
  },
  remote: {
    host: '',
    port: 22,
    user: 'root',
    authMode: 'key',
    keyPath: '',
    password: '',
    root: 'dsh-backups',
  },
  encryption: {
    enabled: true,
    passphrase: '',
    passphraseEnv: '',
    // 固定 KDF salt：blob 按内容共享，salt 必须跨快照稳定，否则旧 blob 解不开。
    // 首次加密上传时生成并写回配置；每份清单也记录同一个值。
    kdfSalt: '',
    // 历史上用过的所有 salt（含老快照的）。blob 是内容共享的，清单被清理后
    // 这些 salt 仍然要留着，否则引用老 blob 的新快照会解不开。
    knownSalts: [],
  },
  // 恢复前是否先落一份 pre-restore 安全快照（全量扫描，代价是几十秒）
  preRestoreSnapshot: true,
  // 恢复后是否自动重启 DSH（不重启的话界面不会反映恢复结果）
  autoRestartAfterRestore: true,
  // 恢复后是否把"快照里没有、磁盘上还有"的文件移入回收目录（让恢复真正回到快照状态）
  restorePruneExtraneous: true,
  // 重启 DSH 时用的可执行文件路径（留空则自动推断；推断失败时 /status 会提示）
  restartExePath: '',
  // 异常守护：会话/插件数量骤降或 profile 清单消失时告警（只报告，不自动动你的数据）
  emergencyGuard: false,
  // apply 前的活跃会话检查窗口（分钟）：这段时间内被写过的会话视为"正在使用"
  restoreActiveWindowMinutes: 10,
  // 为校验/恢复临时下载、且没有任何本地快照引用的 blob，闲置多少小时后自动清理
  blobCacheTtlHours: 1,
  dshHome: '',
  dataDir: '',
  profile: '',
}

/** Keys that are never returned to the browser. */
const SECRET_PATHS = [['remote', 'password'], ['encryption', 'passphrase']]

/**
 * On-disk locations, resolved once per host process.
 *
 * `configDir` is the fixed bootstrap directory: config.json and its secrets always
 * live there, so the plugin can always find its own settings. `dataDir` holds the
 * bulk (blobs, keys, logs, scheduler state) and may be pointed at another disk.
 */
export function resolvePaths(raw = {}) {
  const home = process.env.DSH_HOME || raw.dshHome || join(homedir(), '.dsh')
  const configDir = resolve(raw.configDir || join(homedir(), 'dsh-cloud-recover'))
  const dataDir = resolve(raw.dataDir || configDir)
  return {
    home: resolve(home),
    configDir,
    dataDir,
    profile: raw.profile || process.env.DSH_PROFILE || 'desktop',
  }
}

export function configPath(dataDir) {
  return join(dataDir, 'config.json')
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Deep merge that keeps unknown keys of the stored config. */
function deepMerge(base, patch) {
  if (!isPlainObject(patch)) return patch
  const out = isPlainObject(base) ? { ...base } : {}
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    out[key] = isPlainObject(value) ? deepMerge(out[key], value) : value
  }
  return out
}

function normaliseTime(text) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(text ?? '').trim())
  if (!match) return DEFAULT_CONFIG.backupTime
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour > 23 || minute > 59) return DEFAULT_CONFIG.backupTime
  return String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0')
}

function clampInt(value, min, max, fallback) {
  const number = Math.round(Number(value))
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, number))
}

/** Apply bounds so a hand-edited config.json cannot wedge the scheduler. */
export function sanitise(config) {
  const next = deepMerge(DEFAULT_CONFIG, config)
  next.port = clampInt(next.port, 1024, 65535, DEFAULT_CONFIG.port)
  next.backupTime = normaliseTime(next.backupTime)
  next.localRetention = clampInt(next.localRetention, 1, 365, DEFAULT_CONFIG.localRetention)
  next.cloudRetention = clampInt(next.cloudRetention, 1, 365, DEFAULT_CONFIG.cloudRetention)
  next.remote.port = clampInt(next.remote.port, 1, 65535, 22)
  next.uploadRetries = clampInt(next.uploadRetries, 0, 10, DEFAULT_CONFIG.uploadRetries)
  next.uploadRetryDelayMs = clampInt(next.uploadRetryDelayMs, 1000, 120000, DEFAULT_CONFIG.uploadRetryDelayMs)
  next.restoreActiveWindowMinutes = clampInt(next.restoreActiveWindowMinutes, 1, 1440, DEFAULT_CONFIG.restoreActiveWindowMinutes)
  // 0.1.7 起单位从分钟改为小时；旧配置里的 blobCacheTtlMinutes 向上取整迁移过来
  const legacyMinutes = Number(config?.blobCacheTtlMinutes)
  if (!Number.isFinite(Number(config?.blobCacheTtlHours)) && Number.isFinite(legacyMinutes) && legacyMinutes > 0) {
    next.blobCacheTtlHours = Math.max(1, Math.ceil(legacyMinutes / 60))
  }
  delete next.blobCacheTtlMinutes
  next.blobCacheTtlHours = clampInt(next.blobCacheTtlHours, 1, 720, DEFAULT_CONFIG.blobCacheTtlHours)
  next.remote.authMode = next.remote.authMode === 'password' ? 'password' : 'key'
  next.remote.root = String(next.remote.root || DEFAULT_CONFIG.remote.root).replace(/^[\\/]+|[\\/]+$/g, '')
  next.scopes = deepMerge(DEFAULT_CONFIG.scopes, next.scopes ?? {})
  return next
}

export function loadConfig(dataDir) {
  const file = configPath(dataDir)
  if (!existsSync(file)) return sanitise({})
  try {
    return sanitise(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return sanitise({})
  }
}

export function saveConfig(dataDir, config) {
  mkdirSync(dataDir, { recursive: true })
  const file = configPath(dataDir)
  writeFileSync(file, JSON.stringify(sanitise(config), null, 2) + '\n', 'utf8')
  try {
    chmodSync(file, 0o600)
  } catch {}
  return file
}

/**
 * Merge a sidebar patch into the stored config. Secrets follow the contract:
 * '' keeps the stored value, null or '-' clears it.
 */
export function mergeConfig(current, patch) {
  if (!isPlainObject(patch)) return sanitise(current)
  const next = deepMerge(current, patch)
  for (const [group, key] of SECRET_PATHS) {
    next[group] = { ...(next[group] ?? {}) }
    if (patch[group]?.[key] === null || patch[group]?.[key] === '-') next[group][key] = ''
    else if (patch[group]?.[key] === '' || patch[group]?.[key] === undefined) {
      next[group][key] = current[group]?.[key] ?? ''
    }
  }
  return sanitise(next)
}

/** Config handed to the browser: secrets replaced by presence flags. */
export function redact(config) {
  const copy = JSON.parse(JSON.stringify(sanitise(config)))
  copy.remote.password = ''
  copy.remote.passwordSet = Boolean(config.remote?.password)
  copy.encryption.passphrase = ''
  copy.encryption.passphraseSet = Boolean(effectivePassphrase(config))
  return copy
}

/** Passphrase actually used for sealing: env var wins over the stored value. */
export function effectivePassphrase(config) {
  const envName = String(config.encryption?.passphraseEnv ?? '').trim()
  if (envName && process.env[envName]) return process.env[envName]
  return String(config.encryption?.passphrase ?? '')
}

/** '22:00' → 1320 minutes past midnight. */
export function parseClock(text) {
  const match = /^(\d{2}):(\d{2})$/.exec(normaliseTime(text))
  return Number(match[1]) * 60 + Number(match[2])
}

/** Next scheduled run (epoch ms) at or after `now`. */
export function nextRunAt(config, now = Date.now()) {
  const clock = parseClock(config.backupTime)
  const today = new Date(now)
  const candidate = new Date(today.getFullYear(), today.getMonth(), today.getDate(), Math.floor(clock / 60), clock % 60, 0, 0)
  return candidate.getTime() <= now ? candidate.getTime() + 86400000 : candidate.getTime()
}

/** True when today's slot has passed and it has not been served yet. */
export function slotDue(config, lastRunMs, now = Date.now()) {
  if (!config.scheduleEnabled) return false
  const clock = parseClock(config.backupTime)
  const at = new Date(now)
  const todaySlot = new Date(at.getFullYear(), at.getMonth(), at.getDate(), Math.floor(clock / 60), clock % 60, 0, 0).getTime()
  if (now < todaySlot) return false
  return !(typeof lastRunMs === 'number' && lastRunMs >= todaySlot)
}
