// Shared logic for 插件同步 (plugin-sync).
//
// One list, two local facts, and no versions:
// - the list: plugins.manifest.json at the repo root (tracked by git);
// - the local truth: ~/.dsh/profiles/<name>/package.json (dependencies + bundles).
//
// The list says which plugins every machine should have and whether they should
// be on. Nothing here compares versions: the plugin market already reports
// updates for the Git source, so "newer" is simply "installed".

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const MANIFEST_REL = 'plugins.manifest.json'
export const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const SKIP_DIRS = new Set(['.git', '.dsh-backups', '.workflow-lite', 'scripts', 'node_modules'])

export function profileDir() {
  if (process.env.DSH_PROFILE_DIR) return resolve(process.env.DSH_PROFILE_DIR)
  return join(homedir(), '.dsh', 'profiles', 'desktop')
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function isDirectory(dir) {
  try {
    return statSync(dir).isDirectory()
  } catch {
    return false
  }
}

function expandHome(value) {
  return resolve(value.replace(/^~(?=$|[\\/])/, homedir()))
}

/** The nearest enclosing checkout, starting at `start` and walking up. */
function repoAbove(start) {
  let dir = resolve(start)
  for (;;) {
    if (isDirectory(dir) && existsSync(join(dir, '.git'))) return dir
    const up = dirname(dir)
    if (up === dir) return null
    dir = up
  }
}

/**
 * Where the list's checkout is.
 *
 * This plugin is installed both ways: linked into the repo itself (its own
 * location is inside the checkout), and from Git like any package (its location
 * is a copy under the profile's node_modules, far from any checkout). So the
 * repository is searched for instead of assumed:
 *
 *   1. DSH_PLUGIN_SYNC_REPO, when set;
 *   2. `repoRoot` in ~/.dsh/storages/plugin-sync/config.json;
 *   3. the checkout this copy is installed inside;
 *   4. a checkout the profile links to (every `link:` dependency that sits in a
 *      repo carrying the list) — which is how an installed-from-Git copy finds
 *      the very checkout the other plugins are linked from.
 *
 * `source` names which step answered, so the status payload can say it.
 */
export function resolveRepoRoot({
  start = PACKAGE_ROOT,
  env = process.env,
  configFile = join(homedir(), '.dsh', 'storages', 'plugin-sync', 'config.json'),
  profile = profileDir(),
} = {}) {
  const fromEnv = env.DSH_PLUGIN_SYNC_REPO
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') {
    const root = repoAbove(expandHome(fromEnv.trim()))
    if (root !== null) return { root, source: 'env' }
  }

  const configured = readJson(configFile)?.repoRoot
  if (typeof configured === 'string' && configured.trim() !== '') {
    const root = repoAbove(expandHome(configured.trim()))
    if (root !== null) return { root, source: 'config' }
  }

  const inside = repoAbove(start)
  if (inside !== null) return { root: inside, source: 'install' }

  const deps = readJson(join(profile, 'package.json'))?.dependencies ?? {}
  let fallback = null
  for (const spec of Object.values(deps)) {
    if (typeof spec !== 'string' || !spec.startsWith('link:')) continue
    // `resolve`, not `join`: a `link:` spec is usually absolute, and join would
    // paste it under the profile instead of replacing it.
    const root = repoAbove(resolve(profile, spec.slice('link:'.length)))
    if (root === null) continue
    if (existsSync(join(root, MANIFEST_REL))) return { root, source: 'profile-link' }
    // A checkout older than the list is still the right checkout: pull brings
    // the list down, and that is the only way out of that state.
    fallback ??= root
  }
  if (fallback !== null) return { root: fallback, source: 'profile-link' }

  return { root: resolve(start), source: 'none' }
}

const resolvedRepo = resolveRepoRoot()
export const REPO_ROOT = resolvedRepo.root
/** How REPO_ROOT was found: env / config / install / profile-link / none. */
export const REPO_SOURCE = resolvedRepo.source
export const MANIFEST_FILE = join(REPO_ROOT, MANIFEST_REL)

/** What to say when no checkout was found, and where to point it by hand. */
export function repoMissingHint(root = REPO_ROOT, source = REPO_SOURCE) {
  return `找不到 Git 仓库：${root}（来源：${source}）。把仓库路径写进 ~/.dsh/storages/plugin-sync/config.json 的 repoRoot，或设环境变量 DSH_PLUGIN_SYNC_REPO。`
}

