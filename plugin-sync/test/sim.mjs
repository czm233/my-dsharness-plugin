// Gate for 插件同步: exercises the diff/build/actions logic on synthetic
// repo/profile shapes plus one real temp filesystem, then the CLI exit codes
// against this machine's actual manifest.
//
// Exit code decides pass/fail (AGENTS.md §3.5): any assertion throws and the
// process exits non-zero.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  REPO_ROOT,
  buildManifest,
  compareVersions,
  diff,
  readManifest,
  applyPlanToProfile,
  mergeManifest,
  planActions,
  renderActions,
  scanRepo,
} from '../lib/manifest.mjs'

const results = []
function test(name, fn) {
  try {
    fn()
    results.push(`ok   ${name}`)
  } catch (error) {
    results.push(`FAIL ${name}\n     ${error.message}`)
    throw error
  }
}

const repo = [
  { name: '@local/alpha', dir: 'alpha', version: '1.0.0' },
  { name: '@local/beta', dir: 'beta', version: '2.0.0' },
]

function profileWith(deps, bundles) {
  return { dir: '/tmp/does-not-matter', deps, bundles }
}

test('compareVersions orders releases and prereleases', () => {
  assert.equal(compareVersions('1.0.0', '1.0.1'), -1)
  assert.equal(compareVersions('2.0.0', '2.0.0'), 0)
  assert.equal(compareVersions('0.1.0-czm.1', '0.1.0'), -1)
  assert.equal(compareVersions('1.10.0', '1.9.0'), 1)
})

test('everything installed but list empty: all extra', () => {
  const profile = profileWith(
    { '@local/alpha': 'link:/x/alpha', '@local/beta': 'link:/x/beta', 'dsh-mermaid': '0.4.2' },
    ['@local/alpha', '@local/beta', 'dsh-mermaid'],
  )
  const { summary, consistent } = diff({ manifest: { plugins: [] }, repo, profile })
  assert.equal(consistent, false)
  assert.equal(summary.extra, 3)
  assert.equal(summary.missing, 0)
})

test('list matches install: consistent', () => {
  const profile = profileWith(
    { '@local/alpha': 'link:/x/alpha', '@local/beta': 'link:/x/beta', 'dsh-mermaid': '0.4.2' },
    ['@local/alpha', '@local/beta', 'dsh-mermaid'],
  )
  const manifest = {
    plugins: [
      { target: '@local/alpha', kind: 'local', dir: 'alpha' },
      { target: '@local/beta', kind: 'local', dir: 'beta' },
      { target: 'dsh-mermaid', kind: 'npm' },
    ],
  }
  const { summary, consistent } = diff({ manifest, repo, profile })
  assert.equal(consistent, true, JSON.stringify(summary))
  assert.equal(summary.ok, 3)
})

test('listed but not installed: missing; listed but absent from repo: unknown', () => {
  const profile = profileWith({ '@local/alpha': 'link:/x/alpha' }, ['@local/alpha'])
  const manifest = {
    plugins: [
      { target: '@local/alpha', kind: 'local', dir: 'alpha' },
      { target: '@local/beta', kind: 'local', dir: 'beta' },
      { target: '@local/ghost', kind: 'local', dir: 'ghost' },
    ],
  }
  const report = diff({ manifest, repo, profile })
  const byTarget = Object.fromEntries(report.rows.map((r) => [r.target, r.state]))
  assert.equal(byTarget['@local/beta'], 'missing')
  assert.equal(byTarget['@local/ghost'], 'unknown')
  assert.equal(report.consistent, false)
})

test('installed version behind the checkout: outdated (real files)', () => {
  const root = mkdtempSync(join(tmpdir(), 'plugin-sync-'))
  const alpha = join(root, 'alpha')
  mkdirSync(alpha, { recursive: true })
  writeFileSync(join(alpha, 'package.json'), JSON.stringify({ name: '@local/alpha', version: '1.0.0' }))
  const profile = profileWith({ '@local/alpha': `link:${alpha}` }, ['@local/alpha'])
  const aheadRepo = [{ name: '@local/alpha', dir: 'alpha', version: '1.2.0' }]
  const report = diff({ manifest: { plugins: [{ target: '@local/alpha', kind: 'local', dir: 'alpha' }] }, repo: aheadRepo, profile })
  assert.equal(report.rows[0].state, 'outdated', JSON.stringify(report.rows[0]))
  assert.equal(report.rows[0].localVersion, '1.0.0')
  assert.equal(report.rows[0].repoVersion, '1.2.0')
})

