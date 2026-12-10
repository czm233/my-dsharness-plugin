/**
 * Host half of the branch switcher: reads the Git state of a Session's
 * project directory so the client can offer its local branches.
 *
 * 这里只读：不 checkout、不建工作树、不碰会话目录。选分支在客户端表现为
 * 往输入框开头放一句「我接下来要改的分支是 X。」。
 */
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'

export const RPC_PATH = '/api/branch-switcher/rpc'
const GIT_TIMEOUT_MS = 10000
const MAX_LOG_BYTES = 512 * 1024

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

/** Every registered checkout of the repository, as `{ path, branch }`. */
export async function checkouts(cwd) {
  const listed = await git(cwd, ['worktree', 'list', '--porcelain'])
  const found = []
  let current = null
  for (const line of listed.out.split('\n')) {
    if (line.startsWith('worktree ')) {
      if (current) found.push(current)
      current = { path: line.slice('worktree '.length).trim(), branch: null }
    } else if (current && line.startsWith('branch refs/heads/')) {
      current.branch = line.slice('branch refs/heads/'.length).trim()
    }
  }
  if (current) found.push(current)
  return found.filter((entry) => entry.path !== '')
}

/**
 * Read the checkout a directory is on.
 * @returns branch state with each branch's checkout path, or `{ ok: false }` outside Git.
 */
export async function inspect(cwd) {
  const head = await git(cwd, ['symbolic-ref', '-q', 'HEAD'])
  if (head.code !== 0 && (await git(cwd, ['rev-parse', '--git-dir'])).code !== 0) return { ok: false }
  const current = head.code === 0 ? head.out.trim().replace(/^refs\/heads\//, '') : null
  const commit = (await git(cwd, ['rev-parse', '--short', 'HEAD'])).out.trim()
  const here = (await git(cwd, ['rev-parse', '--show-toplevel'])).out.trim()
  const checkedOut = new Map()
  for (const entry of await checkouts(cwd)) if (entry.branch) checkedOut.set(entry.branch, entry.path)
  const branches = (await git(cwd, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']))
    .out.split('\n').map((name) => name.trim()).filter(Boolean)
    .map((name) => ({ name, current: name === current, checkout: checkedOut.get(name) ?? null }))
  return { ok: true, cwd: here || cwd, branch: current, commit, branches }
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
            return json({ error: 'unknown-action' }, 400)
          } catch {
            return json({ error: 'git-failed' }, 500)
          }
        },
      }),
    )
  })
}