/** Plugins checked out in this repo: { dir, name }. */
export function scanRepo(repoRoot = REPO_ROOT) {
  const out = []
  let entries = []
  try {
    entries = readdirSync(repoRoot)
  } catch {
    return out
  }
  for (const dir of entries) {
    if (SKIP_DIRS.has(dir) || dir.startsWith('.')) continue
    const pkgFile = join(repoRoot, dir, 'package.json')
    if (!existsSync(pkgFile)) continue
    try {
      if (!statSync(join(repoRoot, dir)).isDirectory()) continue
    } catch {
      continue
    }
    const pkg = readJson(pkgFile)
    if (!pkg || typeof pkg.name !== 'string') continue
    out.push({ dir, name: pkg.name })
  }
  return out.sort((a, b) => a.dir.localeCompare(b.dir))
}

/** What this machine's profile records: deps (name -> spec) and bundles (names). */
export function scanProfile(dir = profileDir()) {
  const pkg = readJson(join(dir, 'package.json'))
  if (!pkg) return null
  const deps = pkg.dependencies !== null && typeof pkg.dependencies === 'object' ? pkg.dependencies : {}
  const bundlesRaw = pkg.dsh?.profile?.bundles ?? pkg.bundles ?? []
  const bundles = Array.isArray(bundlesRaw) ? bundlesRaw.filter((v) => typeof v === 'string') : []
  return { dir, deps, bundles }
}

/** A repo plugin may be registered as `name`, its dir, or `@local/<dir>`. */
export function bundleKeysFor(name, dir) {
  const short = name.startsWith('@local/') ? name.slice('@local/'.length) : name
  return new Set([name, dir, short, `@local/${dir}`])
}

function depKeyFor(deps, keys) {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(deps, key)) return key
  }
  return null
}

function listedInBundles(bundles, keys) {
  return bundles.some((entry) => keys.has(entry))
}

export function readManifest(repoRoot = REPO_ROOT) {
  const parsed = readJson(join(repoRoot, MANIFEST_REL))
  if (!parsed || !Array.isArray(parsed.plugins)) return { format: 1, plugins: [] }
  return {
    format: parsed.format ?? 1,
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : undefined,
    plugins: parsed.plugins.filter((p) => p !== null && typeof p === 'object' && typeof p.target === 'string'),
  }
}

/**
 * The list against this machine, one row per listed plugin.
 *
 * `state` is the only thing the panel and the plan need:
 *   ok       installed and on/off exactly as the list wants
 *   missing  the list wants it, this machine has not installed it
 *   off      installed, but not in the load list while the list wants it on
 *   on       in the load list while the list wants it off
 *   nopull   the list names a repo plugin this checkout does not have
 */
export function diff({ manifest = readManifest(), repo = scanRepo(), profile = scanProfile() } = {}) {
  if (!profile) return null
  const byName = new Map(repo.map((p) => [p.name, p]))
  const byDir = new Map(repo.map((p) => [p.dir, p]))

  const rows = []
  for (const entry of manifest.plugins) {
    const kind = entry.kind === 'npm' ? 'npm' : 'local'
    const dir = typeof entry.dir === 'string' ? entry.dir : null
    const want = entry.enabled !== false

    if (kind === 'local') {
      const plugin = (dir === null ? null : byDir.get(dir)) ?? byName.get(entry.target) ?? null
      if (plugin === null) {
        rows.push({ target: entry.target, dir, kind, installed: false, enabled: false, want, state: 'nopull' })
        continue
      }
      const keys = bundleKeysFor(plugin.name, plugin.dir)
      const depKey = depKeyFor(profile.deps, keys)
      if (depKey === null) {
        rows.push({ target: plugin.name, dir: plugin.dir, kind, installed: false, enabled: false, want, state: 'missing' })
        continue
      }
      const enabled = listedInBundles(profile.bundles, keys)
      const state = enabled === want ? 'ok' : want ? 'off' : 'on'
      rows.push({ target: plugin.name, dir: plugin.dir, kind, installed: true, enabled, want, state })
      continue
    }

    const installed = Object.prototype.hasOwnProperty.call(profile.deps, entry.target)
    const keys = new Set([entry.target])
    const enabled = installed && listedInBundles(profile.bundles, keys)
    const state = installed === false ? 'missing' : enabled === want ? 'ok' : want ? 'off' : 'on'
    rows.push({ target: entry.target, dir: null, kind, installed, enabled, want, state })
  }

  const order = { nopull: 0, missing: 1, off: 2, on: 3, ok: 4 }
  rows.sort((a, b) => (order[a.state] ?? 9) - (order[b.state] ?? 9) || a.target.localeCompare(b.target))

  const summary = { ok: 0, missing: 0, off: 0, on: 0, nopull: 0, total: rows.length }
  for (const row of rows) summary[row.state] = (summary[row.state] ?? 0) + 1
  const pending = summary.missing + summary.off + summary.on
  return { manifest, profile, rows, summary, pending, consistent: pending === 0 && summary.nopull === 0 }
}

