// Shared logic for 插件同步 (plugin-sync).
//
// Two facts are compared, never guessed:
// - the wish list: plugins.manifest.json at the repo root (tracked by git);
// - the local truth: ~/.dsh/profiles/<name>/package.json (dependencies + bundles).
//
// The manifest only names *what should be installed*. Versions are read from
// each plugin's own package.json on this machine's checkout, so bumping a
// version never touches the manifest — only adding or removing a plugin does.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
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

/** Plugins that live in this repo: { dir, name, version }. */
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
    out.push({ dir, name: pkg.name, version: typeof pkg.version === 'string' ? pkg.version : '0.0.0' })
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

/** Bundles entry for a repo plugin may be `name`, its dir, or `@local/<dir>`. */
export function bundleKeysFor(name, dir) {
  const short = name.startsWith('@local/') ? name.slice('@local/'.length) : name
  return new Set([name, dir, short, `@local/${dir}`])
}

function depSpecFor(deps, name, dir) {
  for (const key of bundleKeysFor(name, dir)) {
    if (Object.prototype.hasOwnProperty.call(deps, key)) return { key, spec: deps[key] }
  }
  return null
}

function listedInBundles(bundles, name, dir) {
  const keys = bundleKeysFor(name, dir)
  return bundles.some((entry) => keys.has(entry))
}

