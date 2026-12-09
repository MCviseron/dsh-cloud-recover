/**
 * Engine: everything the sidebar and the CLI can do, independent of Cordis.
 * `apply()` in index.js wires it to the plugin context; scripts/dcr.mjs wires the
 * same object to a terminal when DSH cannot start.
 */
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve, sep } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createSnapshot, ensureKdfSalt, pruneCloud, uploadSnapshotWithRetry } from './archive.js'
import { countActiveSessions } from './stats.js'
import { resolveRestartTarget, scheduleRestart } from './system.js'
import { GRACE_MINUTES_DEFAULT, readPolicy, writePolicy } from './policy.js'
import { repairCloudBlobs } from './repair.js'
import { posix as require_posix } from 'node:path'
import { hostname as osHostname } from 'node:os'
import { DEFAULT_CONFIG, effectivePassphrase, redact, sanitise, saveConfig } from './config.js'
import { keyFingerprint } from './crypto.js'
import { loadManifest, materializeSnapshot, restoreSnapshot } from './restore.js'
import { inspectDsh } from './stats.js'
import { Scheduler } from './scheduler.js'
import { LocalStore } from './store.js'
import { RemoteTransport } from './transport.js'
import { isoLocal } from './util.js'

/** 版本号唯一来源：package.json。不要再在别处硬编码。 */
export const PLUGIN_VERSION = createRequire(import.meta.url)('../package.json').version

/** Recursive byte count for directory-size reporting. */
function measure(target) {
  let total = 0
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const abs = join(current, entry.name)
      if (entry.isDirectory()) walk(abs)
      else {
        try {
          total += statSync(abs).size
        } catch {}
      }
    }
  }
  try {
    if (statSync(target).isDirectory()) walk(target)
    else total = statSync(target).size
  } catch {}
  return total
}

function toMeta(manifest, source) {
  const stats = manifest.stats ?? {}
  return {
    id: manifest.id,
    kind: manifest.kind ?? 'manual',
    createdAt: manifest.createdAt ?? '',
    createdAtMs: manifest.createdAtMs ?? 0,
    files: stats.files ?? (manifest.files ?? []).length,
    bytes: stats.bytes ?? 0,
    sessions: stats.sessions ?? 0,
    workspaces: stats.workspaces ?? 0,
    plugins: stats.plugins ?? 0,
    bundles: stats.bundles ?? 0,
    tasks: stats.tasks ?? 0,
    scopes: manifest.scopes ?? [],
    encrypted: Boolean(manifest.encryption?.enabled),
    // Live sessions: files that changed while being read, or could not be read at all.
    volatile: manifest.totals?.volatile ?? 0,
    skipped: manifest.skipped?.length ?? 0,
    uploaded: source === 'cloud' || Boolean(manifest.uploaded),
    uploadedAt: manifest.uploaded?.at ?? null,
    source,
  }
}

export class Engine {
  constructor({ paths, config, log }) {
    this.paths = paths
    this.version = PLUGIN_VERSION
    this.config = sanitise(config)
    this.store = new LocalStore(paths.dataDir)
    this.store.ensure()
    this.logPath = join(paths.dataDir, 'logs', 'recover.log')
    mkdirSync(join(paths.dataDir, 'logs'), { recursive: true })
    this.externalLog = log ?? (() => {})
    this.job = null
    this.guardState = null
    this.guardTimer = null
    // 远端探测很贵（一次 SSH 握手 ~3s）：连接复用 + 状态缓存 30 秒
    this.remoteTransport = null
    this.remoteLastUsed = 0
    this.remoteCache = null
    // 临时 blob 清理：状态缓存 30 秒，心跳里每 5 分钟试一次
    this.cacheSnapshot = null
    this.lastSweepAttemptAt = 0
    // 侧栏首屏的两个贵读也各缓存 30 秒：列云端快照要一串 SFTP 往返，读策略要一次读文件
    this.cloudListCache = null
    this.policyCache = null
    this.scheduler = new Scheduler({
      dataDir: paths.dataDir,
      getConfig: () => this.config,
      onRun: () => this.runScheduledBackup(),
      log: (message) => this.log(message),
    })
  }

  log(message) {
    // 本机时间 + 显式时区偏移，日志与快照 id / 清单 createdAt 用同一口径。
    const line = isoLocal(new Date()) + ' ' + message
    this.externalLog(message)
    try {
      appendFileSync(this.logPath, line + '\n', 'utf8')
      if (existsSync(this.logPath) && readFileSync(this.logPath, 'utf8').length > 2_000_000) {
        const tail = readFileSync(this.logPath, 'utf8').split('\n').slice(-2000).join('\n')
        writeFileSync(this.logPath, tail, 'utf8')
      }
    } catch {}
  }

