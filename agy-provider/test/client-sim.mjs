/**
 * 客户端半验收：用假 React / 假 module loader 加载真实的 client.js，
 * 渲染标题栏胶囊，验证：有进程才显示、数字来自宿主、点「结束」打到 v2/kill。
 *   node agy-provider/test/client-sim.mjs
 */
import assert from 'node:assert/strict'

/* ---------- minimal React ---------- */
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

/* ---------- browser stubs ---------- */
const styleTags = []
globalThis.document = {
  createElement: () => ({ dataset: {}, set textContent(value) { this.text = value } }),
  head: { appendChild: (node) => styleTags.push(node) },
}

const realSetInterval = globalThis.setInterval
const realClearInterval = globalThis.clearInterval
const timers = []
// 组件靠 setInterval 轮询；测试里把周期压到 10ms，并记下手柄方便收尾
globalThis.setInterval = (fn) => { const id = realSetInterval(fn, 10); timers.push(id); return id }
globalThis.clearInterval = (id) => realClearInterval(id)

const calls = []
let sessions = []
globalThis.fetch = async (url, init) => {
  calls.push({ url, init })
  if (url.endsWith('/v2/state')) return { ok: true, json: async () => ({ sessions }) }
  if (url.endsWith('/v2/kill')) return { ok: true, json: async () => ({ ok: true }) }
  throw new Error(`unexpected fetch ${url}`)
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

/* ---------- 没有进程：不渲染 ---------- */
sessions = []
assert.equal(await renderOnce(slot.component, {}), null, '没有 agy 进程时不显示任何东西')

/* ---------- 有进程：显示轮次与空闲 ---------- */
sessions = [{
  sessionId: 'session-test', model: 'gemini-4-hydrogen-low', pid: 4242,
  conversationId: 'ea1a9caf-1da3-4edc-a6e4-0ab5143cf9ed', turn: 2, running: true, idleSeconds: 12,
}]
const tree = await renderOnce(slot.component, {})
const label = textOf(tree)
assert.match(label, /agy · 2 轮/, `胶囊文字：${label}`)

/* ---------- 别的会话的进程：不显示 ---------- */
sessions = [{ sessionId: 'other-session', model: 'x', pid: 1, conversationId: '', turn: 9, running: true, idleSeconds: 0 }]
assert.equal(await renderOnce(slot.component, {}), null, '不属于当前会话的进程不显示')

/* ---------- 点开 → 点结束 → 打到 v2/kill ---------- */
sessions = [{ sessionId: 'session-test', model: 'gemini-4-hydrogen-low', pid: 4242, conversationId: 'ea1a9caf-1da3-4edc-a6e4-0ab5143cf9ed', turn: 2, running: true, idleSeconds: 3 }]
let view = await renderOnce(slot.component, {})
const pill = findAll(view, (node) => node.props?.className === 'apPill')[0]
assert.ok(pill, '胶囊按钮存在')
pill.props.onClick()
view = await renderOnce(slot.component, {})
const kill = findAll(view, (node) => node.props?.className === 'apKill')[0]
assert.ok(kill, '结束按钮存在（点开之后）')
await kill.props.onClick()

const killCall = calls.filter((call) => call.url.endsWith('/v2/kill')).at(-1)
assert.ok(killCall, 'kill 请求发出')
assert.equal(JSON.parse(killCall.init.body).sessionId, 'session-test')

for (const id of timers) realClearInterval(id)
console.log('PASS：胶囊按会话匹配、数字来自宿主、结束按钮打 v2/kill')