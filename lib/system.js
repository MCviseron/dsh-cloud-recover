/**
 * Restart DSH from inside DSH.
 *
 * Why a script: restarting "the process we are running in" cannot be done by that
 * process. So we hand the job to a detached, hidden PowerShell that (1) waits for
 * our own process to die, (2) relaunches the app, and (3) writes everything to a log
 * we can read afterwards. The app is a GUI executable, so nothing shows a console
 * window; the helper itself is started with -WindowStyle Hidden and windowsHide.
 *
 * 恢复之后为什么必须重启：运行中的 DSH 只会对它当前打开的会话继续追加写，
 * 而我们刚把那些文件覆盖成快照里的版本——不重启的话，它会从旧偏移写下去，把尾部写乱。
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { basename, dirname, join, resolve } from 'node:path'

/** Work out which executable to relaunch. Mirrors how DSH itself is started. */
export function resolveRestartTarget({ execPath = process.execPath, argv = process.argv, config = {}, exists = existsSync } = {}) {
  const override = String(config?.restartExePath ?? '').trim()
  if (override) return { exePath: override, source: 'config.restartExePath' }
  const looksLikeNode = /^node(\.exe)?$/i.test(basename(execPath))
  if (!looksLikeNode) return { exePath: execPath, source: 'process.execPath' }
  // 用 Electron 的二进制以 node 模式跑的宿主：从 argv 里找真正的应用可执行文件
  const argv0 = argv[0] ?? ''
  if (argv0 && argv0 !== execPath && !/^node(\.exe)?$/i.test(basename(argv0)) && exists(argv0)) {
    return { exePath: argv0, source: 'argv[0]' }
  }
  const runtimeDir = argv[2] ?? ''
  if (runtimeDir) {
    const candidate = join(resolve(runtimeDir, '../../..'), 'DeepSeek Harness.exe')
    if (exists(candidate)) return { exePath: candidate, source: 'argv[2]' }
  }
  // 最后按常见安装位置探一遍（用户可用 config.restartExePath 覆盖）
  for (const candidate of commonInstallPaths()) {
    if (exists(candidate)) return { exePath: candidate, source: 'known-install-path' }
  }
  return null
}

export function commonInstallPaths(env = process.env) {
  const names = ['DeepSeek Harness.exe']
  const roots = [
    'D:\\DeepSeek Harness',
    'C:\\Program Files\\DeepSeek Harness',
    env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Programs', 'DeepSeek Harness') : '',
    env.PROGRAMFILES ? join(env.PROGRAMFILES, 'DeepSeek Harness') : '',
  ].filter(Boolean)
  return roots.flatMap((root) => names.map((name) => join(root, name)))
}

/** The PowerShell program that performs the actual restart. Pure so it can be tested. */
export function buildRestartScript({ exePath, logPath, delaySeconds = 2, waitSeconds = 40 }) {
  const q = (value) => "'" + String(value).replace(/'/g, "''") + "'"
  return [
    '$ErrorActionPreference = "Continue"',
    'function Log($m) { "$(Get-Date -Format o) $m" | Out-File -FilePath ' + q(logPath) + ' -Append -Encoding utf8 }',
    'Log "restart helper start"',
    'Start-Sleep -Seconds ' + Number(delaySeconds),
    // 结束所有跑着这个 exe 的进程（主进程 + 渲染/GPU 助手同一 exe）
    '$targets = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq ' + q(exePath) + ' })',
    'Log ("stopping " + $targets.Count + " process(es)")',
    '$targets | ForEach-Object { try { Stop-Process -Id $_.Id -Force -ErrorAction Stop } catch { Log ("stop failed: " + $_.Exception.Message) } }',
    '$deadline = (Get-Date).AddSeconds(' + Number(waitSeconds) + ')',
    'while ((Get-Date) -lt $deadline) {',
    '  $still = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq ' + q(exePath) + ' })',
    '  if ($still.Count -eq 0) { break }',
    '  Start-Sleep -Milliseconds 400',
    '}',
    // 拉起：清掉 node 模式变量，GUI 程序本身不会弹控制台
    'Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue',
    'try {',
    '  Start-Process -FilePath ' + q(exePath) + ' -WorkingDirectory ' + q(dirname(exePath)) + ' -ErrorAction Stop',
    '  Log "relaunched"',
    '} catch { Log ("relaunch failed: " + $_.Exception.Message) }',
  ].join("\r\n")
}

/**
 * Write the script and start it.
 *
 * 关键坑：Node 在 Windows 上 `detached: true` 走的是 DETACHED_PROCESS，而
 * powershell.exe 5.1 在这个状态下**直接 exit 0、一行脚本都不跑**（实测四种组合，
 * 只有非 detached / CREATE_NO_WINDOW 才会执行）。所以这里不 detached，
 * 改用 `cmd /c start /b` 把 powershell 放出去，并且**校验助手真的写了日志**，
 * 失败就抛错，绝不再对 UI 谎报"已安排"。
 */
export async function scheduleRestart({
  dataDir, exePath, spawnFn = spawn, delaySeconds = 2,
  verifyMs = 1500, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  readLog = (p) => readFileSync(p, 'utf8'), exists = existsSync,
}) {
  const dir = join(dataDir, 'logs')
  mkdirSync(dir, { recursive: true })
  const logPath = join(dir, 'restart.log')
  const scriptPath = join(dataDir, 'restart-dsh.ps1')
  writeFileSync(scriptPath, buildRestartScript({ exePath, logPath, delaySeconds }), 'utf8')
  try {
    chmodSync(scriptPath, 0o644)
  } catch {}
  appendFileSync(logPath, new Date().toISOString() + ' scheduled restart via ' + scriptPath + '\n', 'utf8')
  let spawnError = null
  const child = spawnFn(process.env.ComSpec || 'cmd.exe', [
    '/c', 'start', '/b', 'powershell.exe',
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath,
  ], { stdio: 'ignore', windowsHide: true })
  child.on?.('error', (error) => {
    spawnError = error
  })

  await sleep(verifyMs)
  if (spawnError) {
    throw new Error('无法启动重启助手：' + (spawnError.code || spawnError.message))
  }
  // 助手脚本第一行就会写 "restart helper start"：没有它说明进程根本没执行脚本
  let helperRan = false
  try {
    helperRan = exists(logPath) && String(readLog(logPath)).includes('restart helper start')
  } catch {
    helperRan = false
  }
  if (!helperRan) {
    throw new Error('重启助手没有真正执行（日志缺少 helper start 标记）：' + logPath)
  }
  return { scriptPath, logPath, exePath, started: true }
}
