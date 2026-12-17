#!/usr/bin/env node
/**
 * Offline checks for the Turn Queue client half.
 *
 * Runs the real client.js inside a vm sandbox with a stubbed module loader,
 * then drives the session-status source the platform exposes and inspects the
 * persisted queue in localStorage. Renders nothing, so no DOM or React runtime
 * is needed; the header slot is only captured, never mounted.
 *
 * The queue records a running-edge: a session enters when its `running` flag
 * falls from true to false, which is what the platform publishes when a turn
 * settles.
 */
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'client.js'), 'utf8')

// Where the three counters sit in the header, so pointer checks can be driven
// without a browser layout engine.
const PILL_BOXES = {
  pending: { left: 100, top: 20, right: 170, bottom: 40 },
  working: { left: 180, top: 20, right: 250, bottom: 40 },
  recover: { left: 260, top: 20, right: 330, bottom: 40 },
}
const PILL_POINT = { pending: [135, 30], working: [215, 30], recover: [295, 30] }

// The dropdown, and the one node inside it that stands for a row.
let PANEL_BOX = { left: 120, top: 39, right: 290, bottom: 300 }
const PANEL_ROW = {}

function makeStorage() {
  const map = new Map()
  return {
    read() {
      const raw = map.get('turn-queue.entries.v1')
      return raw === undefined ? [] : JSON.parse(raw).map((entry) => entry.id)
    },
    getItem(key) { return map.get(key) ?? null },
    setItem(key, value) { map.set(key, String(value)) },
    removeItem(key) { map.delete(key) },
  }
}

function makeList() {
  // Same as the platform: the roster starts pending and turns ready once the
  // first load lands, so nothing is "missing" before it is known.
  const state = { phase: 'pending', ids: [], byId: {} }
  const subs = new Set()
  return {
    getSnapshot: () => state,
    subscribe(listener) { subs.add(listener); return () => subs.delete(listener) },
    set(rows) {
      state.phase = 'ready'
      state.ids = rows.map((row) => row.id)
      state.byId = Object.fromEntries(rows.map((row) => [row.id, row]))
      for (const listener of [...subs]) listener()
    },
  }
}

function makeStatus() {
  let snapshot = new Map()
  const subs = new Set()
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) { subs.add(listener); return () => subs.delete(listener) },
    set(map) {
      snapshot = map
      for (const listener of [...subs]) listener()
    },
  }
}

function load(sandbox) {
  let captured
  const listeners = []
  sandbox.window = {
    __ModuleLoader__: {
      load(entry) { captured = entry.factory(sandbox.require) },
    },
    addEventListener(type, handler) { listeners.push({ type, handler }) },
    removeEventListener(type, handler) {
      const index = listeners.findIndex((item) => item.type === type && item.handler === handler)
      if (index !== -1) listeners.splice(index, 1)
    },
  }
  sandbox.__listeners__ = listeners
  const hooks = sandbox.__hooks__
  sandbox.require = (name) => {
    if (name === 'react') {
      return {
        createElement: (type, props, ...children) => {
          const element = { type, props: props ?? {}, children }
          if (typeof element.props.ref === 'function') {
            const kind = element.props['data-count']
            const isMenu = element.props['data-turn-queue-menu'] !== undefined
            const box = isMenu ? PANEL_BOX : (PILL_BOXES[kind] ?? { left: 0, top: 0, right: 0, bottom: 0 })
            element.props.ref({
              getBoundingClientRect: () => ({
                left: box.left, top: box.top, right: box.right, bottom: box.bottom,
                width: box.right - box.left, height: box.bottom - box.top,
              }),
              contains: (node) => isMenu && node === PANEL_ROW,
            })
          }
          return element
        },
        useCallback: (fn) => fn,
        useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
        // Minimal hook runtime: state survives between renders of the same
        // component because the harness resets only the hook cursor.
        useState: (initial) => {
          const index = hooks.index
          hooks.index += 1
          if (!(index in hooks.values)) hooks.values[index] = initial
          return [hooks.values[index], (next) => {
            hooks.values[index] = typeof next === 'function' ? next(hooks.values[index]) : next
          }]
        },
        // Effects run per render; the previous cleanup of the same slot is
        // invoked first so listeners do not pile up.
        useEffect: (run) => {
          const index = hooks.index
          hooks.index += 1
          if (!hooks.effects) return
          const previous = hooks.cleanups[index]
          if (typeof previous === 'function') previous()
          const cleanup = run()
          hooks.cleanups[index] = typeof cleanup === 'function' ? cleanup : undefined
        },
        // Refs must survive re-renders, exactly like the real hook.
        useRef: (value) => {
          const index = hooks.index
          hooks.index += 1
          if (!(index in hooks.values)) hooks.values[index] = { current: value }
          return hooks.values[index]
        },
      }
    }
    if (name === 'react-dom') {
      // No real DOM in the harness: a portal simply renders where it stands.
      return { createPortal: (node) => node }
    }
    if (name === '@deepseek-ai/dsh-client-ui-primitives') {
      return {
        IconQueueOutlineRegular: function IconQueueOutlineRegular() { return null },
        IconWarningTriangleOutlineRegular: function IconWarningTriangleOutlineRegular() { return null },
      }
    }
    throw new Error(`unexpected require ${name}`)
  }
  sandbox.document = {
    body: {},
    createElement: () => ({ dataset: {}, style: {}, remove() {} }),
    head: { appendChild(element) { (sandbox.__styles__ ??= []).push(element) } },
    querySelector: (selector) => (selector === '[data-turn-queue-menu]' ? sandbox.__panel__ ?? null : null),
    querySelectorAll: () => [],
  }
  vm.createContext(sandbox)
  vm.runInContext(SOURCE, sandbox, { filename: 'client.js' })
  if (captured === undefined) throw new Error('module loader was not called')
  return captured
}

