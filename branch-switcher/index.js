/**
 * Host half of the branch switcher: reads the Git state of a Session's
 * project directory and checks out a branch there on request.
 *
 * 会话的目录只从 DSH 自己的会话记录里取，客户端传来的只有分支名，
 * 而分支名必须与 `git for-each-ref` 的结果完全一致才会被执行。
 */
import { execFile } from 'node:child_process'
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const RPC_PATH = '/api/branch-switcher/rpc'
const GIT_TIMEOUT_MS = 10000
const MAX_LOG_BYTES = 512 * 1024
const MAX_ERROR_CHARS = 300

export function logFile() {
  return path.join(os.homedir(), 'Library', 'Application Support', 'dsh-branch-switcher', 'client-events.jsonl')
}

/** Append one client diagnostic line; logging never throws. */
export function logEvent(event) {
  try {
    const file = logFile()
    mkdirSync(path.dirname(file), { recursive: true })
    try {
      if (statSync(file).size > MAX_LOG_BYTES) renameSync(file, file.replace(/\.jsonl$/, '.1.jsonl'))
    } catch {
      /* 首次写入时文件还不存在 */
    }
    appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...event }) + '\n', 'utf8')
  } catch {
    /* 诊断写不进去不影响功能 */
  }
}

/** Run git in a directory; never throws, never times out past GIT_TIMEOUT_MS. */
export function git(cwd, args) {
  return new Promise((resolve) => {
    execFile('git', ['-C', cwd, ...args], { timeout: GIT_TIMEOUT_MS, maxBuffer: 4 << 20, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }, (error, stdout, stderr) => {
      resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, out: String(stdout ?? ''), err: String(stderr ?? '') })
    })
  })
}

/**
 * Read the checkout a directory is on.
 * @returns branch state, or `{ ok: false }` outside a Git checkout.
 */
export async function inspect(cwd) {
  const head = await git(cwd, ['symbolic-ref', '-q', 'HEAD'])
  if (head.code !== 0 && (await git(cwd, ['rev-parse', '--git-dir'])).code !== 0) return { ok: false }
  const current = head.code === 0 ? head.out.trim().replace(/^refs\/heads\//, '') : null
  const commit = (await git(cwd, ['rev-parse', '--short', 'HEAD'])).out.trim()
  const elsewhere = new Set()
  for (const line of (await git(cwd, ['worktree', 'list', '--porcelain'])).out.split('\n')) {
    const hit = /^branch refs\/heads\/(.+)$/.exec(line.trim())
    if (hit) elsewhere.add(hit[1])
  }
  const branches = (await git(cwd, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']))
    .out.split('\n').map((name) => name.trim()).filter(Boolean)
    .map((name) => ({ name, current: name === current, elsewhere: name !== current && elsewhere.has(name) }))
  const status = await git(cwd, ['status', '--porcelain'])
  const dirty = status.code === 0 ? status.out.split('\n').filter(Boolean).length : 0
  return { ok: true, cwd, branch: current, commit, branches, dirty }
}

/**
 * Check out a local branch. The name must be one of the listed local branches.
 * @returns git's own words when the checkout is refused.
 */
export async function checkout(cwd, branch) {
  // Only a name git confirms is a local branch gets near `git checkout`.
  const safe = typeof branch === 'string' && branch !== '' && branch.length <= 260 && !branch.startsWith('-') && !branch.startsWith('/') && !/[\s*?[\]\\~^:@\0]/.test(branch) && !branch.endsWith('/') && !branch.endsWith('.lock') && !branch.includes('//') && !branch.includes('..') && !branch.endsWith('.')
  if (!safe || (await git(cwd, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])).code !== 0) {
    return { ok: false, error: 'invalid-branch' }
  }
  const result = await git(cwd, ['checkout', '--no-guess', branch, '--'])
  if (result.code !== 0) return { ok: false, error: (result.err || result.out).trim().split('\n').filter(Boolean).join(' ').slice(0, MAX_ERROR_CHARS) }
  return { ok: true, ...(await inspect(cwd)) }
}

function validSessionId(value) {
  return typeof value === 'string' && value !== '' && value.length <= 128 && !value.includes('/')
}

/** Project path recorded for a session, '' when the store cannot tell. */
async function sessionCwd(ctx, sessionId) {
  try {
    const query = typeof ctx.get === 'function' ? ctx.get('sessionQuery') : undefined
    const snapshot = query && typeof query.readSession === 'function' ? await query.readSession(sessionId) : null
    const cwd = snapshot?.cwd ?? snapshot?.header?.cwd ?? snapshot?.session?.cwd
    if (typeof cwd === 'string' && cwd.startsWith('/') && !cwd.includes('\0')) return cwd
  } catch {
    /* 查不到就当没有 */
  }
  return ''
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

export function apply(ctx) {
  ctx.inject(['connection'], (connectionCtx) => {
    const connection = connectionCtx.connection
    if (!connection || !connection.fetch) return
    connectionCtx.effect(() =>
      connection.fetch.register({
        path: RPC_PATH,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: async (request) => {
          let body = null
          try {
            body = await request.json()
          } catch {
            return json({ error: 'bad-body' }, 400)
          }
          if (!body || typeof body !== 'object' || typeof body.action !== 'string') return json({ error: 'bad-body' }, 400)
          try {
            if (body.action === 'log') {
              logEvent({ event: String(body.event || 'event').slice(0, 64), ...(body.data && typeof body.data === 'object' ? { data: body.data } : {}) })
              return json({ ok: true })
            }
            if (!validSessionId(body.sessionId)) return json({ error: 'bad-session' }, 400)
            const cwd = await sessionCwd(ctx, body.sessionId)
            if (cwd === '') return json({ ok: false, reason: 'no-session' })
            if (body.action === 'status') {
              const state = await inspect(cwd)
              return json(state.ok ? state : { ok: false, reason: 'not-git' })
            }
            if (body.action === 'checkout') {
              if (typeof body.branch !== 'string') return json({ error: 'bad-branch' }, 400)
              const result = await checkout(cwd, body.branch)
              logEvent({ event: 'checkout', data: { ok: result.ok, ...(result.ok ? { branch: result.branch } : { error: result.error }) } })
              return json(result.ok ? { ok: true, branch: result.branch, branches: result.branches } : result)
            }
            return json({ error: 'unknown-action' }, 400)
          } catch {
            return json({ error: 'git-failed' }, 500)
          }
        },
      }),
    )
  })
}
