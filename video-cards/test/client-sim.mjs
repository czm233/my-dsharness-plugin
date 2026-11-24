/**
 * Client-half harness: loads the real `client.js` through a stub module loader and a
 * minimal React, then renders the two registered views the way DSH will. Guards the
 * failure mode the repo has hit before — a harness that exercises re-implemented
 * fragments instead of the file that actually ships.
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
      if (value !== hooks[index]) {
        hooks[index] = value
        dirty = true
      }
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
  useMemo(factory) { hookIndex += 1; return factory() },
  useRef(initial) {
    const index = hookIndex++
    if (hooks[index] === undefined) hooks[index] = { current: initial }
    return hooks[index]
  },
}

// Long enough for the tail's 500 ms log-flush retry to land inside one round.
const flush = () => new Promise((resolve) => setTimeout(resolve, 650))

async function renderOnce(component, props) {
  for (let round = 0; round < 12; round += 1) {
    hookIndex = 0
    dirty = false
    effects = []
    const tree = component(props)
    for (const run of effects) run()
    await flush()
    if (!dirty) return { tree, component, props }
  }
  throw new Error('render did not settle after 12 rounds')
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

/* ---------- browser + loader stubs ---------- */
const styleTags = []
globalThis.document = {
  createElement: () => ({ dataset: {}, set textContent(value) { this.text = value } }),
  head: { appendChild: (node) => styleTags.push(node) },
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

/* ---------- registrations ---------- */
const registrations = new Map()
const ctx = {
  effect: (run) => { run() },
  locale: { register: () => {} },
  get: () => undefined,
  slots: {
    inject: (name, register) => {
      register()
    },
    register: (descriptor, component) => {
      registrations.set(descriptor.key ?? descriptor.name, { descriptor, component })
      return () => {}
    },
  },
}
pluginModule.apply(ctx)

const tail = registrations.get('conversation.chat.turnTail')
const toolview = registrations.get('video_search')
assert.ok(tail, 'turnTail registered')
assert.ok(toolview, 'tool view registered')

/* ---------- one turn's cards ---------- */
const items = [
  { platform: 'bilibili', id: 'BV1nogs6qEZn', title: '从词向量到Transformer，AI大模型背后的原理', author: '轩辕的编程宇宙', duration: '25:15', play: 161398, pic: 'https://i1.hdslb.com/a.jpg', url: 'https://www.bilibili.com/video/BV1nogs6qEZn' },
  { platform: 'youtube', id: 'dQw4w9WgXcQ', title: 'RAG Explained For Beginners', author: 'Some Channel', duration: '12:34', play: 2285204, pic: 'https://i.ytimg.com/b.jpg', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
]
const injected = tail.descriptor.inject()
const seen = []
const props = {
  // Injected carriers first, so the doubles below replace them.
  ...injected,
  turn: { turn: 4, status: 'ended' },
  sessionId: 'session-test',
  t: (key, values) => String({
    search: '视频搜索', count: '{count} 条', empty: '没有搜到视频',
    bilibili: 'B站', youtube: 'YouTube', vimeo: 'Vimeo', dailymotion: 'Dailymotion',
  }[key] ?? key)
    .replace(/\{(\w+)\}/g, (m, k) => String(values?.[k] ?? m)),
  fetchCards: async (sessionId, turn) => {
    seen.push([sessionId, turn])
    // The host folds the log a beat after the turn closes: first read is empty.
    return seen.length < 2 ? { query: '', items: [] } : { query: 'llm的原理', items }
  },
  fetchCover: async () => ({ dataUrl: 'data:image/webp;base64,AAAA' }),
}
const { tree } = await renderOnce(tail.component, props)

assert.equal(tree.props.className, 'vdc-rows', 'cards of different platforms stack in rows')
const renderedRows = findAll(tree, (node) => node?.props?.className === 'vdc-row')
assert.deepEqual(
  renderedRows.map((row) => row.props['data-platform']),
  ['bilibili', 'youtube'],
  'one row per platform, in first-appearance order',
)

// Function components stay unexpanded in this stub; render each one the way DSH will.
const cardNodes = findAll(tree, (node) => typeof node.type === 'function' && node.type.name === 'Card')
assert.equal(cardNodes.length, 2, 'two cards rendered')
assert.equal(cardNodes[0].props.item.url, items[0].url)

const cardTree = (await renderOnce(cardNodes[0].type, cardNodes[0].props)).tree
assert.equal(cardTree.props.className, 'vdc-card')
assert.equal(cardTree.props.href, items[0].url)
// The model payload has no URL; the card must still link from platform + id alone.
const bareCard = (await renderOnce(cardNodes[0].type, {
  ...cardNodes[0].props,
  item: { ...items[0], url: undefined },
})).tree
assert.equal(bareCard.props.href, `https://www.bilibili.com/video/${items[0].id}`)
const bareYoutube = (await renderOnce(cardNodes[1].type, {
  ...cardNodes[1].props,
  item: { ...items[1], url: undefined },
})).tree
assert.equal(bareYoutube.props.href, `https://www.youtube.com/watch?v=${items[1].id}`)
assert.match(textOf(cardTree), /轩辕的编程宇宙/)
assert.match(textOf(cardTree), /从词向量到Transformer/)

const coverNode = findAll(cardTree, (node) => typeof node.type === 'function' && node.type.name === 'Cover')[0]
assert.ok(coverNode, 'card embeds a cover')
const coverTree = (await renderOnce(coverNode.type, coverNode.props)).tree
assert.equal(coverTree.props.className, 'vdc-cover')
assert.match(textOf(coverTree), /B站/, 'platform badge names the source')
assert.match(textOf(coverTree), /25:15/, 'duration badge sits on the cover')
const images = findAll(coverTree, (node) => node.type === 'img')
assert.equal(images.length, 1, 'cover resolved into an img element')
assert.equal(images[0].props.src, 'data:image/webp;base64,AAAA')

/* ---------- no search in the turn ⇒ no row at all ---------- */
const quiet = await renderOnce(tail.component, {
  ...injected,
  turn: { turn: 9, status: 'ended' },
  sessionId: 'session-test',
  t: () => '',
  fetchCards: async () => ({ query: '', items: [] }),
  fetchCover: async () => ({ dataUrl: '' }),
})
assert.equal(quiet.tree, null, 'empty turn renders nothing')

/* ---------- the tool row ---------- */
const resultBlock = {
  kind: 'tool-result',
  call: { name: 'video_search', argsRaw: JSON.stringify({ query: 'llm的原理', platform: 'all' }) },
  content: [{ type: 'text', text: JSON.stringify({ query: 'llm的原理', items }) }],
  isError: false,
}
const row = await renderOnce(toolview.component, { phase: 'result', block: resultBlock, t: props.t })
const rowText = textOf(row.tree)
assert.match(rowText, /视频搜索/)
assert.match(rowText, /2 条/)
assert.match(rowText, /llm的原理/)

const failedRow = await renderOnce(toolview.component, {
  phase: 'result',
  block: { kind: 'tool-result', call: { name: 'bili_search', argsRaw: '{}' }, content: [], isError: true },
  t: props.t,
})
assert.match(textOf(failedRow.tree), /没有搜到/)

assert.ok(styleTags.length >= 1, 'stylesheet injected')
console.log('client harness ok: cards, empty turn, tool row, cover images')