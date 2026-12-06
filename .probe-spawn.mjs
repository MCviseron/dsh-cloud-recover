import { spawn } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
const log = 'C:/Users/25639/dcr-spawn-probe.log'
rmSync(log, { force: true })
const script = 'C:/Users/25639/dcr-spawn-probe.ps1'
writeFileSync(script, ['$ErrorActionPreference="Continue"', '"probe-ok $(Get-Date -Format o)" | Out-File -FilePath \'' + log + '\' -Append -Encoding utf8'].join('\r\n'), 'utf8')
let childErr = null
const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', script], { detached: true, stdio: 'ignore', windowsHide: true })
child.on('error', (e) => { childErr = e.code || e.message })
child.on('spawn', () => console.log('spawn 事件：成功'))
child.unref()
await new Promise((r) => setTimeout(r, 4000))
console.log('childErr=' + childErr)
console.log('log 存在=' + existsSync(log) + ' 内容=' + (existsSync(log) ? readFileSync(log, 'utf8').trim() : '(无)'))
rmSync(script, { force: true }); rmSync(log, { force: true })
