/**
 * Host half of the branch switcher: reads the Git state of a Session's
 * project directory and resolves the checkout a branch already lives in, or
 * creates one for a branch that has none.
 *
 * 选分支不是切分支：会话的目录里绝不执行 `git checkout`。分支已有检出目录
 * （主检出或某条工作树）就直接用；没有就为它建一条工作树。客户端拿到的
 * 永远是一个已存在的绝对路径。
 *
 * 工作树落在外置盘（本机规则：内置盘只留主工作区），盘不在时退回仓库内的
 * `.agents/worktrees`。
 */
import { execFile } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const RPC_PATH = '/api/branch-switcher/rpc'
const GIT_TIMEOUT_MS = 10000
const MAX_LOG_BYTES = 512 * 1024
const MAX_ERROR_CHARS = 300
const EXTERNAL_WORKTREE_ROOT = '/Volumes/createcat/worktrees'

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
    .map((name) => {
      const checkout = checkedOut.get(name) ?? null
      return { name, current: name === current, checkout, elsewhere: name !== current && checkout !== null }
    })
  const status = await git(cwd, ['status', '--porcelain'])
  const dirty = status.code === 0 ? status.out.split('\n').filter(Boolean).length : 0
  return { ok: true, cwd: here || cwd, branch: current, commit, branches, dirty }
}

/** A branch name Git itself confirms is a local branch, safe to hand to `git worktree add`. */
function validBranchName(branch) {
  return typeof branch === 'string' && branch !== '' && branch.length <= 260
    && !branch.startsWith('-') && !branch.startsWith('/') && !/[\s*?[\]\\~^:@\0]/.test(branch)
    && !branch.endsWith('/') && !branch.endsWith('.lock') && !branch.includes('//') && !branch.includes('..') && !branch.endsWith('.')
}

/** Directory a worktree of one branch is created at, outside the internal disk when possible. */
export function worktreePath(repositoryRoot, branch) {
  const configured = process.env.BRANCH_SWITCHER_WORKTREE_ROOT
  const pool = configured && configured !== '' && existsSync(configured)
    ? configured
    : existsSync(EXTERNAL_WORKTREE_ROOT) ? EXTERNAL_WORKTREE_ROOT : path.join(repositoryRoot, '.agents', 'worktrees')
  return path.join(pool, path.basename(repositoryRoot), branch.replace(/\//g, '-'))
}

/**
 * Resolve the directory a branch is worked in, creating a worktree when it has none.
 * The Session's own checkout is never switched.
 * @returns `{ ok: true, path, branch, created }`, or Git's own words when it refuses.
 */
export async function prepare(cwd, branch) {
  if (!validBranchName(branch) || (await git(cwd, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])).code !== 0) {
    return { ok: false, error: 'invalid-branch' }
  }
  const existing = (await checkouts(cwd)).find((entry) => entry.branch === branch)
  if (existing) return { ok: true, path: existing.path, branch, created: false }
  const root = (await git(cwd, ['rev-parse', '--show-toplevel'])).out.trim()
  if (root === '') return { ok: false, error: 'not-git' }
  const destination = worktreePath(root, branch)
  try {
    mkdirSync(path.dirname(destination), { recursive: true })
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error).slice(0, MAX_ERROR_CHARS) }
  }
  const added = await git(root, ['worktree', 'add', destination, branch])
  if (added.code !== 0) return { ok: false, error: (added.err || added.out).trim().split('\n').filter(Boolean).join(' ').slice(0, MAX_ERROR_CHARS) }
  return { ok: true, path: destination, branch, created: true }
}

function validSessionId(value) {
  return typeof value === 'string' && value !== '' && value.length <= 128 && !value.includes('/')
}

/** The live Session behind an id, when the store still has it. */
function liveSession(ctx, sessionId) {
  try {
    const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
    const session = sessions && typeof sessions.get === 'function' ? sessions.get(sessionId) : undefined
    return session && typeof session.append === 'function' ? session : undefined
  } catch {
    return undefined
  }
}

/**
 * Directory a session currently works in: the live working-directory
 * projection first (it is what the model and the tools use), the stored
 * record second.
 */
async function sessionCwd(ctx, sessionId) {
  try {
    const session = liveSession(ctx, sessionId)
    const owner = session === undefined ? undefined : ctx.get('workingDirectory')
    const projected = owner && typeof owner.get === 'function' ? owner.get(session) : undefined
    if (typeof projected === 'string' && projected.startsWith('/') && !projected.includes('\0')) return projected
  } catch {
    /* 投影读不到就退回记录 */
  }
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

/**
 * Point the session at another directory without touching the workspace list,
 * the session list, or any other checkout.
 *
 * 已经开跑的会话走官方的 workingDirectory.set（与内置 cd 工具同一条路）；
 * 还没发第一条消息的会话没有 agent，只能把同一条 durable 事件写进会话日志——
 * 第一次组装系统提示时 workingDirectory 读到的就是这个目录。
 */
async function setSessionDirectory(ctx, sessionId, target) {
  const session = liveSession(ctx, sessionId)
  if (session === undefined) return { ok: false, error: 'no-session' }
  const owner = ctx.get('workingDirectory')
  const current = owner && typeof owner.get === 'function' ? owner.get(session) : undefined
  if (current === target) return { ok: true, moved: false }
  const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
  const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined
  if (agent !== undefined && owner && typeof owner.set === 'function') {
    await owner.set(agent, target)
    return { ok: true, moved: true }
  }
  session.append('working-directory/change', { cwd: target })
  return { ok: true, moved: true }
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
            if (body.action === 'switch') {
              if (typeof body.branch !== 'string') return json({ error: 'bad-branch' }, 400)
              const result = await prepare(cwd, body.branch)
              if (!result.ok) {
                logEvent({ event: 'switch', data: { ok: false, branch: body.branch, error: result.error } })
                return json(result)
              }
              const moved = await setSessionDirectory(ctx, body.sessionId, result.path)
              logEvent({ event: 'switch', data: { ok: moved.ok, branch: body.branch, path: result.path, created: result.created, moved: moved.ok ? moved.moved : false, ...(moved.ok ? {} : { error: moved.error }) } })
              return json(moved.ok ? result : moved)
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