function boot(existing) {
  const clock = existing?.clock ?? { now: 100000 }
  const storage = existing?.storage ?? makeStorage()
  const list = makeList()
  const status = makeStatus()
  const opened = []
  const registered = []
  const icons = []
  const currentListeners = new Set()
  const setCurrentKey = (id) => {
    currentKey = id
    for (const listener of [...currentListeners]) listener()
  }
  const sandbox = {
    localStorage: storage,
    console: { log() {}, error() {}, warn() {} },
    Date: { now: () => clock.now },
    CSS: { escape: (value) => value },
    Map, Set, JSON, Object, Array, Number, String, Promise, Error,
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {},
  }
  const hooks = { index: 0, values: [], cleanups: [], effects: true }
  sandbox.__hooks__ = hooks
  const mod = load(sandbox)
  let goalPhase = 'complete'
  let currentKey
  const archived = []
  const workspaceListeners = new Set()
  const menus = []
  const areaItems = []
  const ctx = {
    sessions: {
      list,
      binding: () => ({ session: { projections: { faceOf: () => ({ getSnapshot: () => ({ goal: { phase: goalPhase } }) }) } } }),
    },
    workspaces: {
      list: {
        getSnapshot: () => ({ archivedSessionIds: archived, items: areaItems }),
        subscribe: (listener) => { workspaceListeners.add(listener); return () => workspaceListeners.delete(listener) },
      },
    },
    contextMenus: { register: (input) => { menus.push(input); return () => {} } },
    locale: {
      register() {},
      bind: () => (key) => key,
    },
    uiSession: {
      sessionStatus: status,
      current: {
        getSnapshot: () => ({ key: currentKey }),
        subscribe: (listener) => { currentListeners.add(listener); return () => currentListeners.delete(listener) },
      },
    },
    effect(run) { const dispose = run(); return typeof dispose === 'function' ? dispose : () => {} },
    inject(names, factory) {
      factory({ ...ctx, modelDirectories: { catalog: null } })
    },
    get(name) {
      // Opening a session switches the view, exactly like the real workspace.
      if (name === 'uiWorkspace') return { openSession: (id) => { opened.push(id); setCurrentKey(id) } }
      return undefined
    },
    slots: {
      // Only the header slot renders a component; icon slots contribute one
      // icon component and no element of their own.
      inject(name, factory) {
        if (name === 'contextMenu.icon') {
          for (const value of factory()) icons.push(value)
          return
        }
        // The header slot registers a plain element (no generator).
        registered.push(factory())
      },
      register(config, Component) { return { config, Component } },
    },
  }
  mod.apply(ctx)
  return {
    storage, list, status, opened, registered, icons, ctx, clock, menus, archived, hooks, areaItems,
    // The sidebar archived one Session: the archive set changes and only the
    // workspace store announces it (no session event is emitted).
    archive: (id) => {
      if (!archived.includes(id)) archived.push(id)
      for (const listener of [...workspaceListeners]) listener()
    },
    unarchive: (id) => {
      const index = archived.indexOf(id)
      if (index !== -1) archived.splice(index, 1)
      for (const listener of [...workspaceListeners]) listener()
    },
    setPanel: (box) => { PANEL_BOX = box },
    moveTo: (x, y) => {
      for (const item of [...sandbox.__listeners__]) {
        if (item.type === 'mousemove') item.handler({ clientX: x, clientY: y })
      }
    },
    // Anything in the app can fire a scroll - the transcript streams, the list
    // scrolls under the pointer. None of it may close an open panel.
    scroll: (target) => {
      for (const item of [...sandbox.__listeners__]) {
        if (item.type === 'scroll') item.handler({ target: target ?? null })
      }
    },
    key: (value) => {
      for (const item of [...sandbox.__listeners__]) {
        if (item.type === 'keydown') item.handler({ key: value })
      }
    },
    styles: sandbox.__styles__ ?? [],
    setGoal: (phase) => { goalPhase = phase },
    setCurrent: setCurrentKey,
    /** Force one sync pass (the plugin also polls, but tests drive it). */
    poke: () => { status.set(status.getSnapshot()) },
    /** The user opens another session: the one they left settles. */
    switchTo: setCurrentKey,
  }
}

/** Drive one session through a full turn: running, then the unread completion edge. */
function finishTurn(env, id, map = new Map()) {
  map.set(id, { running: true, completionUnread: false })
  env.status.set(new Map(map))
  map.set(id, { running: false, completionUnread: true })
  env.status.set(new Map(map))
  return map
}

/** Raw persisted rows, including the parked flag. */
function readRaw(env) {
  const raw = env.storage.getItem('turn-queue.entries.v1')
  return raw === null ? [] : JSON.parse(raw)
}

/** Everything the header slot renders for one pass. */
function render(env) {
  if (env.hooks !== undefined) env.hooks.index = 0
  const tree = env.registered[0].Component()
  return Array.isArray(tree) ? tree.filter((node) => node !== null && node !== undefined) : (tree === null ? [] : [tree])
}

/** Rows inside the open dropdown. */
function menuItems(env) {
  const menu = menuOf(env)
  return menu === null ? [] : menu.children.flat().filter((node) => node !== null && node !== undefined)
}

/** The open dropdown node, if one is showing (it lives inside its counter). */
function menuOf(env) {
  const stack = [...render(env)]
  while (stack.length > 0) {
    const node = stack.pop()
    if (node === null || node === undefined || typeof node !== 'object') continue
    if (node.props !== undefined && node.props['data-turn-queue-menu'] !== undefined) return node
    const children = Array.isArray(node.children) ? node.children.flat() : []
    for (const child of children) if (child !== null && child !== undefined) stack.push(child)
  }
  return null
}

/** The two counter wrappers, in order. */
function counterNodes(env) {
  const counts = render(env).find((node) => node.props !== undefined && node.props['data-turn-queue-counts'] !== undefined)
  return counts === undefined ? [] : counts.children.filter((node) => node !== null && node !== undefined)
}

/** The button inside a counter wrapper. */
function counterButton(node) {
  return node.children[0]
}

/** Move the pointer onto one counter (which is what opens its list). */
function openMenu(env, kind) {
  render(env)
  const [x, y] = PILL_POINT[kind]
  env.moveTo(x, y)
}

/** Rendered queue cells (one button per visible row). */
function cellsOf(env) {
  const frame = render(env).find((node) => node.props !== undefined && node.props['data-turn-queue'] !== undefined)
  if (frame === undefined) return []
  return frame.children.flat().filter((cell) => cell !== null && cell !== undefined)
}

/** Rendered standing counters, as the two counter buttons. */
function countNodes(env) {
  return counterNodes(env).map((node) => counterButton(node))
}

/** Rendered standing counters, as `[pending, working]` numbers. */
function countsOf(env) {
  const nodes = countNodes(env)
  if (nodes.length === 0) return null
  return nodes.map((item) => Number(item.children[1].children[0]))
}

/** One sidebar menu action by id: the urgent one sits ahead of the queue one. */
function menuAction(env, id, name = 'queue') {
  const sessionMenu = env.menus.find((menu) => menu.target === 'session')
  const action = sessionMenu.resolve({ sessionId: id }).find((item) => item.id === name)
  if (action === undefined) throw new Error(`sidebar action ${name} is missing`)
  return action
}

/** Render the slot once and click the nth button cell. */
function clickCell(env, index = 0) {
  const buttons = cellsOf(env).filter((cell) => typeof cell === 'object' && cell.type === 'button')
  buttons[index].props.onClick()
}

let failures = 0
function check(name, condition) {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures += 1
    console.log(`  FAIL ${name}`)
  }
}

// 1. Empty start
{
  const env = boot()
  check('starts with an empty queue', env.storage.read().length === 0)
  const headerSlot = env.registered.find((slot) => slot.config.name === 'conversation.session.header.utilities')
  check('registers the header slot', headerSlot !== undefined)
  check('also registers the inspector settings section', env.registered.some((slot) => slot.config.name === 'settings.section'))
  check('registers one action per menu target', env.menus.length === 2)
  check('menus cover sessions and workspaces', env.menus.map((menu) => menu.target).sort().join(',') === 'session,workspace')
  check('contributes two menu icons', env.icons.length === 2)
  check('the queue icon keeps its key', env.icons[0].config.key === 'workspace.queue')
  check('the urgent action has its own icon key', env.icons[1].config.key === 'workspace.urgent')
  check('slot exposes a component', typeof headerSlot.Component === 'function')

  // Marking a whole workspace urgent covers every session it owns.
  env.list.set([
    { id: 'W1', displayTitle: 'One', subagent: null },
    { id: 'W2', displayTitle: 'Two', subagent: null },
    { id: 'X1', displayTitle: 'Other', subagent: null },
  ])
  env.areaItems.push({ workspaceId: 'ws-a', cwd: '/a', sessionIds: ['W1', 'W2'] })
  env.areaItems.push({ workspaceId: 'ws-b', cwd: '/b', sessionIds: ['X1'] })
  const map = new Map()
  finishTurn(env, 'W1', map)
  finishTurn(env, 'X1', map)
  const workspaceMenu = env.menus.find((menu) => menu.target === 'workspace')
  const sessionMenu = env.menus.find((menu) => menu.target === 'session')
  const areaAction = workspaceMenu.resolve({ workspaceId: 'ws-a' })[0]
  areaAction.run()
  env.poke()
  check('workspace mark covers a finished session', env.storage.read().includes('W1'))
  check('workspace mark leaves other workspaces alone', sessionMenu.resolve({ sessionId: 'X1' }).some((item) => item.id === 'urgent'))
  check('workspace menu flips its label once marked', workspaceMenu.resolve({ workspaceId: 'ws-a' })[0].label === 'menu.areaUrgentOff')
  check('workspace sessions hide the per-session switch', !sessionMenu.resolve({ sessionId: 'W1' }).some((item) => item.id === 'urgent'))
  // A marked folder keeps every finished session in the strip, including ones
  // that were never touched by hand.
  env.list.set([
    { id: 'W1', displayTitle: 'One', subagent: null },
    { id: 'W3', displayTitle: 'Three', subagent: null },
  ])
  env.areaItems[0].sessionIds = ['W1', 'W3']
  finishTurn(env, 'W3', map)
  env.poke()
  check('a newly finished session joins the marked folder', env.storage.read().includes('W3'))
  workspaceMenu.resolve({ workspaceId: 'ws-a' })[0].run()
  env.poke()
  check('clearing the workspace restores the menu label', workspaceMenu.resolve({ workspaceId: 'ws-a' })[0].label === 'menu.areaUrgent')
}

