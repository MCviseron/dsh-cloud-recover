/**
 * Host half entry. Wires the engine to Cordis, starts the daily scheduler and the
 * loopback control API the browser half talks to.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_CONFIG, loadConfig, mergeConfig, resolvePaths, sanitise, saveConfig } from './config.js'
import { Engine, PLUGIN_VERSION } from './engine.js'
import { createControlServer } from './server.js'

export const name = 'dsh-cloud-recover'
/** 版本号唯一来源：package.json（经 engine.js 导出）。 */
export const version = PLUGIN_VERSION
export { DEFAULT_CONFIG }

function buildRoutes(engine) {
  return {
    'GET /status': () => engine.status(),
    'GET /config': () => ({ config: engine.redactedConfig() }),
    'PUT /config': ({ body }) => {
      const next = mergeConfig(engine.getConfig(), body?.config ?? body)
      saveConfig(engine.paths.configDir, next)
      engine.applyConfig(next)
      engine.log('配置已更新')
      return { config: engine.redactedConfig() }
    },
    'POST /datadir': ({ body }) => engine.migrateDataDir(body?.path),
    'GET /snapshots': () => engine.snapshotList(),
    'POST /backup': ({ body }) => ({ jobId: engine.startBackup({ kind: body?.kind ?? 'manual', upload: body?.upload }) }),
    'POST /upload': ({ body }) => ({ jobId: engine.startUpload({ id: body?.id }) }),
    'POST /snapshots/delete': ({ body }) => ({ deleted: engine.deleteSnapshot({ id: body?.id, where: body?.where ?? 'local' }) }),
    'POST /restore': ({ body }) => ({
      jobId: engine.startRestore({
        id: body?.id,
        where: body?.where ?? 'cloud',
        mode: body?.mode === 'apply' ? 'apply' : 'dry-run',
        confirm: body?.confirm ?? '',
        passphrase: body?.passphrase ?? '',
        verify: body?.verify !== false,
      }),
    }),
    'GET /job': () => ({ job: engine.job }),
    'POST /job/cancel': ({ body }) => ({ job: engine.cancelJob(body?.reason) }),
    'POST /repair': ({ body }) => ({ jobId: engine.startRepair({ id: String(body?.id ?? ''), where: body?.where === 'local' ? 'local' : 'cloud', mode: body?.mode === 'apply' ? 'apply' : 'dry-run', olderThanMs: Number(body?.olderThanMs) || 0, passphrase: String(body?.passphrase ?? '') }).id }),
    'POST /system/restart': async ({ body }) => ({ ok: true, ...await engine.restartDsh({ delaySeconds: Number(body?.delaySeconds) || 2 }) }),
    'GET /policy': async () => engine.cloudPolicyView(),
    'PUT /policy': async ({ body }) => engine.setCloudPolicy({
      cloudRetention: body?.cloudRetention,
      graceMinutes: body?.graceMinutes,
      expectedVersion: body?.expectedVersion,
    }),
    'POST /materialize': ({ body }) => engine.materialize({ id: body?.id, outPath: body?.outPath }),
    'GET /keypair': () => engine.keyInfo(),
    'POST /keypair/rotate': () => engine.ensureKeypair(true),
    'POST /remote/test': ({ body }) => engine.remoteTest(body?.remote),
    'GET /logs': ({ query }) => ({ lines: engine.logs(query.get('lines') ?? 200) }),
  }
}

export function apply(ctx, rawConfig = {}) {
  const seedPaths = resolvePaths({ dshHome: rawConfig.dshHome, dataDir: rawConfig.dataDir, configDir: rawConfig.configDir, profile: rawConfig.profile })
  const firstRun = !existsSync(join(seedPaths.configDir, 'config.json'))
  let config = loadConfig(seedPaths.configDir)
  if (firstRun) {
    config = sanitise({ ...config, ...rawConfig })
    saveConfig(seedPaths.configDir, config)
  }

  const log = (message) => console.log('[dsh-cloud-recover] ' + message)
  if (config.enabled === false) {
    log('disabled by config')
    return
  }

  const paths = resolvePaths(config)
  const engine = new Engine({ paths, config, log })

  try {
    engine.ensureKeypair()
  } catch (error) {
    log('密钥准备失败：' + error.message)
  }
  engine.start()

  const port = Number(process.env.DCR_PORT || config.port)
  const control = createControlServer({
    port,
    getToken: () => engine.getConfig().token,
    routes: buildRoutes(engine),
    log,
  })

  control.listen().then(
    (address) => log('控制 API 监听 http://127.0.0.1:' + address.port + '，数据目录 ' + paths.dataDir),
    (error) => log('控制 API 启动失败（端口 ' + port + '）：' + error.message),
  )

  const dispose = () => {
    engine.stop()
    control.close()
  }
  if (typeof ctx.effect === 'function') ctx.effect(() => dispose)
  else if (typeof ctx.on === 'function') ctx.on('dispose', dispose)
}

export { Engine }