  // ---- config -------------------------------------------------------------

  getConfig() {
    return this.config
  }

  applyConfig(patch) {
    this.config = sanitise(patch)
    return this.config
  }

  redactedConfig() {
    return redact(this.config)
  }

  // ---- keys ---------------------------------------------------------------

  keyDir() {
    return join(this.paths.dataDir, 'keys')
  }

  keyPath() {
    const configured = String(this.config.remote.keyPath ?? '')
    return configured || join(this.keyDir(), 'id_ed25519')
  }

  keyInfo() {
    const pubPath = this.keyPath() + '.pub'
    if (!existsSync(pubPath)) return { exists: false, publicKey: '', fingerprint: '', path: this.keyPath() }
    const publicKey = readFileSync(pubPath, 'utf8').trim()
    return { exists: true, publicKey, fingerprint: keyFingerprint(publicKey), path: this.keyPath() }
  }

  /** Generate the ed25519 keypair once; ssh-keygen ships with Windows OpenSSH. */
  ensureKeypair(force = false) {
    const target = this.keyPath()
    if (!force && existsSync(target) && existsSync(target + '.pub')) return this.keyInfo()
    if (String(this.config.remote.keyPath ?? '')) throw new Error('已手动指定 keyPath，插件不会覆盖它')
    mkdirSync(this.keyDir(), { recursive: true })
    for (const file of [target, target + '.pub']) {
      if (existsSync(file)) writeFileSync(file, '')
    }
    const result = spawnSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-C', 'dsh-cloud-recover', '-f', target], { encoding: 'utf8' })
    if (result.error) throw new Error('未找到 ssh-keygen，请安装 OpenSSH 或手动指定 keyPath：' + result.error.message)
    if (result.status !== 0) throw new Error('ssh-keygen 失败：' + (result.stderr || result.stdout || '').trim())
    try {
      chmodSync(target, 0o600)
    } catch {}
    this.log('已生成新密钥对：' + keyFingerprint(readFileSync(target + '.pub', 'utf8')))
    return this.keyInfo()
  }

  // ---- transport ----------------------------------------------------------

  /**
   * Effective remote settings. An empty password/keyPath in a request means "keep
   * the stored value" (CONTRACT §2 merge semantics) — otherwise the sidebar's
   * secret field, which is always blank when it echoes back, would erase the
   * credential it is trying to test.
   */
  remoteSettings(remoteOverride) {
    const stored = this.config.remote
    const merged = { ...stored, ...(remoteOverride ?? {}) }
    if (!merged.password) merged.password = stored.password
    if (!merged.keyPath) merged.keyPath = stored.keyPath
    return merged
  }

  transport(remoteOverride) {
    const remote = this.remoteSettings(remoteOverride)
    return new RemoteTransport(remote, { keyPath: this.keyPath(), log: (message) => this.log(message) })
  }

  /** Reuse one SSH connection across sidebar calls instead of one handshake each. */
  sharedTransport() {
    if (!this.remoteTransport) this.remoteTransport = this.transport()
    this.remoteLastUsed = Date.now()
    return this.remoteTransport
  }

  closeSharedTransport() {
    if (this.remoteTransport) {
      this.remoteTransport.close()
      this.remoteTransport = null
    }
  }

  /** Probe the remote once and cache the result; never throws. */
  async refreshRemote() {
    const transport = this.sharedTransport()
    const cache = { at: Date.now(), configured: Boolean(this.config.remote.host), reachable: false, error: '', remoteRoot: this.config.remote.root, freeBytes: null }
    if (cache.configured) {
      try {
        await transport.connect()
        cache.reachable = true
        cache.remoteRoot = transport.base
        cache.freeBytes = await transport.freeBytes()
      } catch (error) {
        cache.error = error.message
        this.closeSharedTransport()
      }
    }
    this.remoteCache = cache
    return cache
  }

  async remoteTest(remoteOverride) {
    const remote = this.remoteSettings(remoteOverride)
    const missing = []
    if (!remote.host) missing.push('远端主机 host')
    if (remote.authMode === 'password' && !remote.password) missing.push('密码 password（或改用密钥认证）')
    if (remote.authMode !== 'password' && !existsSync(this.keyPath())) missing.push('私钥文件 ' + this.keyPath())
    if (missing.length > 0) {
      const error = new Error('还差这些才能连上：' + missing.join('、'))
      error.status = 400
      throw error
    }
    const transport = this.transport(remoteOverride)
    try {
      const probe = await transport.probe()
      return probe
    } finally {
      transport.close()
    }
  }

