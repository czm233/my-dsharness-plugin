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

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const MANIFEST_FILE = join(REPO_ROOT, 'plugins.manifest.json')
export const MANIFEST_REL = 'plugins.manifest.json'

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
      start(keys, plugin.name)
      changed.push({ target: plugin.name, action: 'install' })
      continue
    }
    next.dependencies[row.target] = typeof row.spec === 'string' ? row.spec : 'latest'
    start(new Set([row.target]), row.target)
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
/* ---------- decisions: the list is edited from the panel ---------- */

/** Identity of a list entry: the repo directory for this repo's plugins, else the package name. */
export function entryKey(entry) {
  return typeof entry.dir === 'string' && entry.dir.length > 0 ? `dir:${entry.dir}` : `pkg:${entry.target}`
}

/**
 * Everything the user can decide about, in one table: listed plugins, plugins
 * installed here but not listed, and repo plugins neither listed nor installed.
 *
 * `inList` is the 装 checkbox, `enabled` the 开 checkbox (only meaningful once
 * the plugin is listed), `state` is what following the list would change.
 */
export function decisionRows({ manifest = readManifest(), repo = scanRepo(), profile = scanProfile() } = {}) {
  if (!profile) return null
  const byName = new Map(repo.map((p) => [p.name, p]))
  const byDir = new Map(repo.map((p) => [p.dir, p]))
  const rows = new Map()

  const add = (row) => { if (!rows.has(row.key)) rows.set(row.key, row) }

  for (const entry of manifest.plugins) {
    const kind = entry.kind === 'npm' ? 'npm' : 'local'
    const dir = typeof entry.dir === 'string' ? entry.dir : null
    const plugin = kind === 'local' ? ((dir === null ? null : byDir.get(dir)) ?? byName.get(entry.target) ?? null) : null
    const keys = plugin === null ? new Set([entry.target]) : bundleKeysFor(plugin.name, plugin.dir)
    const running = listedInBundles(profile.bundles, keys)
    add({
      key: entryKey(entry),
      target: plugin === null ? entry.target : plugin.name,
      dir: plugin === null ? dir : plugin.dir,
      kind,
      inList: true,
      enabled: entry.enabled !== false,
      installed: depKeyFor(profile.deps, keys) !== null,
      running,
    })
  }

  for (const [dep, spec] of Object.entries(profile.deps)) {
    if (dep.startsWith('@deepseek-ai/')) continue
    const dir = dep.startsWith('@local/') ? dep.slice('@local/'.length) : null
    // A repo plugin may be registered under its plain name (dsh-bark-notifications).
    const plugin = dir === null ? byName.get(dep) ?? null : byDir.get(dir) ?? null
    const key = plugin === null ? (dir === null ? `pkg:${dep}` : `dir:${dir}`) : `dir:${plugin.dir}`
    if (rows.has(key)) continue
    const keys = plugin === null ? new Set([dep]) : bundleKeysFor(plugin.name, plugin.dir)
    const running = listedInBundles(profile.bundles, keys)
    add({
      key,
      target: plugin === null ? dep : plugin.name,
      dir: plugin === null ? null : plugin.dir,
      kind: dir === null ? 'npm' : 'local',
      inList: false,
      enabled: running,
      installed: true,
      running,
      spec: typeof spec === 'string' ? spec : null,
    })
  }

  for (const plugin of repo) {
    const key = `dir:${plugin.dir}`
    if (rows.has(key)) continue
    add({ key, target: plugin.name, dir: plugin.dir, kind: 'local', inList: false, enabled: true, installed: false, running: false })
  }

  const out = [...rows.values()].map((row) => {
    let state
    if (!row.inList) state = 'unlisted'
    else if (!row.installed) state = 'missing'
    else if (row.running === row.enabled) state = 'ok'
    else state = row.enabled ? 'off' : 'on'
    return { ...row, state }
  })
  out.sort((a, b) => (a.inList === b.inList ? a.target.localeCompare(b.target) : a.inList ? -1 : 1))
  return out
}

/**
 * Apply one decision to the list. Unchecking 装 only removes the entry — it
 * never uninstalls anything; unchecking 开 writes `enabled: false`.
 */
export function applyDecision({ manifest, decision }) {
  const plugins = Array.isArray(manifest?.plugins) ? manifest.plugins.map((p) => ({ ...p })) : []
  const index = plugins.findIndex((entry) => entryKey(entry) === decision.key)
  if (decision.install !== true) {
    if (index >= 0) plugins.splice(index, 1)
    return { format: manifest?.format ?? 1, plugins }
  }
  const entry = { target: decision.target, kind: decision.kind === 'npm' ? 'npm' : 'local' }
  if (typeof decision.dir === 'string' && decision.dir.length > 0) entry.dir = decision.dir
  if (decision.enabled === false) entry.enabled = false
  if (index >= 0) plugins[index] = entry
  else plugins.push(entry)
  return { format: manifest?.format ?? 1, plugins }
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