// 2. A settled turn enters the queue, in order
{
  const env = boot()
  env.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  const map = finishTurn(env, 'A')
  check('first settled turn is queued', env.storage.read().join(',') === 'A')

  env.list.set([
    { id: 'A', displayTitle: 'Session A', subagent: null },
    { id: 'B', displayTitle: 'Session B', subagent: null },
  ])
  finishTurn(env, 'B', map)
  check('second settled turn appends', env.storage.read().join(',') === 'A,B')
}

// 3. Re-running the same session keeps a single entry
{
  const env = boot()
  env.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  finishTurn(env, 'A')
  finishTurn(env, 'A')
  check('re-running keeps one entry', env.storage.read().join(',') === 'A')
}

// 4. A session already finished before the plugin loaded is not queued
{
  const env = boot()
  env.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  env.status.set(new Map([['A', { running: false }]]))
  env.clock.now += 9000
  env.status.set(new Map([['A', { running: false }]]))
  check('pre-existing finished session is not queued', env.storage.read().length === 0)
}

// 5. A session with an active goal stays out until the goal settles
{
  const env = boot()
  env.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  env.setGoal('active')
  let map = finishTurn(env, 'A')
  check('active goal is not queued', env.storage.read().length === 0)
  // A paused goal is not continuing on its own, so its completion is real.
  env.setGoal('paused')
  env.status.set(new Map(map))
  check('a paused goal still queues its completion', env.storage.read().join(',') === 'A')
  env.setGoal('complete')
  env.status.set(new Map(map))
  check('a settled goal is queued', env.storage.read().join(',') === 'A')
}

// 6. An entry is withdrawn when its goal stops being complete
{
  const env = boot()
  env.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  env.setGoal('complete')
  const map = finishTurn(env, 'A')
  check('completed goal is queued', env.storage.read().join(',') === 'A')
  env.setGoal('paused')
  env.status.set(new Map(map))
  check('a paused goal does not withdraw the row', env.storage.read().join(',') === 'A')
  env.setGoal('active')
  env.status.set(new Map(map))
  check('an armed goal withdraws the row', env.storage.read().length === 0)
}

// 6b. A paused goal keeps its row through a click (the row used to vanish)
{
  const env = boot()
  env.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  env.setGoal('complete')
  const map = finishTurn(env, 'A')
  env.setGoal('paused')
  env.status.set(new Map(map))
  check('a paused goal leaves the row in place', env.storage.read().join(',') === 'A')

  cellsOf(env)[0].props.onClick()
  check('clicking it opens the session', env.opened.join(',') === 'A')
  check('the row is still queued after the click', env.storage.read().join(',') === 'A')

  env.switchTo('Z')
  check('leaving parks it instead of dropping it', env.storage.read().join(',') === 'A')
  check('the parked row is still there', readRaw(env)[0].parked === true)
}

// 7. Subagent sessions never enter the queue
{
  const env = boot()
  env.list.set([
    { id: 'A', displayTitle: 'Session A', subagent: null },
    { id: 'S', displayTitle: 'Child', subagent: { address: { mode: 'continuable' } } },
  ])
  const map = finishTurn(env, 'A')
  finishTurn(env, 'S', map)
  check('subagent completion is filtered', env.storage.read().join(',') === 'A')
}

// 7b. A delegated session is recognised by origin, not just by a child address
{
  const env = boot()
  env.list.set([
    { id: 'A', displayTitle: 'Session A', origin: 'main' },
    { id: 'S', displayTitle: 'Delegated', origin: 'subagent', parentId: 'A' },
  ])
  const map = finishTurn(env, 'A')
  finishTurn(env, 'S', map)
  check('a subagent row without a child address is still filtered',
    env.storage.read().join(',') === 'A')
  check('the working counter ignores subagents', countsOf(env)[1] === 0)
}

// 7c. A subagent that somehow got queued is dropped on the next pass
{
  const env = boot()
  env.list.set([
    { id: 'A', displayTitle: 'Session A', origin: 'main' },
    { id: 'S', displayTitle: 'Delegated', origin: 'subagent', parentId: 'A' },
  ])
  const map = finishTurn(env, 'A')
  finishTurn(env, 'S', map)
  env.storage.setItem('turn-queue.entries.v1', JSON.stringify([
    { id: 'S', kind: 'done', token: 'c:1:1', at: 1 },
    { id: 'A', kind: 'done', token: 'c:2:2', at: 2 },
  ]))
  // Reload from that storage so the stray row is really in the queue.
  const next = boot({ storage: env.storage, clock: { now: 400000 } })
  next.list.set([
    { id: 'A', displayTitle: 'Session A', origin: 'main' },
    { id: 'S', displayTitle: 'Delegated', origin: 'subagent', parentId: 'A' },
  ])
  next.poke()
  check('a queued subagent is pruned', next.storage.read().join(',') === 'A')
}

// 8. A session waiting on the user is queued immediately
{
  const env = boot()
  env.list.set([
    { id: 'A', displayTitle: 'Session A', subagent: null },
    { id: 'S', displayTitle: 'Child', subagent: { address: { mode: 'continuable' } } },
  ])
  env.status.set(new Map([
    ['A', { running: true, pendingInteraction: { key: 'q1' } }],
    ['S', { running: true, pendingInteraction: { key: 'q1' } }],
  ]))
  check('waiting session is queued while running', env.storage.read().join(',') === 'A')
  env.status.set(new Map([
    ['A', { running: true, pendingInteraction: null }],
  ]))
  check('answering removes the row, the turn is working again', env.storage.read().length === 0)
}

// 9. The session on screen never notifies the user about itself
{
  const env = boot()
  env.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  env.setCurrent('A')
  finishTurn(env, 'A')
  check('the session on screen is not queued', env.storage.read().length === 0)

  env.setCurrent('B')
  const env2 = boot()
  env2.list.set([{ id: 'C', displayTitle: 'Session C', subagent: null }])
  env2.setCurrent('Z')
  finishTurn(env2, 'C')
  check('a background session is queued', env2.storage.read().join(',') === 'C')
}

// 10. A row keeps its place while its session is on screen, then drops to the tail
{
  const env = boot()
  env.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  env.setCurrent('Z')
  const map = finishTurn(env, 'A')
  check('background session queued first', env.storage.read().join(',') === 'A')
  env.switchTo('A')
  check('switching to it keeps the row where it is', env.storage.read().join(',') === 'A')
  check('entering the session does not park the row', readRaw(env)[0].parked !== true)
  env.switchTo('Z')
  check('leaving the session keeps the row queued', env.storage.read().join(',') === 'A')
  check('leaving is what parks the row', readRaw(env)[0].parked === true)
}

