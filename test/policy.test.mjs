import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clampGraceMinutes, clampRetention, normalisePolicy, readPolicy, writePolicy } from '../lib/policy.js'
import { pruneCloud } from '../lib/archive.js'

function fakeTransport({ text = null, failRead = false, manifests = [] } = {}) {
  const state = { written: null, deleted: [], unlinked: [] }
  return {
    state,
    configured: true,
    async readFile() {
      if (failRead) throw new Error('网络中断')
      return text
    },
    async writeFile(path, body) {
      state.written = { path, body }
      return path
    },
    async listFullManifests() {
      return manifests
    },
    async deleteSnapshot(id) {
      state.deleted.push(id)
      return true
    },
    async blobShas() {
      return ['hfresh', 'h3000', 'h2000', 'h1000']
    },
    blobPath(sha) {
      return '/fake/' + sha
    },
    async unlink(path) {
      state.unlinked.push(path)
      return true
    },
  }
}

test('retention and grace are clamped to sane ranges', () => {
  assert.equal(clampRetention(0), 1, '最少 1 份')
  assert.equal(clampRetention(9999), 365, '最多 365 份（与本机 cloudRetention 上限一致）')
  assert.equal(clampRetention('12'), 12)
  assert.equal(clampRetention(undefined, 7), 7)
  assert.equal(clampGraceMinutes(-5), 0)
  assert.equal(clampGraceMinutes(99999), 1440)
  assert.deepEqual(
    { ...normalisePolicy({ version: 3, cloudRetention: '20', graceMinutes: '5' }) },
    { schema: 1, version: 3, cloudRetention: 20, graceMinutes: 5, updatedAt: null, updatedBy: null },
  )
})

test('a missing policy is reported as not-found, never auto-created', async () => {
  const transport = fakeTransport({ text: null })
  const result = await readPolicy({ transport, base: '/b' })
  assert.deepEqual(result, { found: false })
  assert.equal(transport.state.written, null, '读不到时不得偷偷写一份')
})

test('an unreachable server reports an error instead of a default policy', async () => {
  const transport = fakeTransport({ failRead: true })
  const result = await readPolicy({ transport, base: '/b' })
  assert.ok(result.error, '必须把错误交给调用方，由它跳过清理')
  assert.equal(result.found, undefined)
})

test('writing bumps the version and refuses to clobber a newer one', async () => {
  const empty = fakeTransport({ text: null })
  const first = await writePolicy({ transport: empty, base: '/b', next: { cloudRetention: 15, graceMinutes: 30 }, expectedVersion: 0, updatedBy: { host: 'w' } })
  assert.equal(first.policy.version, 1)
  assert.match(empty.state.written.path, /policy\.json$/)

  const existing = fakeTransport({ text: JSON.stringify({ version: 5, cloudRetention: 9 }) })
  await assert.rejects(
    () => writePolicy({ transport: existing, base: '/b', next: { cloudRetention: 3 }, expectedVersion: 4 }),
    (error) => {
      assert.equal(error.status, 409)
      assert.equal(error.code, 'POLICY_CONFLICT')
      assert.equal(error.current.cloudRetention, 9)
      return true
    },
    '版本不符必须拒绝，而不是静默覆盖',
  )
  assert.equal(existing.state.written, null, '冲突时一个字节都不该写')
})

test('pruneCloud keeps fresh snapshots inside the grace window', async () => {
  const now = Date.now()
  const manifests = [
    { id: 'snap-fresh', createdAtMs: now - 60 * 1000, files: [{ h: 'hfresh' }] },
    { id: 'snap-3000', createdAtMs: 3000, files: [{ h: 'h3000' }] },
    { id: 'snap-2000', createdAtMs: 2000, files: [{ h: 'h2000' }] },
    { id: 'snap-1000', createdAtMs: 1000, files: [{ h: 'h1000' }] },
  ]
  const transport = fakeTransport({ manifests })
  const result = await pruneCloud({ transport, config: { cloudRetention: 99 }, cloudRetention: 2, graceMinutes: 30 })
  assert.deepEqual(result.deleted, ['snap-1000'], '只按"宽限期外的"里最老的那份开始删')
  assert.deepEqual(result.protectedByGrace, ['snap-fresh'], '刚上传的那份被保护')
  assert.ok(!transport.state.unlinked.includes('/fake/hfresh'), '被保护的快照，其 blob 也不能删')
  assert.equal(result.retention, 2)
})
