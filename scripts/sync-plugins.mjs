#!/usr/bin/env node
// 插件清单：本机 ↔ plugins.manifest.json 的比对与写入。
//
// 用法：
//   node scripts/sync-plugins.mjs status [--json]   # 比对本机与清单，0=一致 1=有差异 2=环境问题
//   node scripts/sync-plugins.mjs apply             # 打印「跟随清单」要做的事（只打印，不执行）
//   node scripts/sync-plugins.mjs push [--dry]      # 把本机新装的加进清单（只加不减）、提交、推送到远端
//   node scripts/sync-plugins.mjs push --no-push    # 同上但不推远端（只本地提交）
//   node scripts/sync-plugins.mjs remove <插件>     # 从清单里删掉一项（唯一会减少清单的入口）
//
// 清单只记「该装哪些」，不记版本：版本永远读各自仓库里的 package.json，
// 所以升版本不需要动清单，只有增删插件才需要。

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  MANIFEST_FILE,
  MANIFEST_REL,
  REPO_ROOT,
  buildManifest,
  diff,
  profileDir,
  readManifest,
  mergeManifest,
  renderActions,
  scanProfile,
  scanRepo,
} from '../plugin-sync/lib/manifest.mjs'

// Local memory of what this machine had last time the list was pushed. Used to
// tell "I uninstalled it deliberately" from "I never had it yet".
const STATE_DIR = join(homedir(), '.dsh-plugin-sync')
const STATE_FILE = join(STATE_DIR, 'last-state.json')

function readLastKnown() {
  try {
    const parsed = JSON.parse(readFileSync(STATE_FILE, 'utf8'))
    return Array.isArray(parsed?.installed) ? parsed.installed : null
  } catch {
    return null
  }
}

function writeLastKnown(installed) {
  try {
    mkdirSync(STATE_DIR, { recursive: true })
    writeFileSync(STATE_FILE, `${JSON.stringify({ updatedAt: new Date().toISOString(), installed }, null, 2)}\n`, 'utf8')
  } catch { /* memory only helps next time; never blocks a push */ }
}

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

function git(args, timeout = 120_000) {
  return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', timeout }).trim()
}

// High-confidence secret shapes only: these must never reach a public remote.
// Matching line contents are never printed — only the fact that one matched.
// Built from fragments on purpose: spelled out in full, these patterns would
// match themselves in the very diff this scanner inspects and block every push.
const SECRET_PATTERNS = [
  new RegExp('s' + 'k-[A-Za-z0-9]{16,}'),
  new RegExp('s' + 'k-sp-[A-Za-z0-9]{8,}'),
  new RegExp('ap' + 'ik_[A-Za-z0-9]{8,}'),
  new RegExp('gh' + 'p_[A-Za-z0-9]{20,}'),
  new RegExp('gh' + 'o_[A-Za-z0-9]{20,}'),
  new RegExp('AK' + 'IA[0-9A-Z]{16}'),
  new RegExp('xo' + 'x[bp]-[A-Za-z0-9-]{10,}'),
  new RegExp('BEGI' + 'N [A-Z ]*PRIV' + 'ATE KEY'),
  /(^|[^a-z])password\s*[:=]\s*\S{6,}/i,
]
const SECRET_FILES = /\.(pem|p8|p12|key)$|(^|\/)\.env(\.|$)/i

/** Returns a short, value-free list of suspicious hits in the unpushed diff. */
function scanPending() {
  const hits = []
  let pending = ''
  try {
    pending = git(['diff', 'origin/main..HEAD', '-U0'])
  } catch {
    return hits
  }
  for (const line of pending.split('\n')) {
    if (!line.startsWith('+') || line.startsWith('+++')) continue
    for (const pattern of SECRET_PATTERNS) {
      if (pattern.test(line)) {
        hits.push(`疑似凭证命中（内容不显示，模式 ${pattern.source.slice(0, 24)}…）`)
        break
      }
    }
    if (hits.length >= 5) break
  }
  let files = ''
  try {
    files = git(['diff', '--name-only', 'origin/main..HEAD'])
  } catch { /* diff failure falls through to the remote's own checks */ }
  for (const file of files.split('\n')) {
    if (file.trim().length > 0 && SECRET_FILES.test(file)) hits.push(`疑似凭证文件：${file}`)
  }
  return hits
}

/** Plugin packages deleted by the unpushed commits — never pushed silently. */
function scanDeletedPlugins() {
  try {
    return git(['diff', '--name-only', '--diff-filter=D', 'origin/main..HEAD'])
      .split('\n')
      .map((file) => file.trim())
      .filter((file) => /^[^/]+\/package\.json$/.test(file) || /^[^/]+\/(index|client)\.js$/.test(file))
  } catch {
    return []
  }
}