// 11. A glance keeps the row in place; leaving it parks it unless still waiting
{
  const env = boot()
  env.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  env.setCurrent('Z')
  env.status.set(new Map([['A', { running: true, pendingInteraction: { key: 'q1' } }]]))
  check('waiting event queued', env.storage.read().join(',') === 'A')

  env.switchTo('A')
  clickCell(env)
  check('clicking opens the session', env.opened.join(',') === 'A')
  check('a glance keeps the row queued', env.storage.read().join(',') === 'A')
  check('clicking does not park the row', readRaw(env)[0].parked !== true)

  // Same question, still pending, still on screen: one row, still in place.
  env.poke()
  check('the pending question does not duplicate the row', readRaw(env).length === 1)

  // Leaving the session: the question is still waiting, so it comes back up.
  env.switchTo('Z')
  check('a still-pending question returns to the front', env.storage.read().join(',') === 'A')
  check('the returned row is no longer parked', readRaw(env)[0].parked !== true)

  // The user answers and the turn settles: a NEW event replaces the row.
  env.status.set(new Map([['A', { running: true, completionUnread: false }]]))
  env.status.set(new Map([['A', { running: false, completionUnread: true }]]))
  check('the later completion event shows up', env.storage.read().join(',') === 'A')
}

// 12. Deleted sessions are pruned
{
  const env = boot()
  env.list.set([
    { id: 'A', displayTitle: 'Session A', subagent: null },
    { id: 'B', displayTitle: 'Session B', subagent: null },
  ])
  const map = finishTurn(env, 'A')
  finishTurn(env, 'B', map)
  env.list.set([{ id: 'B', displayTitle: 'Session B', subagent: null }])
  check('removed session is pruned', env.storage.read().join(',') === 'B')
}

// 13. Hard cap of 50 entries, oldest dropped first
{
  const env = boot()
  const rows = []
  for (let index = 0; index < 60; index += 1) {
    rows.push({ id: `S${index}`, displayTitle: `Session ${index}`, subagent: null })
  }
  env.list.set(rows)
  const map = new Map()
  for (const row of rows) map.set(row.id, { running: true, completionUnread: false })
  env.status.set(new Map(map))
  for (const row of rows) map.set(row.id, { running: false, completionUnread: true })
  env.status.set(new Map(map))
  const queue = env.storage.read()
  check('caps the queue at 50 entries', queue.length === 50)
  check('keeps the newest entries', queue[0] === 'S10' && queue[49] === 'S59')
}

// 14. A left click postpones the row to the tail; a right click takes it out
{
  const env = boot()
  env.list.set([
    { id: 'A', displayTitle: 'Session A', subagent: null },
    { id: 'B', displayTitle: 'Session B', subagent: null },
  ])
  const map = finishTurn(env, 'A')
  finishTurn(env, 'B', map)
  check('two entries queued before the click', env.storage.read().join(',') === 'A,B')

  const cells = cellsOf(env)
  const button = cells.find((cell) => cell !== null && typeof cell === 'object' && cell.type === 'button')
  check('first entry renders as a button', button !== undefined && button.props.title === 'Session A')
  button.props.onClick()

  check('left click opens that session', env.opened.join(',') === 'A')
  check('left click leaves the row where it is', env.storage.read().join(',') === 'A,B')
  check('clicking does not park the row', readRaw(env)[0].parked !== true)

  // Only switching away from it drops it to the tail.
  env.switchTo('B')
  check('leaving the session moves the row to the tail', env.storage.read().join(',') === 'B,A')
  check('the left row is parked', readRaw(env)[1].parked === true)

  const cellsAfter = cellsOf(env)
  check('the next entry sits in the first slot',
    cellsAfter[0].props.title === 'Session B')

  let prevented = false
  cellsAfter[0].props.onContextMenu({ preventDefault: () => { prevented = true } })
  check('right click suppresses the app menu', prevented)
  check('right click takes that row out', env.storage.read().join(',') === 'A')

  const lastCells = cellsOf(env)
  lastCells[0].props.onContextMenu({ preventDefault: () => {} })
  check('right-clicking the last row hides the strip', cellsOf(env).length === 0)
}

// 15. The header row is hidden entirely while the queue is empty
{
  const env = boot()
  env.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  check('empty queue renders no strip', cellsOf(env).length === 0)
  check('the counters stay without a strip', countsOf(env) !== null)
}

// 16. A reload restores the persisted queue and prunes dead sessions
{
  const storage = makeStorage()
  storage.setItem('turn-queue.entries.v1', JSON.stringify([
    { id: 'A', at: 1 },
    { id: 'GONE', at: 2 },
    { id: 'B', at: 3 },
  ]))
  const list = makeList()
  list.set([
    { id: 'A', displayTitle: 'Session A', subagent: null },
    { id: 'B', displayTitle: 'Session B', subagent: null },
  ])
  const status = makeStatus()
  const clock = { now: 100000 }
  const sandbox = {
    localStorage: storage,
    console: { log() {}, error() {}, warn() {} },
    Date: { now: () => clock.now },
    CSS: { escape: (value) => value },
    Map, Set, JSON, Object, Array, Number, String, Promise, Error,
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {},
  }
  const mod = load(sandbox)
  mod.apply({
    sessions: { list },
    uiSession: { sessionStatus: status },
    effect(run) { run() },
    get() { return undefined },
    slots: { inject(_n, factory) { factory() }, register: (config) => ({ config }) },
  })
  check('restores the queue and drops dead sessions', storage.read().join(',') === 'A,B')
}

// 17. The sidebar menu queues a session by hand, at the tail
{
  const env = boot()
  env.list.set([
    { id: 'A', displayTitle: 'Session A', subagent: null },
    { id: 'B', displayTitle: 'Session B', subagent: null },
  ])
  finishTurn(env, 'A')
  const action = () => menuAction(env, 'B')
  check('menu offers to queue', action().label === 'menu.queue')
  action().run()
  check('menu queues the session at the tail', env.storage.read().join(',') === 'A,B')
  action().run()
  check('queuing twice keeps one row', env.storage.read().join(',') === 'A,B')
}

// 18. Clicking a hand-queued row opens it and parks it behind the auto rows
{
  const env = boot()
  env.list.set([
    { id: 'A', displayTitle: 'Session A', subagent: null },
    { id: 'B', displayTitle: 'Session B', subagent: null },
  ])
  env.setCurrent('Z')
  menuAction(env, 'B').run()
  finishTurn(env, 'A')
  check('automatic row jumps ahead of the hand-queued row', env.storage.read().join(',') === 'A,B')
  const cells = cellsOf(env)
  cells[0].props.onClick()
  check('click opens the automatic row first', env.opened.join(',') === 'A')
  check('click keeps the automatic row in front', env.storage.read().join(',') === 'A,B')
  env.switchTo('B')
  check('leaving parks the row behind the hand-queued one', env.storage.read().join(',') === 'B,A')
  check('the left row is parked', readRaw(env)[1].parked === true)
  env.status.set(new Map([['B', { running: false }]]))
  check('the hand-queued row stays', env.storage.read().join(',') === 'B,A')
}

// 19. An automatic event takes over a hand-queued row for the same session
{
  const env = boot()
  env.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  env.setCurrent('Z')
  menuAction(env, 'A').run()
  finishTurn(env, 'A')
  const raw = JSON.parse(env.storage.getItem('turn-queue.entries.v1'))
  check('one row per session', raw.length === 1 && raw[0].id === 'A')
  check('the row becomes the automatic event', raw[0].kind === 'done')
}

// 20. Queuing a session that already has an automatic row reuses that slot
{
  const env = boot()
  env.list.set([
    { id: 'A', displayTitle: 'Session A', subagent: null },
    { id: 'B', displayTitle: 'Session B', subagent: null },
  ])
  env.status.set(new Map([['A', { running: true, pendingInteraction: { key: 'q1' } }]]))
  finishTurn(env, 'B')
  check('auto rows first', env.storage.read().join(',') === 'A,B')
  menuAction(env, 'A').run()
  check('still one row for the session', env.storage.read().join(',') === 'B,A')
  const raw = JSON.parse(env.storage.getItem('turn-queue.entries.v1'))
  check('the row became hand-queued at the tail', raw[1].kind === 'manual')
}

