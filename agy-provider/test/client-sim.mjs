/**
 * 客户端半验收：用假 React / 假 module loader 加载真实 client.js，验证标题栏状态胶囊：
 * 有进程=活跃、只有绑定=休眠、与本会话无关不显示、且不带任何点击动作。
 *   node agy-provider/test/client-sim.mjs
 */
import assert from 'node:assert/strict'

let hookIndex = 0
let hooks = []
let dirty = false
let effects = []

function createElement(type, props, ...children) {
  const flat = children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false)
  return { type, props: { ...(props ?? {}), children: flat.length <= 1 ? flat[0] : flat } }
}

const React = {
  createElement,
  useState(initial) {
    const index = hookIndex++
    if (hooks[index] === undefined) hooks[index] = typeof initial === 'function' ? initial() : initial
    return [hooks[index], (next) => {
      const value = typeof next === 'function' ? next(hooks[index]) : next
      if (value !== hooks[index]) { hooks[index] = value; dirty = true }
    }]
  },
  useEffect(effect, deps) {
    const index = hookIndex++
    const previous = hooks[index]
    const changed = previous === undefined || deps === undefined
      || deps.some((value, at) => value !== previous.deps[at])
    if (!changed) return
    hooks[index] = { deps }
    effects.push(() => {
      if (typeof previous?.cleanup === 'function') previous.cleanup()
      const cleanup = effect()
      hooks[index].cleanup = typeof cleanup === 'function' ? cleanup : undefined
    })
  },
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 60))

async function renderOnce(component, props) {
  for (let round = 0; round < 8; round += 1) {
    hookIndex = 0
    dirty = false
    effects = []
    const tree = component(props)
    for (const run of effects) run()
    await flush()
    if (!dirty) return tree
  }
  throw new Error('render did not settle')
}

function textOf(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  const children = node.props?.children
  return Array.isArray(children) ? children.map(textOf).join(' ') : textOf(children)
}

function findAll(node, predicate, found = []) {
  if (node === null || node === undefined || typeof node !== 'object') return found
  if (Array.isArray(node)) { for (const child of node) findAll(child, predicate, found); return found }
  if (predicate(node)) found.push(node)
  findAll(node.props?.children, predicate, found)
  return found
}

const styleTags = []
globalThis.document = {
  createElement: () => ({ dataset: {}, set textContent(value) { this.text = value } }),
  head: { appendChild: (node) => styleTags.push(node) },
}

const realSetInterval = globalThis.setInterval
const realClearInterval = globalThis.clearInterval
const timers = []
globalThis.setInterval = (fn) => { const id = realSetInterval(fn, 10); timers.push(id); return id }
globalThis.clearInterval = (id) => realClearInterval(id)

const calls = []
let body = { sessions: [], bindings: [] }
globalThis.fetch = async (url, init) => {
  calls.push({ url, init })
  return { ok: true, json: async () => body }
}

let pluginModule
globalThis.window = {
  __ModuleLoader__: {
    load: (definition) => {
      pluginModule = definition.factory((id) => {
        if (id === 'react') return React
        throw new Error(`unexpected require(${id})`)
      })
    },
  },
}

await import('../client.js')
assert.ok(pluginModule, 'client.js registered through the module loader')

const registrations = new Map()
const ctx = {
  effect: (run) => { run() },
  get: () => undefined,
  uiSession: { current: { getSnapshot: () => ({ key: 'session-test' }) } },
  slots: {
    inject: (_name, run) => { run() },
    register: (descriptor, component) => {
      registrations.set(descriptor.id, { descriptor, component })
      return () => {}
    },
  },
}
pluginModule.apply(ctx)

const slot = registrations.get('@local/agy-provider')
assert.ok(slot, 'header utilities slot registered')
assert.equal(slot.descriptor.name, 'conversation.session.header.utilities')

/* 什么都没走过：不显示 */
body = { sessions: [], bindings: [] }
assert.equal(await renderOnce(slot.component, {}), null, '没走过 agy 的会话不显示胶囊')

/* 进程在跑：活跃 */
body = {
  sessions: [{ sessionId: 'session-test', model: 'gemini-4-hydrogen-high', conversationId: 'ea1a9caf-1da3-4edc-a6e4-0ab5143cf9ed', turn: 2, running: true, idleSeconds: 5 }],
  bindings: [{ sessionId: 'session-test', conversationId: 'ea1a9caf-1da3-4edc-a6e4-0ab5143cf9ed', model: 'gemini-4-hydrogen-high' }],
}
let tree = await renderOnce(slot.component, {})
assert.match(textOf(tree), /agy · 活跃/, `活跃胶囊：${textOf(tree)}`)
assert.equal(findAll(tree, (node) => node.props?.className === 'apPill')[0]?.props?.['data-live'], 'true')

/* 进程回收、绑定还在：休眠 */
body = {
  sessions: [],
  bindings: [{ sessionId: 'session-test', conversationId: 'ea1a9caf-1da3-4edc-a6e4-0ab5143cf9ed', model: 'gemini-4-hydrogen-high' }],
}
tree = await renderOnce(slot.component, {})
assert.match(textOf(tree), /agy · 休眠/, `休眠胶囊：${textOf(tree)}`)
assert.equal(findAll(tree, (node) => node.props?.className === 'apPill')[0]?.props?.['data-live'], 'false')

/* 别的会话的记录不影响本会话 */
body = {
  sessions: [],
  bindings: [{ sessionId: 'other-session', conversationId: 'ffffffff-0000-0000-0000-000000000000', model: 'x' }],
}
assert.equal(await renderOnce(slot.component, {}), null, '别的会话的记录不显示')

/* 只展示，不可点击 */
body = { sessions: [], bindings: [{ sessionId: 'session-test', conversationId: 'ea1a9caf', model: 'm' }] }
tree = await renderOnce(slot.component, {})
const pill = findAll(tree, (node) => node.props?.className === 'apPill')[0]
assert.ok(pill, '胶囊存在')
assert.equal(pill.props.onClick, undefined, '胶囊没有点击动作')
assert.equal(calls.filter((call) => call.init?.method === 'POST').length, 0, '不发任何 POST')

for (const id of timers) realClearInterval(id)
console.log('PASS：胶囊只报状态（活跃/休眠）、只认本会话、不可点击')