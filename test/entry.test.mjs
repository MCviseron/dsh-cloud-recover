/**
 * 插件入口的冒烟测试：真的调用一次 apply()，再真的请求 /status。
 *
 * 为什么需要它：0.1.4/0.1.5 里 `apply()` 体内引用了不存在的 version 绑定，
 * 而 `node --check`、单测、打包检查全都通过——只有 DSH 真调用 apply() 时才炸。
 * 这个测试就是为了让那种"能 import 但跑不起来"的改动无法再发出去。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { apply, version } from '../lib/index.js'
import { sanitise } from '../lib/config.js'

const pkg = createRequire(import.meta.url)('../package.json')

test('apply() really boots: exports match package.json and /status answers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dcr-entry-'))
  const configDir = join(root, 'cfg')
  const dataDir = join(root, 'data')
  const home = join(root, '.dsh')
  const port = 39391 + (process.pid % 200)
  mkdirSync(configDir, { recursive: true })
  mkdirSync(dataDir, { recursive: true })
  mkdirSync(join(home, 'sessions', 'ws', 's'), { recursive: true })
  mkdirSync(join(home, 'profiles', 'desktop'), { recursive: true })
  writeFileSync(join(home, 'profiles', 'desktop', 'package.json'), '{"dependencies":{}}')
  writeFileSync(join(home, 'sessions', 'ws', 's', 'session.v4.jsonl.zstd'), 'x')
  writeFileSync(join(configDir, 'config.json'), JSON.stringify(sanitise({
    port, scheduleEnabled: false, uploadEnabled: false, emergencyGuard: false,
    remote: { host: '' }, dshHome: home, profile: 'desktop', dataDir,
  })))

  let dispose = null
  const ctx = { effect: (factory) => { dispose = factory() } }
  try {
    assert.equal(version, pkg.version, '导出给 DSH 的 version 必须与 package.json 一致')
    apply(ctx, { dshHome: home, dataDir, configDir })

    let json = null
    for (let attempt = 0; attempt < 40 && !json; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      try {
        const response = await fetch('http://127.0.0.1:' + port + '/status')
        json = await response.json()
      } catch {}
    }
    assert.ok(json, 'apply() 之后 /status 必须能应答（否则插件在 DSH 里是 failed 状态）')
    assert.equal(json.plugin.version, pkg.version)
    assert.equal(json.plugin.name, 'dsh-cloud-recover')
    assert.ok('cache' in json, 'status 应带 cache 字段')
    assert.ok('guard' in json, 'status 应带 guard 字段')
  } finally {
    if (typeof dispose === 'function') dispose()
    rmSync(root, { recursive: true, force: true })
  }
})
