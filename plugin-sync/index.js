/**
 * Host half of 插件同步 (plugin-sync).
 *
 * The list lives in plugins.manifest.json; comparing it with this machine and
 * applying it is pure logic in ./lib/manifest.mjs and ./lib/apply.mjs, shared
 * with the `scripts/sync-plugins.mjs` CLI. This half only exposes three routes:
 *
 * - GET  /api/plugin-sync/status  → rows, summary, and the action sheet
 * - POST /api/plugin-sync/apply   → follow the list: install missing, switch on
 *                                   and off, then run pnpm install
 * - POST /api/plugin-sync/log     → bounded client diagnostics
 *
 * Nothing runs on its own: no timers, no background git, no auto-follow. Versions
 * are never compared — the plugin market reports updates for the Git source.
 */

import { appendFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { applyToDisk } from './lib/apply.mjs'
import {
  REPO_ROOT,
  applyDecision,
  decisionRows,
  diff,
  planActions,
  readManifest,
  renderActions,
  scanProfile,
  scanRepo,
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
  if (!profile) return { ok: false, error: 'profile-missing', repoRoot: REPO_ROOT }
  const manifest = readManifest()
  const repo = scanRepo()
  const report = diff({ manifest, repo, profile })
  const plan = planActions(report.rows)
  return {
    ok: true,
    repoRoot: REPO_ROOT,
    profileDir: profile.dir,
    consistent: report.consistent,
    summary: report.summary,
    pending: report.pending,
    rows: report.rows,
    decisions: decisionRows({ manifest, repo, profile }),
    plan: {
      install: plan.install.map((row) => row.target),
      enable: plan.enable.map((row) => row.target),
      disable: plan.disable.map((row) => row.target),
      skipped: plan.skipped,
    },
    actions: renderActions(report),
    manifestCount: report.manifest.plugins.length,
  }
}

/**
 * Record one decision from the panel into plugins.manifest.json. This never
 * commits: the list is a tracked file, the user decides when it goes into git.
 */
function runDecide(body) {
  const target = typeof body?.target === 'string' ? body.target.trim() : ''
  if (target.length === 0) return { ok: false, output: '缺少插件名。' }
  const decision = {
    key: typeof body?.key === 'string' && body.key.length > 0
      ? body.key
      : typeof body?.dir === 'string' && body.dir.length > 0 ? `dir:${body.dir}` : `pkg:${target}`,
    target,
    dir: typeof body?.dir === 'string' && body.dir.length > 0 ? body.dir : null,
    kind: body?.kind === 'npm' ? 'npm' : 'local',
    install: body?.install === true,
    enabled: body?.enabled !== false,
  }
  const manifest = readManifest()
  const next = applyDecision({ manifest, decision })
  writeManifest(next)
  trace('decide', { key: decision.key, install: decision.install, enabled: decision.enabled, count: next.plugins.length })
  return { ok: true, manifestCount: next.plugins.length }
}

async function runApply() {
  const profile = scanProfile()
  if (!profile) return { ok: false, output: '找不到 profile，无法按清单补齐。' }
  const report = diff({ manifest: readManifest(), repo: scanRepo(), profile })
  const result = await applyToDisk({ rows: report.rows, profileDir: profile.dir })
  trace('apply', {
    ok: result.ok,
    changed: result.changed?.length ?? 0,
    skipped: result.skipped?.length ?? 0,
  })
  return result
}

export function apply(ctx) {
  if (typeof ctx.inject !== 'function') return

  ctx.inject(['connection'], (child) => {
    const routes = [
      { path: '/api/plugin-sync/status', methods: ['GET'], fetch: () => json(200, buildReport()) },
      {
        path: '/api/plugin-sync/apply',
        methods: ['POST'],
        requestBody: 'none',
        fetch: () => runApply().then((body) => json(200, body)),
      },
      {
        path: '/api/plugin-sync/decide',
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: (request) => request.json()
          .then((body) => {
            const result = runDecide(body)
            if (result.ok === false) return json(400, result)
            return json(200, { ...result, ...buildReport() })
          })
          .catch((error) => json(400, { ok: false, output: String(error?.message ?? error) })),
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