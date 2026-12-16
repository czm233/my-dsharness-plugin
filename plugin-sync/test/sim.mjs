// Gate for 插件同步: what this machine has, what Git says, and the three
// buttons in between (compare / pull / push).
//
// The Git part runs against a throwaway bare remote in /tmp, so the real
// repository is never touched. Exit code decides pass/fail (AGENTS.md §3.5).

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  REPO_ROOT,
  applyPlanToProfile,
  bundleKeysFor,
  compareStates,
  diff,
  planActions,
  readManifest,
  renderActions,
  resolveRepoRoot,
  scanProfile,
  scanRepo,
  snapshotLocal,
  writeManifest,
} from '../lib/manifest.mjs'
import { fetchListFromRemote, gitPull, gitPushList, readListFromGit } from '../lib/git.mjs'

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
const list = (plugins) => ({ format: 1, plugins })

/* ---------- this machine as the list should record it ---------- */

check('a snapshot names installed plugins and marks the ones switched off', () => {
  const snap = snapshotLocal({
    repo,
    profile: profile(
      { '@local/alpha': 'link:/x/alpha', 'dsh-mermaid': '0.4.2' },
      ['@local/alpha'],
    ),
  })
  assert.deepEqual(snap.plugins, [
    { target: '@local/alpha', kind: 'local', dir: 'alpha' },
    { target: 'dsh-mermaid', kind: 'npm', enabled: false },
  ])
})

check('official core packages never enter the snapshot', () => {
  const snap = snapshotLocal({
    repo,
    profile: profile({ '@deepseek-ai/dsh-agent': '1.0.0', '@local/alpha': 'link:/x/alpha' }, ['@local/alpha']),
  })
  assert.deepEqual(snap.plugins.map((p) => p.target), ['@local/alpha'])
})

check('a repo plugin registered under its plain name is still a local entry', () => {
  const snap = snapshotLocal({
    repo: [{ name: 'dsh-bark-notifications', dir: 'dsh-bark-notifications' }],
    profile: profile({ 'dsh-bark-notifications': 'link:/x/dsh-bark-notifications' }, ['dsh-bark-notifications']),
  })
  assert.deepEqual(snap.plugins, [{ target: 'dsh-bark-notifications', kind: 'local', dir: 'dsh-bark-notifications' }])
})

check('a switched-off plugin keeps enabled:false across a write and read', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-sync-list-'))
  writeManifest(list([{ target: 'dsh-mermaid', kind: 'npm', enabled: false }]), dir)
  const back = readManifest(dir)
  assert.deepEqual(back.plugins, [{ target: 'dsh-mermaid', kind: 'npm', enabled: false }])
})

/* ---------- this machine against the committed list ---------- */

const gitList = list([
  { target: '@local/alpha', kind: 'local', dir: 'alpha' },
  { target: '@local/beta', kind: 'local', dir: 'beta' },
  { target: 'dsh-mermaid', kind: 'npm' },
  { target: 'dsh-off', kind: 'npm', enabled: false },
])

const mine = snapshotLocal({
  repo,
  profile: profile(
    { '@local/alpha': 'link:/x/alpha', '@local/beta': 'link:/x/beta', 'dsh-mermaid': '0.4.2', 'dsh-off': '1.0.0', 'dsh-extra': '2.0.0' },
    ['@local/alpha', 'dsh-mermaid', 'dsh-off', 'dsh-extra'],
  ),
})

check('every difference has its own state', () => {
  const cmp = compareStates({ gitList, local: mine })
  const byTarget = Object.fromEntries(cmp.rows.map((row) => [row.target, row.state]))
  assert.equal(byTarget['@local/alpha'], 'ok')
  assert.equal(byTarget['@local/beta'], 'off', 'installed but off while Git wants it on')
  assert.equal(byTarget['dsh-mermaid'], 'ok')
  assert.equal(byTarget['dsh-off'], 'on', 'running while Git wants it off')
  assert.equal(byTarget['dsh-extra'], 'extra')
  assert.equal(cmp.summary.missing, 0)
  assert.equal(cmp.consistent, false)
})

