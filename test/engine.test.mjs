/**
 * End-to-end engine test on a throwaway DSH home: snapshot → dedupe → materialise
 * → verify → apply. Nothing here touches a real ~/.dsh.
 */
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { sanitise } from '../lib/config.js'
import { sha256Buffer } from '../lib/crypto.js'
import { Engine } from '../lib/engine.js'

function buildHome() {
  const root = mkdtempSync(join(tmpdir(), 'dcr-home-'))
  const home = join(root, '.dsh')
  const write = (rel, body) => {
    const abs = join(home, rel)
    mkdirSync(join(abs, '..'), { recursive: true })
    writeFileSync(abs, body)
  }
  write('sessions/--ws-one--/sess-1/session.v4.jsonl.zstd', Buffer.from('zstd-1'.repeat(200)))
  write('sessions/--ws-one--/sess-2/session.v4.jsonl.zstd', Buffer.from('zstd-2'.repeat(200)))
  write('sessions/--ws-two--/sess-3/session.v4.jsonl.zstd', Buffer.from('zstd-3'.repeat(200)))
  write('storages/workspace.json', JSON.stringify({ workspaces: 2 }))
  write('storages/schedule.json', JSON.stringify({ unit: { name: 'schedule' }, tables: { tasks: { a: {}, b: {}, c: {} } } }))
  write('profiles/desktop/package.json', JSON.stringify({ dependencies: { 'dsh-a': '1', 'dsh-b': '2' }, dsh: { profile: { bundles: ['x'] } } }))
  write('profiles/desktop/cordis.patch.yml', '- insert: []\n')
  write('profiles/desktop/node_modules/junk/index.js', 'module.exports = 1\n')
  write('.credentials.yaml', 'token: secret\n')
  write('task-board/board.json', '{"items":[]}\n')
  return { root, home, dataDir: join(root, 'data') }
}

const config = sanitise({
  scheduleEnabled: false,
  uploadEnabled: false,
  localRetention: 5,
  scopes: { sessions: true, storages: true, profilesConfig: true, rootFiles: true, credentials: true, pluginData: true, attachments: false, skins: false, nodeModules: false, runtimes: false },
})

function waitJob(engine) {
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      const job = engine.job
      if (!job) return
      if (job.state === 'done') {
        clearInterval(timer)
        resolve(job.result)
      } else if (job.state === 'failed') {
        clearInterval(timer)
        reject(new Error(job.error))
      }
    }, 50)
  })
}

