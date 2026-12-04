#!/usr/bin/env node
/**
 * lib/client.js 的发布前体检：它由 DSH 的浏览器模块加载器直接执行，没有打包步骤，
 * 所以依赖、外壳、样式注入方式都必须守住，否则线上是白屏而不是构建失败。
 */
import { readFileSync } from 'node:fs'

const file = process.argv[2] ?? 'lib/client.js'
const text = readFileSync(file, 'utf8')
const problems = []

if (!text.includes('window.__ModuleLoader__.load')) problems.push('缺少 window.__ModuleLoader__.load 外壳')

const requires = [...text.matchAll(/require\(\s*(["'])([^"']+)\1\s*\)/g)].map((match) => match[2])
const foreign = requires.filter((name) => name !== 'react')
if (foreign.length > 0) problems.push('引入了额外依赖：' + foreign.join(', '))
if (!requires.includes('react')) problems.push('没有 require("react")')

if (/h\(\s*["']style["']|createElement\(\s*["']style["']/.test(text)) problems.push('不得创建 <style> 元素（宿主不在同一作用域）')

const registrations = (text.match(/ctx\.slots\.register/g) ?? []).length
if (registrations === 0) problems.push('没有注册任何槽位')
if (!text.includes('ctx.slots.inject')) problems.push('没有通过 ctx.slots.inject 注册')

if (/export\s+default/.test(text)) problems.push('浏览器半身不应使用 ESM export')

if (problems.length > 0) {
  for (const problem of problems) console.error('::error::' + problem)
  console.error(file + ' 体检未通过')
  process.exit(1)
}

console.log(file + ' 体检通过：requires=' + JSON.stringify([...new Set(requires)]) + ' · 槽位注册 ' + registrations + ' 处')
