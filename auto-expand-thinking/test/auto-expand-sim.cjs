// Offline gate for the client half: stub the DOM surface client.js touches and
// verify the 1.6.0 contract:
//   - while a reply runs, the streaming (`data-state="running"`) reasoning row
//     expands once, and settled rows are left alone;
//   - rows stay open after the reply finishes;
//   - when the next reply starts, the rows this module opened for the previous
//     reply fold back closed exactly once, and rows of the finished turn that
//     remount collapsed are NOT re-opened (the 1.5.x glitch: re-opening them
//     remounted their reasoning body and re-ran the official translation);
//   - the new reply's streaming rows then open as they appear;
//   - reader-collapsed rows, foreign rows, unmounted rows, folded groups of the
//     sealed turn, and roots outside any shell are never toggled.
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert')

const code = fs.readFileSync(path.join(__dirname, '..', 'client.js'), 'utf8')

const state = { loaded: null, observers: [], frames: [], diagPosts: 0 }

// client.js POSTs breadcrumbs to the host route; keep that off the network.
globalThis.fetch = async (url, init) => {
  assert.equal(url, '/api/auto-expand-thinking/rpc')
  const body = JSON.parse(init.body)
  assert.equal(body.action, 'log')
  state.diagPosts += body.lines.length
  return { ok: true }
}

/** Conversation shell body carrying the session id as attribute value. */
function makeScope(id) {
  const scope = {
    id,
    tails: [],
    // RunningStatus element: mounted while the reply is in progress and
    // unmounted once the turn closes.
    running: true,
    isConnected: true,
    getAttribute(attr) {
      assert.equal(attr, 'data-conversation-session')
      return scope.id
    },
    querySelector(selector) {
      assert.equal(selector, '[data-chat-running]')
      return scope.running ? { flag: true } : null
    },
    querySelectorAll(selector) {
      assert.equal(selector, '[data-turn-tail]')
      return scope.tails.map((turn) => ({ getAttribute: () => String(turn) }))
    },
  }
  return scope
}

/** Reasoning row root: `data-variant="think"` + `data-state` running|ok. Each
 * row click toggles the open flag, mirroring DisclosureRow's handler. */
function thinkRoot({ turn, scope, state: rowState = 'running', expanded = false, hasRow = true }) {
  const root = {
    rowClicks: 0,
    open: expanded,
    isConnected: true,
    hasAttribute(attr) {
      return attr === 'data-expanded' ? root.open : false
    },
    getAttribute(attr) {
      if (attr === 'data-state') return rowState
      assert.fail(`unexpected getAttribute(${attr})`)
    },
    closest(selector) {
      if (selector === '[data-chat-turn]') {
        return turn === null ? null : { getAttribute: () => String(turn) }
      }
      assert.equal(selector, '[data-conversation-session]')
      return scope
    },
    querySelector() {
      if (!hasRow) return null
      return { click: () => { root.rowClicks += 1; root.open = !root.open } }
    },
  }
  return root
}

/** Folded work-step group: header button click mounts its body. */
function stepGroup({ turn, scope, folded = true }) {
  const group = {
    headerClicks: 0,
    folded,
    hasAttribute(attr) {
      return attr === 'data-chat-paging-anchor' ? group.folded : false
    },
    closest(selector) {
      if (selector === '[data-chat-turn]') {
        return turn === null ? null : { getAttribute: () => String(turn) }
      }
      assert.equal(selector, '[data-conversation-session]')
      return scope
    },
    querySelector(selector) {
      assert.equal(selector, 'button[aria-expanded="false"]')
      return { click: () => { group.headerClicks += 1 } }
    },
  }
  return group
}

const dom = {
  scopes: [],
  roots: [],
  groups: [],
  querySelector() {
    return null
  },
  querySelectorAll(selector) {
    if (selector === 'div[data-variant="think"]') return dom.roots
    if (selector === '[data-step-process]') return dom.groups
    if (selector === '[data-turn-tail]') {
      return dom.scopes.flatMap((scope) => scope.tails).map((turn) => ({ getAttribute: () => String(turn) }))
    }
    return []
  },
}

class MutationObserverStub {
  constructor(callback) {
    this.callback = callback
    this.options = null
    this.disconnected = false
    state.observers.push(this)
  }
  observe(target, options) {
    this.options = options
  }
  disconnect() {
    this.disconnected = true
  }
}

const windowStub = {
  __ModuleLoader__: {
    load(module) {
      state.loaded = module
    },
  },
}

new Function(
  'window',
  'document',
  'MutationObserver',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  code,
)(
  windowStub,
  dom,
  MutationObserverStub,
  (fn) => state.frames.push(fn),
  () => {},
)

assert.ok(state.loaded, 'module loader received the client module')
assert.equal(state.loaded.id, '@local/auto-expand-thinking')

const clientModule = state.loaded.factory()
const setups = []
clientModule.apply({ effect: (fn) => setups.push(fn) })

assert.equal(state.observers.length, 1, 'exactly one MutationObserver')
assert.deepEqual(state.observers[0].options.attributeFilter, ['data-expanded', 'data-state'])

const mutate = () => {
  state.observers[0].callback()
  state.frames.shift()()
}

// --- A running reply: only the streaming row opens.
const scopeA = makeScope('session-a')
scopeA.tails = [1]
dom.scopes = [scopeA]
const settledRow = thinkRoot({ turn: 1, scope: scopeA, state: 'ok' })
const liveRow = thinkRoot({ turn: 1, scope: scopeA })
const openRow = thinkRoot({ turn: 1, scope: scopeA, expanded: true })
dom.roots = [settledRow, liveRow, openRow]
mutate()
assert.equal(liveRow.rowClicks, 1, 'streaming row expands once')
assert.equal(liveRow.open, true, 'streaming row reports open')
assert.equal(settledRow.rowClicks, 0, 'settled row is never expanded')
assert.equal(openRow.rowClicks, 0, 'already open row is not toggled')

