/**
 * Host half of 插件同步 (plugin-sync).
 *
 * The comparison itself is pure logic in ./lib/manifest.mjs; the CLI
 * `scripts/sync-plugins.mjs` is the same code path, so the settings page and
 * the terminal can never disagree. This half only exposes two routes:
 *
 * - GET  /api/plugin-sync/status  → the full diff (rows, summary, action sheet)
 * - POST /api/plugin-sync/push    → run `sync-plugins.mjs push` (writes the
 *                                   manifest from this machine and commits it
 *                                   locally; never pushes to the remote)
 */

import { execFile } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  REPO_ROOT,
  applyPlanToProfile,
  diff,
  planActions,
  readManifest,
  renderActions,
  scanProfile,
  scanRepo,
} from './lib/manifest.mjs'

const SCRIPT = join(REPO_ROOT, 'scripts', 'sync-plugins.mjs')
const LOG_DIR = join(homedir(), 'Library', 'Application Support', 'dsh-plugin-sync')
const BACKUP_DIR = join(homedir(), '.dsh', 'backups')
const LOG_FILE = join(LOG_DIR, 'client-events.jsonl')

/** Bounded client diagnostics: proves whether the settings section reached the page. */
function trace(event, extra = {}) {
  try {
    mkdirSync(LOG_DIR, { recursive: true })
    appendFileSync(LOG_FILE, `${JSON.stringify({ t: new Date().toISOString(), event, ...extra }).slice(0, 2000)}\n`)
  } catch { /* diagnostics only */ }
}

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function buildReport() {
  const profile = scanProfile()
  if (!profile) {
    return { ok: false, error: 'profile-missing', repoRoot: REPO_ROOT }
  }
  const report = diff({ manifest: readManifest(), repo: scanRepo(), profile })
  return {
    ok: true,
    repoRoot: REPO_ROOT,
    profileDir: profile.dir,
    consistent: report.consistent,
    summary: report.summary,
    rows: report.rows,
    actions: renderActions(report),
    manifestCount: report.manifest.plugins.length,
  }
}

// Async on purpose: the host is a single-threaded Node process, and a blocking
// git call here would stall every other request the settings page is making.
/** Run pnpm install inside the profile so the rewritten registration takes effect. */
function runPnpm(profileDirPath) {
  const pnpm = join(homedir(), '.dsh', 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.cjs')
  if (!existsSync(pnpm)) return Promise.resolve({ ok: false, output: `找不到 pnpm：${pnpm}（登记表已改，需要手动 pnpm install）` })
  return new Promise((resolve) => {
    execFile(process.execPath, [pnpm, 'install'], {
      cwd: profileDirPath,
      encoding: 'utf8',
      timeout: 180_000,
      env: { ...process.env, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
    }, (error, stdout, stderr) => {
      const text = [stdout, stderr, error?.message].filter(Boolean).join('\n').trim()
      resolve({ ok: !error, output: text.slice(-2000) })
    })
  })
}

/**
 * Follow the list on this machine: install missing plugins, switch off the ones
 * the list marks off, switch on the ones it wants running. Never uninstalls.
 */
async function runApply() {
  const report = buildReport()
  if (report.ok === false) return { ok: false, output: '找不到 profile，无法跟随清单。' }

  const { rows } = diff({ manifest: readManifest(), repo: scanRepo(), profile: scanProfile() })
  const plan = planActions(rows)
  if (plan.total === 0) return { ok: true, changed: [], skipped: [], output: '已经和清单一致，没有要做的。' }

  const profileDirPath = report.profileDir
  const pkgFile = join(profileDirPath, 'package.json')
  let pkg = null
  try {
    pkg = JSON.parse(readFileSync(pkgFile, 'utf8'))
  } catch (error) {
    return { ok: false, output: `读不了 profile 登记表：${String(error.message ?? error)}` }
  }

  let backup = ''
  try {
    mkdirSync(BACKUP_DIR, { recursive: true })
    backup = join(BACKUP_DIR, `package.json.bak-${new Date().toISOString().replace(/[:.]/g, '-')}-plugin-sync`)
    copyFileSync(pkgFile, backup)
  } catch (error) {
    return { ok: false, output: `备份 profile 失败，已停止：${String(error.message ?? error)}` }
  }

  const { pkg: next, changed, skipped } = applyPlanToProfile({ pkg, rows })
  if (changed.length === 0) {
    return { ok: true, changed, skipped, output: '没有可以自动执行的项（第三方插件需要手动安装）。' }
  }

  try {
    writeFileSync(pkgFile, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  } catch (error) {
    return { ok: false, output: `写登记表失败：${String(error.message ?? error)}` }
  }

  const pnpm = await runPnpm(profileDirPath)
  const lines = []
  const label = { install: '装上', enable: '启用', disable: '关闭' }
  for (const item of changed) lines.push(`- ${label[item.action] ?? item.action} ${item.target}`)
  for (const item of skipped) lines.push(`- 跳过 ${item.target}（${item.reason}）`)
  if (pnpm.ok) lines.push('依赖已就绪。需要重启 DSH 客户端才会载入这些变化。')
  else lines.push(`登记表已改，但 pnpm install 没成功：${pnpm.output.split('\n').pop()}`)
  trail('apply', { changed: changed.length, skipped: skipped.length, pnpmOk: pnpm.ok })
  return { ok: pnpm.ok, changed, skipped, backup, output: lines.join('\n') }
}

function runPush() {
  return new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT, 'push'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 180_000,
      env: { ...process.env, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
    }, (error, stdout, stderr) => {
      const text = [stdout, stderr, error?.message].filter(Boolean).join('\n').trim().slice(0, 4000)
      resolve({ ok: !error, output: text })
    })
  })
}

