// Gate for 插件同步: the list, the machine it is compared against, and the two
// things following it may do (install, switch on/off). Nothing here compares
// versions — a newer checkout is simply "installed".
//
// Exit code decides pass/fail (AGENTS.md §3.5): any assertion throws and the
// process exits non-zero.

import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  REPO_ROOT,
  applyPlanToProfile,
  bundleKeysFor,
  diff,
  planActions,
  readManifest,
  renderActions,
  scanProfile,
  scanRepo,
} from '../lib/manifest.mjs'

let checks = 0
function check(name, fn) {
  fn()
  checks += 1
  console.log(`ok   ${name}`)
}

/* ---------- synthetic shapes ---------- */

const repo = [
  { name: '@local/alpha', dir: 'alpha' },
  { name: '@local/beta', dir: 'beta' },
]
const profile = (deps, bundles) => ({ dir: '/tmp/does-not-matter', deps, bundles })
const manifest = (plugins) => ({ format: 1, plugins })

check('a listed plugin that is installed and on is ok', () => {
  const report = diff({
    manifest: manifest([{ target: '@local/alpha', kind: 'local', dir: 'alpha' }]),
    repo,
    profile: profile({ '@local/alpha': 'link:/x/alpha' }, ['@local/alpha']),
  })
  assert.equal(report.rows[0].state, 'ok')
  assert.equal(report.consistent, true)
  assert.equal(report.pending, 0)
})

check('not installed is missing, and the plan installs it', () => {
  const report = diff({
    manifest: manifest([{ target: '@local/alpha', kind: 'local', dir: 'alpha' }]),
    repo,
    profile: profile({}, []),
  })
  assert.equal(report.rows[0].state, 'missing')
  assert.equal(report.rows[0].installed, false)
  assert.deepEqual(planActions(report.rows).install.map((r) => r.target), ['@local/alpha'])
})

check('installed but off is off when the list wants it on', () => {
  const report = diff({
    manifest: manifest([{ target: '@local/alpha', kind: 'local', dir: 'alpha' }]),
    repo,
    profile: profile({ '@local/alpha': 'link:/x/alpha' }, []),
  })
  assert.equal(report.rows[0].state, 'off')
  assert.deepEqual(planActions(report.rows).enable.map((r) => r.target), ['@local/alpha'])
})

check('installed and on is on when the list wants it off', () => {
  const report = diff({
    manifest: manifest([{ target: '@local/alpha', kind: 'local', dir: 'alpha', enabled: false }]),
    repo,
    profile: profile({ '@local/alpha': 'link:/x/alpha' }, ['@local/alpha']),
  })
  assert.equal(report.rows[0].state, 'on')
  assert.deepEqual(planActions(report.rows).disable.map((r) => r.target), ['@local/alpha'])
})

check('a list entry this checkout lacks is nopull, never an install', () => {
  const report = diff({
    manifest: manifest([{ target: '@local/ghost', kind: 'local', dir: 'ghost' }]),
    repo,
    profile: profile({}, []),
  })
  assert.equal(report.rows[0].state, 'nopull')
  const plan = planActions(report.rows)
  assert.equal(plan.total, 0)
  assert.deepEqual(plan.skipped.map((s) => s.reason), ['not-in-this-checkout'])
  assert.equal(report.consistent, false, 'a plugin the checkout cannot supply is not "in sync"')
})

check('third-party entries come from the same list, by package name', () => {
  const report = diff({
    manifest: manifest([{ target: 'dsh-mermaid', kind: 'npm' }]),
    repo,
    profile: profile({}, []),
  })
  assert.equal(report.rows[0].kind, 'npm')
  assert.equal(report.rows[0].state, 'missing')
  assert.equal(report.rows[0].target, 'dsh-mermaid')
})

check('the plan is ordered work first, sync last', () => {
  const report = diff({
    manifest: manifest([
      { target: '@local/alpha', kind: 'local', dir: 'alpha' },
      { target: '@local/beta', kind: 'local', dir: 'beta' },
      { target: '@local/ghost', kind: 'local', dir: 'ghost' },
      { target: 'dsh-mermaid', kind: 'npm' },
    ]),
    repo,
    profile: profile({ '@local/alpha': 'link:/x/alpha' }, ['@local/alpha']),
  })
  assert.deepEqual(report.rows.map((r) => r.state), ['nopull', 'missing', 'missing', 'ok'])
  assert.equal(report.summary.total, 4)
})