/** What following the list means on this machine: install, switch on, switch off. */
export function planActions(rows) {
  const install = []
  const enable = []
  const disable = []
  const skipped = []
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row.state === 'missing') install.push(row)
    else if (row.state === 'off') enable.push(row)
    else if (row.state === 'on') disable.push(row)
    else if (row.state === 'nopull') skipped.push({ target: row.target, reason: 'not-in-this-checkout' })
  }
  return { install, enable, disable, skipped, total: install.length + enable.length + disable.length }
}

/**
 * Apply a plan to a profile package.json, in memory.
 *
 * Only two things change: the dependency entry of a plugin being installed (a
 * `link:` for this repo's plugins, the package name for third-party ones), and
 * the load list for install/enable/disable. Nothing is ever removed from the
 * dependency list, so a plugin that is switched off stays installed.
 */
export function applyPlanToProfile({ pkg, rows, repoRoot = REPO_ROOT, repo = scanRepo() }) {
  const next = JSON.parse(JSON.stringify(pkg ?? {}))
  next.dependencies = next.dependencies !== null && typeof next.dependencies === 'object' ? { ...next.dependencies } : {}
  const profile = next.dsh?.profile
  const current = Array.isArray(profile?.bundles) ? [...profile.bundles] : []
  const bundles = [...current]
  const plan = planActions(rows)
  const byName = new Map(repo.map((p) => [p.name, p]))
  const byDir = new Map(repo.map((p) => [p.dir, p]))
  const changed = []
  const skipped = [...plan.skipped]

  const findLocal = (row) => (row.dir === null ? null : byDir.get(row.dir)) ?? byName.get(row.target) ?? null
  const running = (keys) => bundles.some((entry) => keys.has(entry))
  const start = (keys, name) => {
    if (running(keys)) return false
    bundles.push(name)
    return true
  }
  const stop = (keys) => {
    let removed = false
    for (let i = bundles.length - 1; i >= 0; i -= 1) {
      if (keys.has(bundles[i])) {
        bundles.splice(i, 1)
        removed = true
      }
    }
    return removed
  }

  for (const row of plan.install) {
    if (row.kind === 'local') {
      const plugin = findLocal(row)
      if (plugin === null) {
        skipped.push({ target: row.target, reason: 'not-in-this-checkout' })
        continue
      }
      const keys = bundleKeysFor(plugin.name, plugin.dir)
      next.dependencies[`@local/${plugin.dir}`] = `link:${join(repoRoot, plugin.dir)}`
      // The list may want it installed but off: install it, do not start it.
      if (row.want !== false) start(keys, plugin.name)
      changed.push({ target: plugin.name, action: 'install' })
      continue
    }
    next.dependencies[row.target] = typeof row.spec === 'string' ? row.spec : 'latest'
    if (row.want !== false) start(new Set([row.target]), row.target)
    changed.push({ target: row.target, action: 'install' })
  }

  for (const row of plan.enable) {
    const plugin = row.kind === 'local' ? findLocal(row) : null
    const keys = plugin === null ? new Set([row.target]) : bundleKeysFor(plugin.name, plugin.dir)
    if (plugin === null && !row.installed) {
      skipped.push({ target: row.target, reason: 'not-installed' })
      continue
    }
    if (start(keys, plugin === null ? row.target : plugin.name)) changed.push({ target: row.target, action: 'enable' })
  }

  for (const row of plan.disable) {
    const plugin = row.kind === 'local' ? findLocal(row) : null
    const keys = plugin === null ? new Set([row.target]) : bundleKeysFor(plugin.name, plugin.dir)
    if (stop(keys)) changed.push({ target: row.target, action: 'disable' })
  }

  if (JSON.stringify(bundles) !== JSON.stringify(current)) {
    next.dsh = { ...(next.dsh ?? {}), profile: { ...(profile ?? {}), bundles } }
  }

  return { pkg: next, changed, skipped, plan }
}

/** Human-readable summary of what following the list means here. */
export function renderActions({ rows }) {
  const plan = planActions(rows)
  const lines = []
  for (const row of plan.install) {
    lines.push(`- 装上 ${row.target}${row.kind === 'npm' ? '（npm）' : '（本机仓库）'}`)
  }
  for (const row of plan.enable) lines.push(`- 打开 ${row.target}`)
  for (const row of plan.disable) lines.push(`- 关掉 ${row.target}`)
  for (const row of plan.skipped) lines.push(`- 跳过 ${row.target}（本机仓库里没有这个目录，先 git pull）`)
  if (lines.length === 0) return '已经和清单一致。'
  return lines.join('\n')
}
/* ---------- this machine, as the list should record it ---------- */