test('bare-name dependency for a repo plugin is not double counted', () => {
  const profile = profileWith(
    { 'dsh-bark-notifications': 'link:/x/dsh-bark-notifications' },
    ['dsh-bark-notifications'],
  )
  const localRepo = [{ name: 'dsh-bark-notifications', dir: 'dsh-bark-notifications', version: '0.4.6' }]
  const manifest = { plugins: [{ target: 'dsh-bark-notifications', kind: 'local', dir: 'dsh-bark-notifications' }] }
  const report = diff({ manifest, repo: localRepo, profile })
  assert.equal(report.rows.length, 1, JSON.stringify(report.rows))
  assert.equal(report.rows[0].state, 'ok')
})

test('buildManifest reflects this machine and round-trips to consistent', () => {
  const profile = profileWith(
    { '@local/alpha': 'link:/x/alpha', '@local/beta': 'link:/x/beta', 'dsh-mermaid': '0.4.2' },
    ['@local/alpha', '@local/beta', 'dsh-mermaid'],
  )
  const built = buildManifest({ repo, profile })
  assert.equal(built.plugins.length, 3)
  assert.deepEqual(built.plugins.map((p) => p.target).sort(), ['@local/alpha', '@local/beta', 'dsh-mermaid'])
  const report = diff({ manifest: built, repo, profile })
  assert.equal(report.consistent, true)
})

test('push only adds: an uninstalled entry stays in the list', () => {
  const profile = profileWith({ '@local/alpha': 'link:/x/alpha' }, ['@local/alpha'])
  const previous = {
    plugins: [
      { target: '@local/alpha', kind: 'local', dir: 'alpha' },
      { target: '@local/beta', kind: 'local', dir: 'beta' },
      { target: 'dsh-mermaid', kind: 'npm' },
    ],
  }
  const merged = mergeManifest({ repo, profile, previous })
  const targets = merged.manifest.plugins.map((p) => p.target).sort()
  assert.deepEqual(targets, ['@local/alpha', '@local/beta', 'dsh-mermaid'], 'beta must survive its uninstall')
  assert.deepEqual(merged.kept.map((p) => p.target).sort(), ['@local/beta', 'dsh-mermaid'])
  assert.equal(merged.added.length, 0)
})

test('a plugin this machine removed on purpose is flagged off, not dropped', () => {
  const profile = profileWith({ '@local/alpha': 'link:/x/alpha' }, ['@local/alpha'])
  const previous = {
    plugins: [
      { target: '@local/alpha', kind: 'local', dir: 'alpha' },
      { target: '@local/beta', kind: 'local', dir: 'beta' },
    ],
  }
  const merged = mergeManifest({ repo, profile, previous, lastKnown: ['local:@local/alpha', 'local:@local/beta'] })
  const beta = merged.manifest.plugins.find((p) => p.target === '@local/beta')
  assert.equal(beta.enabled, false, 'beta was installed last time and is gone now')
  assert.deepEqual(merged.removedHere.map((p) => p.target), ['@local/beta'])
  assert.equal(merged.manifest.plugins.some((p) => p.target === '@local/beta'), true, 'entry stays in the list')
})

test('a plugin this machine never had keeps its entry untouched', () => {
  const profile = profileWith({ '@local/alpha': 'link:/x/alpha' }, ['@local/alpha'])
  const previous = {
    plugins: [
      { target: '@local/alpha', kind: 'local', dir: 'alpha' },
      { target: '@local/beta', kind: 'local', dir: 'beta' },
    ],
  }
  const merged = mergeManifest({ repo, profile, previous, lastKnown: ['local:@local/alpha'] })
  const beta = merged.manifest.plugins.find((p) => p.target === '@local/beta')
  assert.equal(beta.enabled, undefined, 'never installed here: do not switch it off for everyone')
  assert.deepEqual(merged.removedHere, [])
})