  // ---- snapshots ----------------------------------------------------------

  localSnapshots() {
    return this.store.listManifests().map((manifest) => toMeta(manifest, 'local'))
  }

  async cloudSnapshots() {
    if (!this.config.remote.host) return { ok: false, error: '未配置远端主机', items: [] }
    const transport = this.sharedTransport()
    // 30 秒缓存：上传/删除后由 startBackup/deleteSnapshot 主动作废，
    // 否则侧栏每次打开都要重新列一遍云端（一串 SFTP 往返）。
    if (this.cloudListCache && Date.now() - this.cloudListCache.at < 30000) return this.cloudListCache.result
    try {
      const manifests = await transport.listManifests()
      const result = { ok: true, items: manifests.map((manifest) => toMeta(manifest, 'cloud')) }
      this.cloudListCache = { at: Date.now(), result }
      return result
    } catch (error) {
      this.closeSharedTransport()
      return { ok: false, error: error.message, items: [] }
    }
  }

  async snapshotList() {
    const local = this.localSnapshots()
    const cloud = await this.cloudSnapshots()
    return { local, cloud: cloud.items, cloudOk: cloud.ok, cloudError: cloud.ok ? '' : cloud.error }
  }

  /** One job at a time: the sidebar polls GET /job for progress. */
  /** A job that made no progress for this long is considered dead (network hang). */
  // 必须大于"单次传输超时 30 分钟"：否则一次慢传输就会被误判为死亡，
  // 判死之后循环仍在跑，用户再发起一个任务就成了两个任务并行。
  static get STALE_JOB_MS() {
    return 45 * 60 * 1000
  }

  reapStaleJob(now = Date.now()) {
    const job = this.job
    if (!job || job.state !== 'running') return null
    const last = job.updatedAt ?? job.startedAt
    if (now - last < Engine.STALE_JOB_MS) return null
    job.state = 'failed'
    job.finishedAt = now
    job.aborted = true
    job.error = '任务超时：' + Math.round((now - last) / 60000) + ' 分钟没有任何进展（多半是网络中断或被挂起）。' +
      '已断开远端连接，可以重新发起。已完成的 blob 会复用，不会重传。'
    this.log('任务被判超时：' + job.type + '（最后进展 ' + isoLocal(new Date(last)) + '）')
    this.closeSharedTransport()
    return job
  }

  /**
   * Resolve the retention policy that governs the shared cloud namespace.
   * - 有 policy.json：以云端为准；
   * - 没有（首次使用）：沿用本机配置，且**不自动创建**，避免先跑的那台替别人定标准；
   * - 读不到（离线/权限）：返回 ok:false，调用方必须跳过清理。
   */
  async resolveCloudPolicy() {
    const fallbackRetention = this.config.cloudRetention
    if (!this.config.remote.host) {
      return { ok: true, source: 'local', cloudRetention: fallbackRetention, graceMinutes: GRACE_MINUTES_DEFAULT, policy: null }
    }
    if (this.policyCache && Date.now() - this.policyCache.at < 30000) return this.policyCache.result
    const result = await readPolicy({ transport: this.sharedTransport(), base: this.remoteBase(), fallbackRetention, log: (m) => this.log(m) })
    if (result.found) {
      const resolved = { ok: true, source: 'policy', cloudRetention: result.policy.cloudRetention, graceMinutes: result.policy.graceMinutes, policy: result.policy }
      this.policyCache = { at: Date.now(), result: resolved }
      return resolved
    }
    if (result.error) {
      this.log('云端保留策略不可达，本次跳过云端清理：' + result.error)
      return { ok: false, source: 'unreachable', error: result.error, cloudRetention: fallbackRetention, graceMinutes: GRACE_MINUTES_DEFAULT, policy: null }
    }
    return { ok: true, source: 'local', cloudRetention: fallbackRetention, graceMinutes: GRACE_MINUTES_DEFAULT, policy: null }
  }

  remoteBase() {
    return require_posix.join('/', this.config.remote.root ?? 'dsh-backups')
  }

