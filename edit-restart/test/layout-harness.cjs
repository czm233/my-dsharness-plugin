#!/usr/bin/env node
/*
 * edit-restart 装机前门禁：加载【真实 client.js】，在最小假 DOM 上跑真实扫描/装饰链路。
 *
 * 用法：node edit-restart/test/layout-harness.cjs
 * 退出码：全绿 0；任何断言失败 1。
 *
 * 假 DOM 复刻 0.2.1-rc.5 真实的 Chat 结构：一条用户消息 =
 *   气泡列（*_userRow）里放气泡本体（*_userStack）与操作行（*_actions，含复制按钮），
 * 助手消息没有 _userRow，必须不被认成用户消息。
 *
 * 覆盖：
 *   1. 认出用户消息（气泡列/气泡本体/操作行），助手消息不误认；
 *   2. 唯一「修改」按钮挂在最新消息的装饰落点上，落点带装饰 class；
 *   3. 切换会话后按钮迁到新会话；
 *   4. 点「修改」→ 按「第 index 条人发消息」定位 → 发送走 Host RPC『resend』（同会话遮蔽重发）
 *      → 不 fork、不归档、不切会话；发送失败时编辑器留在原地可重试。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { installDocument, buildConversation, mutations } = require('./stub-dom.cjs')

// ---- document / window / React 桩 ----
const { body } = installDocument()

let rafQueue = []
global.window = {
  __ModuleLoader__: { load: (mod) => { global.__mod = mod } },
  requestAnimationFrame: (fn) => { rafQueue.push(fn); return rafQueue.length },
  cancelAnimationFrame() {},
  setTimeout: global.setTimeout,
  innerWidth: 1600,
  innerHeight: 900,
  addEventListener() {},
  removeEventListener() {},
}
global.requestAnimationFrame = global.window.requestAnimationFrame
// MutationObserver 桩：订阅回调在 installed 列表里，harness 手动 flush（对齐真实浏览器的一帧）。
const observers = []
global.MutationObserver = class {
  constructor(callback) { this.callback = callback; this.active = false }
  observe() { this.active = true; observers.push(this) }
  disconnect() { this.active = false }
}
const flushMutations = () => {
  mutations.length = 0
  for (const observer of observers) if (observer.active) observer.callback([])
}
// 用真实定时器：client.js 里有超时守卫，桩成"立即执行"会让守卫误触发。
const realSetTimeout = require('node:timers').setTimeout
global.setTimeout = (fn, ms) => { const handle = realSetTimeout(fn, ms); handle.unref?.(); return handle }
global.clearTimeout = () => {}
// fetch 桩：Host 的 resolve 通道可用（返回第 2 条人发消息 = seq 15 / turn 14）；
// resend 通道记录调用并在失败场景可切换为报错。
const rpcCalls = { resend: [], shadowed: [] }
let resendBehavior = { ok: true, sent: true, shadowedCount: 3, droppedInbox: 0 }
// Host『shadowed』汇总桩：哪些轮次 / 哪些消息 id 已移出上下文。
const shadowStub = { ids: [], turns: [] }
global.fetch = async (url, options) => {
  const body = options && options.body ? JSON.parse(options.body) : {}
  if (String(url).includes('edit-restart/rpc') && body.action === 'resolve') {
    const first = body.messageId === 'flow-1'
    return {
      status: 200,
      json: async () => ({ ok: true, found: true, initial: first ? '你好' : '教我 C++', laterHumans: first ? 1 : 0, seq: first ? 8 : 15 }),
    }
  }
  if (String(url).includes('edit-restart/rpc') && body.action === 'resend') {
    rpcCalls.resend.push(body)
    return { status: 200, json: async () => resendBehavior }
  }
  if (String(url).includes('edit-restart/rpc') && body.action === 'shadowed') {
    rpcCalls.shadowed.push(body)
    return { status: 200, json: async () => ({ ok: true, ids: shadowStub.ids, turns: shadowStub.turns }) }
  }
  if (String(url).includes('edit-restart/rpc') && body.action === 'saveDraft') {
    return { status: 200, json: async () => ({ ok: true, draft: { id: 'draft-1' } }) }
  }
  return { status: 200, json: async () => ({ ok: true }) }
}

// 最小状态支持：setState 会重画当前根，够测「旧消息发送前二次确认」这类两段式交互。
let paintRoot = null
let renderContext = null
let hookStore = new WeakMap() // component fn -> { values: [], next: 0 }
const React = {
  createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat(9) }),
  useState: (initial) => {
    const context = renderContext
    if (!context) return [typeof initial === 'function' ? initial() : initial, () => {}]
    const index = context.store.next
    context.store.next += 1
    if (!(index in context.store.values)) {
      context.store.values[index] = typeof initial === 'function' ? initial() : initial
    }
    const set = (next) => {
      const current = context.store.values[index]
      const value = typeof next === 'function' ? next(current) : next
      if (Object.is(value, current)) return
      context.store.values[index] = value
      if (context.root !== null) paint(context.root)
    }
    return [context.store.values[index], set]
  },
  useRef: (value) => ({ current: value }),
  useEffect() {},
  useLayoutEffect() {},
  useMemo: (fn) => fn(),
  useCallback: (fn) => fn,
  Fragment: 'Fragment',
  memo: (fn) => fn,
}

/** 最小渲染器：把根上渲染的元素建成 DOM；事件处理器写到节点上供测试调用。 */
const roots = []
function paint(root) {
  const previousRoot = paintRoot
  paintRoot = root
  root.container.children = []
  const node = toDom(root.element)
  if (node) root.container.appendChild(node)
  paintRoot = previousRoot
}
function toDom(element) {
  if (element === null || element === undefined || typeof element !== 'object' || element.tag === undefined) return null
  if (typeof element.tag === 'function') {
    const component = element.tag
    let store = hookStore.get(component)
    if (store === undefined) {
      store = { values: [], next: 0 }
      hookStore.set(component, store)
    }
    store.next = 0
    const previous = renderContext
    renderContext = { store, root: paintRoot }
    try {
      return toDom(component({ ...element.props, children: element.children }))
    } finally {
      renderContext = previous
    }
  }
  if (element.tag === 'Fragment') return null
  const node = document.createElement(element.tag)
  for (const [key, value] of Object.entries(element.props)) {
    if (/^on[A-Z]/.test(key)) { node[key] = value; continue }
    if (key === 'value') { node.value = value; continue }
    if (key === 'ref') {
      // 函数 ref（原生监听挂在输入框上）与对象 ref 都要能落位
      if (typeof value === 'function') value(node)
      else if (value && typeof value === 'object') value.current = node
      continue
    }
    if (key === 'children' || value === undefined || value === null || value === false) continue
    if (key.startsWith('data-') || key.startsWith('aria-')) { node.setAttribute(key, value === true ? '' : String(value)); continue }
    if (key === 'className' && typeof value === 'string') {
      node.className = value
      for (const name of value.split(/\s+/)) if (name !== '') node.classList.add(name)
    }
  }
  for (const child of element.children) {
    const childNode = toDom(child)
    if (childNode) node.appendChild(childNode)
  }
  return node
}
const reactDomClient = {
  createRoot(container) {
    const root = {
      container,
      element: null,
      render(element) {
        if (element === null) {
          container.children = []
          root.element = null
          hookStore = new WeakMap()
          return
        }
        root.element = Array.isArray(element) ? element[0] : element
        paint(root)
      },
      unmount() { container.children = []; root.element = null; hookStore = new WeakMap() },
    }
    roots.push(root)
    return root
  },
}
const requireStub = (id) => {
  if (id === 'react') return React
  if (id === 'react-dom/client') return reactDomClient
  throw new Error('unexpected require: ' + id)
}