check('a listed plugin this machine lacks is missing, not extra', () => {
  const cmp = compareStates({ gitList: list([{ target: '@local/ghost', kind: 'local', dir: 'ghost' }]), local: mine })
  const ghost = cmp.rows.find((row) => row.target === '@local/ghost')
  assert.equal(ghost.state, 'missing')
  assert.equal(ghost.installed, false)
  assert.equal(cmp.pending, 1)
})

check('identical sides come out consistent', () => {
  const cmp = compareStates({ gitList: mine, local: mine })
  assert.equal(cmp.consistent, true)
  assert.equal(cmp.pending, 0)
  assert.equal(cmp.summary.ok, mine.plugins.length)
})

/* ---------- what following the list does ---------- */

check('the plan installs what is missing, including a plugin the list keeps off', () => {
  const rows = diff({
    manifest: gitList,
    repo,
    profile: profile({ '@local/alpha': 'link:/x/alpha', '@local/beta': 'link:/x/beta' }, ['@local/alpha', '@local/beta']),
  }).rows
  const plan = planActions(rows)
  assert.deepEqual(plan.install.map((r) => r.target).sort(), ['dsh-mermaid', 'dsh-off'])
  const { pkg } = applyPlanToProfile({ pkg: { dependencies: {} }, rows, repoRoot: '/repo', repo })
  assert.equal(pkg.dependencies['dsh-mermaid'], 'latest')
  assert.equal(pkg.dependencies['dsh-off'], 'latest')
  assert.deepEqual(pkg.dsh.profile.bundles, ['dsh-mermaid'], 'the off one is installed but not started')
})

check('a plugin the list wants off is switched off, never uninstalled', () => {
  const rows = diff({
    manifest: gitList,
    repo,
    profile: profile({ '@local/alpha': 'link:/x/alpha', '@local/beta': 'link:/x/beta', 'dsh-off': '1.0.0' }, ['dsh-off']),
  }).rows
  const plan = planActions(rows)
  assert.deepEqual(plan.disable.map((r) => r.target), ['dsh-off'])
  const { pkg, changed } = applyPlanToProfile({
    pkg: { dependencies: { 'dsh-off': '1.0.0' }, dsh: { profile: { bundles: ['dsh-off'] } } },
    rows,
    repoRoot: '/repo',
    repo,
  })
  assert.equal(pkg.dependencies['dsh-off'], '1.0.0')
  assert.equal(pkg.dsh.profile.bundles.includes('dsh-off'), false)
  assert.ok(changed.some((item) => item.action === 'disable'))
})

check('the action sheet names a plugin this checkout cannot supply', () => {
  const rows = diff({ manifest: list([{ target: '@local/ghost', kind: 'local', dir: 'ghost' }]), repo, profile: profile({}, []) }).rows
  assert.match(renderActions({ rows }), /git pull/)
})

/* ---------- Git, on a throwaway remote ---------- */

const root = mkdtempSync(join(tmpdir(), 'plugin-sync-git-'))
const remote = join(root, 'remote.git')
const origin = join(root, 'origin')
const clone = join(root, 'clone')
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

execFileSync('git', ['init', '--bare', '-b', 'main', remote])
mkdirSync(origin, { recursive: true })
git(origin, 'init', '-b', 'main')
git(origin, 'config', 'user.email', 'gate@example.invalid')
git(origin, 'config', 'user.name', 'gate')
writeFileSync(join(origin, 'README.md'), 'gate\n')
writeManifest(list([{ target: '@local/alpha', kind: 'local', dir: 'alpha' }]), origin)
git(origin, 'add', '-A')
git(origin, 'commit', '-m', 'init')
git(origin, 'remote', 'add', 'origin', remote)
git(origin, 'push', '-u', 'origin', 'main')
execFileSync('git', ['clone', remote, clone], { stdio: ['ignore', 'pipe', 'pipe'] })

check('the committed list is what readListFromGit returns', () => {
  const read = readListFromGit(origin)
  assert.equal(read.source, 'git')
  assert.deepEqual(read.list.plugins.map((p) => p.target), ['@local/alpha'])
})

check('push writes this machine into the list, commits and pushes it', () => {
  const snap = snapshotLocal({ repo, profile: profile({ '@local/alpha': 'link:/x/alpha', 'dsh-mermaid': '0.4.2' }, ['@local/alpha']) })
  writeManifest(snap, origin)
  const pushed = gitPushList(origin)
  assert.equal(pushed.ok, true, pushed.output)
  assert.equal(pushed.committed, true)
  assert.equal(git(remote, 'show', 'main:plugins.manifest.json').includes('dsh-mermaid'), true)
})

