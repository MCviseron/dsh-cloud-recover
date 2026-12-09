/**
 * CLI 必须跑完即退出：list 等命令会留下共享 SSH 连接，若不关闭并显式退出，
 * 开着的 socket / keepalive 定时器会吊住事件循环，光标卡住要 Ctrl+C（0.2.4 修复）。
 * 这里用静态断言守住退出 wiring，并真实 spawn 一次确认进程会终止。
 */
import { readFileSync, mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const source = readFileSync(new URL('../scripts/dcr.mjs', import.meta.url), 'utf8')

test('CLI wires transport cleanup and explicit exit in a finally', () => {
  assert.ok(source.includes('activeEngine?.closeSharedTransport()'), '必须在收尾关闭共享 SSH 连接')
  assert.ok(/\.finally\(/.test(source), '清理必须在 finally 里，成功失败都执行')
  assert.ok(source.includes('process.exit(process.exitCode'), '必须按已设退出码显式退出，避免句柄吊住进程')
})

test('CLI process actually terminates (spawn list with no remote)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dcr-cli-exit-'))
  try {
    mkdirSync(dir, { recursive: true })
    // 空配置：remote.host 为空 → cloudSnapshots 提前返回，不建 SSH；
    // 但仍走 makeEngine→activeEngine→finally→process.exit 这条退出路径。
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ remote: { host: '' } }))
    const cli = fileURLToPath(new URL('../scripts/dcr.mjs', import.meta.url))
    const code = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [cli, 'list', '--data-dir', dir], { stdio: 'ignore' })
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('CLI 未在 20 秒内退出（挂起回归）')) }, 20000)
      child.on('exit', (c) => { clearTimeout(timer); resolve(c) })
      child.on('error', (e) => { clearTimeout(timer); reject(e) })
    })
    assert.equal(code, 0, 'list 应正常退出码 0')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