test('push adds genuinely new plugins', () => {
  const profile = profileWith(
    { '@local/alpha': 'link:/x/alpha', '@local/beta': 'link:/x/beta' },
    ['@local/alpha', '@local/beta'],
  )
  const previous = { plugins: [{ target: '@local/alpha', kind: 'local', dir: 'alpha' }] }
  const merged = mergeManifest({ repo, profile, previous })
  assert.deepEqual(merged.added.map((p) => p.target), ['@local/beta'])
  assert.deepEqual(merged.kept, [])
})

test('installed but dropped from the load list: disabled, not missing', () => {
  const profile = profileWith(
    { '@local/alpha': 'link:/x/alpha', '@local/beta': 'link:/x/beta' },
    ['@local/alpha'],
  )
  const manifest = {
    plugins: [
      { target: '@local/alpha', kind: 'local', dir: 'alpha' },
      { target: '@local/beta', kind: 'local', dir: 'beta' },
    ],
  }
  const report = diff({ manifest, repo, profile })
  const byTarget = Object.fromEntries(report.rows.map((r) => [r.target, r.state]))
  assert.equal(byTarget['@local/beta'], 'disabled')
  assert.equal(byTarget['@local/alpha'], 'ok')
  assert.equal(report.summary.missing, 0)
})

test('list says off but this machine still runs it: muted', () => {
  const profile = profileWith({ '@local/alpha': 'link:/x/alpha' }, ['@local/alpha'])
  const manifest = { plugins: [{ target: '@local/alpha', kind: 'local', dir: 'alpha', enabled: false }] }
  const report = diff({ manifest, repo, profile })
  assert.equal(report.rows[0].state, 'muted')
  assert.equal(report.consistent, false)
})

test('push records the enabled flag it finds here', () => {
  const profile = profileWith(
    { '@local/alpha': 'link:/x/alpha', '@local/beta': 'link:/x/beta' },
    ['@local/alpha'],
  )
  const previous = {
    plugins: [
      { target: '@local/alpha', kind: 'local', dir: 'alpha', enabled: true },
      { target: '@local/beta', kind: 'local', dir: 'beta', enabled: true },
    ],
  }
  const merged = mergeManifest({ repo, profile, previous })
  const beta = merged.manifest.plugins.find((p) => p.target === '@local/beta')
  assert.equal(beta.enabled, false, 'beta is installed but switched off here')
  assert.equal(merged.kept.length, 0)
  assert.equal(merged.toggled.length, 1)
})

test('follow installs a listed plugin: dependency + load list', () => {
  const rows = [{ target: '@local/beta', dir: 'beta', kind: 'local', state: 'missing' }]
  const pkg = { dependencies: { '@local/alpha': 'link:/x/alpha' }, dsh: { profile: { bundles: ['@local/alpha'] } } }
  const { pkg: next, changed } = applyPlanToProfile({ pkg, rows, repo })
  assert.equal(next.dependencies['@local/beta'], 'link:' + join(REPO_ROOT, 'beta'))
  assert.ok(next.dsh.profile.bundles.includes('@local/beta'))
  assert.ok(next.dsh.profile.bundles.includes('@local/alpha'), 'existing entries stay')
  assert.deepEqual(changed.map((c) => c.action), ['install'])
})

test('follow switches off a plugin without removing it', () => {
  const rows = [{ target: '@local/alpha', dir: 'alpha', kind: 'local', state: 'muted' }]
  const pkg = { dependencies: { '@local/alpha': 'link:/x/alpha' }, dsh: { profile: { bundles: ['@local/alpha'] } } }
  const { pkg: next } = applyPlanToProfile({ pkg, rows, repo })
  assert.deepEqual(next.dsh.profile.bundles, [])
  assert.equal(next.dependencies['@local/alpha'], 'link:/x/alpha', 'dependency must survive')
})

test('follow switches a plugin back on', () => {
  const rows = [{ target: '@local/alpha', dir: 'alpha', kind: 'local', state: 'disabled' }]
  const pkg = { dependencies: { '@local/alpha': 'link:/x/alpha' }, dsh: { profile: { bundles: [] } } }
  const { pkg: next } = applyPlanToProfile({ pkg, rows, repo })
  assert.deepEqual(next.dsh.profile.bundles, ['@local/alpha'])
})

