/**
 * 云端快照列举/删除的回归：
 * 1) 只有旁路文件、没有 .json 清单的孤儿 meta 不得显示为快照（12-19 清理遗留的 .meta.json 曾让云端多一行）；
 * 2) deleteSnapshot 必须一并删掉旧格式 .meta.json，否则每次删老快照都会留下孤儿。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { RemoteTransport } from '../lib/transport.js'

function stubTransport(files) {
  const t = new RemoteTransport({ host: 'example.invalid' })
  t.base = '/root/dsh-backups'
  t.unlinked = []
  t.connect = async () => {}
  t.readdir = async () => Object.keys(files).map((name) => ({ filename: name }))
  t.readFile = async (p) => files[p.split('/').pop()] ?? null
  t.writeFile = async () => {}
  t.unlink = async (p) => { t.unlinked.push(p); return true }
  return t
}

test('listManifests ignores orphan meta with no manifest', async () => {
  const t = stubTransport({
    'snap-a.json': JSON.stringify({ id: 'snap-a', createdAtMs: 2 }),
    'snap-a.meta': JSON.stringify({ id: 'snap-a', createdAtMs: 2 }),
    'snap-orphan.meta.json': JSON.stringify({ id: 'snap-orphan', createdAtMs: 1 }),
  })
  const list = await t.listManifests()
  assert.deepEqual(list.map((m) => m.id), ['snap-a'], '孤儿 meta 不得算一条快照')
  assert.ok(!list.some((m) => m.id === 'snap-orphan'))
})

test('listManifests lists a snapshot once even with legacy .meta.json + manifest', async () => {
  const t = stubTransport({
    'snap-b.json': JSON.stringify({ id: 'snap-b', createdAtMs: 5 }),
    'snap-b.meta.json': JSON.stringify({ id: 'snap-b', createdAtMs: 5 }),
  })
  const list = await t.listManifests()
  assert.equal(list.length, 1, '同一条快照只能显示一行')
  assert.equal(list[0].id, 'snap-b')
})

test('deleteSnapshot removes json + .meta + legacy .meta.json', async () => {
  const t = stubTransport({})
  await t.deleteSnapshot('snap-x')
  for (const suffix of ['snap-x.json', 'snap-x.meta', 'snap-x.meta.json']) {
    const want = '/root/dsh-backups/snapshots/' + suffix
    assert.ok(t.unlinked.includes(want), '必须尝试删除 ' + want)
  }
})