// 21. Archiving a session drops its row whatever the row's kind
{
  const env = boot()
  env.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  menuAction(env, 'A').run()
  env.archived.push('A')
  env.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  check('archived hand-queued row is dropped', env.storage.read().length === 0)

  // An automatic completion row goes too, and the archived session cannot
  // queue a new one after that.
  const auto = boot()
  auto.list.set([{ id: 'B', displayTitle: 'Session B', subagent: null }])
  auto.setCurrent('Z')
  const map = finishTurn(auto, 'B', new Map())
  check('the finished session is queued', auto.storage.read().join(',') === 'B')
  auto.archived.push('B')
  auto.list.set([{ id: 'B', displayTitle: 'Session B', subagent: null }])
  check('archived completion row is dropped', auto.storage.read().length === 0)
  auto.status.set(new Map([['B', { running: false, completionUnread: true }]]))
  check('an archived session does not queue again', auto.storage.read().length === 0)
  auto.status.set(new Map([['B', { running: true, pendingInteraction: { key: 'q9' } }]]))
  check('an archived question does not queue either', auto.storage.read().length === 0)
}

// 22. Automatic rows jump ahead of hand-queued rows, which keep their order
{
  const env = boot()
  env.list.set([
    { id: 'A', displayTitle: 'Session A', subagent: null },
    { id: 'B', displayTitle: 'Session B', subagent: null },
    { id: 'C', displayTitle: 'Session C', subagent: null },
    { id: 'D', displayTitle: 'Session D', subagent: null },
  ])
  env.setCurrent('Z')
  const queueByHand = (id) => menuAction(env, id).run()
  queueByHand('A')
  queueByHand('B')
  check('hand-queued rows keep arrival order', env.storage.read().join(',') === 'A,B')
  finishTurn(env, 'C')
  check('the first automatic row jumps ahead of both', env.storage.read().join(',') === 'C,A,B')
  finishTurn(env, 'D')
  check('the next automatic row lines up behind it', env.storage.read().join(',') === 'C,D,A,B')
  queueByHand('C')
  check('hand-queuing an automatic row moves it to the tail', env.storage.read().join(',') === 'D,A,B,C')
}

// 23. At most five rows render; the rest stay queued behind them
{
  const env = boot()
  const rows = []
  for (let index = 0; index < 7; index += 1) {
    rows.push({ id: `S${index}`, displayTitle: `Session ${index}`, subagent: null })
  }
  env.list.set(rows)
  env.setCurrent('Z')
  const map = new Map()
  for (const row of rows) map.set(row.id, { running: true, completionUnread: false })
  env.status.set(new Map(map))
  for (const row of rows) map.set(row.id, { running: false, completionUnread: true })
  env.status.set(new Map(map))
  const cells = cellsOf(env)
    .filter((cell) => cell !== null && typeof cell === 'object' && cell.type === 'button')
  check('renders at most five rows', cells.length === 5)
  check('the first five are the oldest queued', cells[0].props.title === 'Session 0'
    && cells[4].props.title === 'Session 4')
  check('the rest stay queued', env.storage.read().length === 7)
}

// 24. Parked rows queue behind hand-queued ones; a new event brings them back
{
  const env = boot()
  env.list.set([
    { id: 'A', displayTitle: 'Session A', subagent: null },
    { id: 'B', displayTitle: 'Session B', subagent: null },
    { id: 'C', displayTitle: 'Session C', subagent: null },
    { id: 'D', displayTitle: 'Session D', subagent: null },
  ])
  env.setCurrent('Z')
  const map = new Map()
  const queueByHand = (id) => menuAction(env, id).run()
  queueByHand('B')
  queueByHand('C')
  check('hand-queued rows keep arrival order', env.storage.read().join(',') === 'B,C')
  finishTurn(env, 'A', map)
  check('an automatic row still jumps ahead', env.storage.read().join(',') === 'A,B,C')
  clickCell(env, 0)
  check('the click keeps the row in place', env.storage.read().join(',') === 'A,B,C')
  env.switchTo('Z')
  check('leaving drops it behind the hand-queued ones', env.storage.read().join(',') === 'B,C,A')
  finishTurn(env, 'D', map)
  check('a later event lands ahead of parked rows', env.storage.read().join(',') === 'D,B,C,A')
  finishTurn(env, 'A', map)
  check('a new event returns the parked row to the front lane', env.storage.read().join(',') === 'D,A,B,C')
  check('the returned row is no longer parked', readRaw(env)[1].parked !== true)
}

// 25. The row of the session on screen is marked, and the mark follows it
{
  const env = boot()
  env.list.set([
    { id: 'A', displayTitle: 'Session A', subagent: null },
    { id: 'B', displayTitle: 'Session B', subagent: null },
  ])
  env.setCurrent('Z')
  const map = new Map()
  finishTurn(env, 'A', map)
  finishTurn(env, 'B', map)
  check('two rows queued', env.storage.read().join(',') === 'A,B')

  const cells = () => cellsOf(env)
  check('nothing is marked while the queue is in the background',
    cells().every((cell) => cell === null || cell.props['data-current'] === undefined))

  env.switchTo('A')
  const markedA = cells().filter((cell) => cell.props['data-current'] === 'true')
  check('the current session row is marked', markedA.length === 1
    && markedA[0].props.title === 'Session A')
  check('the marked row stays where it is', env.storage.read().join(',') === 'A,B')

  env.switchTo('B')
  const markedB = cells().filter((cell) => cell.props['data-current'] === 'true')
  check('the mark follows the session on screen', markedB.length === 1
    && markedB[0].props.title === 'Session B')
  check('the row that was left is the one at the tail', env.storage.read().join(',') === 'B,A')
}

// 26. A session that is working drops its row without a right click
{
  const env = boot()
  env.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  env.setCurrent('Z')
  const map = new Map()
  finishTurn(env, 'A', map)
  check('finished session queued', env.storage.read().join(',') === 'A')
  clickCell(env)
  check('the click does not park the row', readRaw(env)[0].parked !== true)
  env.switchTo('Z')
  check('leaving the session parks the row', readRaw(env)[0].parked === true)

  // The user types and sends: the turn is running again.
  map.set('A', { running: true, completionUnread: false })
  env.status.set(new Map(map))
  check('a working session leaves the queue by itself', env.storage.read().length === 0)

  // A hand-queued row the user never opened is a pin, so it stays.
  const pinned = boot()
  pinned.list.set([{ id: 'B', displayTitle: 'Session B', subagent: null }])
  menuAction(pinned, 'B').run()
  pinned.status.set(new Map([['B', { running: true }]]))
  check('an untouched hand-queued row survives', pinned.storage.read().join(',') === 'B')

  // Opened by hand and then worked in: that pin is done too.
  const touched = boot()
  touched.list.set([{ id: 'C', displayTitle: 'Session C', subagent: null }])
  touched.setCurrent('Z')
  menuAction(touched, 'C').run()
  clickCell(touched)
  touched.switchTo('Z')
  check('the opened pin is parked once left', readRaw(touched)[0].parked === true)
  touched.status.set(new Map([['C', { running: true }]]))
  check('a pin that was worked in leaves as well', touched.storage.read().length === 0)
}

// 27. Sending in a queued session takes its row out at once, even on screen
{
  const env = boot()
  env.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  env.setCurrent('Z')
  const map = new Map()
  finishTurn(env, 'A', map)
  check('the finished session is queued', env.storage.read().join(',') === 'A')

  env.switchTo('A')
  check('opening it keeps the row', env.storage.read().join(',') === 'A')
  check('opening it does not park the row', readRaw(env)[0].parked !== true)

  // The user types a new question and sends: the turn is in flight, so the row
  // is out - the queue must never show a session that is working.
  map.set('A', { running: true, completionUnread: false })
  env.status.set(new Map(map))
  check('sending in the open session drops the row at once', env.storage.read().length === 0)

  // Same rule for a session that is busy in the background.
  const background = boot()
  background.list.set([{ id: 'B', displayTitle: 'Session B', subagent: null }])
  background.setCurrent('Z')
  finishTurn(background, 'B', new Map())
  background.status.set(new Map([['B', { running: true, completionUnread: false }]]))
  check('a background session that starts working leaves at once', background.storage.read().length === 0)
}

