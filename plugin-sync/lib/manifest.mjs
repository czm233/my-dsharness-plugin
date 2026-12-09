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
      const inBundles = listedInBundles(profile.bundles, repoPlugin.name, repoPlugin.dir)
      if (!dep || !inBundles) {
        rows.push({ target: repoPlugin.name, dir: repoPlugin.dir, kind, state: 'missing', repoVersion: repoPlugin.version, localVersion: null })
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
      const inBundles = profile.bundles.includes(entry.target) || profile.bundles.includes(short)
      if (!dep || !inBundles) {
        rows.push({ target: entry.target, dir: null, kind, state: 'missing', repoVersion: null, localVersion: null })
        continue
      }
      rows.push({ target: entry.target, dir: null, kind, state: 'ok', repoVersion: null, localVersion: typeof dep.spec === 'string' ? dep.spec : null })
    }
  }

  // Installed repo plugins the wish list does not mention.
  for (const p of repo) {
    if (claimed.has(p.dir)) continue
    const dep = depSpecFor(profile.deps, p.name, p.dir)
    const inBundles = listedInBundles(profile.bundles, p.name, p.dir)
    if (!dep || !inBundles) continue
    rows.push({ target: p.name, dir: p.dir, kind: 'local', state: 'extra', repoVersion: p.version, localVersion: resolveLinkVersion(dep.spec, p) })
  }

  // Third-party packages recorded in the profile but not spoken for by the list.
  // Host-built core bundles are never candidates: they ship with the app.
  const manifestTargets = new Set(manifest.plugins.map((p) => p.target))
  for (const [name, spec] of Object.entries(profile.deps)) {
    if (name.startsWith('@local/') || name.startsWith('@deepseek-ai/')) continue
    if (manifestTargets.has(name)) continue
    if (repoOwnsDep(repo, name)) continue
    const short = name.startsWith('@local/') ? name.slice('@local/'.length) : name
    if (!profile.bundles.includes(name) && !profile.bundles.includes(short)) continue
    rows.push({ target: name, dir: null, kind: 'npm', state: 'extra', repoVersion: null, localVersion: typeof spec === 'string' ? spec : null })
  }

  const order = { extra: 0, missing: 1, outdated: 2, ahead: 3, unknown: 4, ok: 5 }
  rows.sort((a, b) => (order[a.state] ?? 9) - (order[b.state] ?? 9) || a.target.localeCompare(b.target))

  const summary = { ok: 0, missing: 0, outdated: 0, ahead: 0, extra: 0, unknown: 0, total: rows.length }
  for (const row of rows) summary[row.state] = (summary[row.state] ?? 0) + 1

  return { manifest, profile, rows, summary, consistent: summary.missing + summary.outdated + summary.ahead + summary.extra + summary.unknown === 0 }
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

/** Turn the local profile into a list of what is installed here (repo order). */
export function buildManifest({ repo = scanRepo(), profile = scanProfile() } = {}) {
  if (!profile) return null
  const plugins = []
  for (const p of repo) {
    const dep = depSpecFor(profile.deps, p.name, p.dir)
    const inBundles = listedInBundles(profile.bundles, p.name, p.dir)
    if (!dep || !inBundles || !isLink(dep.spec)) continue
    plugins.push({ target: p.name, kind: 'local', dir: p.dir })
  }
  for (const [name, spec] of Object.entries(profile.deps)) {
    if (name.startsWith('@local/') || name.startsWith('@deepseek-ai/')) continue
    if (repoOwnsDep(repo, name)) continue
    const short = name.startsWith('@local/') ? name.slice('@local/'.length) : name
    if (!profile.bundles.includes(name) && !profile.bundles.includes(short)) continue
    if (isLink(spec)) continue
    plugins.push({ target: name, kind: 'npm' })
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
export function mergeManifest({ repo = scanRepo(), profile = scanProfile(), previous = readManifest() } = {}) {
  const installed = buildManifest({ repo, profile })
  if (!installed) return null
  const key = (p) => `${p.kind === 'npm' ? 'npm' : 'local'}:${p.target}`
  const prev = Array.isArray(previous?.plugins) ? previous.plugins : []
  const installedKeys = new Set(installed.plugins.map(key))
  const kept = prev.filter((p) => !installedKeys.has(key(p)))
  const prevKeys = new Set(prev.map(key))
  const added = installed.plugins.filter((p) => !prevKeys.has(key(p)))
  return {
    manifest: {
      format: 1,
      updatedAt: new Date().toISOString(),
      plugins: [...installed.plugins, ...kept],
    },
    added,
    kept,
  }
}

/** Action sheet for whichever machine has to follow the wish list. */
export function renderActions({ rows, repoRoot = REPO_ROOT }) {
  const lines = []
  const install = rows.filter((r) => r.state === 'missing' || r.state === 'outdated')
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