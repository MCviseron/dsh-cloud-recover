/** Daily scheduler: one local-time slot per day, with catch-up after a late start. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { nextRunAt, slotDue } from './config.js'
import { isoLocal } from './util.js'

export class Scheduler {
  constructor({ dataDir, getConfig, onRun, log = () => {} }) {
    this.dataDir = dataDir
    this.statePath = join(dataDir, 'state.json')
    this.getConfig = getConfig
    this.onRun = onRun
    this.log = log
    this.timer = null
    this.running = false
    this.state = this.#read()
  }

  #read() {
    if (!existsSync(this.statePath)) return { lastRunAt: 0, lastResult: null }
    try {
      const parsed = JSON.parse(readFileSync(this.statePath, 'utf8'))
      return { lastRunAt: Number(parsed.lastRunAt) || 0, lastResult: parsed.lastResult ?? null }
    } catch {
      return { lastRunAt: 0, lastResult: null }
    }
  }

  #write() {
    try {
      writeFileSync(this.statePath, JSON.stringify({ ...this.state, updatedAt: isoLocal() }, null, 2) + '\n', 'utf8')
    } catch (error) {
      this.log('写入调度状态失败：' + error.message)
    }
  }

  describe(now = Date.now()) {
    const config = this.getConfig()
    return {
      scheduleEnabled: Boolean(config.scheduleEnabled),
      backupTime: config.backupTime,
      nextRunAt: config.scheduleEnabled ? nextRunAt(config, now) : null,
      lastRunAt: this.state.lastRunAt || null,
      lastResult: this.state.lastResult,
      catchUp: Boolean(config.catchUp),
    }
  }

  record(result) {
    this.state.lastRunAt = Date.now()
    this.state.lastResult = result
    this.#write()
  }

  async tick() {
    const config = this.getConfig()
    if (!config.enabled || !config.scheduleEnabled) return
    // 上一轮还在跑（大上传可能十几分钟）时不要再起一次：否则每分钟都会撞上
    // "已有任务在运行"，日志里堆满假错误。
    if (this.running) return
    const due = config.catchUp
      ? slotDue(config, this.state.lastRunAt)
      : slotDue(config, Math.max(this.state.lastRunAt, Date.now() - 60000))
    if (!due) return
    this.log('到达自动备份时间 ' + config.backupTime)
    this.running = true
    try {
      const result = await this.onRun()
      this.record({ ok: true, at: isoLocal(), snapshot: result?.snapshot?.id ?? result?.manifest?.id ?? null, kind: 'auto' })
    } catch (error) {
      this.log('自动备份失败：' + error.message)
      this.record({ ok: false, at: isoLocal(), error: error.message, kind: 'auto' })
    } finally {
      this.running = false
    }
  }

  start() {
    if (this.timer) return
    this.timer = setInterval(() => {
      this.tick().catch((error) => this.log('调度异常：' + error.message))
    }, 60000)
    this.timer.unref?.()
    setTimeout(() => {
      this.tick().catch((error) => this.log('启动补跑异常：' + error.message))
    }, 15000).unref?.()
    this.log('调度器已启动：每天 ' + this.getConfig().backupTime)
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }
}