// 28. The current row is painted as a pressed button in its own state's hue
{
  const env = boot()
  const css = env.styles.map((element) => element.textContent).join('\n')
  check('the current row drops the ring', !css.includes('0 0 0 1.5px'))
  check('the current done row is deep green',
    css.includes('.tqCard[data-current="true"][data-kind="done"]')
    && css.includes('background: #15803d'))
  check('the current waiting row is deep amber',
    css.includes('.tqCard[data-current="true"][data-waiting="true"]')
    && css.includes('background: #b45309'))
  check('the pressed look keeps an inset shadow in every state',
    css.includes('box-shadow: inset'))
}

// 29. The standing counters report pending rows and running sessions
{
  const env = boot()
  env.list.set([
    { id: 'A', displayTitle: 'Session A', subagent: null },
    { id: 'B', displayTitle: 'Session B', subagent: null },
  ])
  env.setCurrent('Z')
  const map = new Map()
  finishTurn(env, 'A', map)
  finishTurn(env, 'B', map)
  check('two rows are pending', countsOf(env)[0] === 2)
  check('nothing is running yet', countsOf(env)[1] === 0)

  map.set('A', { running: true, completionUnread: false })
  env.status.set(new Map(map))
  check('a working session is counted', countsOf(env)[1] === 1)
  check('its row no longer counts as pending', countsOf(env)[0] === 1)

  // Subagent sessions never count: they are not part of the user's queue.
  const sub = boot()
  sub.list.set([{ id: 'S', displayTitle: 'Sub', subagent: { parent: 'A' } }])
  sub.setCurrent('Z')
  sub.status.set(new Map([['S', { running: true, completionUnread: false }]]))
  check('a running subagent is not counted', countsOf(sub)[1] === 0)

  // The counters stand on their own once the strip is gone.
  const empty = boot()
  check('counters render with an empty queue', countsOf(empty)[0] === 0 && countsOf(empty)[1] === 0)
  // A zero keeps its own colour: nothing about the counters goes grey.
  check('a zero counter carries no dimming flag',
    countNodes(empty).every((node) => node.props['data-zero'] === undefined))
  check('the zero counter keeps the pending hue',
    countNodes(empty)[0].props['data-count'] === 'pending')

  const css = empty.styles.map((element) => element.textContent).join('\n')
  check('no grey rule is left for zero values', css.includes('data-zero') === false)
  check('pending is vivid green',
    css.includes('.tqCount[data-count="pending"]') && css.includes('--tq-tone: var(--tq-pending)')
    && css.includes('--tq-pending: #4ade80'))
  check('working is vivid blue',
    css.includes('.tqCount[data-count="working"]') && css.includes('--tq-tone: var(--tq-working)')
    && css.includes('--tq-working: #38bdf8'))
  check('recover is vivid rose',
    css.includes('.tqCount[data-count="recover"]') && css.includes('--tq-tone: var(--tq-recover)')
    && css.includes('--tq-recover: #fb7185'))
  check('inspect stays neutral grey',
    css.includes('.tqCount[data-count="inspect"]') && css.includes('--tq-tone: var(--tq-inspect)')
    && css.includes('--tq-inspect: #cbd5e1'))
  check('counter fills are bright with dark ink',
    css.includes('background: var(--tq-tone, var(--tq-pending))')
    && css.includes('color: var(--tq-ink)')
    && !css.includes('currentColor 20%'))
  const menuRule = (selector) => {
    const at = css.indexOf(`${selector} {`)
    if (at === -1) return ''
    const close = css.indexOf('}', at)
    return close === -1 ? '' : css.slice(at, close)
  }
  const menuFont = (selector) => {
    const found = menuRule(selector).match(/font-size:\s*(\d+)px/)
    return found === null ? null : Number(found[1])
  }
  check('dropdown menu typography is larger again',
    menuFont('.tqMenuItem') === 16
    && menuFont('.tqMenuItemTitle') === 16
    && menuFont('.tqMenuItemSub') === 14
    && menuFont('.tqAlarmMeta') === 14
    && menuFont('.tqAlarmTitle') === 16
    && menuFont('.tqAlarmScore') === 14
    && menuFont('.tqAlarmSummary') === 15
    && menuFont('.tqAlarmLine') === 15)
  check('dropdown menu line spacing is wider',
    menuRule('.tqMenuItem').includes('line-height: 40px')
    && menuRule('.tqMenuItemTitle').includes('line-height: 22px')
    && menuRule('.tqMenuItemSub').includes('line-height: 20px')
    && menuRule('.tqAlarmMeta').includes('line-height: 20px')
    && menuRule('.tqAlarmTitle').includes('line-height: 22px')
    && menuRule('.tqAlarmScore').includes('line-height: 22px')
    && menuRule('.tqAlarmSummary').includes('line-height: 22px')
    && menuRule('.tqAlarmLine').includes('line-height: 22px')
    && menuRule('.tqMenu').includes('gap: 4px')
    && menuRule('.tqMenuItemStacked').includes('gap: 4px')
    && menuRule('.tqAlarmItem').includes('gap: 5px'))
}

