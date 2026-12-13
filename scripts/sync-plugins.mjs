#!/usr/bin/env node
// 插件清单：本机 ↔ plugins.manifest.json。
//
// 用法：
//   node scripts/sync-plugins.mjs            列出差异（0=一致 1=有变化 2=环境问题）
//   node scripts/sync-plugins.mjs --apply    按清单补齐（改登记表 + pnpm install）
//
// 清单只记「该装哪些、该开哪些」：不记版本，也不比较版本。升级由 DSH 的插件市场
// 负责（Git 源会提示有新提交），这里只做装缺、开、关。

import { applyToDisk } from '../plugin-sync/lib/apply.mjs'
import { diff, readManifest, renderActions, scanProfile, scanRepo } from '../plugin-sync/lib/manifest.mjs'

const profile = scanProfile()
if (profile === null) {
  console.error('找不到 profile：这台机器的 DSH 可能还没启动过。')
  process.exit(2)
}

const report = diff({ manifest: readManifest(), repo: scanRepo(), profile })
console.log(renderActions(report))
console.log(`\n清单 ${report.manifest.plugins.length} 个 · 一致 ${report.summary.ok} 个 · 待处理 ${report.pending} 个`)

if (!process.argv.includes('--apply')) {
  process.exit(report.consistent ? 0 : 1)
}

if (report.pending === 0) process.exit(0)

const result = await applyToDisk({ rows: report.rows, profileDir: profile.dir })
console.log(result.output)
process.exit(result.ok ? 0 : 1)