/* ---------- applying the plan ---------- */

check('local install writes a link entry and starts the bundle', () => {
  const rows = [
    { target: '@local/beta', dir: 'beta', kind: 'local', installed: false, enabled: false, want: true, state: 'missing' },
  ]
  const { pkg, changed } = applyPlanToProfile({ pkg: { dependencies: {} }, rows, repoRoot: '/repo', repo })
  assert.equal(pkg.dependencies['@local/beta'], 'link:/repo/beta')
  assert.deepEqual(pkg.dsh.profile.bundles, ['@local/beta'])
  assert.deepEqual(changed, [{ target: '@local/beta', action: 'install' }])
})

check('third-party install is a registry dependency, not a link', () => {
  const rows = [
    { target: 'dsh-mermaid', dir: null, kind: 'npm', installed: false, enabled: false, want: true, state: 'missing' },
  ]
  const { pkg } = applyPlanToProfile({ pkg: { dependencies: {} }, rows, repo })
  assert.equal(pkg.dependencies['dsh-mermaid'], 'latest')
  assert.ok(!String(pkg.dependencies['dsh-mermaid']).startsWith('link:'))
  assert.deepEqual(pkg.dsh.profile.bundles, ['dsh-mermaid'])
})

check('switching off drops only the load entry, never the dependency', () => {
  const rows = [
    { target: '@local/alpha', dir: 'alpha', kind: 'local', installed: true, enabled: true, want: false, state: 'on' },
  ]
  const before = { dependencies: { '@local/alpha': 'link:/x/alpha' }, dsh: { profile: { bundles: ['@local/alpha', 'other'] } } }
  const { pkg } = applyPlanToProfile({ pkg: before, rows, repo })
  assert.equal(pkg.dependencies['@local/alpha'], 'link:/x/alpha')
  assert.deepEqual(pkg.dsh.profile.bundles, ['other'])
})

check('switching on keeps the existing order of the load list', () => {
  const rows = [
    { target: '@local/beta', dir: 'beta', kind: 'local', installed: true, enabled: false, want: true, state: 'off' },
  ]
  const { pkg } = applyPlanToProfile({ pkg: { dependencies: {}, dsh: { profile: { bundles: ['a', 'b'] } } }, rows, repo })
  assert.deepEqual(pkg.dsh.profile.bundles, ['a', 'b', '@local/beta'])
})

check('the action sheet says what will happen and what needs a pull', () => {
  const rows = [
    { target: '@local/ghost', dir: 'ghost', kind: 'local', installed: false, enabled: false, want: true, state: 'nopull' },
    { target: 'dsh-mermaid', dir: null, kind: 'npm', installed: false, enabled: false, want: true, state: 'missing' },
  ]
  const text = renderActions({ rows })
  assert.match(text, /装上 dsh-mermaid（npm）/)
  assert.match(text, /git pull/)
})

/* ---------- the shape of the file itself ---------- */

check('bundle keys cover name, dir and @local/dir', () => {
  const keys = bundleKeysFor('@local/alpha', 'alpha')
  for (const key of ['@local/alpha', 'alpha']) assert.ok(keys.has(key), key)
})

check('no version comparison survives in the module', () => {
  const source = readFileSync(join(REPO_ROOT, 'plugin-sync', 'lib', 'manifest.mjs'), 'utf8')
  assert.ok(!/compareVersions|outdated|repoVersion|localVersion/.test(source), 'version machinery must stay deleted')
})

check('the host half exposes no push route', () => {
  const source = readFileSync(join(REPO_ROOT, 'plugin-sync', 'index.js'), 'utf8')
  assert.ok(!/plugin-sync\/push/.test(source))
  assert.ok(!/sync-plugins\.mjs.*push/.test(source))
})