function runPush() {
  const profile = scanProfile()
  if (!profile) fail(`找不到 profile：${profileDir()}`)
  const repo = scanRepo()
  const before = readManifest()
  const lastKnown = readLastKnown()
  const merged = mergeManifest({ repo, profile, previous: before, lastKnown })
  if (!merged) fail('生成本机清单失败')
  const snapshot = merged.manifest.plugins.filter((p) => p.enabled !== false).map((p) => `${p.kind === 'npm' ? 'npm' : 'local'}:${p.target}`)
  const rememberSnapshot = () => writeLastKnown(snapshot)
  const next = merged.manifest

  // Enabled flags count as a change: the list carries "installed and switched on",
  // so flipping a plugin's switch here must reach the other machines too.
  const fingerprint = (list) => JSON.stringify(list
    .map((p) => `${p.kind === 'npm' ? 'npm' : 'local'}:${p.target}:${p.enabled === false ? 'off' : 'on'}`)
    .sort())
  const same = fingerprint(before.plugins) === fingerprint(next.plugins)

  let pending = 0
  try {
    pending = Number(git(['rev-list', '--count', 'origin/main..HEAD']) || 0)
  } catch { pending = 0 }

  if (same && existsSync(MANIFEST_FILE) && pending === 0) {
    rememberSnapshot()
    console.log(`清单没有变化（${next.plugins.length} 个插件），本地与远端已一致。`)
    process.exit(0)
  }
  if (same && existsSync(MANIFEST_FILE)) {
    console.log(`清单没有变化，但本地有 ${pending} 个提交没推，继续推送。`)
    finishPush(rememberSnapshot)
    return
  }

  const body = `${JSON.stringify(next, null, 2)}\n`
  if (flags.has('--dry')) {
    console.log(body)
    process.exit(0)
  }
  writeFileSync(MANIFEST_FILE, body, 'utf8')
  console.log(`已写入 ${MANIFEST_REL}：${next.plugins.length} 个插件（本次新增 ${merged.added.length} 个）`)
  if (merged.removedHere.length > 0) {
    console.log(`这台卸掉了 ${merged.removedHere.length} 个插件，清单里把它们标成「禁用」（不是删除，别的电脑只会跟着关掉）：`)
    for (const item of merged.removedHere) console.log(`- ${item.target}`)
  }
  if (merged.toggled.length > 0) {
    console.log(`启停有变化 ${merged.toggled.length} 个：`)
    for (const item of merged.toggled) console.log(`- ${item.target} → ${item.enabled ? '启用' : '禁用'}`)
  }
  if (merged.kept.length > 0) {
    console.log(`保留 ${merged.kept.length} 个本机没装、但清单里仍有的项（只是这台不用了，不代表其他电脑要删）：`)
    for (const item of merged.kept) console.log(`- ${item.target}`)
  }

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
    console.log(`已本地提交 ${head}。`)
  } catch (error) {
    console.log(`提交失败，文件已写入但未进 git：${error.message.split('\n')[0]}`)
    process.exit(1)
  }

  finishPush(rememberSnapshot)
}

/** Secret gate, then push. Shared by both "list changed" and "just behind" paths. */
function finishPush(onPushed = () => {}) {
  if (flags.has('--no-push')) {
    console.log('按 --no-push 要求，未推送到远端。')
    process.exit(0)
  }

  const deleted = scanDeletedPlugins()
  if (deleted.length > 0) {
    console.log('待推送内容里有「删除插件文件」的改动，已停止推送：')
    for (const file of deleted.slice(0, 10)) console.log(`- ${file}`)
    console.log('确认这些插件确实要从所有电脑下线后，在会话里说明，再由人手工推送。')
    process.exit(1)
  }

  const hits = scanPending()
  if (hits.length > 0) {
    console.log('待推送内容里发现疑似敏感信息，已停止推送：')
    for (const hit of hits) console.log(`- ${hit}`)
    console.log('确认不是密钥后，在会话里说明再执行 git push。')
    process.exit(1)
  }
  try {
    const heads = git(['log', '--oneline', 'origin/main..HEAD']).split('\n').filter((line) => line.trim().length > 0)
    console.log(`本次会一起推上去 ${heads.length} 个提交（清单之外的是你本地已提交的改动）：`)
    for (const line of heads.slice(0, 6)) console.log(`- ${line}`)
    if (heads.length > 6) console.log(`- …另有 ${heads.length - 6} 个`)
    git(['push', 'origin', 'HEAD'])
    onPushed()
    const remote = git(['rev-parse', '--short', 'HEAD'])
    console.log(`已推送到远端（${remote}）。另一台 git pull 就能看到这份清单。`)
  } catch (error) {
    console.log(`推送失败（清单已本地提交，稍后可重试）：${error.message.split('\n')[0]}`)
    process.exit(1)
  }
  process.exit(0)
}

function runRemove(target) {
  if (typeof target !== 'string' || target.length === 0) fail('用法：sync-plugins.mjs remove <插件名或目录名>')
  const before = readManifest()
  const kept = before.plugins.filter((p) => p.target !== target && p.dir !== target)
  if (kept.length === before.plugins.length) fail(`清单里没有：${target}`)
  writeFileSync(MANIFEST_FILE, `${JSON.stringify({ format: 1, updatedAt: new Date().toISOString(), plugins: kept }, null, 2)}\n`, 'utf8')
  console.log(`已从清单删掉 ${target}（剩 ${kept.length} 个）`)
  try {
    git(['add', '--', MANIFEST_REL])
    git(['commit', '-m', `plugin-sync: 从清单移除 ${target}`, '--', MANIFEST_REL])
  } catch (error) {
    console.log(`提交失败：${error.message.split('\n')[0]}`)
    process.exit(1)
  }
  finishPush()
}

if (command === 'status') runStatus()
else if (command === 'remove') runRemove(process.argv[3])
else if (command === 'apply') runApply()
else if (command === 'push') runPush()
else fail(`未知命令：${command}\n可用：status / apply / push`)