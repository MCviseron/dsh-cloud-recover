/**
 * DSH state inspection and content-set scanning.
 * The content set is defined by include/exclude rules, not by a hardcoded list of
 * this machine's directories (see docs/CONTRACT.md §2 scopes).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

const ROOT_FILE = /\.(json|ya?ml|imported|bak|lock)$/i
const CREDENTIALS = '.credentials.yaml'
/** Reinstallable or cache-only: never part of the default set. */
const EXCLUDED_ALWAYS = new Set(['cache', 'dsh-runtimes', 'win-bash'])
/** Media blobs: opt-in through scopes.attachments / scopes.skins. */
const MEDIA_DIRS = new Set(['attachments', 'skin-center', 'skins'])
const SCOPE_DIRS = new Set(['sessions', 'storages', 'profiles'])

function toRel(home, abs) {
  return relative(home, abs).split(sep).join('/')
}

function walk(dir, onFile, skipDir) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (skipDir && skipDir(entry.name, abs)) continue
      walk(abs, onFile, skipDir)
      continue
    }
    if (!entry.isFile()) continue
    let info
    try {
      info = statSync(abs)
    } catch {
      continue
    }
    onFile(abs, info)
  }
}

/**
 * Files covered by the configured scopes, newest stat first is not required —
 * the manifest keeps its own order.
 */
export function collectFiles(paths, config, log = () => {}) {
  const { home, dataDir } = paths
  const scopes = config.scopes ?? {}
  const files = []
  const seen = new Set()
  const dataRel = toRel(home, dataDir)

  const add = (abs, info) => {
    const rel = toRel(home, abs)
    if (seen.has(rel)) return
    if (rel === dataRel || rel.startsWith(dataRel + '/')) return
    seen.add(rel)
    files.push({ rel, abs, size: info.size, mtimeMs: info.mtimeMs })
  }
  const addTree = (absDir, skipDir) => {
    if (!existsSync(absDir)) return
    walk(absDir, add, skipDir)
  }

  if (scopes.sessions) addTree(join(home, 'sessions'))
  if (scopes.storages) addTree(join(home, 'storages'))

  if (scopes.profilesConfig || scopes.nodeModules) {
    const profileRoot = join(home, 'profiles', paths.profile)
    addTree(profileRoot, (name) => name === 'node_modules' && !scopes.nodeModules)
  }

  if (scopes.rootFiles) {
    let entries = []
    try {
      entries = readdirSync(home, { withFileTypes: true })
    } catch {
      entries = []
    }
    for (const entry of entries) {
      if (!entry.isFile()) continue
      if (entry.name === CREDENTIALS) continue
      if (!ROOT_FILE.test(entry.name) && entry.name !== '.anonymous-user-id') continue
      const abs = join(home, entry.name)
      try {
        add(abs, statSync(abs))
      } catch {}
    }
  }

  if (scopes.credentials) {
    const abs = join(home, CREDENTIALS)
    if (existsSync(abs)) add(abs, statSync(abs))
  }

  if (scopes.pluginData) {
    let entries = []
    try {
      entries = readdirSync(home, { withFileTypes: true })
    } catch {
      entries = []
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (SCOPE_DIRS.has(entry.name) || MEDIA_DIRS.has(entry.name) || EXCLUDED_ALWAYS.has(entry.name)) continue
      addTree(join(home, entry.name))
    }
  }

  if (scopes.attachments) addTree(join(home, 'attachments'))
  if (scopes.skins) {
    addTree(join(home, 'skin-center'))
    addTree(join(home, 'skins'))
  }
  if (scopes.runtimes) addTree(join(home, 'dsh-runtimes'))

  log('扫描到 ' + files.length + ' 个文件')
  return files
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/** Counts shown in the sidebar and embedded in every manifest. */
export function inspectDsh(paths) {
  const { home, profile } = paths
  const sessionsDir = join(home, 'sessions')
  let sessions = 0
  let workspaces = 0
  try {
    workspaces = readdirSync(sessionsDir, { withFileTypes: true }).filter((e) => e.isDirectory()).length
  } catch {}
  walk(sessionsDir, (abs) => {
    if (abs.endsWith('.zstd') || abs.endsWith('.jsonl')) sessions += 1
  })

  const pkg = readJson(join(home, 'profiles', profile, 'package.json')) ?? {}
  const plugins = Object.keys(pkg.dependencies ?? {}).length
  const bundles = Array.isArray(pkg.dsh?.profile?.bundles) ? pkg.dsh.profile.bundles.length : 0

  const schedule = readJson(join(home, 'storages', 'schedule.json')) ?? {}
  const tasks = Object.keys(schedule.tables?.tasks ?? {}).length

  return { sessions, workspaces, plugins, bundles, tasks }
}

/** Sessions whose transcript was written within `windowMs` — i.e. in use right now. */
export function countActiveSessions(paths, windowMs = 10 * 60 * 1000, now = Date.now()) {
  const sessionsDir = join(paths.home, 'sessions')
  let active = 0
  let newest = 0
  walk(sessionsDir, (abs, info) => {
    if (!abs.endsWith('.zstd') && !abs.endsWith('.jsonl')) return
    const age = now - info.mtimeMs
    if (age <= windowMs) active += 1
    if (info.mtimeMs > newest) newest = info.mtimeMs
  })
  return { active, newestMs: newest }
}

/** Scopes that ended up contributing at least one file, in contract order. */
export function activeScopes(files) {
  const order = ['sessions', 'storages', 'profilesConfig', 'rootFiles', 'credentials', 'pluginData', 'attachments', 'skins', 'nodeModules', 'runtimes']
  const present = new Set()
  for (const file of files) {
    const top = file.rel.split('/')[0]
    if (top === 'sessions') present.add('sessions')
    else if (top === 'storages') present.add('storages')
    else if (top === 'profiles') present.add(file.rel.includes('/node_modules/') ? 'nodeModules' : 'profilesConfig')
    else if (top === CREDENTIALS) present.add('credentials')
    else if (MEDIA_DIRS.has(top) || top === 'attachments') present.add(top === 'attachments' ? 'attachments' : 'skins')
    else if (top === 'dsh-runtimes') present.add('runtimes')
    else if (!file.rel.includes('/')) present.add('rootFiles')
    else present.add('pluginData')
  }
  return order.filter((name) => present.has(name))
}