  /** What the sidebar shows: the cloud policy (shared) plus where it came from. */
  async cloudPolicyView() {
    const resolved = await this.resolveCloudPolicy()
    return {
      ok: resolved.ok,
      found: resolved.source === 'policy',
      source: resolved.source,
      cloudRetention: resolved.cloudRetention,
      graceMinutes: resolved.graceMinutes,
      version: resolved.policy?.version ?? 0,
      updatedAt: resolved.policy?.updatedAt ?? null,
      updatedBy: resolved.policy?.updatedBy ?? null,
      error: resolved.error ?? null,
      localFallback: this.config.cloudRetention,
    }
  }

  async setCloudPolicy({ cloudRetention, graceMinutes, expectedVersion }) {
    if (!this.config.remote.host) {
      const error = new Error('未配置远端，云端策略无处保存')
      error.status = 400
      throw error
    }
    const result = await writePolicy({
      transport: this.sharedTransport(),
      base: this.remoteBase(),
      next: { cloudRetention, graceMinutes },
      expectedVersion,
      updatedBy: { host: osHostname(), dshHome: this.paths.home },
    })
    this.policyCache = null
    this.cloudListCache = null
    this.log('云端保留策略已更新：保留 ' + result.policy.cloudRetention + ' 份，宽限 ' + result.policy.graceMinutes + ' 分钟（版本 ' + result.policy.version + '）')
    return this.cloudPolicyView()
  }

  /** Every KDF salt this profile has ever used — the decrypt fallback set. */
  async knownSalts() {
    const salts = new Set()
    if (this.config.encryption?.kdfSalt) salts.add(this.config.encryption.kdfSalt)
    for (const salt of this.config.encryption?.knownSalts ?? []) salts.add(salt)
    for (const manifest of this.store.listManifests()) {
      if (manifest.encryption?.salt) salts.add(manifest.encryption.salt)
    }
    if (this.config.remote.host) {
      try {
        const cloud = await this.sharedTransport().listManifests()
        for (const manifest of cloud) {
          if (manifest.encryption?.salt) salts.add(manifest.encryption.salt)
        }
      } catch (error) {
        this.log('收集云端 salt 失败（不影响恢复，但历史 salt 可能用不到）：' + error.message)
      }
    }
    // 把新发现的 salt 记进配置：老清单迟早会被保留策略清掉，
    // 到时候只能靠这份记忆解开仍在被引用的老 blob。
    const remembered = new Set(this.config.encryption?.knownSalts ?? [])
    let changed = false
    for (const salt of salts) {
      if (!remembered.has(salt)) {
        remembered.add(salt)
        changed = true
      }
    }
    if (changed) {
      this.config.encryption.knownSalts = [...remembered]
      try {
        saveConfig(this.paths.configDir, this.config)
      } catch {}
    }
    return [...salts]
  }

  /** 补传一份已存在的本地快照到云端（不新建快照）；用于"本地有、云端漏清单"的那天。 */
  startUpload({ id }) {
    const manifest = this.store.readManifest(id)
    if (!manifest) {
      const error = new Error('本地没有该快照：' + id)
      error.status = 404
      throw error
    }
    return this.startJob('upload', async (onProgress) => {
      const policy = await this.resolveCloudPolicy()
      this.closeSharedTransport()
      const transport = this.transport()
      try {
        const result = await uploadSnapshotWithRetry({
          config: this.config,
          store: this.store,
          transport,
          manifest,
          onProgress,
          cloudPruneOptions: policy.ok ? { cloudRetention: policy.cloudRetention, graceMinutes: policy.graceMinutes } : null,
          log: (message) => this.log(message),
        })
        manifest.totals = { ...(manifest.totals ?? {}), uploadedBytes: result.uploadedBytes }
        this.store.writeManifest(manifest)
        this.cloudListCache = null
        this.policyCache = null
        this.log('补传完成：' + id + ' 新传 ' + result.uploaded + ' 个 blob，跳过 ' + result.skipped)
        return { snapshot: toMeta(manifest, 'local'), upload: result }
      } finally {
        transport.close()
      }
    })
  }

  /** Re-seal cloud blobs whose salt is lost, using the current key and local files. */
  startRepair({ id, where = 'cloud', mode = 'dry-run', olderThanMs = 0, passphrase = '' }) {
    return this.startJob('repair', async (onProgress) => {
      const transport = this.transport()
      try {
        const result = await repairCloudBlobs({
          paths: this.paths,
          config: this.config,
          store: this.store,
          transport,
          id,
          where,
          mode,
          passphrase: passphrase || effectivePassphrase(this.config),
          extraSalts: await this.knownSalts(),
          olderThanMs,
          onProgress,
          log: (message) => this.log(message),
        })
        this.log('修复扫描完成：检查 ' + result.checked + ' 个 blob，损坏 ' + result.broken.length +
          '，已修复 ' + result.repaired.length + '，无法修复 ' + result.unrepairable.length)
        this.cloudListCache = null
        this.policyCache = null
        return result
      } finally {
        this.closeSharedTransport()
      }
    })
  }