check('push leaves other staged files alone and refuses them', () => {
  writeFileSync(join(origin, 'stray.txt'), 'x\n')
  git(origin, 'add', 'stray.txt')
  writeManifest(list([{ target: 'dsh-other', kind: 'npm' }]), origin)
  const pushed = gitPushList(origin)
  assert.equal(pushed.ok, false)
  assert.match(pushed.output, /别的文件/)
  git(origin, 'reset', '--quiet', 'HEAD', '--', 'stray.txt')
})

check('pull brings the committed list down to the other machine', () => {
  const pulled = gitPull(clone)
  assert.equal(pulled.ok, true, pulled.output)
  const read = readListFromGit(clone)
  assert.equal(read.list.plugins.some((p) => p.target === 'dsh-mermaid'), true)
})

/* ---------- push carries the list, not this machine\'s other commits ---------- */

check('a commit that only exists here never reaches the remote', () => {
  const root2 = mkdtempSync(join(tmpdir(), 'plugin-sync-only-'))
  const remote2 = join(root2, 'remote.git')
  const work = join(root2, 'work')
  execFileSync('git', ['init', '--bare', '-b', 'main', remote2])
  mkdirSync(work)
  const run = (...args) => execFileSync('git', args, { cwd: work, encoding: 'utf8' }).trim()
  run('init', '-b', 'main')
  run('config', 'user.email', 'gate@example.invalid')
  run('config', 'user.name', 'gate')
  writeFileSync(join(work, 'plugins.manifest.json'), JSON.stringify(list([{ target: 'old', kind: 'npm' }])))
  writeFileSync(join(work, 'README.md'), 'base\n')
  run('add', '-A')
  run('commit', '-m', 'base')
  run('remote', 'add', 'origin', remote2)
  run('push', '-u', 'origin', 'main')
  const base = run('rev-parse', 'HEAD')

  // Local-only work that must stay here.
  writeFileSync(join(work, 'local-only-plugin.mjs'), 'export const x = 1\n')
  run('add', '-A')
  run('commit', '-m', 'local only')
  const localOnly = run('rev-parse', 'HEAD')

  writeManifest(list([{ target: 'new', kind: 'npm' }]), work)
  const pushed = gitPushList(work, 'plugin-sync: 更新插件清单')
  assert.equal(pushed.ok, true, pushed.output)

  const at = (...args) => execFileSync('git', args, { cwd: remote2, encoding: 'utf8' }).trim()
  assert.equal(at('rev-parse', 'main^'), base, 'the pushed commit sits directly on the old remote head')
  assert.equal(at('rev-list', 'main').split('\n').includes(localOnly), false, 'the local-only commit is not on the remote')
  assert.equal(at('ls-tree', '--name-only', 'main').split('\n').includes('local-only-plugin.mjs'), false)
  assert.equal(JSON.parse(at('show', 'main:plugins.manifest.json')).plugins[0].target, 'new')
  assert.equal(run('rev-list', 'HEAD').split('\n').includes(at('rev-parse', 'main')), true, 'this branch merged the pushed commit back')
  assert.equal(run('rev-list', 'HEAD').split('\n').includes(localOnly), true, 'its own commit is still here')
  assert.equal(run('status', '--porcelain'), '', 'no leftovers in the working tree')
})