// 30. 待处理 is a plain readout; the other counters open a dropdown
{
  const env = boot()
  env.list.set([
    { id: 'A', displayTitle: 'Session A', subagent: null },
    { id: 'B', displayTitle: 'Session B', subagent: null },
    { id: 'C', displayTitle: 'Session C', subagent: null },
  ])
  env.setCurrent('Z')
  const map = new Map()
  finishTurn(env, 'A', map)
  finishTurn(env, 'B', map)
  map.set('C', { running: true, completionUnread: false })
  env.status.set(new Map(map))

  check('nothing is open before a hover', menuOf(env) === null)
  render(env)
  const pendingReadout = counterNodes(env)[0].children[0]
  check('the pending counter is a plain readout, not a button',
    pendingReadout.type === 'span' && pendingReadout.props['aria-haspopup'] === undefined
    && pendingReadout.props.onFocus === undefined)
  openMenu(env, 'pending')
  check('hovering the pending counter opens no dropdown', menuOf(env) === null)

  openMenu(env, 'working')
  const working = menuItems(env)
  check('the working dropdown lists the running session', working.length === 1)
  check('only the running session is listed', working[0].children[0] === 'Session C')
  working[0].props.onClick()
  check('clicking a row opens that session', env.opened.join(',') === 'C')
  check('picking a row closes the dropdown', menuOf(env) === null)
  env.moveTo(400, 500)

  // Openness follows the pointer's position, so moving from the pill onto the
  // list keeps it up and moving anywhere else drops it at once.
  openMenu(env, 'working')
  env.setPanel({ left: 120, top: 39, right: 290, bottom: 300 })
  env.moveTo(200, 120)
  check('the pointer over the list keeps it open', menuOf(env) !== null)
  env.moveTo(200, 600)
  check('the pointer away from both closes it at once', menuOf(env) === null)

  // The pending readout is not a dropdown target: parking the pointer on it
  // withdraws any list that was open for its neighbour.
  openMenu(env, 'working')
  check('the working list is open before crossing over', menuOf(env) !== null)
  env.moveTo(135, 30)
  check('moving onto the pending readout closes the list', menuOf(env) === null)

  // Moving away sideways and straight back must work every time: the list
  // closes on the way out and reopens on the way in, with nothing latching.
  openMenu(env, 'working')
  check('the list is up again', menuOf(env) !== null)
  env.moveTo(60, 30)
  check('moving left off the counter closes it', menuOf(env) === null)
  env.moveTo(215, 30)
  check('moving straight back reopens it', menuOf(env) !== null)
  env.moveTo(60, 30)
  env.moveTo(215, 30)
  check('a second round trip behaves the same', menuOf(env) !== null)

  // The counter's own box is 20px tall inside a 28px row: the few pixels just
  // above and below it belong to the counter too, otherwise the row's edge
  // flickers the list on and off while the pointer travels along it.
  // Keep the panel clear of this x position so the pill's own hit box is tested.
  env.setPanel({ left: 200, top: 39, right: 230, bottom: 300 })
  openMenu(env, 'working')
  env.moveTo(182, 44)
  check('just below the pill still counts as on it', menuOf(env) !== null)
  env.moveTo(182, 41)
  check('drifting a pixel does not drop the list', menuOf(env) !== null)
  env.moveTo(182, 43)
  check('drifting back does not drop the list either', menuOf(env) !== null)
  env.moveTo(60, 200)
  check('a real departure closes it', menuOf(env) === null)

  // Dropping into the list and climbing back out keeps it open, and the pane
  // is wide enough that sliding down from the pill never falls through a gap.
  openMenu(env, 'working')
  env.moveTo(200, 120)
  check('sliding down into the list keeps it open', menuOf(env) !== null)
  env.moveTo(215, 30)
  check('climbing back to the counter keeps it open', menuOf(env) !== null)

  // Scrolling - transcript streaming or the list itself - must not slam the
  // panel shut under the pointer.
  env.scroll()
  check('a scroll event no longer closes the list', menuOf(env) !== null)
  env.moveTo(400, 500)
  check('moving away still closes it', menuOf(env) === null)

  // Escape dismisses it for good until the pointer leaves and comes back.
  openMenu(env, 'working')
  check('the working list is open before the escape', menuItems(env).length === 1)
  env.key('Escape')
  check('escape closes the list', menuOf(env) === null)
  env.moveTo(215, 30)
  check('the dismissed counter stays shut under the pointer', menuOf(env) === null)
  env.moveTo(400, 500)
  env.moveTo(215, 30)
  check('coming back to it opens it again', menuOf(env) !== null)

  // A counter reading 0 has nothing behind it: hovering must do nothing at all.
  const empty = boot()
  openMenu(empty, 'pending')
  check('the zero pending readout never opens a list', menuOf(empty) === null)
  openMenu(empty, 'working')
  check('the other zero counter stays closed too', menuOf(empty) === null)

  // With a running row the working list opens, flush under the counter.
  const one = boot()
  one.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  one.setCurrent('Z')
  one.status.set(new Map([['A', { running: true, completionUnread: false }]]))
  openMenu(one, 'working')
  check('the dropdown hangs flush under the counter', menuOf(one).props.style.top === '39px')
}

// 30b. A list whose counter empties out is taken away
{
  const env = boot()
  env.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  env.setCurrent('Z')
  env.status.set(new Map([['A', { running: true, completionUnread: false }]]))
  env.poke()
  openMenu(env, 'working')
  check('the list is open while the counter reads one', menuItems(env).length === 1)

  // The user's turn ends: the working counter drops to zero and the list must
  // go with it.
  env.status.set(new Map([['A', { running: false, completionUnread: true }]]))
  env.poke()
  env.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  env.setCurrent('Z')
  env.poke()
  // The close happens in an effect, so it lands on the render after the drop.
  render(env)
  check('an emptied counter closes its list', menuOf(env) === null)
}

// 31. A restart keeps the rows that were still waiting
{
  const first = boot()
  first.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null },
    { id: 'B', displayTitle: 'Session B', subagent: null }])
  first.setCurrent('Z')
  const map = new Map()
  finishTurn(first, 'A', map)
  finishTurn(first, 'B', map)
  check('two rows queued before the restart', first.storage.read().join(',') === 'A,B')

  const second = boot({ storage: first.storage, clock: { now: 400000 } })
  second.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null },
    { id: 'B', displayTitle: 'Session B', subagent: null }])
  second.setCurrent('Z')
  second.poke()
  check('the rows come back after a restart', second.storage.read().join(',') === 'A,B')
  check('the counters see them again', countsOf(second)[0] === 2)
}

// 32. A turn cut off by closing the app is offered back as 待恢复
{
  const first = boot()
  first.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  first.setCurrent('Z')
  first.status.set(new Map([['A', { running: true, completionUnread: false }]]))
  first.poke()
  check('the running session is remembered on disk',
    first.storage.getItem('turn-queue.running.v1').includes('"A"'))

  const second = boot({ storage: first.storage, clock: { now: 400000 } })
  second.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  second.setCurrent('Z')
  second.status.set(new Map([['A', { running: false, completionUnread: false }]]))
  second.poke()

  check('nothing is working after the restart', countsOf(second)[1] === 0)
  check('the cut-off session surfaces as 待恢复', countsOf(second)[2] === 1)
  check('it is not queued as pending work', countsOf(second)[0] === 0)
  check('the running mark is spent', second.storage.getItem('turn-queue.running.v1') === '{}')

  openMenu(second, 'recover')
  const rows = menuItems(second)
  check('the 待恢复 list names the session', rows.length === 1 && rows[0].children[0] === 'Session A')
  rows[0].props.onClick()
  check('opening it jumps to that session', second.opened.join(',') === 'A')
  check('the 待恢复 counter disappears once opened', render(second).every(
    (node) => node.props === undefined || node.props['data-count'] === undefined
      || node.props['data-count'] !== 'recover'))

  // The same storage booted again must not resurrect it.
  const third = boot({ storage: second.storage, clock: { now: 500000 } })
  third.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  third.setCurrent('Z')
  third.status.set(new Map([['A', { running: false, completionUnread: false }]]))
  third.poke()
  check('an opened session is not offered again', countNodes(third).length === 2)
}

// 33. The trail records what the queue did and survives a restart
{
  const env = boot()
  env.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  env.setCurrent('Z')
  finishTurn(env, 'A', new Map())
  const raw = env.storage.getItem('turn-queue.log.v1')
  check('the trail is on disk', typeof raw === 'string' && raw.includes('"enqueue"'))
  const again = boot({ storage: env.storage, clock: { now: 400000 } })
  again.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  again.setCurrent('Z')
  again.poke()
  check('the trail outlives a restart',
    again.storage.getItem('turn-queue.log.v1').includes('"boot"'))
}

// 34. Archiving a session in the sidebar takes its row out, and it stays out
{
  const env = boot()
  env.list.set([
    { id: 'A', displayTitle: 'Session A', subagent: null },
    { id: 'B', displayTitle: 'Session B', subagent: null },
  ])
  env.setCurrent('Z')
  finishTurn(env, 'A', new Map())
  finishTurn(env, 'B', new Map())
  check('two rows are queued', env.storage.read().join(',') === 'A,B')

  env.archive('A')
  check('archiving drops that row at once', env.storage.read().join(',') === 'B')

  // A late completion event for the archived session must not bring it back.
  env.setCurrent('Z')
  finishTurn(env, 'A', new Map())
  check('an archived session never returns to the queue', env.storage.read().join(',') === 'B')

  env.archive('B')
  check('archiving the last row empties the queue', env.storage.read().join(',') === '')
}

// 35. Unarchiving brings the session back as pending work
{
  const env = boot()
  env.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  env.setCurrent('Z')
  finishTurn(env, 'A', new Map())
  env.archive('A')
  check('the row is gone while archived', env.storage.read().join(',') === '')
  env.unarchive('A')
  // Coming back from the archive means the session is on screen again, and it
  // is still an unfinished piece of work, so it returns as a pending row.
  check('unarchiving brings the session back as pending work', env.storage.read().join(',') === 'A')
}