  /** Where DSH's own executable is, so we can relaunch it after a restore. */
  restartTarget() {
    try {
      return resolveRestartTarget({ config: this.config })
    } catch {
      return null
    }
  }

  /** Restart DSH from inside DSH: hand it to a detached hidden helper script. */
  async restartDsh({ delaySeconds = 2 } = {}) {
    const target = this.restartTarget()
    if (!target) {
      const error = new Error('无法确定 DSH 的可执行文件路径；请在设置里填写 restartExePath 后重试')
      error.status = 409
      error.code = 'RESTART_TARGET_UNKNOWN'
      throw error
    }
    const result = await scheduleRestart({ dataDir: this.paths.dataDir, exePath: target.exePath, delaySeconds })
    this.log('已安排在 ' + delaySeconds + ' 秒后重启 DSH（' + target.exePath + '，来源 ' + target.source + '）')
    return { ...result, source: target.source, delaySeconds }
  }

  /** Abort the running job: mark it cancelled and break the socket so in-flight I/O dies. */
  cancelJob(reason = '用户中止') {
    const job = this.job
    if (!job || job.state !== 'running') {
      const error = new Error('当前没有正在运行的任务')
      error.status = 400
      throw error
    }
    job.state = 'cancelled'
    job.finishedAt = Date.now()
    job.aborted = true
    job.error = reason
    job.message = reason
    this.log('任务已中止：' + job.type + '（' + reason + '）')
    this.closeSharedTransport()
    return job
  }

  startJob(type, task) {
    this.reapStaleJob()
    if (this.job && this.job.state === 'running') {
      const error = new Error('已有任务在运行：' + this.job.type)
      error.status = 409
      throw error
    }
    const job = {
      id: 'job-' + Date.now().toString(36),
      type,
      state: 'running',
      phase: 'start',
      percent: 0,
      message: '',
      startedAt: Date.now(),
      updatedAt: Date.now(),
      finishedAt: 0,
      // 真中断开关：看门狗判死或用户取消时置 true，循环每轮检查后自行退出。
      // 只改 state 不置这个标记，任务其实还在跑——那正是"两个 restore 并行"的成因。
      aborted: false,
      result: null,
      error: '',
    }
    this.job = job
    const onProgress = (info) => {
      job.phase = info.phase
      job.percent = info.percent
      job.message = info.message
      job.updatedAt = Date.now()
    }
    Promise.resolve()
      .then(() => task(onProgress, job))
      .then((result) => {
        job.state = 'done'
        job.phase = 'done'
        job.percent = 100
        job.result = result ?? null
        job.finishedAt = Date.now()
      })
      .catch((error) => {
        job.state = 'failed'
        job.error = error instanceof Error ? error.message : String(error)
        job.finishedAt = Date.now()
        this.log('任务失败（' + type + '）：' + job.error)
      })
    return job.id
  }

  startBackup({ kind = 'manual', upload } = {}) {
    const withUpload = upload === undefined ? Boolean(this.config.uploadEnabled) : Boolean(upload)
    return this.startJob('backup', async (onProgress, job) => {
      const isAborted = () => job?.aborted === true
      // salt 必须跨快照稳定：第一次加密上传时生成并立刻落盘
      if (this.config.encryption.enabled && withUpload && !this.config.encryption.kdfSalt) {
        ensureKdfSalt(this.config)
        saveConfig(this.paths.configDir, this.config)
        this.log('已生成固定 KDF salt（写入配置，后续快照共用）')
      }
      const transport = withUpload ? this.transport() : null
      try {
        const { manifest, upload: uploaded, prune } = await createSnapshot({
          paths: this.paths,
          config: this.config,
          store: this.store,
          transport,
          kind,
          upload: withUpload,
          cloudPruneOptions: await (async () => {
            if (!withUpload) return null
            const policy = await this.resolveCloudPolicy()
            return policy.ok ? { cloudRetention: policy.cloudRetention, graceMinutes: policy.graceMinutes } : null
          })(),
          isAborted,
          onProgress,
          log: (message) => this.log(message),
        })
        // 云端多了这份快照：列表缓存必须作废，否则 30 秒内侧栏看不到它
        this.cloudListCache = null
        this.policyCache = null
        this.scheduler.record({ ok: true, at: isoLocal(), snapshot: manifest.id, kind })
        return { snapshot: toMeta({ ...manifest, uploaded: uploaded ? { at: isoLocal(), bytes: uploaded.uploadedBytes } : manifest.uploaded }, 'local'), upload: uploaded, prune }
      } finally {
        transport?.close()
      }
    })
  }

