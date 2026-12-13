#!/usr/bin/env node
// 插件清单：本机 ↔ Git 里的 plugins.manifest.json。
//
// 用法：
//   node scripts/sync-plugins.mjs            列出差异（0=一致 1=有差异 2=环境问题）
//   node scripts/sync-plugins.mjs --apply    拉取 Git 清单并照它装/开/关（等价设置页「拉取 Git 配置」）
//   node scripts/sync-plugins.mjs --push     把本机实况写成清单、提交并推送（等价「推送到 Git」）
//
// 清单只记「该装哪些、该开哪些」，以 Git 提交的版本为准：不记版本，也不比较版本。

import { applyToDisk } from '../plugin-sync/lib/apply.mjs'
import { gitPull, gitPushList, readListFromGit } from '../plugin-sync/lib/git.mjs'
import { diff, renderActions, scanProfile, scanRepo, snapshotLocal, writeManifest } from '../plugin-sync/lib/manifest.mjs'

const profile = scanProfile()
if (profile === null) {
  console.error('找不到 profile：这台机器的 DSH 可能还没启动过。')
  process.exit(2)
}

const args = new Set(process.argv.slice(2))

if (args.has('--push')) {
  const snapshot = snapshotLocal({ repo: scanRepo(), profile })
  writeManifest(snapshot)
  const pushed = gitPushList()
  console.log(`本机 ${snapshot.plugins.length} 个插件已写进清单。`)
  console.log(pushed.output)
  process.exit(pushed.ok ? 0 : 1)
}

if (args.has('--apply')) {
  const pulled = gitPull()
  if (!pulled.ok) {
    console.error(`拉取失败：${pulled.output}`)
    process.exit(1)
  }
  const git = readListFromGit()
  if (git.list === null) {
    console.error(`读不到 Git 里的清单：${git.error ?? '未知原因'}`)
    process.exit(2)
  }
  const rows = diff({ manifest: git.list, repo: scanRepo(), profile }).rows
  const result = await applyToDisk({ rows, profileDir: profile.dir })
  console.log(result.output)
  process.exit(result.ok ? 0 : 1)
}

const git = readListFromGit()
if (git.list === null) {
  console.error(`读不到 Git 里的清单：${git.error ?? '未知原因'}`)
  process.exit(2)
}
const report = diff({ manifest: git.list, repo: scanRepo(), profile })
console.log(renderActions(report))
console.log(`\nGit 清单 ${git.list.plugins.length} 个 · 本机一致 ${report.summary.ok} 个 · 待处理 ${report.pending} 个`)
process.exit(report.consistent ? 0 : 1)