// 36. The sidebar marks a session urgent and the row pins to the head
{
  const env = boot()
  env.list.set([
    { id: 'A', displayTitle: 'Session A', subagent: null },
    { id: 'B', displayTitle: 'Session B', subagent: null },
  ])
  env.setCurrent('Z')
  finishTurn(env, 'A', new Map())
  finishTurn(env, 'B', new Map())
  check('two ordinary rows', env.storage.read().join(',') === 'A,B')
  check('the sidebar offers the mark', menuAction(env, 'B', 'urgent').label === 'menu.urgent')
  check('the two actions use different icons',
    menuAction(env, 'B', 'urgent').icon.key !== menuAction(env, 'B', 'queue').icon.key)
  menuAction(env, 'B', 'urgent').run()
  check('the marked row pins to the head', env.storage.read().join(',') === 'B,A')
  check('the sidebar now offers to clear it', menuAction(env, 'B', 'urgent').label === 'menu.urgentOff')
  check('the card is painted urgent', cellsOf(env)[0].props['data-urgent'] === 'true')
  check('an ordinary card is not', cellsOf(env)[1].props['data-urgent'] === undefined)
}

// 37. A marked session in flight shows no row; it returns when the turn settles
{
  const env = boot()
  env.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  env.setCurrent('Z')
  env.status.set(new Map([['A', { running: true, completionUnread: false }]]))
  env.poke()
  menuAction(env, 'A', 'urgent').run()
  check('no row while the marked session is still working', env.storage.read().length === 0)
  env.status.set(new Map([['A', { running: false, completionUnread: true }]]))
  env.poke()
  check('the marked row appears once the work stops', env.storage.read().join(',') === 'A')
  check('it is the pinned row', cellsOf(env)[0].props['data-urgent'] === 'true')
}

// 38. Walking away from a marked row does not park it or move it
{
  const env = boot()
  env.list.set([
    { id: 'A', displayTitle: 'Session A', subagent: null },
    { id: 'B', displayTitle: 'Session B', subagent: null },
  ])
  env.setCurrent('Z')
  finishTurn(env, 'A', new Map())
  finishTurn(env, 'B', new Map())
  menuAction(env, 'B', 'urgent').run()
  cellsOf(env)[0].props.onClick()
  check('clicking it opens the marked session', env.opened.join(',') === 'B')
  env.switchTo('Z')
  check('leaving keeps it at the head', env.storage.read().join(',') === 'B,A')
  check('and leaves it unparked', readRaw(env)[0].parked !== true)
}

// 39. Pinned rows do not use up the five ordinary slots
{
  const env = boot()
  const rows = ['A', 'B', 'C', 'D', 'E', 'F'].map((id) => ({ id, displayTitle: `Session ${id}`, subagent: null }))
  env.list.set(rows)
  env.setCurrent('Z')
  const map = new Map()
  for (const id of ['A', 'B', 'C', 'D', 'E', 'F']) finishTurn(env, id, map)
  check('six settled turns are queued', env.storage.read().length === 6)
  check('only five ordinary rows show', cellsOf(env).length === 5)
  menuAction(env, 'F', 'urgent').run()
  check('the pinned row comes on top of five ordinary ones', cellsOf(env).length === 6)
  check('the pinned row is first', cellsOf(env)[0].props['data-session'] === 'F')
}

// 40. Right-clicking a pinned row takes both the row and the mark out
{
  const env = boot()
  env.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  env.setCurrent('Z')
  menuAction(env, 'A', 'urgent').run()
  check('the mark alone puts a row in the queue', env.storage.read().join(',') === 'A')
  cellsOf(env)[0].props.onContextMenu({ preventDefault() {} })
  check('right-clicking empties the row', env.storage.read().length === 0)
  check('and keeps the mark on', menuAction(env, 'A', 'urgent').label === 'menu.urgentOff')
  env.poke()
  check('the hidden row does not come straight back', env.storage.read().length === 0)
  finishTurn(env, 'A')
  // Right-click also opens that session, so step away before the next turn.
  env.setCurrent('Z')
  finishTurn(env, 'A')
  check('the next completion brings it back', env.storage.read().join(',') === 'A')

  // A hidden row stays hidden across a restart instead of flooding back in.
  env.setCurrent('Z')
  cellsOf(env)[0].props.onContextMenu({ preventDefault() {} })
  check('the row is put away again', env.storage.read().length === 0)
  const rebooted = boot({ storage: env.storage, clock: env.clock })
  rebooted.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  rebooted.setCurrent('Z')
  rebooted.poke()
  check('a restart keeps the row hidden', rebooted.storage.read().length === 0)
  check('while the mark itself survives', menuAction(rebooted, 'A', 'urgent').label === 'menu.urgentOff')
}

// 41. Replying keeps the mark: the row leaves while working and returns pinned
{
  const env = boot()
  env.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  env.setCurrent('Z')
  menuAction(env, 'A', 'urgent').run()
  check('the mark alone puts a row up', env.storage.read().join(',') === 'A')

  // Sending a message starts a turn: the row leaves the queue like any
  // working session, but the mark must survive it.
  env.status.set(new Map([['A', { running: true, completionUnread: false }]]))
  env.poke()
  check('the row leaves while the marked session works', env.storage.read().length === 0)
  check('the mark is still on', menuAction(env, 'A', 'urgent').label === 'menu.urgentOff')

  env.status.set(new Map([['A', { running: false, completionUnread: true }]]))
  env.poke()
  check('the row comes back when the turn settles', env.storage.read().join(',') === 'A')
  check('and it is still urgent', cellsOf(env)[0].props['data-urgent'] === 'true')

  // A second turn behaves the same way.
  env.status.set(new Map([['A', { running: true, completionUnread: false }]]))
  env.poke()
  check('the next turn takes the row out again', env.storage.read().length === 0)
  env.status.set(new Map([['A', { running: false, completionUnread: true }]]))
  env.poke()
  check('and it returns pinned again', env.storage.read().join(',') === 'A')
  check('still marked urgent', menuAction(env, 'A', 'urgent').label === 'menu.urgentOff')
}

// 42. Clearing the mark keeps a row that an event put there
{
  const env = boot()
  env.list.set([{ id: 'A', displayTitle: 'Session A', subagent: null }])
  env.setCurrent('Z')
  menuAction(env, 'A', 'urgent').run()
  menuAction(env, 'A', 'urgent').run()
  check('clearing a mark-only row removes it', env.storage.read().length === 0)

  finishTurn(env, 'A', new Map())
  menuAction(env, 'A', 'urgent').run()
  menuAction(env, 'A', 'urgent').run()
  check('a finished turn keeps its row without the mark', env.storage.read().join(',') === 'A')
  check('the row is no longer urgent', cellsOf(env)[0].props['data-urgent'] === undefined)
}

// 43. A mark outlives a restart
{
  const env = boot()
  env.list.set([
    { id: 'A', displayTitle: 'Session A', subagent: null },
    { id: 'B', displayTitle: 'Session B', subagent: null },
  ])
  env.setCurrent('Z')
  finishTurn(env, 'A', new Map())
  finishTurn(env, 'B', new Map())
  menuAction(env, 'B', 'urgent').run()

  const again = boot({ storage: env.storage, clock: { now: 400000 } })
  again.list.set([
    { id: 'A', displayTitle: 'Session A', subagent: null },
    { id: 'B', displayTitle: 'Session B', subagent: null },
  ])
  again.setCurrent('Z')
  check('the mark survives the restart', again.storage.read().join(',') === 'B,A')
  check('and still reads as urgent', menuAction(again, 'B', 'urgent').label === 'menu.urgentOff')
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
// The header component lives at module scope, so any helper it calls must
// live there too; one placed inside apply() throws at render time and takes
// the whole header down (0.11.0 regression).
check('template helper lives at module scope', /^ {4}const fill = /m.test(SOURCE))

console.log('\nall queue checks passed')