check('a change pushed from the other machine is visible before this one pulls', () => {
  // clone B pushes; clone A still sits on the old HEAD — exactly the case that used
  // to make pull answer "两边一致，不需要拉取".
  const root3 = mkdtempSync(join(tmpdir(), 'plugin-sync-remote-'))
  const remote3 = join(root3, 'remote.git')
  const a = join(root3, 'a')
  const b = join(root3, 'b')
  execFileSync('git', ['init', '--bare', '-b', 'main', remote3])
  const g = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  mkdirSync(a)
  g(a, 'init', '-b', 'main')
  g(a, 'config', 'user.email', 'gate@example.invalid')
  g(a, 'config', 'user.name', 'gate')
  writeManifest(list([{ target: 'alpha', kind: 'npm' }]), a)
  g(a, 'add', '-A')
  g(a, 'commit', '-m', 'base')
  g(a, 'remote', 'add', 'origin', remote3)
  g(a, 'push', '-u', 'origin', 'main')
  execFileSync('git', ['clone', remote3, b], { stdio: ['ignore', 'pipe', 'pipe'] })
  g(b, 'config', 'user.email', 'gate@example.invalid')
  g(b, 'config', 'user.name', 'gate')

  // B switches a plugin off and pushes the list.
  writeManifest(list([{ target: 'alpha', kind: 'npm' }, { target: 'beta', kind: 'npm', enabled: false }]), b)
  const pushed = gitPushList(b, 'plugin-sync: 更新插件清单')
  assert.equal(pushed.ok, true, pushed.output)

  // A has not pulled: its committed list is stale, the remote one is not.
  assert.deepEqual(readListFromGit(a).list.plugins.map((p) => p.target), ['alpha'])
  const remote = fetchListFromRemote(a)
  assert.equal(remote.behind, 1)
  assert.deepEqual(remote.list.plugins.map((p) => p.target), ['alpha', 'beta'])

  const cmp = compareStates({ gitList: remote.list, local: snapshotLocal({ repo, profile: profile({ alpha: '1.0.0' }, ['alpha']) }) })
  assert.equal(cmp.rows.find((row) => row.target === 'beta').installed, false, 'the new entry is missing on this machine')
  assert.ok(cmp.pending > 0, 'so the panel must not answer "nothing to do"')
})

check('pull still works when this branch has commits of its own', () => {
  // The old ff-only pull failed as soon as the local branch carried any commit,
  // which is the normal state while the plugin itself is being developed.
  const root4 = mkdtempSync(join(tmpdir(), 'plugin-sync-diverge-'))
  const remote4 = join(root4, 'remote.git')
  const a = join(root4, 'a')
  execFileSync('git', ['init', '--bare', '-b', 'main', remote4])
  mkdirSync(a)
  const g = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  g(a, 'init', '-b', 'main')
  g(a, 'config', 'user.email', 'gate@example.invalid')
  g(a, 'config', 'user.name', 'gate')
  writeManifest(list([{ target: 'alpha', kind: 'npm' }]), a)
  g(a, 'add', '-A')
  g(a, 'commit', '-m', 'base')
  g(a, 'remote', 'add', 'origin', remote4)
  g(a, 'push', '-u', 'origin', 'main')

  // Another machine pushes a list change.
  const other = join(root4, 'other')
  execFileSync('git', ['clone', remote4, other], { stdio: ['ignore', 'pipe', 'pipe'] })
  g(other, 'config', 'user.email', 'gate@example.invalid')
  g(other, 'config', 'user.name', 'gate')
  writeManifest(list([{ target: 'alpha', kind: 'npm' }, { target: 'beta', kind: 'npm' }]), other)
  g(other, 'add', '-A')
  g(other, 'commit', '-m', 'other machine: list')
  g(other, 'push')

  // This branch has its own commit, so the branches diverge.
  writeFileSync(join(a, 'note.txt'), 'local work\n')
  g(a, 'add', '-A')
  g(a, 'commit', '-m', 'local work')
  const before = g(a, 'rev-parse', 'HEAD')

  const pulled = gitPull(a)
  assert.equal(pulled.ok, true, pulled.output)
  assert.deepEqual(readListFromGit(a).list.plugins.map((p) => p.target), ['alpha', 'beta'])
  assert.equal(g(a, 'rev-list', 'HEAD').split('\n').includes(before), true, 'the local commit survives')
  assert.equal(readFileSync(join(a, 'note.txt'), 'utf8'), 'local work\n')
})

/* ---------- the host half, loaded for real ---------- */

const routes = []
const fakeChild = {
  effect: (fn) => fn(),
  connection: { fetch: { register: (config) => { routes.push(config); return () => {} } } },
}
const host = await import('../index.js')
host.apply({ inject: (_services, callback) => callback(fakeChild) })

check('the host registers five routes and no decide route', () => {
  assert.deepEqual(routes.map((r) => r.path), [
    '/api/plugin-sync/status',
    '/api/plugin-sync/pull',
    '/api/plugin-sync/push',
    '/api/plugin-sync/check',
    '/api/plugin-sync/log',
  ])
})