test('snapshot, dedupe, materialise, verify and apply on a fixture home', async () => {
  const fixture = buildHome()
  try {
    const engine = new Engine({ paths: { home: fixture.home, dataDir: fixture.dataDir, profile: 'desktop' }, config, log: () => {} })

    engine.startBackup({ kind: 'manual', upload: false })
    const first = await waitJob(engine)
    const id = first.snapshot.id
    assert.match(id, /^snap-\d{8}-\d{6}/)
    assert.equal(first.snapshot.sessions, 3)
    assert.equal(first.snapshot.tasks, 3)
    assert.equal(first.snapshot.plugins, 2)
    assert.equal(first.snapshot.workspaces, 2)

    const manifest = engine.store.readManifest(id)
    const paths = manifest.files.map((entry) => entry.p)
    assert.ok(paths.includes('sessions/--ws-one--/sess-1/session.v4.jsonl.zstd'), 'session file captured')
    assert.ok(paths.includes('storages/schedule.json'), 'automation tasks captured')
    assert.ok(paths.includes('.credentials.yaml'), 'credentials captured when enabled')
    assert.ok(!paths.some((p) => p.includes('node_modules')), 'node_modules excluded by default')
    assert.ok(!paths.some((p) => p.startsWith('data/')), 'plugin data dir never backs itself up')

    // A second run must reuse every blob it already holds.
    engine.startBackup({ kind: 'manual', upload: false })
    const second = await waitJob(engine)
    const reusedManifest = engine.store.readManifest(second.snapshot.id)
    assert.equal(reusedManifest.totals.newBlobs, 0)
    assert.equal(reusedManifest.totals.reusedBlobs, manifest.files.length)
    assert.equal(engine.localSnapshots().length, 2)

    // materialise → a real tar.gz listing must contain a session path.
    const exported = await engine.materialize({ id })
    const listing = execFileSync('tar', ['-tzf', exported.path], { encoding: 'utf8' })
    assert.match(listing, /sessions\/--ws-one--\/sess-1\/session\.v4\.jsonl\.zstd/)
    assert.ok(exported.bytes > 0)

    // dry-run verification against the local store.
    engine.startRestore({ id, where: 'local', mode: 'dry-run', verify: true })
    const verified = await waitJob(engine)
    assert.equal(verified.missing.length, 0)
    assert.equal(verified.verified, verified.blobs)

    // apply: delete a file, restore it, and require a pre-restore safety snapshot.
    const victim = join(fixture.home, 'storages', 'schedule.json')
    rmSync(victim)
    assert.equal(existsSync(victim), false)
    engine.startRestore({ id, where: 'local', mode: 'apply', confirm: 'RESTORE' })
    const applied = await waitJob(engine)
    assert.equal(applied.restartRequired, true)
    assert.ok(applied.preRestoreSnapshot)
    assert.ok(existsSync(victim), 'file came back')
    assert.match(readFileSync(victim, 'utf8'), /"tasks"/)
    assert.equal(applied.failedCount, 0)
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('a session file appended during the snapshot keeps hash == stored bytes', async () => {
  const fixture = buildHome()
  try {
    const engine = new Engine({ paths: { home: fixture.home, dataDir: fixture.dataDir, profile: 'desktop' }, config, log: () => {} })
    const live = join(fixture.home, 'sessions', '--ws-one--', 'sess-1', 'session.v4.jsonl.zstd')
    writeFileSync(live, Buffer.alloc(256 * 1024, 3))
    let writing = true
    const appender = setInterval(() => {
      if (!writing) return
      try {
        appendFileSync(live, Buffer.alloc(64 * 1024, 9))
      } catch {}
    }, 2)
    try {
      engine.startBackup({ kind: 'manual', upload: false })
      const result = await waitJob(engine)
      const manifest = engine.store.readManifest(result.snapshot.id)
      const entry = manifest.files.find((item) => item.p.endsWith('sess-1/session.v4.jsonl.zstd'))
      assert.ok(entry, 'the live file is still part of the snapshot')
      assert.ok(manifest.files.length > 0)
      for (const item of manifest.files) {
        const stored = engine.store.readBlob(item.h)
        assert.equal(stored.length, item.s, 'recorded size matches stored bytes: ' + item.p)
        assert.equal(sha256Buffer(stored), item.h, 'recorded hash matches stored bytes: ' + item.p)
      }
    } finally {
      writing = false
      clearInterval(appender)
    }
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('data directory can be migrated without losing or deleting the source', async () => {
  const fixture = buildHome()
  const moved = fixture.root + '-moved'
  try {
    const engine = new Engine({ paths: { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }, config, log: () => {} })
    engine.startBackup({ kind: 'manual', upload: false })
    const result = await waitJob(engine)
    assert.equal(engine.store.listManifests().length, 1)
    const summary = engine.migrateDataDir(moved)
    assert.equal(summary.restartRequired, true)
    assert.equal(summary.oldKept, true)
    assert.ok(summary.copied.includes('local'))
    assert.ok(existsSync(join(moved, 'local', 'snapshots', result.snapshot.id + '.json')), 'manifest copied')
    assert.ok(existsSync(join(fixture.dataDir, 'local', 'snapshots', result.snapshot.id + '.json')), 'source kept')
    assert.equal(engine.getConfig().dataDir, moved)
    assert.throws(() => engine.migrateDataDir(join(fixture.home, 'inside')), /不能放在/)
    assert.throws(() => engine.migrateDataDir(moved), /已有|相同/)
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
    rmSync(moved, { recursive: true, force: true })
  }
})

test('emergency guard reports a sudden loss and stays silent when disabled', () => {
  const fixture = buildHome()
  try {
    const engine = new Engine({ paths: { home: fixture.home, configDir: fixture.dataDir, dataDir: fixture.dataDir, profile: 'desktop' }, config, log: () => {} })
    // A baseline manifest claiming the pre-loss state.
    engine.store.writeManifest({
      id: 'snap-20260101-000000', createdAtMs: Date.now() - 86400000, createdAt: '2026-01-01T00:00:00.000+08:00',
      files: [], stats: { files: 1, bytes: 1, sessions: 251, plugins: 18, tasks: 10 },
    })
    engine.applyConfig({ ...config, emergencyGuard: false })
    assert.equal(engine.guardTick(), null, 'disabled guard does nothing')

    engine.applyConfig({ ...config, emergencyGuard: true })
    rmSync(join(fixture.home, 'sessions'), { recursive: true, force: true })
    rmSync(join(fixture.home, 'profiles', 'desktop', 'package.json'))
    const state = engine.guardTick()
    assert.ok(state, 'guard fired')
    assert.ok(state.reasons.length >= 2, 'sessions and profile both reported: ' + JSON.stringify(state.reasons))
    assert.equal(state.baselineId, 'snap-20260101-000000')
    assert.equal(engine.guardTick(), null, 'rate limited for 30 minutes')
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
})

test('apply without the RESTORE confirmation is refused', () => {
  const engine = new Engine({
    paths: { home: join(tmpdir(), 'dcr-none'), dataDir: join(tmpdir(), 'dcr-none-data'), profile: 'desktop' },
    config,
    log: () => {},
  })
  assert.throws(() => engine.startRestore({ id: 'snap-x', where: 'local', mode: 'apply', confirm: '' }), /RESTORE/)
})