/** True when the dependency spec is a link:/file: install (vs a registry version). */
function isLink(spec) {
  return typeof spec === 'string' && (spec.startsWith('link:') || spec.startsWith('file:'))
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

/** Semver-ish compare: numeric parts first, prerelease sorts below its release. */
export function compareVersions(a, b) {
  const parse = (v) => {
    const [core, pre] = String(v).replace(/^v/, '').split('-')
    return { nums: core.split('.').map((n) => Number.parseInt(n, 10) || 0), pre: pre ?? '' }
  }
  const A = parse(a)
  const B = parse(b)
  const len = Math.max(A.nums.length, B.nums.length)
  for (let i = 0; i < len; i += 1) {
    const x = A.nums[i] ?? 0
    const y = B.nums[i] ?? 0
    if (x !== y) return x < y ? -1 : 1
  }
  if (A.pre === B.pre) return 0
  if (A.pre === '') return 1
  if (B.pre === '') return -1
  return A.pre < B.pre ? -1 : 1
}

/**
 * Compare the wish list against this machine.
 *
 * Returns rows with `state`:
 *   ok        installed and not behind the repo checkout
 *   missing   in the wish list, not installed here
 *   outdated  installed but behind the repo checkout
 *   ahead     installed and newer than the checkout (repo is behind; push or pull)
 *   extra     installed here but absent from the wish list (removal candidate)
 *   unknown   in the wish list, but this checkout has no such plugin (pull first)
 */
export function diff({ manifest = readManifest(), repo = scanRepo(), profile = scanProfile() } = {}) {
  if (!profile) return null
  const byName = new Map()
  for (const p of repo) byName.set(p.name, p)
  const byDir = new Map()
  for (const p of repo) byDir.set(p.dir, p)

  const rows = []
  const claimed = new Set()

  for (const entry of manifest.plugins) {
    const kind = entry.kind === 'npm' ? 'npm' : 'local'
    const dir = typeof entry.dir === 'string' ? entry.dir : null
    const repoPlugin = kind === 'local' ? (dir ? byDir.get(dir) : null) ?? byName.get(entry.target) ?? null : null
    const short = entry.target.startsWith('@local/') ? entry.target.slice('@local/'.length) : entry.target

    if (kind === 'local') {
      if (!repoPlugin) {
        rows.push({ target: entry.target, dir, kind, state: 'unknown', repoVersion: null, localVersion: null })
        continue
      }
      claimed.add(repoPlugin.dir)
      const dep = depSpecFor(profile.deps, repoPlugin.name, repoPlugin.dir)
      if (!dep) {
        rows.push({ target: repoPlugin.name, dir: repoPlugin.dir, kind, state: 'missing', repoVersion: repoPlugin.version, localVersion: null })
        continue
      }
      const running = listedInBundles(profile.bundles, repoPlugin.name, repoPlugin.dir)
      const wantEnabled = entry.enabled !== false
      if (wantEnabled && !running) {
        rows.push({ target: repoPlugin.name, dir: repoPlugin.dir, kind, state: 'disabled', repoVersion: repoPlugin.version, localVersion: resolveLinkVersion(dep.spec, repoPlugin) })
        continue
      }
      if (!wantEnabled && running) {
        rows.push({ target: repoPlugin.name, dir: repoPlugin.dir, kind, state: 'muted', repoVersion: repoPlugin.version, localVersion: resolveLinkVersion(dep.spec, repoPlugin) })
        continue
      }
      const installed = resolveLinkVersion(dep.spec, repoPlugin)
      const cmp = installed ? compareVersions(installed, repoPlugin.version) : 0
      rows.push({
        target: repoPlugin.name,
        dir: repoPlugin.dir,
        kind,
        state: cmp < 0 ? 'outdated' : cmp > 0 ? 'ahead' : 'ok',
        repoVersion: repoPlugin.version,
        localVersion: installed,
      })
    } else {
      const dep = Object.prototype.hasOwnProperty.call(profile.deps, entry.target) ? { spec: profile.deps[entry.target] } : null
      if (!dep) {
        rows.push({ target: entry.target, dir: null, kind, state: 'missing', repoVersion: null, localVersion: null })
        continue
      }
      const running = profile.bundles.includes(entry.target) || profile.bundles.includes(short)
      const wantEnabled = entry.enabled !== false
      if (wantEnabled && !running) {
        rows.push({ target: entry.target, dir: null, kind, state: 'disabled', repoVersion: null, localVersion: String(dep.spec) })
        continue
      }
      if (!wantEnabled && running) {
        rows.push({ target: entry.target, dir: null, kind, state: 'muted', repoVersion: null, localVersion: String(dep.spec) })
        continue
      }
      rows.push({ target: entry.target, dir: null, kind, state: 'ok', repoVersion: null, localVersion: typeof dep.spec === 'string' ? dep.spec : null })
    }
  }

  // Installed repo plugins the wish list does not mention.
  for (const p of repo) {
    if (claimed.has(p.dir)) continue
    const dep = depSpecFor(profile.deps, p.name, p.dir)
    if (!dep) continue
    rows.push({ target: p.name, dir: p.dir, kind: 'local', state: 'extra', repoVersion: p.version, localVersion: resolveLinkVersion(dep.spec, p) })
  }

  // Third-party packages recorded in the profile but not spoken for by the list.
  // Host-built core bundles are never candidates: they ship with the app.
  const manifestTargets = new Set(manifest.plugins.map((p) => p.target))
  for (const [name, spec] of Object.entries(profile.deps)) {
    if (name.startsWith('@local/') || name.startsWith('@deepseek-ai/')) continue
    if (manifestTargets.has(name)) continue
    if (repoOwnsDep(repo, name)) continue
    rows.push({ target: name, dir: null, kind: 'npm', state: 'extra', repoVersion: null, localVersion: typeof spec === 'string' ? spec : null })
  }

  const order = { extra: 0, missing: 1, disabled: 2, muted: 3, outdated: 4, ahead: 5, unknown: 6, ok: 7 }
  rows.sort((a, b) => (order[a.state] ?? 9) - (order[b.state] ?? 9) || a.target.localeCompare(b.target))

  const summary = { ok: 0, missing: 0, outdated: 0, ahead: 0, extra: 0, unknown: 0, disabled: 0, muted: 0, total: rows.length }
  for (const row of rows) summary[row.state] = (summary[row.state] ?? 0) + 1

  const drift = summary.missing + summary.outdated + summary.ahead + summary.extra + summary.unknown + summary.disabled + summary.muted
  return { manifest, profile, rows, summary, consistent: drift === 0 }
}

/** True when a dependency key belongs to a plugin checked out in this repo. */
function repoOwnsDep(repo, depName) {
  for (const p of repo) {
    if (bundleKeysFor(p.name, p.dir).has(depName)) return true
  }
  return false
}

function resolveLinkVersion(spec, repoPlugin) {
  if (!isLink(spec)) return typeof spec === 'string' ? spec : null
  const target = spec.slice(5)
  const pkg = readJson(join(target.startsWith('/') ? target : join(REPO_ROOT, target), 'package.json'))
  return pkg && typeof pkg.version === 'string' ? pkg.version : null
}

/**
 * What this machine has, repo order.
 *
 * `installed` = the dependency is registered; `enabled` = it is also in the
 * load list (bundles). DSH disables a plugin by dropping it from the load list
 * while leaving the dependency in place, so those two must be kept apart.
 */
export function buildManifest({ repo = scanRepo(), profile = scanProfile() } = {}) {
  if (!profile) return null
  const plugins = []
  for (const p of repo) {
    const dep = depSpecFor(profile.deps, p.name, p.dir)
    if (!dep || !isLink(dep.spec)) continue
    plugins.push({ target: p.name, kind: 'local', dir: p.dir, enabled: listedInBundles(profile.bundles, p.name, p.dir) })
  }
  for (const [name, spec] of Object.entries(profile.deps)) {
    if (name.startsWith('@local/') || name.startsWith('@deepseek-ai/')) continue
    if (repoOwnsDep(repo, name)) continue
    if (isLink(spec)) continue
    const short = name.startsWith('@local/') ? name.slice('@local/'.length) : name
    plugins.push({ target: name, kind: 'npm', enabled: profile.bundles.includes(name) || profile.bundles.includes(short) })
  }
  return { format: 1, updatedAt: new Date().toISOString(), plugins }
}

/**
 * Push only ever ADDS to the wish list.
 *
 * A plugin can vanish from this machine two very different ways: disabled (still
 * installed, list untouched) or uninstalled (gone from the profile). The second
 * one must not silently mean "every machine should drop it" — one machine
 * giving something up is not a decision about all of them. So entries that this
 * machine no longer has are kept as-is; removing them needs an explicit
 * `remove` command on the target.
 */
export function mergeManifest({ repo = scanRepo(), profile = scanProfile(), previous = readManifest(), lastKnown = null } = {}) {
  const installed = buildManifest({ repo, profile })
  if (!installed) return null
  const key = (p) => `${p.kind === 'npm' ? 'npm' : 'local'}:${p.target}`
  const prev = Array.isArray(previous?.plugins) ? previous.plugins : []
  const localByKey = new Map(installed.plugins.map((p) => [key(p), p]))
  // Entries this machine does not have at all. Two cases must not be confused:
  // - it was installed last time we looked and is gone now => actively removed
  //   here, which means "should be off everywhere" => flag it off;
  // - it was never installed here (a fresh machine, or a plugin added later by
  //   someone else) => leave the entry exactly as it is. Otherwise a machine
  //   that simply has not pulled the new plugin yet would switch it off for all.
  const was = lastKnown === null ? null : new Set(lastKnown)
  const keptAll = prev.filter((p) => !localByKey.has(key(p)))
  const removedHere = was === null ? [] : keptAll.filter((p) => was.has(key(p)))
  const kept = keptAll.map((p) => (removedHere.includes(p) ? { ...p, enabled: false } : p))
  const prevKeys = new Set(prev.map(key))
  const added = installed.plugins.filter((p) => !prevKeys.has(key(p)))
  const toggled = installed.plugins.filter((p) => {
    const old = prev.find((q) => key(q) === key(p))
    return old && (old.enabled !== false) !== (p.enabled !== false)
  })
  // Only a *disabled* plugin needs the flag on disk; "on" is the default, so
  // the list stays clean instead of growing an enabled:true on every entry.
  const clean = (p) => {
    const { enabled, ...rest } = p
    return enabled === false ? { ...rest, enabled: false } : rest
  }
  return {
    manifest: {
      format: 1,
      updatedAt: new Date().toISOString(),
      plugins: [...installed.plugins.map(clean), ...kept.map(clean)],
    },
    added,
    kept,
    toggled,
    removedHere,
  }
}

/**
 * What a machine following the list has to do, derived from the same rows the
 * panel shows. Installing and switching off only — this plugin never uninstalls.
 */
export function planActions(rows) {
  const install = []
  const enable = []
  const disable = []
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row.state === 'missing') install.push(row)
    else if (row.state === 'disabled') enable.push(row)
    else if (row.state === 'muted') disable.push(row)
  }
  return { install, enable, disable, total: install.length + enable.length + disable.length }
}

