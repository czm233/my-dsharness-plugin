// Gate for the branch switcher: runs the real index.js against real temporary
// Git repositories, then renders the real client.js with a minimal React
// runtime. Exit code alone decides pass/fail.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const failures = []
const check = (name, ok, detail = '') => {
  if (!ok) failures.push(name + (detail ? ' :: ' + detail : ''))
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok || !detail ? '' : ' :: ' + detail))
}

const gitIn = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } })
const head = (cwd) => gitIn(cwd, 'rev-parse', '--abbrev-ref', 'HEAD').trim()
const real = (dir) => realpathSync(dir)

// ---- fixtures -------------------------------------------------------------
const base = mkdtempSync(path.join(tmpdir(), 'branch-switcher-'))
const repo = path.join(base, 'repo')
const other = path.join(base, 'other')
try {
  execFileSync('git', ['init', '-q', '-b', 'main', repo], { env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } })
  gitIn(repo, 'config', 'user.email', 'test@example.invalid')
  gitIn(repo, 'config', 'user.name', 'test')
  gitIn(repo, 'config', 'commit.gpgsign', 'false')
  writeFileSync(path.join(repo, 'a.txt'), 'a\n')
  gitIn(repo, 'add', '.')
  gitIn(repo, 'commit', '-q', '-m', 'init')
  gitIn(repo, 'branch', 'feature')
  gitIn(repo, 'branch', 'busy')
  gitIn(repo, 'worktree', 'add', '-q', other, 'busy')
  const notGit = path.join(base, 'plain')
  execFileSync('mkdir', ['-p', notGit])

  // ---- host half: read only -------------------------------------------------
  const host = await import(pathToFileURL(path.join(root, 'index.js')).href)
  const events = host.logFile()
  if (existsSync(events)) rmSync(events, { force: true })

  let state = await host.inspect(repo)
  check('inspect: ok on a checkout', state.ok === true)
  check('inspect: current branch is main', state.branch === 'main')
  check('inspect: lists local branches', JSON.stringify(state.branches.map((b) => b.name)) === JSON.stringify(['busy', 'feature', 'main']))
  check('inspect: current branch carries its own checkout path', state.branches.find((b) => b.name === 'main').checkout === real(repo))
  check('inspect: branch in another worktree carries that path', real(state.branches.find((b) => b.name === 'busy').checkout) === real(other))
  check('inspect: branch with no checkout says null', state.branches.find((b) => b.name === 'feature').checkout === null)
  check('inspect: not a repository', (await host.inspect(notGit)).ok === false)
  check('inspect: reading branches changes nothing on disk', head(repo) === 'main' && head(other) === 'busy' && existsSync(path.join(repo, '.git', 'HEAD')))

  // ---- RPC through apply() with a fake cordis context ---------------------
  const cwdBySession = { 's-repo': repo, 's-plain': notGit, 's-missing': '' }
  const ctx = {
    get: () => ({ readSession: async (id) => (cwdBySession[id] ? { cwd: cwdBySession[id] } : null) }),
    inject: (_names, fn) => fn(ctx),
    effect: (fn) => fn(),
  }
  let handler = null
  ctx.connection = { fetch: { register: (route) => { handler = route.fetch; return () => {} } } }
  host.apply(ctx)
  const call = (body) => handler({ json: async () => body })
  const post = async (body) => ({ status: (await call(body)).status, body: await (await call(body)).json() })

  let reply = await post({ action: 'status', sessionId: 's-repo' })
  check('rpc status: 200 and ok', reply.status === 200 && reply.body.ok === true && reply.body.branch === 'main')
  check('rpc status: branch list reaches the client', reply.body.branches.map((b) => b.name).join(',') === 'busy,feature,main')
  reply = await post({ action: 'status', sessionId: 's-plain' })
  check('rpc status: not-git', reply.body.ok === false && reply.body.reason === 'not-git')
  reply = await post({ action: 'status', sessionId: 's-missing' })
  check('rpc status: unknown session gives no-session', reply.body.ok === false && reply.body.reason === 'no-session')
  reply = await post({ action: 'status', sessionId: '../etc' })
  check('rpc: session id with a slash is rejected', reply.status === 400)
  reply = await post({ action: 'nonsense', sessionId: 's-repo' })
  check('rpc: unknown action is rejected', reply.status === 400)
  reply = await post({ action: 'switch', sessionId: 's-repo', branch: 'busy' })
  check('rpc: no action can move the checkout any more', reply.status === 400 && head(repo) === 'main')
  await post({ action: 'log', event: 'probe', data: { ours: true } })
  check('host: client diagnostics are appended', readFileSync(events, 'utf8').includes('"probe"'))
} catch (error) {
  failures.push('threw :: ' + (error && error.stack || error))
  console.log('FAIL threw ::', error && error.stack || error)
} finally {
  rmSync(base, { recursive: true, force: true })
}