// ---- 加载真实 client.js（注入测试钩子） ----
const lines = fs.readFileSync(path.join(__dirname, '..', 'client.js'), 'utf8').split('\n')
let anchor = -1
for (let i = lines.length - 1; i >= 0; i -= 1) {
  if (lines[i] === '    return {') { anchor = i; break }
}
if (anchor < 0) {
  console.error('ANCHOR NOT FOUND: 模块级 "    return {" 不在了，client.js 结构变了，先更新本 harness 的注入锚点')
  process.exit(1)
}
lines.splice(anchor, 0, '    window.__test = { scanChat, userMessageIn, messageIdOf, humanMessageById, isHumanMessage, editableText }')
const tmp = path.join(os.tmpdir(), 'edit-restart-harness.cjs')
fs.writeFileSync(tmp, lines.join('\n'))
require(tmp)
const plugin = global.__mod.factory(requireStub)
const T = global.window.__test

// ---- 假会话服务 ----
// 故意不提供 fork：遮蔽重发后 client 绝不能再 fork（谁调它谁就是没改干净）。
const calls = { opened: [], archived: [] }
const events = [
  { type: 'turn/start', seq: 4, data: { turn: 1 } },
  { type: 'user/message', seq: 8, surfaceOp: 'append', data: { id: 'flow-1', source: { kind: 'user' }, content: [{ type: 'text', text: '你好' }] } },
  { type: 'user/message', seq: 9, surfaceOp: 'append', data: { source: { kind: 'context' }, content: [{ type: 'text', text: '注入上下文' }] } },
  { type: 'assistant/message', seq: 10, data: { turn: 1, step: 1, message: { role: 'assistant', content: [] } } },
  { type: 'turn/end', seq: 11, data: { turn: 1, reason: { kind: 'completed' } } },
  { type: 'turn/start', seq: 14, data: { turn: 2 } },
  { type: 'user/message', seq: 15, surfaceOp: 'append', data: { id: 'flow-2', source: { kind: 'user' }, content: [{ type: 'text', text: '教我 C++' }] } },
  { type: 'assistant/message', seq: 16, data: { turn: 2, step: 1, message: { role: 'assistant', content: [] } } },
]
const fakeSession = {
  events: { getSnapshot: () => ({ entries: events.map((event) => ({ event })) }) },
  getSnapshot: () => ({ running: false, hasMore: false }),
  loadThrough: async () => {},
}
// 复刻官方 client service 形状：using 的回调参数是 reference（不是 Session），
// 真正的 Session 只能通过 scope(id) + sessionOf(ctx) 拿到。
const scopeObjects = new Map()
for (const id of ['sess-1', 'sess-2', 'sess-child']) scopeObjects.set(id, { id })
const sessions = {
  binding: (id) => {
    if (id === 'sess-child') return undefined
    const scope = sessions.scope(id)
    return scope ? { session: scope } : undefined
  },
  using: async (id, options, operation) => operation({ ready: Promise.resolve() }),
  scope: (id) => {
    const scope = scopeObjects.get(id)
    if (!scope) return undefined
    Object.setPrototypeOf(scope, fakeSession)
    scope.getSnapshot = () => ({ sessionId: id, running: false, hasMore: false })
    return scope
  },
  sessionOf: (ctx) => (ctx && typeof ctx.getSnapshot === 'function' ? ctx : undefined),
  retain: () => ({ ready: Promise.resolve(), release() {} }),
}
const ctx = {
  locale: { register() {}, bind: () => (key) => key },
  get: (name) => {
    if (name === 'sessions') return sessions
    if (name === 'uiWorkspace') return {
      openSession: (id) => calls.opened.push(id),
      archiveSession: async (id, options) => { calls.archived.push({ id, options }) },
    }
    return undefined
  },
  effect: (fn) => { const cleanup = fn(); global.__cleanup = cleanup },
}