const statusResponse = await routes[0].fetch()
const statusBody = await statusResponse.json()

check('status answers with the comparison the three buttons work from', () => {
  assert.equal(statusResponse.status, 200)
  assert.equal(statusBody.ok, true)
  assert.equal(statusBody.gitSource, 'git')
  assert.equal(typeof statusBody.localCount, 'number')
  assert.equal(typeof statusBody.gitCount, 'number')
  assert.equal(statusBody.rows.length >= statusBody.gitCount, true)
  for (const row of statusBody.rows) {
    assert.ok(['ok', 'missing', 'off', 'on', 'extra'].includes(row.state), row.state)
    assert.ok('installed' in row && 'running' in row && 'inGit' in row && 'gitEnabled' in row)
  }
})

check('status carries the repository state the header prints', () => {
  for (const field of ['branch', 'ahead', 'behind', 'manifestDirty', 'hasUpstream']) {
    assert.ok(field in statusBody.repo, field)
  }
})

/* ---------- the browser half, statically ---------- */

check('the panel has exactly the three buttons and no tick boxes', () => {
  const source = readFileSync(join(REPO_ROOT, 'plugin-sync', 'client.js'), 'utf8')
  for (const url of ['/api/plugin-sync/pull', '/api/plugin-sync/push', '/api/plugin-sync/status']) {
    assert.ok(source.includes(url), url)
  }
  assert.ok(!source.includes('/api/plugin-sync/decide'))
  assert.ok(!source.includes("type: 'checkbox'"))
})

check('pull and push always go through compare and a confirmation', () => {
  const source = readFileSync(join(REPO_ROOT, 'plugin-sync', 'client.js'), 'utf8')
  assert.ok(source.includes("ask('pull')") && source.includes("ask('push')"), 'both buttons run the compare step first')
  assert.ok(source.includes('ps_confirm'), 'a confirmation block is rendered')
  assert.ok(source.includes('samePull') && source.includes('samePush'), 'identical sides skip the confirmation')
  assert.ok(source.includes("fetch(CHECK_URL, { method: 'POST' })"), 'the confirmation compares against the remote, not stale HEAD')
  assert.ok(!source.includes("onClick: () => { void call(PUSH_URL"), 'push is never wired straight to the button')
})

check('the buttons sit above the table and report their own progress', () => {
  const source = readFileSync(join(REPO_ROOT, 'plugin-sync', 'client.js'), 'utf8')
  assert.ok(source.indexOf("className: 'ps_actions'") < source.indexOf("className: 'ps_table'"), 'buttons must render before the table')
  assert.ok(source.includes("aria-busy"))
  for (const key of ['workingCheck', 'workingPull', 'workingPush']) assert.ok(source.includes(key), key)
  assert.ok(source.includes("note.kind"), 'the result line carries a state class')
})

check('no version comparison survives in the module', () => {
  const source = readFileSync(join(REPO_ROOT, 'plugin-sync', 'lib', 'manifest.mjs'), 'utf8')
  assert.ok(!/compareVersions|outdated|repoVersion|localVersion/.test(source))
})

check('the push path only ever stages the list file', () => {
  const source = readFileSync(join(REPO_ROOT, 'plugin-sync', 'lib', 'git.mjs'), 'utf8')
  assert.equal(source.includes("['add', '--', MANIFEST_REL]"), true)
  assert.equal(source.includes("['diff', '--cached', '--name-only']"), true)
})

check('this machine\'s committed list parses and every local entry names a directory', () => {
  const read = readListFromGit(REPO_ROOT)
  assert.equal(read.source, 'git')
  assert.ok(read.list.plugins.length > 0)
  for (const entry of read.list.plugins) {
    if (entry.kind !== 'npm') assert.equal(typeof entry.dir, 'string', entry.target)
  }
})

check('every listed local plugin exists in this checkout', () => {
  const dirs = new Set(scanRepo(REPO_ROOT).map((p) => p.dir))
  for (const entry of readManifest(REPO_ROOT).plugins) {
    if (entry.kind === 'npm') continue
    assert.ok(dirs.has(entry.dir), `manifest names ${entry.dir}, checkout does not have it`)
  }
})