  runScheduledBackup() {
    const id = this.startBackup({ kind: 'auto' })
    return new Promise((resolve, reject) => {
      const started = Date.now()
      const timer = setInterval(() => {
        const job = this.job
        // 失败必须 reject：否则 tick 会把 null 结果记成 ok:true，
        // 上传断网这类失败就被伪装成成功（12-09 的 ENETUNREACH 正是这样被记错的）。
        if (job && job.state === 'failed') {
          clearInterval(timer)
          reject(new Error(job.error || '备份任务失败'))
          return
        }
        if (job && job.state === 'done') {
          clearInterval(timer)
          resolve(job.result ?? null)
          return
        }
        if (!job || Date.now() - started > 60 * 60 * 1000) {
          clearInterval(timer)
          reject(new Error('备份任务超时或丢失（超过 1 小时）'))
        }
      }, 2000)
    })
  }

  async deleteSnapshot({ id, where = 'local' }) {
    const deleted = { local: false, cloud: false }
    if (where === 'local' || where === 'both') {
      this.store.deleteSnapshot(id)
      deleted.local = true
    }
    if (where === 'cloud' || where === 'both') {
      const transport = this.sharedTransport()
      try {
        this.cloudListCache = null
        deleted.cloud = await transport.deleteSnapshot(id)
        const policy = await this.resolveCloudPolicy()
        if (policy.ok) {
          deleted.prune = await pruneCloud({
            transport, config: this.config, log: (message) => this.log(message),
            cloudRetention: policy.cloudRetention, graceMinutes: policy.graceMinutes,
          })
        } else {
          this.log('云端清理已跳过（策略不可达），孤立 blob 会在下次备份时回收')
        }
      } catch (error) {
        this.closeSharedTransport()
        throw error
      }
    }
    this.log('删除快照 ' + id + '（' + where + '）')
    return deleted
  }

  startRestore({ id, where = 'cloud', mode = 'dry-run', confirm = '', passphrase = '', verify = true, acknowledgeActiveSessions = false }) {
    const activeWindowMinutes = this.config.restoreActiveWindowMinutes ?? 10
    if (mode === 'apply' && confirm !== 'RESTORE') {
      const error = new Error('恢复需要 confirm 字段为 RESTORE')
      error.status = 400
      throw error
    }
    // 活跃会话不再拦截：实测运行中的 DSH 并不锁这些文件，真正需要的是
    // 「恢复完立刻重启 DSH」，否则当前打开的会话会从旧偏移继续追加。
    // 这里只记录数量，交给结果与日志提示。
    const liveAtStart = mode === 'apply' ? countActiveSessions(this.paths, activeWindowMinutes * 60 * 1000).active : 0
    return this.startJob('restore', async (onProgress, job) => {
      const isAborted = () => job?.aborted === true
      const transport = where === 'cloud' ? this.transport() : this.transport()
      try {
        const restored = await restoreSnapshot({
          paths: this.paths,
          config: this.config,
          store: this.store,
          transport,
          id,
          where,
          mode,
          passphrase: passphrase || effectivePassphrase(this.config),
          verify,
          extraSalts: await this.knownSalts(),
          acknowledgeActiveSessions: true,
          activeWindowMinutes,
          liveSessionsAtApply: liveAtStart,
          isAborted,
          onProgress,
          log: (message) => this.log(message),
        })
        // 固化：恢复成功后自动重启 DSH（可在设置里关掉）。
        // 不重启的话，DSH 会继续用内存里的旧状态，界面看起来"没有生效"。
        if (restored?.mode !== 'dry-run' && this.config.autoRestartAfterRestore !== false) {
          try {
            const restart = await this.restartDsh({ delaySeconds: 3 })
            this.log('恢复完成，已安排 3 秒后自动重启 DSH（' + restart.exePath + '）')
            return { ...restored, autoRestart: restart }
          } catch (error) {
            this.log('恢复完成，但自动重启失败：' + error.message)
            return { ...restored, autoRestartError: error.message }
          }
        }
        return restored
      } finally {
        transport.close()
      }
    })
  }