test('third-party installs are skipped, not guessed', () => {
  const rows = [{ target: 'dsh-mermaid', kind: 'npm', state: 'missing' }]
  const pkg = { dependencies: {}, dsh: { profile: { bundles: [] } } }
  const { changed, skipped } = applyPlanToProfile({ pkg, rows, repo })
  assert.deepEqual(changed, [])
  assert.equal(skipped[0].reason, 'third-party-needs-manual-install')
})

test('plan covers exactly the three actionable states', () => {
  const rows = [
    { target: 'a', state: 'missing' },
    { target: 'b', state: 'disabled' },
    { target: 'c', state: 'muted' },
    { target: 'd', state: 'ok' },
    { target: 'e', state: 'extra' },
    { target: 'f', state: 'outdated' },
  ]
  const plan = planActions(rows)
  assert.deepEqual(plan.install.map((r) => r.target), ['a'])
  assert.deepEqual(plan.enable.map((r) => r.target), ['b'])
  assert.deepEqual(plan.disable.map((r) => r.target), ['c'])
  assert.equal(plan.total, 3)
})

test('action sheet notes switches that differ', () => {
  const profile = profileWith({ '@local/alpha': 'link:/x/alpha' }, ['@local/alpha'])
  const manifest = { plugins: [{ target: '@local/alpha', kind: 'local', dir: 'alpha', enabled: false }] }
  const text = renderActions(diff({ manifest, repo, profile }))
  assert.match(text, /清单要求禁用/)
})

test('action sheet names what to install and what to remove', () => {
  const profile = profileWith({ '@local/alpha': 'link:/x/alpha' }, ['@local/alpha'])
  const manifest = { plugins: [{ target: '@local/alpha', kind: 'local', dir: 'alpha' }, { target: '@local/beta', kind: 'local', dir: 'beta' }] }
  const text = renderActions(diff({ manifest, repo, profile }))
  assert.match(text, /要装 \/ 要升/)
  assert.match(text, /@local\/beta/)
  assert.doesNotMatch(text, /要卸|要删/)
})

test('real checkout: repo scan finds the plugin set', () => {
  const scanned = scanRepo(REPO_ROOT)
  assert.ok(scanned.length >= 20, `only ${scanned.length} plugins scanned`)
  assert.ok(scanned.some((p) => p.dir === 'plugin-sync'))
  const real = readManifest(REPO_ROOT)
  assert.ok(Array.isArray(real.plugins))
})


// Regression gate (2026-12-10): 后台自动跟随把 host 带崩过（调用未定义的
// `trail()`），而且用户要求插件永不自作主张。这里直接对源码立规矩：
// 没有定时器、没有后台 git，日志调用只能用已定义的 `trace()`。
test('host half never schedules background work', () => {
  const source = readFileSync(join(REPO_ROOT, 'plugin-sync', 'index.js'), 'utf8')
  assert.doesNotMatch(source, /setInterval\s*\(/, 'background interval found')
  assert.doesNotMatch(source, /setTimeout\s*\(/, 'background timeout found')
  assert.doesNotMatch(source, /autoFollow|autoBusy|gitAsync/, 'background follow code found')
  assert.doesNotMatch(source, /\btrail\s*\(/, 'undefined helper trail() used')
  assert.match(source, /function trace\(/, 'trace() helper missing')
})

test('CLI status exits 0 when the manifest matches this machine', () => {
  const out = execFileSync(process.execPath, [join(REPO_ROOT, 'scripts', 'sync-plugins.mjs'), 'status'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 60_000,
  })
  assert.match(out, /一致|有差异/)
  let code = 0
  try {
    execFileSync(process.execPath, [join(REPO_ROOT, 'scripts', 'sync-plugins.mjs'), 'status'], { cwd: REPO_ROOT, stdio: 'ignore' })
  } catch (error) {
    code = error.status ?? 1
  }
  assert.equal(code, 0, `status exited ${code}`)
})

console.log(results.join('\n'))
console.log(`\n${results.length} checks passed`)