/**
 * What this machine actually has: every installed plugin (except official core
 * packages) with `enabled: false` when it is not in the load list.
 */
export function snapshotLocal({ repo = scanRepo(), profile = scanProfile() } = {}) {
  if (!profile) return null
  const byDir = new Map(repo.map((p) => [p.dir, p]))
  const byName = new Map(repo.map((p) => [p.name, p]))
  const plugins = []
  for (const [dep, spec] of Object.entries(profile.deps)) {
    if (dep.startsWith('@deepseek-ai/')) continue
    const dir = dep.startsWith('@local/') ? dep.slice('@local/'.length) : null
    const plugin = dir === null ? byName.get(dep) ?? null : byDir.get(dir) ?? null
    const keys = plugin === null ? new Set([dep]) : bundleKeysFor(plugin.name, plugin.dir)
    const running = listedInBundles(profile.bundles, keys)
    const entry = { target: plugin === null ? dep : plugin.name, kind: plugin === null ? 'npm' : 'local' }
    if (plugin !== null) entry.dir = plugin.dir
    if (!running) entry.enabled = false
    plugins.push(entry)
  }
  plugins.sort((a, b) => a.target.localeCompare(b.target))
  return { format: 1, plugins }
}

/**
 * This machine against the committed list.
 *
 * state:
 *   ok       installed and on/off exactly as Git says
 *   missing  Git lists it, this machine has not installed it (pull installs it)
 *   off      Git wants it on, this machine has it off (pull switches it on)
 *   on       Git wants it off, this machine has it on (pull switches it off)
 *   extra    installed here, absent from Git (the push button would add it)
 */
export function compareStates({ gitList, local }) {
  if (local === null) return null
  const list = Array.isArray(gitList?.plugins) ? gitList.plugins : []
  const localByKey = new Map()
  for (const entry of local.plugins) localByKey.set(entry.dir ? `dir:${entry.dir}` : `pkg:${entry.target}`, entry)

  const rows = []
  const seen = new Set()
  for (const entry of list) {
    const key = typeof entry.dir === 'string' && entry.dir.length > 0 ? `dir:${entry.dir}` : `pkg:${entry.target}`
    seen.add(key)
    const mine = localByKey.get(key) ?? null
    const gitEnabled = entry.enabled !== false
    const installed = mine !== null
    const running = installed && mine.enabled !== false
    let state
    if (!installed) state = 'missing'
    else if (running === gitEnabled) state = 'ok'
    else state = gitEnabled ? 'off' : 'on'
    rows.push({
      key,
      target: entry.target,
      dir: entry.dir ?? null,
      kind: entry.kind === 'npm' ? 'npm' : 'local',
      inGit: true,
      gitEnabled,
      installed,
      running,
      state,
    })
  }
  for (const entry of local.plugins) {
    const key = entry.dir ? `dir:${entry.dir}` : `pkg:${entry.target}`
    if (seen.has(key)) continue
    rows.push({
      key,
      target: entry.target,
      dir: entry.dir ?? null,
      kind: entry.kind === 'npm' ? 'npm' : 'local',
      inGit: false,
      gitEnabled: false,
      installed: true,
      running: entry.enabled !== false,
      state: 'extra',
    })
  }

  const order = { extra: 0, missing: 1, off: 2, on: 3, ok: 4 }
  rows.sort((a, b) => (order[a.state] ?? 9) - (order[b.state] ?? 9) || a.target.localeCompare(b.target))
  const summary = { ok: 0, missing: 0, off: 0, on: 0, extra: 0, total: rows.length }
  for (const row of rows) summary[row.state] = (summary[row.state] ?? 0) + 1
  const pending = summary.missing + summary.off + summary.on
  return {
    rows,
    summary,
    pending,
    consistent: pending === 0,
    pushChanges: summary.extra + rows.filter((row) => row.inGit && row.state !== 'ok' && row.installed).length,
  }
}

/** Write the list back. The caller decides whether to commit it — this never runs git. */
export function writeManifest(manifest, repoRoot = REPO_ROOT) {
  const body = {
    format: manifest?.format ?? 1,
    updatedAt: new Date().toISOString(),
    plugins: Array.isArray(manifest?.plugins) ? manifest.plugins : [],
  }
  writeFileSync(join(repoRoot, MANIFEST_REL), `${JSON.stringify(body, null, 2)}\n`, 'utf8')
  return body
}