  async materialize({ id, outPath }) {
    const manifest = this.store.readManifest(id) ?? (await loadManifest({ store: this.store, transport: this.transport(), id, where: 'cloud' }))
    const result = await materializeSnapshot({ dataDir: this.paths.dataDir, store: this.store, manifest, outPath })
    this.log('导出 ' + id + ' → ' + result.path)
    return result
  }

  // ---- status -------------------------------------------------------------

  async status() {
    const key = this.keyInfo()
    const cached = this.remoteCache
    const fresh = cached && Date.now() - cached.at < 30000
    const cache = fresh ? cached : await this.refreshRemote()
    const remote = {
      configured: cache.configured,
      reachable: cache.reachable,
      error: cache.error,
      remoteRoot: cache.remoteRoot,
      freeBytes: cache.freeBytes,
      checkedAt: isoLocal(new Date(cache.at)),
      cached: Boolean(fresh),
    }
    const local = this.localSnapshots()
    return {
      plugin: { name: 'dsh-cloud-recover', version: this.version },
      runtime: { ...this.scheduler.describe(), job: this.job },
      paths: {
        dshHome: this.paths.home,
        configDir: this.paths.configDir,
        dataDir: this.paths.dataDir,
        profile: this.paths.profile,
        remoteRoot: remote.remoteRoot,
        logPath: this.logPath,
      },
      key,
      local: { snapshots: local.length, bytes: this.store.bytesOnDisk(), last: local[0] ?? null },
      remote,
      guard: this.guardState ?? null,
      cache: this.cacheStats(),
      policy: await this.cloudPolicyView(),
      restart: this.restartTarget() ?? { exePath: '', source: 'unresolved' },
      config: this.redactedConfig(),
      serverTime: isoLocal(),
    }
  }

  logs(lines = 200) {
    if (!existsSync(this.logPath)) return []
    const text = readFileSync(this.logPath, 'utf8')
    return text.trimEnd().split('\n').slice(-Math.max(1, Math.min(2000, Number(lines) || 200)))
  }

  /**
   * Move the bulk data directory (blobs, keys, logs, scheduler state) to another
   * disk. The current directory is left untouched: the operator deletes it after
   * verifying the new location, which keeps a bad migration recoverable.
   */
  migrateDataDir(rawTarget) {
    const target = String(rawTarget ?? '').trim()
    if (!target) {
      const error = new Error('请给出新的数据目录绝对路径')
      error.status = 400
      throw error
    }
    const source = this.paths.dataDir
    const destination = resolve(target)
    if (destination === source) {
      const error = new Error('目标目录与当前数据目录相同')
      error.status = 400
      throw error
    }
    if (destination === this.paths.home || destination.startsWith(this.paths.home + sep)) {
      const error = new Error('数据目录不能放在 ~/.dsh 里面：那正是要被救的对象')
      error.status = 400
      throw error
    }
    mkdirSync(destination, { recursive: true })
    const items = ['local', 'keys', 'logs', 'state.json']
    const copied = []
    let bytes = 0
    for (const item of items) {
      const from = join(source, item)
      if (!existsSync(from)) continue
      const to = join(destination, item)
      if (existsSync(to)) {
        const error = new Error('目标目录里已有 ' + item + '，请换一个空目录或先手动处理')
        error.status = 400
        throw error
      }
      cpSync(from, to, { recursive: true })
      copied.push(item)
      bytes += measure(to)
    }
    this.config = sanitise({ ...this.config, dataDir: destination })
    saveConfig(this.paths.configDir, this.config)
    this.paths.dataDir = destination
    this.log('数据目录迁移完成：' + source + ' → ' + destination + '（旧目录保留，确认无误后手动删除）')
    return { from: source, to: destination, copied, bytes, oldKept: true, restartRequired: true }
  }

  /** What is currently sitting in the local store only because we downloaded it. */
  cacheStats(now = Date.now()) {
    if (this.cacheSnapshot && now - this.cacheSnapshot.at < 30000) return this.cacheSnapshot
    const temporary = this.store.temporaryBlobs()
    const snapshot = {
      at: now,
      temporaryBlobs: temporary.length,
      temporaryBytes: temporary.reduce((sum, blob) => sum + blob.size, 0),
      ttlHours: this.config.blobCacheTtlHours ?? 1,
      lastSweepAt: this.lastSweepAt ?? null,
    }
    this.cacheSnapshot = snapshot
    return snapshot
  }