check('both locales describe the Git-first plugin', () => {
  for (const lang of ['zh', 'en']) {
    const dict = JSON.parse(readFileSync(join(REPO_ROOT, 'plugin-sync', 'locale', `${lang}.json`), 'utf8'))
    assert.ok(dict.meta.title.length > 0)
    assert.match(dict.meta.description, /Git/)
  }
})

/* ---------- finding the checkout, installed either way ---------- */

function scratchRepo(root) {
  mkdirSync(join(root, '.git'), { recursive: true })
  writeFileSync(join(root, 'plugins.manifest.json'), JSON.stringify({ format: 1, plugins: [] }), 'utf8')
  return root
}

function scratchProfile(root, deps) {
  const dir = join(root, 'profile')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: deps }), 'utf8')
  return dir
}

check('linked into the repo: the checkout this copy sits in is used', () => {
  const box = mkdtempSync(join(tmpdir(), 'ps-resolve-'))
  const repo = scratchRepo(join(box, 'repo'))
  const start = join(repo, 'plugin-sync')
  mkdirSync(start, { recursive: true })
  const found = resolveRepoRoot({ start, env: {}, configFile: join(box, 'missing.json'), profile: join(box, 'nope') })
  assert.equal(found.root, repo)
  assert.equal(found.source, 'install')
})

check('installed from Git: a linked dependency names the checkout', () => {
  const box = mkdtempSync(join(tmpdir(), 'ps-resolve-'))
  const repo = scratchRepo(join(box, 'repo'))
  const start = join(box, 'profile', 'node_modules', '@local', 'plugin-sync')
  mkdirSync(start, { recursive: true })
  const profile = scratchProfile(box, { '@local/side-chat': `link:${join(repo, 'side-chat')}` })
  const found = resolveRepoRoot({ start, env: {}, configFile: join(box, 'missing.json'), profile })
  assert.equal(found.root, repo)
  assert.equal(found.source, 'profile-link')
})

check('an explicit setting wins over everything else', () => {
  const box = mkdtempSync(join(tmpdir(), 'ps-resolve-'))
  const repo = scratchRepo(join(box, 'repo'))
  const start = join(box, 'node_modules', '@local', 'plugin-sync')
  mkdirSync(start, { recursive: true })
  const fromEnv = resolveRepoRoot({ start, env: { DSH_PLUGIN_SYNC_REPO: repo }, configFile: join(box, 'missing.json') })
  assert.deepEqual([fromEnv.root, fromEnv.source], [repo, 'env'])
  const configFile = join(box, 'config.json')
  writeFileSync(configFile, JSON.stringify({ repoRoot: repo }), 'utf8')
  const fromConfig = resolveRepoRoot({ start, env: {}, configFile })
  assert.deepEqual([fromConfig.root, fromConfig.source], [repo, 'config'])
})

check('nothing found is reported as nothing, not as a detached branch', () => {
  const box = mkdtempSync(join(tmpdir(), 'ps-resolve-'))
  const start = join(box, 'node_modules', '@local', 'plugin-sync')
  mkdirSync(start, { recursive: true })
  const found = resolveRepoRoot({
    start,
    env: {},
    configFile: join(box, 'missing.json'),
    profile: scratchProfile(box, { '@local/side-chat': '1.0.0' }),
  })
  assert.equal(found.source, 'none')
  assert.equal(found.root, start)
})

check('a linked checkout older than the list still wins over giving up', () => {
  const box = mkdtempSync(join(tmpdir(), 'ps-resolve-'))
  const repo = join(box, 'repo')
  mkdirSync(join(repo, '.git'), { recursive: true })
  mkdirSync(join(repo, 'side-chat'), { recursive: true })
  const start = join(box, 'profile', 'node_modules', '@local', 'plugin-sync')
  mkdirSync(start, { recursive: true })
  const profile = scratchProfile(box, { '@local/side-chat': `link:${join(repo, 'side-chat')}` })
  const found = resolveRepoRoot({ start, env: {}, configFile: join(box, 'missing.json'), profile })
  assert.deepEqual([found.root, found.source], [repo, 'profile-link'])
})

console.log(`\n${checks} checks passed`)
