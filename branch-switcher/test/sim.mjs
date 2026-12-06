// Gate for the branch switcher: runs the real index.js against real temporary
// Git repositories, then renders the real client.js with a minimal React
// runtime. Exit code alone decides pass/fail.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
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

  // ---- host half ----------------------------------------------------------
  const host = await import(pathToFileURL(path.join(root, 'index.js')).href)
  const events = host.logFile()
  if (existsSync(events)) rmSync(events)

  let state = await host.inspect(repo)
  check('inspect: ok on a checkout', state.ok === true)
  check('inspect: current branch is main', state.branch === 'main')
  check('inspect: lists local branches', JSON.stringify(state.branches.map((b) => b.name)) === JSON.stringify(['busy', 'feature', 'main']))
  check('inspect: marks the branch checked out elsewhere', state.branches.find((b) => b.name === 'busy').elsewhere === true && state.branches.find((b) => b.name === 'feature').elsewhere === false)
  check('inspect: clean tree has dirty 0', state.dirty === 0)
  check('inspect: not a repository', (await host.inspect(notGit)).ok === false)

  const ok = await host.checkout(repo, 'feature')
  check('checkout: switches to feature', ok.ok === true && head(repo) === 'feature' && ok.branch === 'feature')
  check('checkout: result carries refreshed branches', ok.ok === true && ok.branches.find((b) => b.name === 'feature').current === true)

  const refused = await host.checkout(repo, 'busy')
  check('checkout: branch in another worktree is refused and git says why', refused.ok === false && /already (checked out|used by worktree)/.test(refused.error || ''), refused.error)
  check('checkout: refused checkout left the branch alone', head(repo) === 'feature')

  for (const bad of ['-b', 'main --orphan', '../x', 'a;b', 'x y', 'main@{1}', '', 'nope']) {
    const result = await host.checkout(repo, bad)
    check('checkout: rejects ' + JSON.stringify(bad), result.ok === false && head(repo) === 'feature')
  }

  writeFileSync(path.join(repo, 'a.txt'), 'changed\n')
  state = await host.inspect(repo)
  check('inspect: dirty tree counted', state.dirty === 1)
  gitIn(repo, 'checkout', '-q', '--', 'a.txt')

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
  check('rpc status: 200 and ok', reply.status === 200 && reply.body.ok === true && reply.body.branch === 'feature')
  reply = await post({ action: 'status', sessionId: 's-plain' })
  check('rpc status: not-git', reply.body.ok === false && reply.body.reason === 'not-git')
  reply = await post({ action: 'status', sessionId: 's-missing' })
  check('rpc status: unknown session gives no-session', reply.body.ok === false && reply.body.reason === 'no-session')
  reply = await post({ action: 'status', sessionId: '../etc' })
  check('rpc: session id with a slash is rejected', reply.status === 400)
  reply = await post({ action: 'nonsense', sessionId: 's-repo' })
  check('rpc: unknown action is rejected', reply.status === 400)
  reply = await post({ action: 'checkout', sessionId: 's-repo', branch: 'main' })
  check('rpc checkout: switches the project directory', reply.body.ok === true && head(repo) === 'main')
  reply = await post({ action: 'checkout', sessionId: 's-repo', branch: 'busy' })
  check('rpc checkout: refusal reaches the client', reply.body.ok === false && /already (checked out|used by worktree)/.test(reply.body.error))
  await post({ action: 'log', event: 'checkout', data: { ok: true } })
  const logged = readFileSync(events, 'utf8')
  check('host: checkout and client events are logged', logged.split('\n').filter((l) => l.includes('"checkout"')).length >= 2)
} catch (error) {
  failures.push('threw :: ' + (error && error.stack || error))
  console.log('FAIL threw ::', error && error.stack || error)
} finally {
  for (const dir of [other]) if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
  rmSync(base, { recursive: true, force: true })
}

// ---- client half: the real client.js on a minimal React runtime -----------
try {
  const slots = []
  const effects = []
  const scope = { slots: { inject: (_name, fn) => fn(), register: (options, Component) => { slots.push({ name: options.name, options, Component }); return () => {} } } }
  const slotCtx = { effect: (fn) => fn(), slots: scope.slots }
  globalThis.window = {
    __ModuleLoader__: { load: (entry) => { globalThis.__entry = entry } },
  }
  let styles = []
  const listeners = {}
  const make = (tag) => ({ tagName: tag.toUpperCase(), attributes: [], style: {}, children: [], setAttribute() {}, remove() { styles = styles.filter((s) => s !== this) }, getBoundingClientRect: () => ({ top: 90, bottom: 118, left: 600, right: 700 }), click() { this.onClick && this.onClick({ stopPropagation() {}, currentTarget: this }) } })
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
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push(body)
    if (body.action === 'status') return { ok: true, json: async () => ({ ok: true, branch: 'main', commit: 'abc1234', dirty: 0, branches: [{ name: 'feature', current: false }, { name: 'main', current: true }] }) }
    if (body.action === 'checkout') return { ok: true, json: async () => (body.branch === 'feature' ? { ok: true, branch: 'feature', branches: [{ name: 'feature', current: true }, { name: 'main', current: false }] } : { ok: false, error: "fatal: 'x' is already checked out at '/tmp/x'" }) }
    return { ok: true, json: async () => ({ ok: true }) }
  }
  const calls = []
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

  // Expand the slot wrapper into the component it renders.
  const run = (Component, props) => { cursor = 0; pending = []; tree = Component(props); let guard = 0; while (tree && typeof tree.type === 'function' && guard++ < 8) tree = tree.type(tree.props); return tree }
  // One render pass: render, run the effects it registered, let their promises settle, render again.
  const flush = async () => {
    for (let round = 0; round < 6; round += 1) {
      pending = []
      run(Component, { sessionId: 's1' })
      while (effects.length) effects.shift()()
      await new Promise((resolve) => setTimeout(resolve, 0))
      if (pending.length === 0) break
    }
    return run(Component, { sessionId: 's1' })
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
  check('client: open menu is found before it closes', find(tree, (n) => has(n, 'data-branch-switcher-menu')) !== null)
  check('client: menu is anchored under its button', items.length === 2 && tree.children[1].props.style.top === 122 && tree.children[1].props.style.right === 8)
  const feature = items.find((n) => n.props['data-branch-switcher-item'] === 'feature')
  feature.props.onClick()
  tree = await flush()
  const checkoutCall = calls.find((c) => c.action === 'checkout')
  check('client: picking a branch checks it out', !!checkoutCall && checkoutCall.branch === 'feature' && checkoutCall.sessionId === 's1')
  check('client: label follows the switch and the menu closes', textOf(tree).includes('feature') && find(tree, (n) => has(n, 'data-branch-switcher-menu')) === null)
  check('client: no dead label left visible in our own tree', find(tree, (n) => has(n, 'data-forge-current-branch')) === null)
} catch (error) {
  failures.push('client threw :: ' + (error && error.stack || error))
  console.log('FAIL client threw ::', error && error.stack || error)
}

console.log(failures.length === 0 ? 'ALL GREEN' : failures.length + ' FAILED')
process.exit(failures.length === 0 ? 0 : 1)
