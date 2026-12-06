import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildRestartScript, resolveRestartTarget, scheduleRestart } from '../lib/system.js'

test('restart target: config wins, then execPath, then argv, then known install paths', () => {
  const exists = (p) => /DeepSeek Harness\.exe$/.test(p)
  assert.deepEqual(
    resolveRestartTarget({ config: { restartExePath: 'X:/a.exe' }, exists }),
    { exePath: 'X:/a.exe', source: 'config.restartExePath' },
  )
  assert.deepEqual(
    resolveRestartTarget({ execPath: 'C:/Program Files/App/app.exe', exists }),
    { exePath: 'C:/Program Files/App/app.exe', source: 'process.execPath' },
  )
  // Electron 以 node 模式跑的宿主：从 argv[0] 认出真正的应用
  assert.deepEqual(
    resolveRestartTarget({
      execPath: 'C:/node/node.exe',
      argv: ['D:/DeepSeek Harness/DeepSeek Harness.exe'],
      exists,
    }),
    { exePath: 'D:/DeepSeek Harness/DeepSeek Harness.exe', source: 'argv[0]' },
  )
  // 只剩已知安装位置时也能认出来（本机实测就是这条）
  assert.equal(resolveRestartTarget({ execPath: 'C:/node/node.exe', argv: [], exists }).source, 'known-install-path')
  // 什么都找不到时返回 null，让上层报可读错误
  assert.equal(resolveRestartTarget({ execPath: 'C:/node/node.exe', argv: [], exists: () => false }), null)
})

test('restart script kills the app by exe path, waits, then relaunches it hidden', () => {
  const script = buildRestartScript({ exePath: "D:/App/it's here/DSH.exe", logPath: 'D:/logs/restart.log' })
  assert.match(script, /Get-Process/, '先找进程')
  assert.match(script, /Stop-Process -Id/, '再结束它')
  assert.match(script, /Start-Process -FilePath 'D:\/App\/it''s here\/DSH\.exe'/i, '按加引号的可执行文件路径拉起（单引号已转义）')
  assert.match(script, /Remove-Item Env:ELECTRON_RUN_AS_NODE/, '拉起前必须清掉 node 模式变量')
  assert.match(script, /Out-File -FilePath 'D:\/logs\/restart\.log' -Append/, '过程要落日志')
  assert.match(script, /AddSeconds\(40\)/, '等待进程退出有上限，不会永久挂着')
})

test('scheduleRestart writes the script and starts a detached hidden powershell', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dcr-restart-'))
  try {
    let spawned = null
    const result = scheduleRestart({
      dataDir: dir,
      exePath: 'D:/App/DSH.exe',
      spawnFn: (cmd, args, options) => {
        spawned = { cmd, args, options }
        return { unref() {} }
      },
    })
    assert.ok(existsSync(result.scriptPath), '脚本要写出来')
    assert.match(readFileSync(result.scriptPath, 'utf8'), /Start-Process/, '脚本内容要正确')
    assert.equal(spawned.cmd, 'powershell.exe')
    assert.deepEqual(spawned.args.slice(0, 4), ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden'])
    assert.equal(spawned.options.detached, true, '必须脱离当前进程，否则 DSH 退出会带走它')
    assert.equal(spawned.options.stdio, 'ignore')
    assert.equal(spawned.options.windowsHide, true, '不能弹控制台窗口')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