// ---- client half: the real client.js on a minimal React runtime -----------
try {
  const slots = []
  const effects = []
  const scope = { slots: { inject: (_name, fn) => fn(), register: (options, Component) => { slots.push({ name: options.name, options, Component }); return () => {} } } }
  const slotCtx = { effect: (fn) => fn(), slots: scope.slots, get: () => undefined }
  globalThis.window = {
    __ModuleLoader__: { load: (entry) => { globalThis.__entry = entry } },
  }
  let styles = []
  const listeners = {}
  const make = (tag) => ({ tagName: tag.toUpperCase(), attributes: [], style: {}, children: [], setAttribute() {}, remove() { styles = styles.filter((s) => s !== this) }, getBoundingClientRect: () => ({ top: 90, bottom: 118, left: 600, right: 700 }) })
  globalThis.document = {
    head: { appendChild: (node) => styles.push(node) },
    createElement: (tag) => make(tag),
    createTextNode: (text) => ({ text }),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: (type, fn) => { listeners[type] = fn },
    removeEventListener: (type) => { delete listeners[type] },
    body: make('body'),
  }
  globalThis.Element = class Element {}
  globalThis.getComputedStyle = () => ({ display: 'inline-flex' })
  const calls = []
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push(body)
    if (body.action === 'status') return { ok: true, json: async () => ({ ok: true, branch: 'main', commit: 'abc1234', branches: [{ name: 'feature', current: false, checkout: null }, { name: 'main', current: true, checkout: '/repo' }] }) }
    return { ok: true, json: async () => ({ ok: true }) }
  }
  const slotState = []
  let cursor = 0
  const effectDeps = []
  const callbackDeps = []
  const callbacks = []
  let pending = []
  let tree = null
  const React = {
    createElement: (type, props, ...children) => ({ type, props: { ...(props || {}) }, children: children.flat() }),
    useState: (initial) => { const i = cursor++; if (!(i in slotState)) slotState[i] = initial; return [slotState[i], (next) => { slotState[i] = typeof next === 'function' ? next(slotState[i]) : next; pending.push(true) }] },
    useCallback: (fn, deps) => { const i = cursor++; const last = callbackDeps[i]; const changed = !deps || !last || deps.some((value, at) => value !== last[at]); callbackDeps[i] = deps; if (changed || !callbacks[i]) callbacks[i] = fn; return callbacks[i] },
    // Like React: an effect with deps only re-runs when one of them changed.
    useEffect: (fn, deps) => { const i = cursor++; const last = effectDeps[i]; const changed = !deps || !last || deps.some((value, at) => value !== last[at]); effectDeps[i] = deps; if (changed) effects.push(fn) },
  }
  new Function('window', 'require', readFileSync(path.join(root, 'client.js'), 'utf8'))(globalThis.window, (id) => { if (id === 'react') return React; throw new Error('unexpected require ' + id) })
  const entry = globalThis.__entry.factory((id) => { if (id === 'react') return React; throw new Error('unexpected require ' + id) })
  check('client: declares the slots service', Array.isArray(entry.inject) && entry.inject.includes('slots'))
  entry.apply(slotCtx)
  check('client: hides the dead label with one stylesheet', styles.length === 1 && styles[0].textContent.includes('[data-forge-current-branch]') && styles[0].textContent.includes(':has([data-branch-switcher])'))

  // True when the node carries the attribute, whatever its value ('' included).
  const has = (node, name) => !!(node && node.props && Object.prototype.hasOwnProperty.call(node.props, name))
  const find = (node, pred) => { if (!node || typeof node !== 'object') return null; if (Array.isArray(node)) { for (const item of node) { const hit = find(item, pred); if (hit) return hit } return null } if (pred(node)) return node; return find(node.children, pred) }
  const textOf = (node) => typeof node === 'string' ? node : !node || typeof node !== 'object' ? '' : Array.isArray(node) ? node.map(textOf).join('') : node.text !== undefined ? String(node.text) : (node.children || []).map(textOf).join('')

  const drafts = []
  let props = {
    sessionId: 's1',
    draft: '把登录页改成蓝色',
    inputActions: { setDraft: (text) => { drafts.push(text); props = { ...props, draft: text } } },
    useInput: (selector) => selector({ draft: props.draft }),
  }
  // Expand the slot wrapper into the component it renders.
  const run = (Component, input) => { cursor = 0; pending = []; tree = Component(input); let guard = 0; while (tree && typeof tree.type === 'function' && guard++ < 8) tree = tree.type(tree.props); return tree }
  // One render pass: render, run the effects it registered, let their promises settle, render again.
  const flush = async () => {
    for (let round = 0; round < 8; round += 1) {
      pending = []
      run(Component, props)
      while (effects.length) effects.shift()()
      await new Promise((resolve) => setTimeout(resolve, 0))
      if (pending.length === 0) break
    }
    return run(Component, props)
  }

  const hero = slots.find((s) => s.name === 'conversation.hero.options' && s.options.id === 'branch-switcher')
  check('client: registers beside the official worktree option', !!hero && hero.options.id !== 'forge-panel.worktree')
  const Component = hero.Component
  check('client: no session renders nothing', run(Component, {}) === null)
  await flush()
  const button = find(tree, (n) => has(n, 'data-branch-switcher-button'))
  check('client: shows the current branch on a button', !!button && textOf(button).includes('main') && button.props['aria-haspopup'] === 'menu')
  check('client: status asked for this session', calls.some((c) => c.action === 'status' && c.sessionId === 's1'))

  window.innerWidth = 708
  button.props.onClick({ stopPropagation() {}, currentTarget: { getBoundingClientRect: () => ({ top: 90, bottom: 118, left: 600, right: 700 }) } })
  tree = await flush()
  const items = []
  ;(function walk(node, out) { if (!node || typeof node !== 'object') return; if (Array.isArray(node)) return node.forEach((n) => walk(n, out)); if (has(node, 'data-branch-switcher-item')) out.push(node); walk(node.children, out) })(tree, items)
  check('client: menu lists every local branch', items.map((n) => n.props['data-branch-switcher-item']).join(',') === 'feature,main', items.map((n) => n.props['data-branch-switcher-item']).join(','))
  check('client: menu is anchored under its button', items.length === 2 && tree.children[1].props.style.top === 122 && tree.children[1].props.style.right === 8)

  find(tree, (n) => n.props && n.props['data-branch-switcher-item'] === 'feature').props.onClick()
  tree = await flush()
  check('client: picking a branch writes one sentence in front of the draft', drafts.length === 1 && drafts[0] === '我接下来要改的分支是 feature。\n把登录页改成蓝色', JSON.stringify(drafts))
  check('client: the label follows the pick', textOf(tree).includes('feature'))
  check('client: the menu closes after the pick', find(tree, (n) => has(n, 'data-branch-switcher-menu')) === null)
  check('client: nothing but a draft write is sent to the host', calls.every((c) => c.action === 'status' || c.action === 'log'))

  // Picking another branch replaces the old sentence instead of stacking it.
  find(tree, (n) => has(n, 'data-branch-switcher-button')).props.onClick({ stopPropagation() {}, currentTarget: { getBoundingClientRect: () => ({ top: 90, bottom: 118, left: 600, right: 700 }) } })
  tree = await flush()
  find(tree, (n) => n.props && n.props['data-branch-switcher-item'] === 'main').props.onClick()
  tree = await flush()
  check('client: a second pick replaces the sentence', drafts[1] === '我接下来要改的分支是 main。\n把登录页改成蓝色', JSON.stringify(drafts[1]))
  check('client: no dead label left visible in our own tree', find(tree, (n) => has(n, 'data-forge-current-branch')) === null)
} catch (error) {
  failures.push('client threw :: ' + (error && error.stack || error))
  console.log('FAIL client threw ::', error && error.stack || error)
}

console.log(failures.length === 0 ? 'ALL GREEN' : failures.length + ' FAILED')
process.exit(failures.length === 0 ? 0 : 1)