// Rescan: the same streaming row is never toggled twice.
mutate()
assert.equal(liveRow.rowClicks, 1, 'no double toggle on rescan')

// A later streaming block (next step's reasoning) still expands.
const nextBlock = thinkRoot({ turn: 1, scope: scopeA })
dom.roots = [settledRow, liveRow, openRow, nextBlock]
mutate()
assert.equal(nextBlock.rowClicks, 1, 'later streaming block expands')

// --- The reply finishes: nothing folds, nothing opens, rows stay readable.
scopeA.running = false
const lateSettled = thinkRoot({ turn: 1, scope: scopeA, state: 'ok' })
dom.roots = [settledRow, liveRow, openRow, nextBlock, lateSettled]
mutate()
assert.equal(liveRow.rowClicks, 1, 'finished reply: opened row stays open')
assert.equal(liveRow.open, true, 'finished reply: translation stays visible')
assert.equal(lateSettled.rowClicks, 0, 'finished reply: settled row stays closed')

// --- The next reply starts. The previous reply's rows fold back; rows of the
// finished turn that remount collapsed at this instant are NOT re-opened (the
// 1.5.x re-translation glitch).
scopeA.running = true
const remountedOldRow = thinkRoot({ turn: 1, scope: scopeA, state: 'ok' })
dom.roots = [settledRow, liveRow, openRow, nextBlock, lateSettled, remountedOldRow]
mutate()
assert.equal(liveRow.rowClicks, 2, 'previous reply row folds once at next send')
assert.equal(liveRow.open, false, 'previous reply row reports closed')
assert.equal(nextBlock.rowClicks, 2, 'other previous row folds too')
assert.equal(openRow.rowClicks, 0, 'row we never opened is left alone')
assert.equal(remountedOldRow.rowClicks, 0, 'finished turn rows are not re-opened at next send')

// The fold happens once, not on every scan.
mutate()
assert.equal(liveRow.rowClicks, 2, 'fold-back is not repeated')

// --- The new reply streams: its own rows open; the folded ones stay closed.
scopeA.tails = [1, 2]
const newTurnRow = thinkRoot({ turn: 2, scope: scopeA })
dom.roots = [liveRow, remountedOldRow, newTurnRow]
mutate()
assert.equal(newTurnRow.rowClicks, 1, 'new reply streaming row expands')
assert.equal(liveRow.rowClicks, 2, 'previous reply row stays folded')

// A row the reader collapsed before the next send is not toggled back open.
const readerRow = thinkRoot({ turn: 2, scope: scopeA })
dom.roots = [newTurnRow, readerRow]
mutate()
assert.equal(readerRow.rowClicks, 1, 'streaming row expands')
readerRow.open = false
readerRow.rowClicks = 0
scopeA.running = false
mutate()
scopeA.running = true
mutate()
assert.equal(readerRow.rowClicks, 0, 'reader-collapsed row is not re-opened by the fold')
assert.equal(newTurnRow.rowClicks, 2, 'still-open row folds at next send')

// A row that unmounted with its group before the fold is skipped safely.
const goneRow = thinkRoot({ turn: 2, scope: scopeA })
dom.roots = [newTurnRow, goneRow]
mutate()
assert.equal(goneRow.rowClicks, 1, 'streaming row expands before unmounting')
goneRow.isConnected = false
scopeA.running = false
mutate()
scopeA.running = true
mutate()
assert.equal(goneRow.rowClicks, 1, 'unmounted row skipped without crash')

// --- Folded work-step groups: only a turn newer than the seal opens.
// Seal comes from the highest turn tail seen while the reply was closed.
scopeA.tails = [1, 2]
scopeA.running = false
mutate()
const newGroup = stepGroup({ turn: 3, scope: scopeA })
const sealedGroup = stepGroup({ turn: 2, scope: scopeA })
dom.groups = [newGroup, sealedGroup]
scopeA.running = true
mutate()
assert.equal(newGroup.headerClicks, 1, 'group of a newer turn opens')
assert.equal(sealedGroup.headerClicks, 0, 'group of the sealed turn stays folded')

// After the seal advances past that turn, its group is not opened either.
scopeA.tails = [1, 2, 3]
scopeA.running = false
mutate()
const staleGroup = stepGroup({ turn: 3, scope: scopeA })
dom.groups = [staleGroup]
scopeA.running = true
mutate()
assert.equal(staleGroup.headerClicks, 0, 'group of an already finished turn stays folded')

// --- Scope unmount drops its state; a remounted shell expands again.
scopeA.isConnected = false
const scopeA2 = makeScope('session-a')
scopeA2.tails = [1]
dom.scopes = [scopeA2]
const reopenedRow = thinkRoot({ turn: 1, scope: scopeA2 })
dom.roots = [reopenedRow]
mutate()
assert.equal(reopenedRow.rowClicks, 1, 'remounted session expands its running row again')

// --- Roots outside any conversation shell are skipped without crashing.
const strayRow = thinkRoot({ turn: 1, scope: null })
dom.roots = [reopenedRow, strayRow]
mutate()
assert.equal(strayRow.rowClicks, 0, 'root outside any shell never expands')

// --- No chat rendered: scan is a no-op and keeps state.
dom.scopes = []
dom.roots = []
dom.groups = []
mutate()

// Teardown disconnects the observer (ctx.effect(setup) returns the cleanup).
setups.map((fn) => fn()).forEach((cleanup) => cleanup())
assert.equal(state.observers[0].disconnected, true, 'observer disconnected on teardown')

console.log('auto-expand-sim: all assertions passed')