/**
 * Apply a plan to a profile package.json, in memory.
 *
 * Only two things ever change: the dependency entry of a plugin being
 * installed, and the load list (bundles) for install/enable/disable.
 * Nothing is ever removed from the dependency list, so a plugin that is
 * switched off here is still installed and can be switched back on.
 */
export function applyPlanToProfile({ pkg, rows, repoRoot = REPO_ROOT, repo = scanRepo() }) {
  const next = JSON.parse(JSON.stringify(pkg ?? {}))
  next.dependencies = next.dependencies !== null && typeof next.dependencies === 'object' ? { ...next.dependencies } : {}
  const profile = next.dsh?.profile
  const current = Array.isArray(profile?.bundles) ? [...profile.bundles] : []
  const bundles = [...current]
  const plan = planActions(rows)
  const byDir = new Map(repo.map((p) => [p.dir, p]))
  const byName = new Map(repo.map((p) => [p.name, p]))
  const changed = []
  const skipped = []

  const findLocal = (row) => (row.dir ? byDir.get(row.dir) : null) ?? byName.get(row.target) ?? null
  const running = (plugin) => bundles.some((entry) => bundleKeysFor(plugin.name, plugin.dir).has(entry))
  const start = (plugin) => {
    if (running(plugin)) return false
    bundles.push(plugin.name)
    return true
  }
  const stop = (plugin) => {
    const keys = bundleKeysFor(plugin.name, plugin.dir)
    const before = bundles.length
    for (let i = bundles.length - 1; i >= 0; i -= 1) {
      if (keys.has(bundles[i])) bundles.splice(i, 1)
    }
    return bundles.length !== before
  }

  for (const row of plan.install) {
    if (row.kind !== 'local') {
      skipped.push({ target: row.target, action: 'install', reason: 'third-party-needs-manual-install' })
      continue
    }
    const plugin = findLocal(row)
    if (!plugin) {
      skipped.push({ target: row.target, action: 'install', reason: 'not-in-this-checkout' })
      continue
    }
    next.dependencies[`@local/${plugin.dir}`] = `link:${join(repoRoot, plugin.dir)}`
    start(plugin)
    changed.push({ target: plugin.name, action: 'install' })
  }

  for (const row of plan.enable) {
    const plugin = row.kind === 'local' ? findLocal(row) : byName.get(row.target)
    if (!plugin) {
      skipped.push({ target: row.target, action: 'enable', reason: 'not-in-this-checkout' })
      continue
    }
    start(plugin)
    changed.push({ target: plugin.name, action: 'enable' })
  }

  for (const row of plan.disable) {
    const plugin = row.kind === 'local' ? findLocal(row) : byName.get(row.target)
    if (!plugin) {
      skipped.push({ target: row.target, action: 'disable', reason: 'not-in-this-checkout' })
      continue
    }
    stop(plugin)
    changed.push({ target: plugin.name, action: 'disable' })
  }

  if (JSON.stringify(bundles) !== JSON.stringify(current)) {
    next.dsh = { ...(next.dsh ?? {}), profile: { ...(profile ?? {}), bundles } }
  }

  return { pkg: next, changed, skipped, plan }
}

