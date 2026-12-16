// Git side of 插件同步 (plugin-sync).
//
// The list is a tracked file (plugins.manifest.json). "Git state" always means
// the committed version — not whatever is sitting in the working tree — so the
// panel compares and pushes against the same thing another machine will pull.
//
// Only that one file is ever staged or committed here; a secret scan runs on the
// staged diff before the commit, and the push itself is a plain `git push`.

import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { unlinkSync } from 'node:fs'
import { MANIFEST_REL, REPO_ROOT, repoMissingHint } from './manifest.mjs'

const GIT = 'git'

/**
 * The current branch, or the reason there is none.
 *
 * The two reasons read differently: a copy installed from Git has no checkout
 * around it at all (`not a git repository`), while a checkout really can sit on
 * a detached HEAD. Saying which one it is saves the reader from hunting for a
 * branch that was never the problem.
 */
function branchOf(repoRoot) {
  const branch = run(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repoRoot, allowFail: true })
  if (!branch.ok) {
    if (/not a git repository/i.test(branch.output)) return { ok: false, output: repoMissingHint(repoRoot) }
    return { ok: false, output: branch.output.split('\n').pop() }
  }
  if (branch.output === 'HEAD') return { ok: false, output: '当前不在任何分支上。' }
  return { ok: true, name: branch.output }
}

function run(args, { cwd = REPO_ROOT, allowFail = false, env = {} } = {}) {
  try {
    const stdout = execFileSync(GIT, args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env },
    })
    return { ok: true, output: stdout.trim() }
  } catch (error) {
    const text = [error?.stdout, error?.stderr, error?.message].filter(Boolean).join('\n').trim()
    if (allowFail) return { ok: false, output: text }
    throw new Error(text || `git ${args.join(' ')} failed`)
  }
}

/** The committed list. Falls back to the working copy when HEAD has no such file. */
export function readListFromGit(repoRoot = REPO_ROOT) {
  const shown = run(['show', `HEAD:${MANIFEST_REL}`], { cwd: repoRoot, allowFail: true })
  if (!shown.ok) return { list: null, source: 'none', error: shown.output.split('\n').pop() }
  try {
    const parsed = JSON.parse(shown.output)
    return { list: { format: parsed.format ?? 1, plugins: Array.isArray(parsed.plugins) ? parsed.plugins : [] }, source: 'git' }
  } catch (error) {
    return { list: null, source: 'git', error: `HEAD 里的清单不是合法 JSON：${String(error?.message ?? error)}` }
  }
}

/**
 * The list as the remote has it right now: fetch first, then read origin/<branch>.
 * This is what pull and push must compare against — HEAD can be stale for days.
 */
export function fetchListFromRemote(repoRoot = REPO_ROOT) {
  const branch = branchOf(repoRoot)
  if (!branch.ok) return { list: null, error: branch.output, branch: null }
  const name = branch.name
  const fetched = run(['fetch', '--quiet', 'origin', name], { cwd: repoRoot, allowFail: true })
  const ref = `refs/remotes/origin/${name}`
  const head = run(['rev-parse', '--verify', ref], { cwd: repoRoot, allowFail: true })
  if (!head.ok) return { list: null, error: fetched.ok ? '远端没有这个分支。' : fetched.output.split('\n').pop(), branch: name }
  const shown = run(['show', `${ref}:${MANIFEST_REL}`], { cwd: repoRoot, allowFail: true })
  if (!shown.ok) return { list: null, error: '远端那版没有清单文件。', branch: name }
  try {
    const parsed = JSON.parse(shown.output)
    const counts = run(['rev-list', '--left-right', '--count', `HEAD...${ref}`], { cwd: repoRoot, allowFail: true })
    let ahead = 0
    let behind = 0
    if (counts.ok) {
      const [left, right] = counts.output.split(/\s+/).map((n) => Number.parseInt(n, 10) || 0)
      ahead = left
      behind = right
    }
    return {
      list: { format: parsed.format ?? 1, plugins: Array.isArray(parsed.plugins) ? parsed.plugins : [] },
      branch: name,
      ahead,
      behind,
      fetched: fetched.ok,
      fetchError: fetched.ok ? null : fetched.output.split('\n').pop(),
    }
  } catch (error) {
    return { list: null, error: `远端清单不是合法 JSON：${String(error?.message ?? error)}`, branch: name }
  }
}

