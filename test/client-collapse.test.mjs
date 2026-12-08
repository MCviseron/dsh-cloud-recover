/**
 * 快照列表折叠的展示逻辑测试。
 *
 * lib/client.js 由浏览器模块加载器执行，node 无法直接 import；
 * 所以这里从源码的 __TESTABLE_START__/__TESTABLE_END__ 标记之间提取纯函数执行——
 * 测的是真正会发布的那段代码，不是副本。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const start = source.indexOf('// __TESTABLE_START__ snapshotVisibleRows')
const end = source.indexOf('// __TESTABLE_END__')
assert.ok(start >= 0 && end > start, 'client.js 必须保留可测试标记')
const extracted = source.slice(start, end)
const factory = new Function(extracted + '\nreturn snapshotVisibleRows')
const snapshotVisibleRows = factory()

const row = (id, minutesAgo) => ({ id, createdAtMs: Date.now() - minutesAgo * 60000 })

test('collapsed shows only the newest two, newest first', () => {
  const rows = [row('old', 600), row('mid', 300), row('new', 60)]
  const visible = snapshotVisibleRows(rows, false)
  assert.equal(visible.length, 2)
  assert.deepEqual(visible.map((r) => r.id), ['new', 'mid'], '最新在前，且只取两条')
})

test('collapsed sorts by time even when the input is unordered', () => {
  const rows = [row('mid', 300), row('new', 60), row('old', 600)]
  assert.deepEqual(snapshotVisibleRows(rows, false).map((r) => r.id), ['new', 'mid'])
})

test('expanded shows everything including the newest two', () => {
  const rows = [row('old', 600), row('mid', 300), row('new', 60), row('newest', 10)]
  const visible = snapshotVisibleRows(rows, true)
  assert.equal(visible.length, 4)
  assert.deepEqual(visible.map((r) => r.id), ['newest', 'new', 'mid', 'old'])
})

test('fewer than two rows render as-is without error or placeholders', () => {
  assert.deepEqual(snapshotVisibleRows([row('only', 60)], false).map((r) => r.id), ['only'])
  assert.deepEqual(snapshotVisibleRows([], false), [])
  assert.deepEqual(snapshotVisibleRows([], true), [])
  assert.deepEqual(snapshotVisibleRows(null, false), [], 'null 也不应抛错')
})

test('the table renders the visible rows, not the full list', () => {
  // 回归：0.2.0 里 snapshotTable 计算了 visible，却仍然渲染 rows，
  // 结果"收起"只改了按钮文案、行数没变。这条静态断言守住那个错位。
  const table = source.slice(source.indexOf('function snapshotTable'))
  const body = table.slice(0, table.indexOf('function settingsBody'))
  assert.match(body, /\.map\(function \(item\)/, '表格必须由 map 渲染')
  assert.ok(body.includes('visible.map('), '渲染的必须是 visible，而不是 rows')
  assert.ok(!/(^|[^.\w])rows\.map\(/.test(body), '不得直接渲染 rows（否则收起无效）')
  assert.ok(body.includes('visible.length === 0'), '空态判断也要用 visible')
})

test('the input array is never mutated', () => {
  const rows = [row('old', 600), row('new', 60)]
  snapshotVisibleRows(rows, false)
  assert.deepEqual(rows.map((r) => r.id), ['old', 'new'], '排序必须作用在副本上')
})