/** Action sheet for whichever machine has to follow the wish list. */
export function renderActions({ rows, repoRoot = REPO_ROOT }) {
  const lines = []
  const install = rows.filter((r) => r.state === 'missing' || r.state === 'outdated')
  const off = rows.filter((r) => r.state === 'disabled')
  const on = rows.filter((r) => r.state === 'muted')
  const remove = rows.filter((r) => r.state === 'extra')
  const unknown = rows.filter((r) => r.state === 'unknown')
  const ahead = rows.filter((r) => r.state === 'ahead')

  if (unknown.length > 0) {
    lines.push('清单里有这个仓库没有的插件（先 git pull）：')
    for (const r of unknown) lines.push(`- ${r.target}`)
    lines.push('')
  }
  if (install.length > 0) {
    lines.push('要装 / 要升：')
    for (const r of install) {
      if (r.kind === 'local') lines.push(`- ${r.target} （target=${join(repoRoot, r.dir)}）${r.state === 'outdated' ? ` 本机 ${r.localVersion} < 仓库 ${r.repoVersion}` : ''}`)
      else lines.push(`- ${r.target} （第三方包，target 填包名）`)
    }
    lines.push('')
  }
  if (off.length > 0) {
    lines.push('装了但被禁用（清单要求启用）：')
    for (const r of off) lines.push(`- ${r.target}`)
    lines.push('')
  }
  if (on.length > 0) {
    lines.push('清单要求禁用，但这台还在运行：')
    for (const r of on) lines.push(`- ${r.target}`)
    lines.push('')
  }
  if (ahead.length > 0) {
    lines.push('本机比仓库新（先确认要不要把这台的改动推上去）：')
    for (const r of ahead) lines.push(`- ${r.target} 本机 ${r.localVersion} > 仓库 ${r.repoVersion}`)
    lines.push('')
  }
  if (remove.length > 0) {
    lines.push('本机多出来、清单里没有（确认后才卸）：')
    for (const r of remove) lines.push(`- ${r.target}`)
    lines.push('')
  }
  if (lines.length === 0) return '已一致，没有要做的。'
  return lines.join('\n').trim()
}