/** Branch, working-tree state of the list, and how far HEAD is from its upstream. */
export function repoState(repoRoot = REPO_ROOT) {
  const branch = run(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repoRoot, allowFail: true })
  const dirty = run(['status', '--porcelain', '--', MANIFEST_REL], { cwd: repoRoot, allowFail: true })
  const counts = run(['rev-list', '--left-right', '--count', 'HEAD...@{upstream}'], { cwd: repoRoot, allowFail: true })
  let ahead = 0
  let behind = 0
  if (counts.ok) {
    const [left, right] = counts.output.split(/\s+/).map((n) => Number.parseInt(n, 10) || 0)
    ahead = left
    behind = right
  }
  return {
    branch: branch.ok ? branch.output : null,
    hasUpstream: counts.ok,
    ahead,
    behind,
    manifestDirty: dirty.ok ? dirty.output.split('\n').filter(Boolean).length > 0 : false,
    manifestTracked: run(['ls-files', '--error-unmatch', MANIFEST_REL], { cwd: repoRoot, allowFail: true }).ok,
  }
}

/**
 * Bring the remote list down.
 *
 * Fast-forwards when this branch has nothing of its own; otherwise merges, because
 * "ff-only" fails the moment this machine has any local commit — which is normal
 * here (plugin development). A merge that conflicts is aborted and reported.
 */
export function gitPull(repoRoot = REPO_ROOT) {
  const branch = branchOf(repoRoot)
  if (!branch.ok) return { ok: false, output: branch.output }
  const name = branch.name
  const ref = `refs/remotes/origin/${name}`

  const fetched = run(['fetch', '--quiet', 'origin', name], { cwd: repoRoot, allowFail: true })
  const remote = run(['rev-parse', '--verify', ref], { cwd: repoRoot, allowFail: true })
  if (!remote.ok) return { ok: false, output: fetched.ok ? '远端没有这个分支。' : `拉取失败：${fetched.output.split('\n').pop()}` }

  const behind = run(['rev-list', '--count', `HEAD..${ref}`], { cwd: repoRoot, allowFail: true })
  if (behind.ok && behind.output === '0') return { ok: true, output: '已是最新。' }

  const fast = run(['merge', '--ff-only', ref], { cwd: repoRoot, allowFail: true })
  if (fast.ok) return { ok: true, output: '已更新到远端最新。' }

  const merged = run(['merge', '--no-edit', '--no-stat', ref], { cwd: repoRoot, allowFail: true })
  if (merged.ok) return { ok: true, output: '已合并远端改动。' }

  run(['merge', '--abort'], { cwd: repoRoot, allowFail: true })
  return { ok: false, output: `远端和本地改到了同一个地方，已中止合并（本地什么都没动）：${merged.output.split('\n').slice(-2).join(' ')}` }
}

/** Stage the one file and refuse suspicious content. Returns an outcome or null when nothing changed. */
function stageList(repoRoot) {
  const add = run(['add', '--', MANIFEST_REL], { cwd: repoRoot, allowFail: true })
  if (!add.ok) return { ok: false, output: add.output }

  const staged = run(['diff', '--cached', '--', MANIFEST_REL], { cwd: repoRoot, allowFail: true })
  const stagedFiles = run(['diff', '--cached', '--name-only'], { cwd: repoRoot, allowFail: true })
  const names = stagedFiles.ok ? stagedFiles.output.split('\n').filter(Boolean) : []
  const unexpected = names.filter((name) => name !== MANIFEST_REL)
  if (unexpected.length > 0) {
    run(['reset', '--quiet', '--', MANIFEST_REL], { cwd: repoRoot, allowFail: true })
    return { ok: false, output: `暂存区里还有别的文件（${unexpected.slice(0, 5).join('、')}），已取消，先处理它们。` }
  }

  if (staged.ok && staged.output.length > 0) {
    const suspicion = /sk-[A-Za-z0-9]|sk-sp-|ghp_|gho_|AKIA|xox[bp]-|Bearer [A-Za-z0-9]|BEGIN .*PRIVATE KEY|https?:\/\/|wss:\/\//i
    if (suspicion.test(staged.output)) {
      run(['reset', '--quiet', '--', MANIFEST_REL], { cwd: repoRoot, allowFail: true })
      return { ok: false, output: '清单里出现疑似链接或凭证，已取消提交。' }
    }
  }

  const nothing = run(['diff', '--cached', '--quiet', '--', MANIFEST_REL], { cwd: repoRoot, allowFail: true })
  return nothing.ok ? null : { ok: true }
}

