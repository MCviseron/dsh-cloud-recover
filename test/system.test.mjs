import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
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

test('scheduleRestart uses cmd start /b (not detached) and verifies the helper really ran', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dcr-restart-'))
  try {
    let spawned = null
    const result = await scheduleRestart({
      dataDir: dir,
      exePath: 'D:/App/DSH.exe',
      spawnFn: (cmd, args, options) => {
        spawned = { cmd, args, options }
        // 模拟"助手真的执行了脚本"：脚本第一行就会写这个标记
        setTimeout(() => {
          const log = join(dir, 'logs', 'restart.log')
          if (existsSync(log)) appendFileSync(log, 'restart helper start' + String.fromCharCode(13, 10), 'utf8')
        }, 30)
        return { on() {}, unref() {} }
      },
      verifyMs: 120,
    })
    assert.ok(existsSync(result.scriptPath), '脚本要写出来')
    assert.match(readFileSync(result.scriptPath, 'utf8'), /Start-Process/, '脚本内容要正确')
    assert.equal(spawned.cmd, process.env.ComSpec || 'cmd.exe', '必须经 cmd 转发，不能直接 detached 起 powershell')
    assert.deepEqual(spawned.args.slice(0, 4), ['/c', 'start', '/b', 'powershell.exe'])
    assert.ok(!('detached' in spawned.options) || spawned.options.detached !== true, 'DETACHED_PROCESS 会让 powershell 5.1 静默退出')
    assert.equal(spawned.options.windowsHide, true, '不能弹控制台窗口')
    assert.equal(result.started, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('scheduleRestart refuses to report success when the helper never ran', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dcr-restart-fail-'))
  try {
    await assert.rejects(
      () => scheduleRestart({
        dataDir: dir,
        exePath: 'D:/App/DSH.exe',
        spawnFn: () => ({ on() {}, unref() {} }),
        verifyMs: 30,
      }),
      (error) => {
        assert.match(error.message, /没有真正执行/)
        return true
      },
      '助手没跑起来必须报错，不能谎报"已安排"',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
