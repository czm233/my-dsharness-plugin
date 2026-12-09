#!/usr/bin/env node
// 插件清单：本机 ↔ plugins.manifest.json 的比对与写入。
//
// 用法：
//   node scripts/sync-plugins.mjs status [--json]   # 比对本机与清单，0=一致 1=有差异 2=环境问题
//   node scripts/sync-plugins.mjs apply             # 打印「跟随清单」要做的事（只打印，不执行）
//   node scripts/sync-plugins.mjs push [--dry]      # 把本机现状写成清单并提交（不 push）
//
// 清单只记「该装哪些」，不记版本：版本永远读各自仓库里的 package.json，
// 所以升版本不需要动清单，只有增删插件才需要。

import { execFileSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  MANIFEST_FILE,
  MANIFEST_REL,
  REPO_ROOT,
  buildManifest,
  diff,
  profileDir,
  readManifest,
  renderActions,
  scanProfile,
  scanRepo,
} from '../plugin-sync/lib/manifest.mjs'

const command = process.argv[2] ?? 'status'
const flags = new Set(process.argv.slice(3))
const JSON_OUT = flags.has('--json')

function fail(message) {
  console.error(message)
  process.exit(2)
}

function runStatus() {
  const profile = scanProfile()
  if (!profile) {
    fail(`找不到 profile：${profileDir()}\n（这台机器的 DSH 没启动过，或 profile 不叫 desktop；可以用 DSH_PROFILE_DIR 指定）`)
  }
  const report = diff({ manifest: readManifest(), repo: scanRepo(), profile })
  if (JSON_OUT) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    const pad = (s, n) => String(s ?? '').padEnd(n)
    console.log(`清单：${existsSync(MANIFEST_FILE) ? MANIFEST_REL : '（还没有，先 push 生成）'}`)
    console.log(`profile：${profile.dir}\n`)
    if (report.rows.length === 0) console.log('（清单和本机都是空的）')
    for (const r of report.rows) {
      const mark = { ok: '  ', missing: '缺', outdated: '旧', ahead: '超', extra: '多', unknown: '?' }[r.state] ?? '?'
      console.log(`${mark} ${pad(r.target, 44)} 本机 ${pad(r.localVersion ?? '-', 14)} 仓库 ${pad(r.repoVersion ?? '-', 14)} ${r.state}`)
    }
    const s = report.summary
    console.log(`\n合计 ${s.total}：ok ${s.ok} / 缺 ${s.missing} / 旧 ${s.outdated} / 超 ${s.ahead} / 多 ${s.extra} / 未知 ${s.unknown}`)
    console.log(report.consistent ? '一致：本机与清单相同。' : '有差异：见上面非 ok 的行。')
  }
  process.exit(report.consistent ? 0 : 1)
}

function runApply() {
  const profile = scanProfile()
  if (!profile) fail(`找不到 profile：${profileDir()}`)
  const report = diff({ manifest: readManifest(), repo: scanRepo(), profile })
  console.log(renderActions(report))
  process.exit(report.consistent ? 0 : 1)
}

function git(args) {
  return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' }).trim()
}

function runPush() {
  const profile = scanProfile()
  if (!profile) fail(`找不到 profile：${profileDir()}`)
  const repo = scanRepo()
  const next = buildManifest({ repo, profile })
  if (!next) fail('生成本机清单失败')

  const before = readManifest()
  const same = JSON.stringify(before.plugins.map((p) => `${p.kind}:${p.target}`).sort())
    === JSON.stringify(next.plugins.map((p) => `${p.kind}:${p.target}`).sort())
  if (same && existsSync(MANIFEST_FILE)) {
    console.log(`清单没有变化（${next.plugins.length} 个插件），不写文件。`)
    process.exit(0)
  }

  const body = `${JSON.stringify(next, null, 2)}\n`
  if (flags.has('--dry')) {
    console.log(body)
    process.exit(0)
  }
  writeFileSync(MANIFEST_FILE, body, 'utf8')
  console.log(`已写入 ${MANIFEST_REL}：${next.plugins.length} 个插件`)

  let status = ''
  try {
    status = git(['status', '--porcelain', '--', MANIFEST_REL])
  } catch (error) {
    console.log(`没提交（不是 git 仓库或 git 不可用）：${error.message.split('\n')[0]}`)
    process.exit(0)
  }
  if (status.length === 0) {
    console.log('内容与上次提交相同，无需提交。')
    process.exit(0)
  }
  try {
    git(['add', '--', MANIFEST_REL])
    git(['commit', '-m', `plugin-sync: 更新插件清单（${next.plugins.length} 个）`, '--', MANIFEST_REL])
    const head = git(['rev-parse', '--short', 'HEAD'])
    console.log(`已本地提交 ${head}。推送请在会话里说一句，或在仓库里 git push。`)
  } catch (error) {
    console.log(`提交失败，文件已写入但未进 git：${error.message.split('\n')[0]}`)
    process.exit(1)
  }
  process.exit(0)
}

if (command === 'status') runStatus()
else if (command === 'apply') runApply()
else if (command === 'push') runPush()
else fail(`未知命令：${command}\n可用：status / apply / push`)