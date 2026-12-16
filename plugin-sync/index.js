/**
 * Host half of 插件同步 (plugin-sync).
 *
 * The list is plugins.manifest.json in Git, and Git is the source of truth.
 * This half exposes exactly the three things the settings page needs:
 *
 * - GET  /api/plugin-sync/status  → this machine, the committed list, and the
 *                                   difference between them
 * - POST /api/plugin-sync/pull    → git pull --ff-only, then make this machine
 *                                   match the list (install / switch on / off)
 * - POST /api/plugin-sync/push    → write this machine into the list, commit
 *                                   that one file, push it
 *
 * Plus a diagnostics route for the client half. Nothing runs on its own: no
 * timers, no background git, no automatic commit — a click is the only trigger.
 */

import { appendFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { applyToDisk } from './lib/apply.mjs'
import { fetchListFromRemote, gitPull, gitPushList, readListFromGit, repoState } from './lib/git.mjs'
import {
  REPO_ROOT,
  REPO_SOURCE,
  compareStates,
  diff,
  planActions,
  renderActions,
  repoMissingHint,
  scanProfile,
  scanRepo,
  snapshotLocal,
  writeManifest,
} from './lib/manifest.mjs'

const LOG_DIR = join(homedir(), 'Library', 'Application Support', 'dsh-plugin-sync')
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
  if (!profile) return { ok: false, error: 'profile-missing', repoRoot: REPO_ROOT, repoSource: REPO_SOURCE }
  // Installed from Git: there is no checkout around this copy, so nothing below
  // can run. Say where the checkout has to be pointed instead of failing as if a
  // branch were detached.
  if (REPO_SOURCE === 'none') {
    return { ok: false, error: repoMissingHint(), repoRoot: REPO_ROOT, repoSource: REPO_SOURCE, profileDir: profile.dir }
  }
  const repo = scanRepo()
  const git = readListFromGit()
  const local = snapshotLocal({ repo, profile })
  const comparison = compareStates({ gitList: git.list, local })
  const plan = planActions(diff({ manifest: git.list ?? { plugins: [] }, repo, profile }).rows)
  return {
    ok: true,
    repoRoot: REPO_ROOT,
    repoSource: REPO_SOURCE,
    profileDir: profile.dir,
    gitSource: git.source,
    gitError: git.error ?? null,
    repo: repoState(),
    localCount: local.plugins.length,
    gitCount: git.list?.plugins.length ?? 0,
    rows: comparison.rows,
    summary: comparison.summary,
    pending: comparison.pending,
    consistent: comparison.consistent,
    plan: {
      install: plan.install.map((row) => row.target),
      enable: plan.enable.map((row) => row.target),
      disable: plan.disable.map((row) => row.target),
      skipped: plan.skipped,
    },
    actions: renderActions({ rows: diff({ manifest: git.list ?? { plugins: [] }, repo, profile }).rows }),
  }
}

/**
 * Compare this machine against the list the remote has *now*.
 *
 * The pull and push buttons both need this: HEAD can be days behind, so comparing
 * against it makes a remote-only change look like "nothing to do".
 */
function runCheck() {
  const profile = scanProfile()
  if (!profile) return { ok: false, error: '找不到 profile。' }
  if (REPO_SOURCE === 'none') return { ok: false, error: repoMissingHint() }
  const remote = fetchListFromRemote()
  if (remote.list === null) return { ok: false, error: remote.error ?? '读不到远端清单。', behind: remote.behind ?? 0 }
  const local = snapshotLocal({ repo: scanRepo(), profile })
  const comparison = compareStates({ gitList: remote.list, local })
  trace('check-remote', { behind: remote.behind ?? 0, pending: comparison.pending, extra: comparison.summary.extra })
  return {
    ok: true,
    source: 'remote',
    branch: remote.branch,
    ahead: remote.ahead ?? 0,
    behind: remote.behind ?? 0,
    rows: comparison.rows,
    summary: comparison.summary,
    pending: comparison.pending,
    consistent: comparison.consistent,
  }
}

/** Pull the committed list, then make this machine match it. */
async function runPull() {
  const profile = scanProfile()
  if (!profile) return { ok: false, output: '找不到 profile，无法拉取。' }
  if (REPO_SOURCE === 'none') return { ok: false, output: repoMissingHint() }
  const pulled = gitPull()
  if (!pulled.ok) return { ok: false, output: `拉取失败：${pulled.output}` }

  const git = readListFromGit()
  if (git.list === null) return { ok: false, output: `拉到了，但读不到清单：${git.error ?? '未知原因'}` }

  const repo = scanRepo()
  const rows = diff({ manifest: git.list, repo, profile }).rows
  const applied = await applyToDisk({ rows, profileDir: profile.dir, repo })
  trace('pull', { pulled: true, changed: applied.changed?.length ?? 0, skipped: applied.skipped?.length ?? 0 })
  const lines = [pulled.output === '已是最新。' ? '已是最新。' : `拉取完成：${pulled.output.split('\n').pop()}`]
  lines.push(applied.output)
  return { ok: applied.ok, changed: applied.changed ?? [], skipped: applied.skipped ?? [], output: lines.join('\n') }
}

/** Write this machine into the list, commit that file, push. */
function runPush() {
  const profile = scanProfile()
  if (!profile) return { ok: false, output: '找不到 profile，无法推送。' }
  if (REPO_SOURCE === 'none') return { ok: false, output: repoMissingHint() }
  const snapshot = snapshotLocal({ repo: scanRepo(), profile })
  writeManifest(snapshot)
  const on = snapshot.plugins.filter((plugin) => plugin.enabled !== false).length
  const pushed = gitPushList(REPO_ROOT, `plugin-sync: 更新插件清单（${snapshot.plugins.length} 个插件，${on} 个开启）`)
  trace('push', { entries: snapshot.plugins.length, on, committed: pushed.committed ?? false, ok: pushed.ok })
  const head = `本机 ${snapshot.plugins.length} 个插件（开着 ${on} 个）已写进清单。`
  return { ok: pushed.ok, committed: pushed.committed ?? false, entries: snapshot.plugins.length, output: `${head}\n${pushed.output}` }
}

export function apply(ctx) {
  if (typeof ctx.inject !== 'function') return

  ctx.inject(['connection'], (child) => {
    const routes = [
      { path: '/api/plugin-sync/status', methods: ['GET'], fetch: () => json(200, buildReport()) },
      {
        path: '/api/plugin-sync/pull',
        methods: ['POST'],
        requestBody: 'none',
        fetch: () => runPull().then((body) => json(200, body)),
      },
      {
        path: '/api/plugin-sync/push',
        methods: ['POST'],
        requestBody: 'none',
        fetch: () => { try { return json(200, runPush()) } catch (error) { return json(500, { ok: false, output: String(error?.message ?? error) }) } },
      },
      {
        path: '/api/plugin-sync/check',
        methods: ['POST'],
        requestBody: 'none',
        fetch: () => {
          try { return json(200, runCheck()) } catch (error) { return json(500, { ok: false, error: String(error?.message ?? error) }) }
        },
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
      }, `${route.path}: route`)
    }
  })
}
