#!/usr/bin/env node
// 插件市场索引门禁：按 DSH 自带的「格式 1」校验器规则检查根目录 index.json。
//
// 目的：索引写坏时市场页只会说「此索引的格式无效」，看不出是哪一条；这个脚本
// 直接报出 JSON 路径与原因。规则按 @deepseek-ai/dsh-plugin-market-index 的
// parseMarketIndex 对齐（format/format 1、插件名唯一、SemVer 精确、40 位小写
// commit、时间戳区间、分类与标签必须先在 metadata 里声明）。
//
// 退出码：0 通过，1 有问题。

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const FILE = join(ROOT, 'index.json')

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/
const SHA = /^[0-9a-f]{40}$/

const problems = []
const fail = (path, reason) => problems.push(`${path} ${reason}`)

function text(value, path, { optional = false } = {}) {
  if (value === undefined || value === null) {
    if (!optional) fail(path, '必须是文字或 {en, …}')
    return
  }
  if (typeof value === 'string') return
  if (typeof value === 'object' && typeof value.en === 'string' && Object.values(value).every((v) => typeof v === 'string')) return
  fail(path, '必须是文字或 {en, …}')
}

function declared(id, path, declarations) {
  if (typeof id !== 'string' || id.length === 0) fail(path, '必须是字符串')
  else if (!Object.hasOwn(declarations, id)) fail(path, `引用了未声明的 id ${JSON.stringify(id)}`)
}

let doc
try {
  doc = JSON.parse(readFileSync(FILE, 'utf8'))
} catch (error) {
  console.error(`index.json 不是合法 JSON：${String(error?.message ?? error)}`)
  process.exit(1)
}

if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
  console.error('index.json 顶层必须是对象')
  process.exit(1)
}
if (doc.format !== 1) fail('$.format', '必须是 1')

text(doc.title, '$.title')
text(doc.description, '$.description', { optional: true })

const meta = doc.metadata ?? {}
if (typeof meta !== 'object' || meta === null) fail('$.metadata', '必须是对象')
const categories = meta.categories ?? {}
const labels = meta.labels ?? {}
for (const [id, entry] of Object.entries(categories)) text(entry?.title, `$.metadata.categories.${id}.title`)
for (const [id, entry] of Object.entries(labels)) text(entry?.title, `$.metadata.labels.${id}.title`)

if (!Array.isArray(doc.plugins)) fail('$.plugins', '必须是数组')
else {
  const seen = new Set()
  doc.plugins.forEach((plugin, index) => {
    const at = `$.plugins[${index}]`
    if (plugin === null || typeof plugin !== 'object') return fail(at, '必须是对象')
    if (typeof plugin.name !== 'string' || plugin.name.length === 0) fail(`${at}.name`, '必须是包名')
    else if (seen.has(plugin.name)) fail(`${at}.name`, `重复了 ${plugin.name}`)
    else seen.add(plugin.name)

    text(plugin.title, `${at}.title`, { optional: true })
    text(plugin.description, `${at}.description`, { optional: true })

    const pluginMeta = plugin.metadata ?? {}
    for (const id of [].concat(pluginMeta.category ?? [])) declared(id, `${at}.metadata.category`, categories)
    for (const id of [].concat(pluginMeta.labels ?? [])) declared(id, `${at}.metadata.labels`, labels)

    const versions = plugin.versions
    if (!Array.isArray(versions) || versions.length === 0) return fail(`${at}.versions`, '必须是非空数组')
    const seenVersions = new Set()
    versions.forEach((version, position) => {
      const vat = `${at}.versions[${position}]`
      if (typeof version?.version !== 'string' || !SEMVER.test(version.version)) fail(`${vat}.version`, '必须是精确的 SemVer')
      else if (seenVersions.has(version.version)) fail(`${vat}.version`, `重复了 ${version.version}`)
      else seenVersions.add(version.version)

      const stamp = version?.publishTimestamp
      if (!Number.isInteger(stamp) || stamp < 0 || stamp >= 1e11) fail(`${vat}.publishTimestamp`, '必须是 Unix 秒整数且小于 10^11')

      const source = version?.source
      if (source === null || typeof source !== 'object') return fail(`${vat}.source`, '必须是对象')
      if (source.type === 'git') {
        if (typeof source.url !== 'string' || !/^https:\/\//.test(source.url)) fail(`${vat}.source.url`, '必须是 https 仓库地址')
        if (typeof source.commit !== 'string' || !SHA.test(source.commit)) fail(`${vat}.source.commit`, '必须是 40 位小写 commit SHA')
        if (source.path !== undefined && typeof source.path !== 'string') fail(`${vat}.source.path`, '必须是相对 POSIX 目录')
      } else if (source.type === 'npm') {
        if (source.registry !== undefined && typeof source.registry !== 'string') fail(`${vat}.source.registry`, '必须是字符串')
      } else fail(`${vat}.source.type`, '必须是 git 或 npm')
    })
  })
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`✗ ${problem}`)
  console.error(`\nindex.json 不合格：${problems.length} 处`)
  process.exit(1)
}

console.log(`index.json 合格：format ${doc.format} · ${doc.plugins.length} 个插件 · ${doc.plugins.reduce((n, p) => n + p.versions.length, 0)} 个版本`)