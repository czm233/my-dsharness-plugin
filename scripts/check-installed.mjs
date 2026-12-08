#!/usr/bin/env node
// 检查本机 DSH profile 是否装齐了本仓库的全部插件。
// 退出码：0 = 装齐且版本一致；1 = 有缺失/不一致；2 = 找不到 profile 或仓库元数据。
//
// 用法：
//   node scripts/check-installed.mjs            # 人类可读表格
//   node scripts/check-installed.mjs --json     # 机器可读
//   DSH_PROFILE_DIR=/path/to/profile node scripts/check-installed.mjs
//
// 判据（缺一不可）：
//   1. profile package.json 的 dependencies 里有该插件（@local/<名> 或裸名）；
//   2. dsh.profile.bundles 里登记了它（没登记 = 装了也不载入）；
//   3. link: 安装时目标路径存在，且读得到 package.json；
//   4. 装上的版本 >= 仓库里的版本（允许本机更新的情况，但会标出）。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const JSON_OUT = process.argv.includes('--json')

// 第三方插件（npm 包，见 INSTALLED-PLUGINS.md「第三方插件」）
const THIRD_PARTY = [
  '@linxin666/dsh-client-ui-skill-explorer',
  '@xiaoso/dsh-workflow-lite',
  'dsh-mermaid',
]

function profileDir() {
  if (process.env.DSH_PROFILE_DIR) return path.resolve(process.env.DSH_PROFILE_DIR)
  return path.join(os.homedir(), '.dsh', 'profiles', 'desktop')
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function readVersion(dir) {
  const pkg = readJson(path.join(dir, 'package.json'))
  return pkg && typeof pkg.version === 'string' ? pkg.version : null
}

function hasLink(deps, name) {
  const keys = Object.keys(deps || {})
  const hit = keys.find((k) => k === `@local/${name}` || k === name)
  return hit || null
}

function linkTarget(value, base) {
  if (typeof value !== 'string') return null
  if (value.startsWith('link:')) {
    const raw = value.slice(5)
    return path.isAbsolute(raw) ? raw : path.resolve(base, raw)
  }
  return null
}

function main() {
  const dir = profileDir()
  const profilePkgPath = path.join(dir, 'package.json')
  const profile = readJson(profilePkgPath)
  if (!profile) {
    console.error(`找不到 profile：${profilePkgPath}`)
    console.error('DSH 是否在这台机器上启动过？或用 DSH_PROFILE_DIR 指定 profile 目录。')
    process.exit(2)
  }
  const repoIndex = readJson(path.join(REPO, 'index.json'))
  if (!repoIndex || !Array.isArray(repoIndex.plugins)) {
    console.error(`读不到仓库索引：${path.join(REPO, 'index.json')}`)
    process.exit(2)
  }

  const deps = profile.dependencies || {}
  const bundles = (profile.dsh && profile.dsh.profile && profile.dsh.profile.bundles) || []
  const rows = []
  const warnings = []

  for (const entry of repoIndex.plugins) {
    const name = entry.name
    const repoVersion = readVersion(path.join(REPO, name))
    const key = hasLink(deps, name)
    const inBundles = key ? bundles.includes(key) : bundles.includes(name)
    const row = {
      kind: 'self',
      name,
      repoVersion,
      installedVersion: null,
      state: 'missing',
      key,
      notes: [],
    }
    if (!key) {
      row.notes.push('dependencies 里没有这条（未安装）')
      rows.push(row)
      continue
    }
    if (!inBundles) row.notes.push('bundles 没登记（装了也不载入）')
    const target = linkTarget(deps[key], dir)
    let versionDir = path.join(dir, 'node_modules', key)
    if (target) {
      if (!fs.existsSync(target)) {
        row.notes.push(`link 指向的目录不存在：${target}`)
      } else {
        versionDir = target
      }
    }
    row.installedVersion = readVersion(versionDir)
    if (row.installedVersion === null) row.notes.push('读不到已装版本的 package.json')
    if (row.installedVersion && repoVersion && row.installedVersion !== repoVersion) {
      row.notes.push(`版本不一致：本机 ${row.installedVersion} / 仓库 ${repoVersion}`)
    }
    const ok = inBundles && row.installedVersion !== null
    row.state = ok ? (row.notes.length ? 'drift' : 'ok') : 'broken'
    rows.push(row)
  }

  for (const name of THIRD_PARTY) {
    const key = hasLink(deps, name)
    const inBundles = key ? bundles.includes(key) : bundles.includes(name)
    const row = {
      kind: 'npm',
      name,
      repoVersion: null,
      installedVersion: null,
      state: 'missing',
      key,
      notes: [],
    }
    if (!key) {
      row.notes.push('dependencies 里没有这条（未安装）')
      rows.push(row)
      continue
    }
    if (!inBundles) row.notes.push('bundles 没登记（装了也不载入）')
    const target = linkTarget(deps[key], dir)
    row.installedVersion = readVersion(target || path.join(dir, 'node_modules', key))
    if (row.installedVersion === null) row.notes.push('node_modules 里读不到（需要 pnpm install）')
    row.state = inBundles && row.installedVersion !== null ? (row.notes.length ? 'drift' : 'ok') : 'broken'
    rows.push(row)
  }

  // 已装但不在清单里（旧插件或临时试验），只提示不判失败
  for (const key of Object.keys(deps)) {
    const bare = key.replace(/^@local\//, '')
    if (THIRD_PARTY.includes(key)) continue
    if (repoIndex.plugins.some((p) => p.name === bare)) continue
    if (key.startsWith('@deepseek-ai/')) continue
    warnings.push(`多出来一条既不在仓库也不在第三方清单：${key}`)
  }

  const problems = rows.filter((r) => r.state !== 'ok')

  if (JSON_OUT) {
    console.log(JSON.stringify({ profile: dir, ok: problems.length === 0, problems, warnings }, null, 2))
  } else {
    const pad = (s, n) => String(s).padEnd(n)
    console.log(`profile: ${dir}`)
    console.log(`${pad('插件', 34)}${pad('仓库', 14)}${pad('本机', 14)}状态`)
    for (const r of rows) {
      console.log(`${pad(r.name, 34)}${pad(r.repoVersion || '-', 14)}${pad(r.installedVersion || '-', 14)}${r.state}`)
      for (const note of r.notes) console.log(`    - ${note}`)
    }
    for (const w of warnings) console.log(`! ${w}`)
    console.log('')
    console.log(problems.length === 0
      ? `装齐了：${rows.length} 个插件全部在册且版本一致。`
      : `还有 ${problems.length} 个不完整：${problems.map((r) => r.name).join(', ')}`)
  }

  process.exit(problems.length === 0 ? 0 : 1)
}

main()