const failures = []
const check = (label, condition, detail) => {
  if (condition) console.log(`  ok  ${label}`)
  else { failures.push(label); console.error(`FAIL  ${label}${detail === undefined ? '' : ' :: ' + detail}`) }
}

async function main() {
  console.log('[1] 真实 client.js：结构识别与装饰')
  check('模块级 return 已拿到 apply', typeof plugin.apply === 'function')
  const tree = buildConversation('sess-1')
  body.appendChild(tree.content)
  plugin.apply(ctx)
  for (const fn of rafQueue) fn()
  rafQueue = []

  const scanned = T.scanChat(tree.content)
  check('扫描到 2 条用户消息', scanned.length === 2, `got ${scanned.length}`)
  check('认出气泡列/气泡本体/操作行', scanned.length === 2
    && scanned[0].row === tree.first.column && scanned[0].bubble === tree.first.bubble
    && scanned[0].actions === tree.first.actionsRow
    && scanned[1].bubble === tree.second.bubble)

  const buttonOf = (row) => row.actionsRow.querySelector('[data-edit-restart-action]')
  const firstAction = buttonOf(tree.first)
  const secondAction = buttonOf(tree.second)
  check('每条用户消息各有一个「修改」按钮', firstAction !== null && secondAction !== null,
    `${firstAction === null ? 'first=null' : ''} ${secondAction === null ? 'second=null' : ''}`)
  check('「修改」按钮进的是各自官方操作行（复制按钮旁边）',
    firstAction !== null && firstAction.parentElement === tree.first.actionsRow
    && secondAction !== null && secondAction.parentElement === tree.second.actionsRow)
  const copyClass = tree.second.copyButton.getAttribute('class')
  check('「修改」按钮带上复制按钮的类名（并附兜底类）',
    secondAction.className === `${copyClass} dsh-edit-restart-action`,
    `${secondAction.className} vs ${copyClass}`)
  check('落点带装饰 class', tree.second.column.classList.contains('dsh-edit-restart-column'))
  check('两条用户消息的气泡列都打上了 ready 标记',
    tree.content.querySelectorAll('[data-edit-restart-ready]').length === 2)

  console.log('[2] 切换会话：按钮迁到新会话')
  tree.content.remove()
  const other = buildConversation('sess-2')
  body.appendChild(other.content)
  flushMutations()
  const pending = rafQueue
  rafQueue = []
  for (const fn of pending) fn()
  check('切换后触发了重新扫描', pending.length > 0)
  const otherSecond = buttonOf(other.second)
  check('新会话的每条消息也各有一个按钮', buttonOf(other.first) !== null && otherSecond !== null)
  check('旧会话的按钮随会话切走被清理', buttonOf(tree.first) === null && buttonOf(tree.second) === null)

  console.log('[3] 点「修改」→ 定位 → 同会话遮蔽重发（Host RPC）')
  const fakeEvent = { stopPropagation() {}, preventDefault() {} }
  check('「修改」按钮绑定了点击监听', otherSecond !== null && otherSecond.listeners.get('click')?.size > 0)
  flushMutations()
  otherSecond.fire('click', fakeEvent)
  for (let tick = 0; tick < 6; tick += 1) await Promise.resolve()
  for (let tick = 0; tick < 6; tick += 1) await Promise.resolve()

  const layerRoot = roots[0].container
  const layer = layerRoot.children[0]
check('编辑框在流内展开，占据气泡原来的列位置', layer !== undefined
    && layer.getAttribute('data-active') === 'true'
    && layerRoot.parentElement === other.second.column
    && layerRoot.style.position === 'static')
  check('宽度有兜底（不会因为算不出宽度退回竖条）',
    layerRoot.style.width === '' || parseFloat(layerRoot.style.width) >= 240,
    layerRoot.style.width)
  check('宽度公式存在（与气泡同一套 max-width 变量）',
    /dsh-chat-content-width/.test(require('fs').readFileSync(require('path').join(__dirname, '..', 'client.js'), 'utf8')))
  check('编辑期间原气泡被输入区替换（display:none）', other.second.bubble.style.display === 'none')
  check('「修改」按钮位置不动（仍在操作行，没被编辑器里的按钮骗走）',
    otherSecond.parentElement === other.second.actionsRow)
  check('编辑器没有被误当成操作行', !otherSecond.parentElement.hasAttribute('data-edit-restart-layer'))
  // 编辑期间再触发一次扫描：必须仍把按钮留在官方操作行（容器层也算"自己的节点"）
  flushMutations()
  const pendingScan = rafQueue
  rafQueue = []
  for (const fn of pendingScan) fn()
  const rescannedButton = buttonOf(other.second)
  check('编辑期间重扫后按钮仍在操作行', rescannedButton !== null && rescannedButton.parentElement === other.second.actionsRow,
    `parent=${rescannedButton && (rescannedButton.getAttribute('class') || rescannedButton.tagName)}`)
  const rescan = T.scanChat(other.content)
  check('重扫时操作行仍是官方 _actions 而不是编辑器',
    rescan.length === 2 && rescan[1].actions === other.second.actionsRow)
  check('「修改」按钮仍在官方操作行里', buttonOf(other.second) !== null && buttonOf(other.second).parentElement === other.second.actionsRow)
  const textarea = layer && layer.querySelector('textarea')
  check('编辑框回填的是第 2 条人发消息的正文', textarea !== undefined && textarea.value === '教我 C++',
    JSON.stringify(textarea && textarea.value))
  const send = layer && layer.querySelector('button.dsh-edit-restart-send')
  check('有发送按钮', send !== undefined)
  // 输入法回车：上屏那一下不能触发发送；其余回车不能落成换行
  const enter = (extra) => ({
    key: 'Enter', shiftKey: false, target: textarea,
    preventDefault() { this.defaultPrevented = true },
    stopPropagation() {},
    ...extra,
  })
  textarea.fire('compositionstart', {})
  const composingEnter = enter({ isComposing: true })
  textarea.fire('keydown', composingEnter)
  check('组合期间的回车不发送', rpcCalls.resend.length === 0, JSON.stringify(rpcCalls.resend))
  check('组合期间的回车不拦（交给输入法上屏）', composingEnter.defaultPrevented !== true)
  textarea.fire('compositionend', {})
  const afterComposition = enter({})
  textarea.fire('keydown', afterComposition)
  check('刚上屏完的回车也不发送（同一下上屏）', rpcCalls.resend.length === 0)
  check('刚上屏完的回车不换行（拦掉默认行为）', afterComposition.defaultPrevented === true)
  const composing229 = enter({ keyCode: 229 })
  textarea.fire('keydown', composing229)
  check('keyCode 229（输入法组合键）的回车不发送', rpcCalls.resend.length === 0)
  const shiftEnter = enter({ shiftKey: true })
  textarea.fire('keydown', shiftEnter)
  check('Shift+回车换行：不发送也不拦默认行为',
    rpcCalls.resend.length === 0 && shiftEnter.defaultPrevented !== true)
  await send.onClick()
  check('只发一次 resend RPC', rpcCalls.resend.length === 1, JSON.stringify(rpcCalls.resend))
  check('resend 带会话 id、消息 id 与修改后文本',
    rpcCalls.resend[0]?.sessionId === 'sess-2' && rpcCalls.resend[0]?.messageId === 'flow-2'
    && rpcCalls.resend[0]?.text === '教我 C++', JSON.stringify(rpcCalls.resend[0]))
  check('消息 id 从官方节点键解析，且记录里按 id 找到同一条消息',
    T.messageIdOf(other.second.row) === 'flow-2'
    && T.humanMessageById(fakeSession.events.getSnapshot().entries, 'flow-2')?.seq === 15)
  check('不 fork（会话服务没有 fork，调了就抛错）', typeof sessions.fork !== 'function')
  check('不切会话', calls.opened.length === 0, JSON.stringify(calls.opened))
  check('不归档（侧栏永远只有一条会话）', calls.archived.length === 0, JSON.stringify(calls.archived))

console.log('[4] 连续点击 / 晚到超时 不得覆盖已打开的编辑器')
  rpcCalls.resend.length = 0
  // 先关掉当前编辑器，再连点三次
  const cancelBtn = layer.querySelector('button.dsh-edit-restart-cancel')
  await cancelBtn.onClick()
  const fire = (times) => {
    for (let i = 0; i < times; i += 1) buttonOf(other.second)?.fire('click', fakeEvent)
  }
  fire(3)
  for (let tick = 0; tick < 8; tick += 1) await Promise.resolve()
  const stillOpen = roots[0].container.children[0]
  check('连点后编辑器仍然打开（没有被后来的错误覆盖）',
    stillOpen !== undefined && stillOpen.getAttribute('data-active') === 'true')
  check('连点不会重复发起解析（resend 仍为 0）', rpcCalls.resend.length === 0)

  console.log('[5] 发送失败：编辑器留在原地，可直接重试')
  rpcCalls.resend.length = 0
  resendBehavior = { ok: false, error: 'boom' }
  buttonOf(other.second)?.fire('click', fakeEvent)
  for (let tick = 0; tick < 8; tick += 1) await Promise.resolve()
  const retryLayer = roots[0].container.children[0]
  const retrySend = retryLayer && retryLayer.querySelector('button.dsh-edit-restart-send')
  check('失败场景：编辑器重新打开', retrySend !== undefined)
  if (retrySend !== undefined) await retrySend.onClick()
  check('失败场景：只发一次 resend RPC', rpcCalls.resend.length === 1, JSON.stringify(rpcCalls.resend))
  check('失败场景：不归档、不切会话（遮蔽已落地也无空壳会话）',
    calls.archived.length === 0 && calls.opened.length === 0,
    JSON.stringify({ archived: calls.archived, opened: calls.opened }))
  const failedLayer = roots[0].container.children[0]
  check('失败场景：编辑器仍然打开（可直接重试）',
    failedLayer !== undefined && failedLayer.getAttribute('data-active') === 'true')
  // 错误提示的可见性由 React 状态驱动（桩 setState 是空操作），桩 DOM 测不了；
  // 失败语义由「编辑器仍打开 + 只发一次 RPC + 不归档不切会话」覆盖。
  resendBehavior = { ok: true, sent: true, shadowedCount: 3, droppedInbox: 0 }

  console.log('[6] 普通回车仍然发送（不误伤）')
  rpcCalls.resend.length = 0
  const closeBtn = roots[0].container.children[0]
  const cancelAgain = closeBtn && closeBtn.querySelector('button.dsh-edit-restart-cancel')
  if (cancelAgain) await cancelAgain.onClick()
  buttonOf(other.second)?.fire('click', fakeEvent)
  for (let tick = 0; tick < 8; tick += 1) await Promise.resolve()
  const plainLayer = roots[0].container.children[0]
  const plainBox = plainLayer && plainLayer.querySelector('textarea')
  check('普通回车场景：编辑器打开', plainBox !== undefined)
  if (plainBox !== undefined) {
    plainBox.fire('keydown', {
      key: 'Enter', shiftKey: false, target: plainBox,
      preventDefault() { this.defaultPrevented = true },
      stopPropagation() {},
    })
    for (let tick = 0; tick < 8; tick += 1) await Promise.resolve()
  }
  check('普通回车发送（resend 一次）', rpcCalls.resend.length === 1, JSON.stringify(rpcCalls.resend))
  check('普通回车：不归档、不切会话', calls.archived.length === 0 && calls.opened.length === 0,
    JSON.stringify({ archived: calls.archived, opened: calls.opened }))

  console.log('[7] 旧消息：每条都能改，发送前必须确认（后面全遮）')
  rpcCalls.resend.length = 0
  const firstBtn = buttonOf(other.first)
  check('第一条消息也有「修改」按钮', firstBtn !== null)
  if (firstBtn !== null) firstBtn.fire('click', fakeEvent)
  for (let tick = 0; tick < 10; tick += 1) await Promise.resolve()
  const oldLayer = roots[0].container.children[0]
  const oldBox = oldLayer && oldLayer.querySelector('textarea')
  check('编辑框回填的是第一条的正文', oldBox !== undefined && oldBox.value === '你好',
    JSON.stringify(oldBox && oldBox.value))
  check('旧消息编辑器显示破坏性警告', oldLayer !== undefined
    && oldLayer.querySelector('.dsh-edit-restart-warn') !== null)
  const firstSend = oldLayer && oldLayer.querySelector('button.dsh-edit-restart-send')
  check('旧消息有发送按钮', firstSend !== undefined)
  if (firstSend !== undefined) await firstSend.onClick()
  check('第一次点发送只进入确认态，不发 RPC', rpcCalls.resend.length === 0,
    JSON.stringify(rpcCalls.resend))
  const confirmLayer = roots[0].container.children[0]
  const confirmSend = confirmLayer && confirmLayer.querySelector('button.dsh-edit-restart-send')
  const backBtn = confirmLayer && confirmLayer.querySelector('button.dsh-edit-restart-cancel')
  check('确认态出现「确认重发」与「返回」',
    confirmSend !== null && confirmSend.getAttribute('data-edit-restart-mode') === 'confirm'
    && backBtn !== null && backBtn.getAttribute('data-edit-restart-mode') === 'back',
    `${confirmSend && confirmSend.getAttribute('data-edit-restart-mode')} / ${backBtn && backBtn.getAttribute('data-edit-restart-mode')}`)
  if (backBtn !== undefined) await backBtn.onClick()
  const backLayer = roots[0].container.children[0]
  const backSend = backLayer && backLayer.querySelector('button.dsh-edit-restart-send')
  check('返回后回到普通发送态且仍未发 RPC',
    backSend !== null && backSend.getAttribute('data-edit-restart-mode') === 'send' && rpcCalls.resend.length === 0,
    JSON.stringify({ mode: backSend && backSend.getAttribute('data-edit-restart-mode'), calls: rpcCalls.resend.length }))
  if (backSend !== undefined) await backSend.onClick()
  const finalLayer = roots[0].container.children[0]
  const finalSend = finalLayer && finalLayer.querySelector('button.dsh-edit-restart-send')
  if (finalSend !== undefined) await finalSend.onClick()
  check('确认后才发出旧消息的 resend', rpcCalls.resend.length === 1, JSON.stringify(rpcCalls.resend))
  check('旧消息 resend 带的是它自己的 id',
    rpcCalls.resend[0]?.messageId === 'flow-1' && rpcCalls.resend[0]?.sessionId === 'sess-2',
    JSON.stringify(rpcCalls.resend[0]))

  console.log('[8] 已移出上下文：被遮蔽的轮次置灰、不再提供「修改」')
  // Host 汇总桩：turn 2（flow-2 及其回复）按轮置灰；flow-1 没有助手回复，按消息 id 兜底。
  shadowStub.ids = ['flow-1']
  shadowStub.turns = [2]
  other.second.row.setAttribute('data-chat-turn', '2')
  // 换个会话 id 触发一次「切会话 → 问 Host 要汇总」的完整链路。
  other.content.setAttribute('data-conversation-session', 'sess-2-shadowed')
  flushMutations()
  const firstScan = rafQueue
  rafQueue = []
  for (const fn of firstScan) fn() // 切会话后的扫描：发起 Host 汇总请求
  for (let tick = 0; tick < 8; tick += 1) await Promise.resolve()
  const shadowPainted = rafQueue
  rafQueue = []
  for (const fn of shadowPainted) fn() // 汇总回来后的重扫：真正打灰
  check('切会话时向 Host 要『已移出上下文』汇总',
    rpcCalls.shadowed.some((call) => call.sessionId === 'sess-2-shadowed'),
    JSON.stringify(rpcCalls.shadowed))
  check('被遮轮次的 flow 节点打上置灰标记', other.second.row.hasAttribute('data-edit-restart-shadowed-turn'))
  check('置灰的轮次带悬停说明', other.second.row.getAttribute('title') === 'shadowed',
    String(other.second.row.getAttribute('title')))
  check('轮内的气泡列不重复叠灰', !other.second.column.hasAttribute('data-edit-restart-shadowed'))
  check('置灰的消息不再有「修改」按钮', buttonOf(other.second) === null)
  check('只遮到单条时按消息 id 兜底置灰（无助手回复的那条）',
    other.first.column.hasAttribute('data-edit-restart-shadowed') && buttonOf(other.first) === null)
  check('置灰不影响新一轮消息', other.second.row.hasAttribute('data-chat-turn'))

  if (typeof global.__cleanup === 'function') global.__cleanup()
  console.log('')
  if (failures.length > 0) {
    console.error(`✗ ${failures.length} 项失败`)
    process.exit(1)
  }
  console.log('✓ all green')
}

main().catch((error) => {
  console.error('HARNESS ERROR', error)
  process.exit(1)
})