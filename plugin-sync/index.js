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

import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { REPO_ROOT, diff, readManifest, renderActions, scanProfile, scanRepo } from './lib/manifest.mjs'

const SCRIPT = join(REPO_ROOT, 'scripts', 'sync-plugins.mjs')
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

function runPush() {
  try {
    const output = execFileSync(process.execPath, [SCRIPT, 'push'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
    })
    return { ok: true, output: output.trim() }
  } catch (error) {
    const text = [error.stdout, error.stderr, error.message].filter(Boolean).join('\n').trim()
    return { ok: false, output: text.slice(0, 4000) }
  }
}

export function apply(ctx) {
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['connection'], (child) => {
    const routes = [
      { path: '/api/plugin-sync/status', methods: ['GET'], fetch: () => json(200, buildReport()), name: 'plugin-sync: status' },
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
        fetch: () => json(200, runPush()),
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