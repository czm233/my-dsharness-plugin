// Git side of 插件同步 (plugin-sync).
//
// The list is a tracked file (plugins.manifest.json). "Git state" always means
// the committed version — not whatever is sitting in the working tree — so the
// panel compares and pushes against the same thing another machine will pull.
//
// Only that one file is ever staged or committed here; a secret scan runs on the
// staged diff before the commit, and the push itself is a plain `git push`.

import { execFileSync } from 'node:child_process'
import { REPO_ROOT, MANIFEST_REL } from './manifest.mjs'

const GIT = 'git'

function run(args, { cwd = REPO_ROOT, allowFail = false } = {}) {
  try {
    const stdout = execFileSync(GIT, args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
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

/** `git pull --ff-only`: never merges or rebases on its own. */
export function gitPull(repoRoot = REPO_ROOT) {
  const state = repoState(repoRoot)
  if (state.hasUpstream === false) return { ok: false, output: '当前分支没有上游（upstream），拉取无从谈起。' }
  const pulled = run(['pull', '--ff-only'], { cwd: repoRoot, allowFail: true })
  return { ok: pulled.ok, output: pulled.output || '已是最新。' }
}

/** Stage the one file, refuse suspicious content, commit, push. */
export function gitPushList(repoRoot = REPO_ROOT, message = 'plugin-sync: 更新插件清单') {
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
  if (nothing.ok) {
    const pushed = run(['push'], { cwd: repoRoot, allowFail: true })
    return {
      ok: pushed.ok,
      committed: false,
      output: pushed.ok ? '清单没有变化，已确认远端与本地一致。' : `清单没有变化，但 git push 失败：${pushed.output}`,
    }
  }

  const commit = run(['commit', '-m', message, '--', MANIFEST_REL], { cwd: repoRoot, allowFail: true })
  if (!commit.ok) return { ok: false, committed: false, output: `提交失败：${commit.output}` }

  const pushed = run(['push'], { cwd: repoRoot, allowFail: true })
  return {
    ok: pushed.ok,
    committed: true,
    output: pushed.ok
      ? `已提交并推送：${commit.output.split('\n')[0]}`
      : `已本地提交，但推送失败：${pushed.output}`,
  }
}