/** Build a commit on top of `parent` whose tree is the parent's tree with only the list replaced. */
function commitListOnTopOf(repoRoot, parent, message) {
  const blob = run(['hash-object', '-w', '--', MANIFEST_REL], { cwd: repoRoot, allowFail: true })
  if (!blob.ok) return { ok: false, output: blob.output }
  const gitDir = run(['rev-parse', '--absolute-git-dir'], { cwd: repoRoot, allowFail: true })
  if (!gitDir.ok) return { ok: false, output: gitDir.output }
  const indexFile = join(gitDir.output, `plugin-sync-index-${process.pid}`)
  const env = { GIT_INDEX_FILE: indexFile }
  try {
    run(['read-tree', parent], { cwd: repoRoot, env })
    run(['update-index', '--add', '--cacheinfo', `100644,${blob.output},${MANIFEST_REL}`], { cwd: repoRoot, env })
    const tree = run(['write-tree'], { cwd: repoRoot, env })
    if (!tree.ok) return { ok: false, output: tree.output }
    const commit = run(['commit-tree', tree.output, '-p', parent, '-m', message], { cwd: repoRoot, allowFail: true })
    if (!commit.ok) return { ok: false, output: commit.output }
    return { ok: true, commit: commit.output }
  } finally {
    try { unlinkSync(indexFile) } catch { /* best effort */ }
  }
}

/**
 * Push the list and nothing else.
 *
 * The commit that lands on the remote is built on top of the remote head, so
 * other commits that exist only on this machine never travel with it. When the
 * local branch is ahead, the remote commit and the local branch are reconciled
 * with a merge afterwards — the list content is identical on both sides, so that
 * merge is clean.
 */
export function gitPushList(repoRoot = REPO_ROOT, message = 'plugin-sync: 更新插件清单') {
  const branch = branchOf(repoRoot)
  if (!branch.ok) return { ok: false, output: `${branch.output.replace(/。$/, '')}，无法推送清单。` }
  const name = branch.name

  const fetched = run(['fetch', '--quiet', 'origin', name], { cwd: repoRoot, allowFail: true })
  const remoteRef = `refs/remotes/origin/${name}`
  const remoteHead = run(['rev-parse', '--verify', remoteRef], { cwd: repoRoot, allowFail: true })
  if (!fetched.ok && !remoteHead.ok) return { ok: false, output: `读不到远端分支：${fetched.output}` }

  const staged = stageList(repoRoot)
  if (staged === null) return { ok: false, committed: false, output: '清单没有变化，无需推送。' }
  if (staged.ok === false) return { ok: false, committed: false, output: staged.output }

  const localCommit = run(['commit', '-m', message, '--', MANIFEST_REL], { cwd: repoRoot, allowFail: true })
  if (!localCommit.ok) return { ok: false, committed: false, output: `提交失败：${localCommit.output}` }

  const head = run(['rev-parse', 'HEAD'], { cwd: repoRoot, allowFail: true })
  const parent = remoteHead.ok ? remoteHead.output : head.output

  // Nothing unpushed locally: the ordinary push already carries only this commit.
  if (!remoteHead.ok || parent === head.output) {
    const pushed = run(['push', 'origin', `HEAD:refs/heads/${name}`], { cwd: repoRoot, allowFail: true })
    return {
      ok: pushed.ok,
      committed: true,
      output: pushed.ok ? `已提交并推送：${localCommit.output.split('\n')[0]}` : `已本地提交，但推送失败：${pushed.output}`,
    }
  }

  // Local has commits the remote lacks: put the list on top of the remote head instead.
  const synthetic = commitListOnTopOf(repoRoot, parent, message)
  if (!synthetic.ok) return { ok: false, committed: true, output: `已本地提交，但无法只推清单：${synthetic.output}` }

  const pushed = run(['push', 'origin', `${synthetic.commit}:refs/heads/${name}`], { cwd: repoRoot, allowFail: true })
  if (!pushed.ok) return { ok: false, committed: true, output: `已本地提交，但推送失败：${pushed.output}` }

  const merged = run(['merge', '--no-edit', '--no-stat', remoteRef], { cwd: repoRoot, allowFail: true })
  if (!merged.ok) {
    run(['merge', '--abort'], { cwd: repoRoot, allowFail: true })
    return {
      ok: true,
      committed: true,
      output: `清单已推到远端（只带这一个文件）。本地合并远端时遇到冲突，已中止合并，其余本地提交原样保留。`,
    }
  }
  return {
    ok: true,
    committed: true,
    output: `清单已推送（只带这一个文件，本地其它未推送提交没有上去）。`,
  }
}
