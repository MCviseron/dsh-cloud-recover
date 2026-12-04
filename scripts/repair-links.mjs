#!/usr/bin/env node
/**
 * Repair pnpm `link:` entries on Windows.
 *
 * pnpm can rewrite a `link:D:/...` dependency into a symlink whose target is
 * resolved relative to the profile directory ("<profile>/D:/..."), which silently
 * breaks every plugin installed that way. This script re-creates each broken
 * entry as a junction pointing at the real directory.
 *
 *   node scripts/repair-links.mjs [--profile <dir>] [--dry-run]
 */
import { existsSync, lstatSync, readFileSync, symlinkSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const argv = process.argv.slice(2)
const profileFlag = argv.indexOf('--profile')
const dryRun = argv.includes('--dry-run')
const profile = profileFlag >= 0 ? argv[profileFlag + 1] : join(homedir(), '.dsh', 'profiles', 'desktop')

const pkg = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'))
let repaired = 0
let checked = 0

for (const [name, spec] of Object.entries(pkg.dependencies ?? {})) {
  if (!String(spec).startsWith('link:')) continue
  checked += 1
  const target = String(spec).slice(5).replace(/\//g, '\\')
  const linkPath = join(profile, 'node_modules', name)
  if (existsSync(linkPath)) {
    console.log('ok        ' + name)
    continue
  }
  console.log((dryRun ? 'would fix ' : 'fixing    ') + name + ' -> ' + target)
  if (dryRun) continue
  try {
    if (lstatSync(linkPath, { throwIfNoEntry: false })) unlinkSync(linkPath)
  } catch {}
  symlinkSync(target, linkPath, 'junction')
  repaired += 1
  console.log('          exists=' + existsSync(linkPath))
}

console.log('\n检查 ' + checked + ' 个 link: 依赖，修复 ' + repaired + ' 个。profile=' + profile)