let autoBusy = false

function gitAsync(args, timeout = 120_000) {
  return new Promise((resolve) => {
    execFile('git', args, {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout,
      env: { ...process.env, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
    }, (error, stdout, stderr) => {
      resolve({ ok: !error, out: [stdout, stderr].filter(Boolean).join('\n').trim(), code: error?.code ?? 0 })
    })
  })
}

/**
 * Background follow: when the remote list has moved and this checkout is clean,
 * fast-forward and apply. Never touches a dirty tree and never uninstalls.
 */
async function autoFollow() {
  if (autoBusy) return
  autoBusy = true
  try {
    const fetched = await gitAsync(['fetch', 'origin', '--quiet'], 60_000)
    if (!fetched.ok) { trail('auto-fetch-failed', { error: fetched.out.slice(0, 200) }); return }
    const behind = await gitAsync(['rev-list', '--count', 'HEAD..origin/main'])
    const n = Number(behind.out.trim() || 0)
    if (!behind.ok || n === 0) return

    const dirty = await gitAsync(['status', '--porcelain'])
    if (!dirty.ok || dirty.out.length > 0) {
      trail('auto-skipped-dirty', { behind: n })
      return
    }
    const pulled = await gitAsync(['pull', '--ff-only', '--quiet'], 120_000)
    if (!pulled.ok) { trail('auto-pull-failed', { error: pulled.out.slice(0, 200) }); return }
    const applied = await runApply()
    trail('auto-followed', { commits: n, changed: applied?.changed?.length ?? 0, ok: applied?.ok ?? null })
  } catch (error) {
    trail('auto-follow-error', { error: String(error?.message ?? error).slice(0, 200) })
  } finally {
    autoBusy = false
  }
}

export function apply(ctx) {
  if (typeof ctx.inject !== 'function') return
  ctx.effect(() => {
    const first = setTimeout(() => { void autoFollow() }, 45_000)
    const timer = setInterval(() => { void autoFollow() }, 5 * 60_000)
    return () => {
      clearTimeout(first)
      clearInterval(timer)
    }
  }, 'plugin-sync: background follow')

  ctx.inject(['connection'], (child) => {
    const routes = [
      { path: '/api/plugin-sync/status', methods: ['GET'], fetch: () => json(200, buildReport()), name: 'plugin-sync: status' },
      {
        path: '/api/plugin-sync/apply',
        methods: ['POST'],
        requestBody: 'none',
        fetch: () => runApply().then((body) => json(200, body)),
        name: 'plugin-sync: apply',
      },
      {
        path: '/api/plugin-sync/log',
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: (request) => request.json()
          .then((body) => {
            const lines = Array.isArray(body?.lines) ? body.lines.slice(0, 50) : []
            for (const line of lines) trace('client', line !== null && typeof line === 'object' ? line : { value: String(line) })
            return new Response(null, { status: 204 })
          })
          .catch(() => new Response(null, { status: 204 })),
        name: 'plugin-sync: log',
      },
      {
        path: '/api/plugin-sync/push',
        methods: ['POST'],
        requestBody: 'none',
        fetch: () => runPush().then((body) => json(200, body)),
        name: 'plugin-sync: push',
      },
    ]
    for (const route of routes) {
      child.effect(() => {
        const dispose = child.connection.fetch.register({
          path: route.path,
          methods: route.methods,
          requestBody: route.requestBody ?? 'buffered',
          fetch: route.fetch,
        })
        return () => { if (typeof dispose === 'function') dispose() }
      }, route.name)
    }
  })
}