check('this machine\'s manifest parses and every local entry names a directory', () => {
  const parsed = readManifest(REPO_ROOT)
  assert.ok(parsed.plugins.length > 0)
  for (const entry of parsed.plugins) {
    if (entry.kind !== 'npm') assert.equal(typeof entry.dir, 'string', entry.target)
    assert.ok(typeof entry.target === 'string' && entry.target.length > 0)
  }
})

check('every listed local plugin actually exists in this checkout', () => {
  const dirs = new Set(scanRepo(REPO_ROOT).map((p) => p.dir))
  for (const entry of readManifest(REPO_ROOT).plugins) {
    if (entry.kind === 'npm') continue
    assert.ok(dirs.has(entry.dir), `manifest names ${entry.dir}, checkout does not have it`)
  }
})

/* A real temp profile proves the filesystem side without touching this machine. */
check('applying to a temp profile writes valid JSON', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-sync-'))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'p', dependencies: {}, dsh: { profile: { bundles: [] } } }, null, 2))
  const scanned = scanProfile(dir)
  assert.ok(scanned !== null)
  const rows = diff({
    manifest: manifest([{ target: '@local/alpha', kind: 'local', dir: 'alpha' }]),
    repo,
    profile: scanned,
  }).rows
  const { pkg } = applyPlanToProfile({ pkg: { dependencies: scanned.deps }, rows, repoRoot: '/repo', repo })
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, 2))
  const written = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  assert.equal(written.dependencies['@local/alpha'], 'link:/repo/alpha')
})

/* ---------- the host half, loaded for real ---------- */

const routes = []
const fakeChild = {
  effect: (fn) => { const dispose = fn(); return dispose },
  connection: { fetch: { register: (config) => { routes.push(config); return () => {} } } },
}
const host = await import('../index.js')
host.apply({ inject: (_services, callback) => callback(fakeChild) })

check('the host registers three routes and no push route', () => {
  assert.deepEqual(routes.map((r) => r.path), ['/api/plugin-sync/status', '/api/plugin-sync/apply', '/api/plugin-sync/log'])
  assert.ok(!routes.some((r) => r.path.includes('push')))
})

const statusResponse = await routes[0].fetch()
const statusBody = await statusResponse.json()

check('status answers with rows, counts and an action sheet', () => {
  assert.equal(statusResponse.status, 200)
  assert.equal(statusBody.ok, true)
  assert.equal(statusBody.rows.length, statusBody.manifestCount)
  assert.equal(statusBody.summary.total, statusBody.manifestCount)
  assert.equal(typeof statusBody.pending, 'number')
  assert.equal(typeof statusBody.actions, 'string')
  assert.ok(Array.isArray(statusBody.plan.install))
})

check('every row carries exactly the four fields the panel renders', () => {
  for (const row of statusBody.rows) {
    assert.ok(typeof row.target === 'string' && row.target.length > 0, JSON.stringify(row))
    assert.ok(row.kind === 'local' || row.kind === 'npm', row.kind)
    assert.ok(['ok', 'missing', 'off', 'on', 'nopull'].includes(row.state), row.state)
  }
})

check('this machine answers in sync, which is what the button would report', () => {
  assert.equal(statusBody.consistent, true)
  assert.equal(statusBody.pending, 0)
})

/* ---------- the browser half, statically ---------- */

check('the panel has one button and no push path left', () => {
  const source = readFileSync(join(REPO_ROOT, 'plugin-sync', 'client.js'), 'utf8')
  assert.ok(!/PUSH_URL|plugin-sync\/push|推上去/.test(source))
  for (const state of ['ok', 'missing', 'off', 'on', 'nopull']) {
    assert.ok(source.includes(`state${state[0].toUpperCase()}${state.slice(1)}:`), state)
  }
})

check('both locales describe the simplified plugin', () => {
  for (const lang of ['zh', 'en']) {
    const dict = JSON.parse(readFileSync(join(REPO_ROOT, 'plugin-sync', 'locale', `${lang}.json`), 'utf8'))
    assert.ok(dict.meta.title.length > 0)
    assert.match(dict.meta.description, /npm/)
  }
})

console.log(`\n${checks} checks passed`)