  /**
   * Delete blobs that nobody needs: downloaded for a check/restore, referenced by no
   * local snapshot, and idle past the TTL. Skips while a job runs — an in-flight
   * restore may still be reading them.
   */
  sweepTemporaryBlobs({ force = false, now = Date.now() } = {}) {
    if (!force && this.job && this.job.state === 'running') return { skipped: 'job-running', deleted: 0, freedBytes: 0 }
    // 有下载正在进行（.download-*.part）时也让路：那些 blob 可能刚要被使用
    if (!force && this.store.hasInFlightDownload()) return { skipped: 'download-in-flight', deleted: 0, freedBytes: 0 }
    const ttlHours = this.config.blobCacheTtlHours ?? 1
    const result = this.store.sweepTemporary({ olderThanMs: ttlHours * 3600000, now })
    this.lastSweepAttemptAt = now
    this.cacheSnapshot = null
    if (result.deleted > 0) {
      this.lastSweepAt = isoLocal(new Date(now))
      this.log('清理临时 blob：' + result.deleted + ' 个，释放 ' + (result.freedBytes / 1048576).toFixed(1) + ' MB（本地快照与云端归档未动）')
    }
    return result
  }

  /** Cheap structural signals, no reads of file contents. */
  inspectLive() {
    return inspectDsh(this.paths)
  }

  /**
   * Emergency guard: report a sudden loss of state. Deliberately read-only — it never
   * writes into ~/.dsh and never auto-restores; the operator decides.
   */
  guardTick(now = Date.now()) {
    if (!this.config.emergencyGuard || this.config.enabled === false) return null
    if (this.job && this.job.state === 'running') return null
    if (this.guardState && now - Date.parse(this.guardState.atIso) < 30 * 60 * 1000) return null
    const baseline = this.store.listManifests()[0]
    if (!baseline) return null
    const was = baseline.stats ?? {}
    const nowCounts = this.inspectLive()
    const reasons = []
    if ((was.sessions ?? 0) >= 5 && nowCounts.sessions === 0) reasons.push('会话数从 ' + was.sessions + ' 掉到 0')
    if ((was.plugins ?? 0) >= 3 && nowCounts.plugins === 0) reasons.push('插件数从 ' + was.plugins + ' 掉到 0')
    if (!existsSync(join(this.paths.home, 'profiles', this.paths.profile, 'package.json'))) {
      reasons.push('profiles/' + this.paths.profile + '/package.json 不见了')
    }
    if (reasons.length === 0) return null
    this.guardState = {
      atIso: isoLocal(new Date(now)),
      reasons,
      now: nowCounts,
      baselineId: baseline.id,
      baselineCreatedAt: baseline.createdAt,
      baselineStats: { sessions: was.sessions ?? 0, plugins: was.plugins ?? 0, tasks: was.tasks ?? 0 },
    }
    this.log('异常守护触发：' + reasons.join('；') + '（基线快照 ' + baseline.id + '）')
    return this.guardState
  }

  startGuard() {
    if (this.guardTimer) return
    this.guardTimer = setInterval(() => {
      try {
        this.reapStaleJob()
        // 每 5 分钟试一次临时 blob 清理（而不是每分钟遍历 store）
        if (Date.now() - this.lastSweepAttemptAt > 5 * 60000) this.sweepTemporaryBlobs()
        this.guardTick()
        // 空闲两分钟就断开，别让一条 SSH 连接长期挂着
        if (this.remoteTransport && Date.now() - this.remoteLastUsed > 120000) this.closeSharedTransport()
      } catch (error) {
        this.log('异常守护检查失败：' + error.message)
      }
    }, 60000)
    this.guardTimer.unref?.()
  }

  start() {
    this.scheduler.start()
    this.startGuard()
    // 启动即补扫一次：DSH 关闭期间过期的临时 blob 不能一直留着
    try {
      const swept = this.sweepTemporaryBlobs({ force: true })
      if (swept.deleted > 0) this.log('启动补清理 ' + swept.deleted + ' 个临时 blob')
    } catch (error) {
      this.log('启动补清理失败：' + error.message)
    }
  }

  stop() {
    this.scheduler.stop()
    if (this.guardTimer) clearInterval(this.guardTimer)
    this.guardTimer = null
    this.closeSharedTransport()
  }
}

export { DEFAULT_CONFIG }
