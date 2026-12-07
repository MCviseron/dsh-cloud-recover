/**
 * 云端保留策略：以服务器上的 policy.json 为准。
 *
 * 两台机器连同一台服务器时，保留份数如果各存本地，先跑 prune 的那台就等于替
 * 另一台做决定（甚至删掉对方精心保留的快照）。所以这个数字放在云端共享，
 * 本地只显示、不拥有。`localRetention` 之类的仍留在各自配置里——那是本机磁盘的事。
 *
 * 三个设计约束：
 * 1. **首次不自动创建**：读不到就返回 found:false，让调用方沿用本机值，
 *    避免"哪台机器先跑备份，就用它的本地值当云端标准"。
 * 2. **写入带版本校验**：避免两台机器同时改时静默覆盖。
 * 3. **读不到就不清理**：宁可这次不 prune，也不能拿猜测的值去删别人的快照。
 */
import { posix } from 'node:path'

export const POLICY_SCHEMA = 1
export const RETENTION_MIN = 1
export const RETENTION_MAX = 365
export const GRACE_MINUTES_MAX = 1440
export const GRACE_MINUTES_DEFAULT = 30

export function clampRetention(value, fallback = 15) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(RETENTION_MAX, Math.max(RETENTION_MIN, Math.round(number)))
}

export function clampGraceMinutes(value, fallback = GRACE_MINUTES_DEFAULT) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(GRACE_MINUTES_MAX, Math.max(0, Math.round(number)))
}

export function policyPath(base) {
  return posix.join(base, 'policy.json')
}

/** Normalise whatever we read off the server into a policy we can trust. */
export function normalisePolicy(raw, fallbackRetention = 15) {
  const source = raw && typeof raw === 'object' ? raw : {}
  return {
    schema: POLICY_SCHEMA,
    version: Number.isFinite(Number(source.version)) ? Number(source.version) : 1,
    cloudRetention: clampRetention(source.cloudRetention, fallbackRetention),
    graceMinutes: clampGraceMinutes(source.graceMinutes, GRACE_MINUTES_DEFAULT),
    updatedAt: typeof source.updatedAt === 'string' ? source.updatedAt : null,
    updatedBy: source.updatedBy && typeof source.updatedBy === 'object' ? source.updatedBy : null,
  }
}

/** @returns {{found:true, policy}|{found:false}|{error:string}} */
export async function readPolicy({ transport, base, fallbackRetention = 15, log = () => {} }) {
  if (!transport?.configured) return { error: '远端未配置' }
  try {
    const text = await transport.readFile(policyPath(base))
    if (!text) return { found: false }
    return { found: true, policy: normalisePolicy(JSON.parse(text), fallbackRetention) }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    log('读取云端策略失败：' + message)
    return { error: message }
  }
}

/**
 * Write the policy, refusing to clobber a newer one.
 * @returns {{ok:true, policy}} or throws with status 409 and code POLICY_CONFLICT
 */
export async function writePolicy({ transport, base, next, expectedVersion, updatedBy, fallbackRetention = 15 }) {
  const current = await readPolicy({ transport, base, fallbackRetention })
  const currentVersion = current.found ? current.policy.version : 0
  if (expectedVersion !== undefined && expectedVersion !== null && Number(expectedVersion) !== currentVersion) {
    const error = new Error('云端策略已被别的机器改过（当前版本 ' + currentVersion + '），请刷新后再改')
    error.status = 409
    error.code = 'POLICY_CONFLICT'
    error.current = current.found ? current.policy : null
    throw error
  }
  const policy = {
    schema: POLICY_SCHEMA,
    version: currentVersion + 1,
    cloudRetention: clampRetention(next?.cloudRetention, fallbackRetention),
    graceMinutes: clampGraceMinutes(next?.graceMinutes),
    updatedAt: new Date().toISOString(),
    updatedBy: updatedBy ?? null,
  }
  await transport.writeFile(policyPath(base), JSON.stringify(policy, null, 2))
  return { ok: true, policy }
}
