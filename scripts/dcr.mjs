#!/usr/bin/env node
/**
 * dsh-cloud-recover CLI — the recovery path that works when DSH itself will not start.
 *
 *   dsh-cloud-recover list
 *   dsh-cloud-recover backup [--no-upload]
 *   dsh-cloud-recover upload --id <snapshot>
 *   dsh-cloud-recover verify --id <snapshot> [--where cloud|local]
 *   dsh-cloud-recover restore --id <snapshot> --apply --yes
 *   dsh-cloud-recover repair --id <snapshot> [--apply] [--older-than <ISO 时间>]
 *   dsh-cloud-recover materialize --id <snapshot> [--out file.tar.gz]
 *   dsh-cloud-recover logs [--lines 200]
 *
 * Global flags: --data-dir <path> --home <path> (override config discovery)
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { loadConfig, resolvePaths } from '../lib/config.js'
import { Engine } from '../lib/engine.js'

function parseArgs(argv) {
  const flags = {}
  const positional = []
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (!token.startsWith('--')) {
      positional.push(token)
      continue
    }
    const name = token.slice(2)
    const next = argv[index + 1]
    if (next === undefined || next.startsWith('--')) flags[name] = true
    else {
      flags[name] = next
      index += 1
    }
  }
  return { flags, positional }
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0
  if (value < 1024) return value + ' B'
  const units = ['KB', 'MB', 'GB', 'TB']
  let size = value / 1024
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit += 1
  }
  return size.toFixed(size >= 10 ? 0 : 1) + ' ' + units[unit]
}

function printSnapshots(title, items) {
  console.log('\n' + title + '（' + items.length + ' 份）')
  if (items.length === 0) {
    console.log('  （空）')
    return
  }
  for (const item of items) {
    const flags = [item.kind, item.encrypted ? '加密' : '明文', item.uploaded ? '已上传' : '仅本地'].join(' · ')
    console.log(
      '  ' + item.id.padEnd(22) +
      (item.createdAt || '').slice(0, 19).padEnd(21) +
      ('会话 ' + item.sessions).padEnd(10) +
      ('插件 ' + item.plugins).padEnd(9) +
      ('任务 ' + item.tasks).padEnd(8) +
      formatBytes(item.bytes).padStart(9) + '  ' + flags,
    )
  }
}

// CLI 是一次性命令：跑完必须关掉 SSH 连接并退出，否则开着的 socket / keepalive
// 定时器会吊住事件循环，进程不返回（list 之后光标卡住、要 Ctrl+C 就是这个）。
let activeEngine = null

function makeEngine(flags) {
  const seed = resolvePaths({ dshHome: flags.home, dataDir: flags['data-dir'] })
  const config = loadConfig(seed.dataDir)
  const paths = resolvePaths({ ...config, dshHome: flags.home || config.dshHome, dataDir: flags['data-dir'] || config.dataDir })
  const engine = new Engine({ paths, config, log: () => {} })
  activeEngine = engine
  return engine
}

const HELP = `dsh-cloud-recover — ~/.dsh 快照备份与恢复（DSH 未启动时也能用）

用法：dsh-cloud-recover <命令> [选项]

命令：
  list                         列出本地与云端快照（默认命令）
  backup [--no-upload]         立刻做一份快照，默认按配置上传云端
  upload --id <快照>           把一份已存在的本地快照补传到云端（不新建快照）
  verify --id <快照>           从云端下载、解密并逐 blob 校验（等同侧栏"下载校验"）
  restore --id <快照> [--apply] [--yes] [--acknowledge-active]
                               默认 dry-run；--apply 会覆盖当前 DSH 状态，
                               必须同时给 --yes 才会执行。
                               若有会话在最近 N 分钟内仍在写入，服务端会拒绝（409），
                               确认要覆盖时加 --acknowledge-active
  repair --id <快照> [--apply] [--older-than <ISO>]
                               修复"用失传 salt 封住的"云端 blob：用本机文件内容
                               重新加密覆盖。默认 dry-run；--older-than 限定只检查
                               某个时刻之前上传的 blob（大幅加速）
  materialize --id <快照> [--out <file.tar.gz>]
                               把快照重组成可直接解开的 tar.gz
  logs [--lines 200]           打印插件日志尾部
  help                         显示本帮助

选项：
  --where <cloud|local>        快照来源（verify/restore 默认 cloud）
  --data-dir <路径>            覆盖插件数据目录（默认 %USERPROFILE%\\dsh-cloud-recover）
  --home <路径>                覆盖 DSH 目录（默认 $DSH_HOME 或 ~/.dsh）
`

async function main() {
  const { flags, positional } = parseArgs(process.argv.slice(2))
  const command = positional[0] || 'list'
  if (command === 'help' || flags.help) {
    console.log(HELP)
    return
  }
  const engine = makeEngine(flags)
  const store = engine.paths.dataDir
  console.log('数据目录：' + store)
  console.log('DSH 目录：' + engine.paths.home)

  if (command === 'list') {
    if (!existsSync(store)) {
      console.log('数据目录不存在，插件尚未运行过')
      return
    }
    const local = engine.localSnapshots()
    printSnapshots('本地快照', local)
    const cloud = await engine.cloudSnapshots()
    if (!cloud.ok) console.log('\n云端快照：不可用（' + cloud.error + '）')
    else printSnapshots('云端快照', cloud.items)
    const status = engine.scheduler.describe()
    console.log('\n自动备份：' + (status.scheduleEnabled ? '每天 ' + status.backupTime : '已关闭') +
      (status.nextRunAt ? '，下次 ' + new Date(status.nextRunAt).toLocaleString() : ''))
    return
  }

  if (command === 'backup') {
    const id = engine.startBackup({ kind: 'manual', upload: flags['no-upload'] ? false : undefined })
    console.log('已启动备份任务 ' + id + '，等待完成…')
    const result = await waitJob(engine)
    console.log('快照：' + result?.snapshot?.id + '（' + result?.snapshot?.files + ' 个文件，' + formatBytes(result?.snapshot?.bytes) + '）')
    if (result?.upload) console.log('云端：新传 ' + result.upload.uploaded + ' 个 blob，跳过 ' + result.upload.skipped)
    return
  }

  if (!flags.id) throw new Error(command + ' 需要 --id <snapshot>')

  if (command === 'upload') {
    const jobId = engine.startUpload({ id: flags.id })
    console.log('已启动补传任务 ' + jobId + '，等待完成…')
    const result = await waitJob(engine, true)
    console.log('\n补传：' + result?.snapshot?.id + '（新传 ' + result?.upload?.uploaded + ' 个 blob，跳过 ' + result?.upload?.skipped + '）')
    return
  }

  if (command === 'verify') {
    engine.startRestore({ id: flags.id, where: flags.where ?? 'cloud', mode: 'dry-run', verify: true })
    const result = await waitJob(engine, true)
    console.log(JSON.stringify(result, null, 2))
    if (result?.missing?.length) process.exitCode = 2
    return
  }

  if (command === 'restore') {
    const apply = Boolean(flags.apply)
    if (apply && !flags.yes) {
      console.error('apply 模式会在没有 --yes 时拒绝执行：确认要覆盖当前 DSH 状态时再加 --yes')
      process.exitCode = 2
      return
    }
    engine.startRestore({
      id: flags.id,
      where: flags.where ?? 'cloud',
      mode: apply ? 'apply' : 'dry-run',
      confirm: apply ? 'RESTORE' : '',
      acknowledgeActiveSessions: flags['acknowledge-active'] === true,
    })
    const result = await waitJob(engine, true)
    console.log(JSON.stringify(result, null, 2))
    if (apply) console.log('\n回填完成，请完全退出并重启 DSH。')
    return
  }

  if (command === 'repair') {
    if (!flags.id) throw new Error('repair 需要 --id <快照 id>')
    const olderThanMs = flags['older-than'] ? Date.parse(String(flags['older-than'])) : 0
    const mode = flags.apply ? 'apply' : 'dry-run'
    const job = engine.startRepair({
      id: flags.id,
      where: flags.where ?? 'cloud',
      mode,
      olderThanMs: Number.isFinite(olderThanMs) ? olderThanMs : 0,
    })
    const result = await waitJob(engine, job)
    console.log('检查 ' + result.checked + ' 个 blob，损坏 ' + result.broken.length +
      '，已修复 ' + result.repaired.length + '，无法修复 ' + result.unrepairable.length)
    for (const line of result.unrepairable.slice(0, 20)) console.log('  无法修复：' + line)
    if (mode !== 'apply') console.log('这是 dry-run；确认后加 --apply 才会覆盖云端 blob。')
    engine.closeSharedTransport()
    return
  }

  if (command === 'materialize') {
    const result = await engine.materialize({ id: flags.id, outPath: flags.out })
    console.log('已导出：' + result.path + '（' + formatBytes(result.bytes) + '，' + result.files + ' 个文件）')
    return
  }

  if (command === 'logs') {
    for (const line of engine.logs(Number(flags.lines ?? 200))) console.log(line)
    return
  }

  console.error('未知命令：' + command)
  process.exitCode = 2
}

function waitJob(engine, verbose = false) {
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      const job = engine.job
      if (!job) return
      if (verbose && job.state === 'running') process.stdout.write('\r' + job.phase + ' ' + job.percent + '% ' + job.message + '   ')
      if (job.state === 'done') {
        clearInterval(timer)
        resolve(job.result)
      }
      if (job.state === 'failed') {
        clearInterval(timer)
        reject(new Error(job.error))
      }
    }, 500)
  })
}

main()
  .catch((error) => {
    console.error('失败：' + error.message)
    if (error.code === 'ACTIVE_SESSIONS') console.error('提示：确认要覆盖时加 --acknowledge-active')
    process.exitCode = 1
  })
  .finally(() => {
    // 关掉共享 SSH 连接（list/knownSalts 等会留下它），再退出。
    try { activeEngine?.closeSharedTransport() } catch {}
    // 留一个 tick 让 stdout  flush，再按已设置的退出码结束（verify 缺 blob=2 等）。
    setImmediate(() => process.exit(process.exitCode || 0))
  })
