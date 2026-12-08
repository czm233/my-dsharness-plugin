/**
 * Offline harness for the question-cards client half.
 *
 * 它不测槽位抢占（那只有在真实页面里才能测），只测三件能离线确定的事：
 * 1. select 只在「单题、无多选、无 review、不是计划确认」时认领；
 * 2. 组件渲染出来是「选项卡片 + 输入 + 发送」，点卡能选中、能取消；
 * 3. 发送时 answer() 收到的 payload 形状与官方一致
 *    （{ answers: [{ id, selected, custom? }] }），且失败会显示错误。
 *
 * 退出码 0 = 通过。运行：node question-cards/test/sim.mjs
 */
import assert from 'node:assert/strict'

const effects = []
let stateSlots = []
let hookIndex = 0
let rerender = () => {}
let tree = null

const React = {
  createElement(type, props, ...children) {
    const kids = children.length === 0 ? undefined : children.length === 1 ? children[0] : children
    return { type, props: { ...(props || {}), ...(kids === undefined ? {} : { children: kids }) } }
  },
  useState(initial) {
    const slot = hookIndex++
    if (!(slot in stateSlots)) stateSlots[slot] = typeof initial === 'function' ? initial() : initial
    const set = (value) => {
      stateSlots[slot] = typeof value === 'function' ? value(stateSlots[slot]) : value
      rerender()
    }
    return [stateSlots[slot], set]
  },
  useEffect(run) {
    effects.push(run)
  },
}

const sent = []
globalThis.fetch = async (url, init) => {
  sent.push({ url, body: init && typeof init.body === 'string' ? JSON.parse(init.body) : null })
  return { ok: true, json: async () => ({ ok: true }) }
}
globalThis.document = {
  createElement: () => ({ dataset: {}, remove() {}, textContent: '' }),
  head: { appendChild() {} },
}
let moduleRegistration = null
globalThis.window = {
  __ModuleLoader__: {
    load(registration) {
      moduleRegistration = registration
    },
  },
}

await import('../client.js')
assert.ok(moduleRegistration, 'client.js 应通过 __ModuleLoader__.load 注册模块')
assert.equal(moduleRegistration.id, '@local/question-cards')
const half = moduleRegistration.factory((id) => {
  assert.equal(id, 'react', `只允许 require('react')，实际 require('${id}')`)
  return React
})
assert.deepEqual(half.inject, ['slots'], 'apply 前必须等 slots 服务')

const registered = []
half.apply({
  effect(run) {
    run()
  },
  slots: {
    inject(name, factory) {
      assert.equal(name, 'conversation.composer')
      return factory()
    },
    register(options, component) {
      registered.push({ options, component })
      return () => {}
    },
  },
})
assert.equal(registered.length, 1, '应注册一个 composer 链条目')
const entry = registered[0]
assert.equal(entry.options.name, 'conversation.composer')
assert.ok(entry.options.priority < 0, '优先级必须小于 0 才能排在官方之前')
assert.equal(typeof entry.options.select, 'function')

/** 一次题目批次的假待答对象。 */
function pendingOf(questions, extra = {}) {
  const answers = []
  return {
    key: 'question:test:1',
    questions,
    review: undefined,
    engage() {},
    answer(payload) {
      answers.push(payload)
      return Promise.resolve()
    },
    answers,
    ...extra,
  }
}

const single = { id: 'q1', question: '返回结构按哪种方式组织？', options: [{ label: '扁平返回', description: '字段平铺' }, { label: 'data 包裹' }, { label: '分层嵌套' }] }

// 1. select 的认领边界
const select = entry.options.select
assert.equal(select({ pendingInteraction: undefined }), null, '没有待答对象时不认领')
const carrier = pendingOf([single])
assert.equal(select({ pendingInteraction: carrier }), carrier, '单题应认领')
assert.equal(select({ pendingInteraction: pendingOf([single, single]) }), null, '多题留给官方')
assert.equal(select({ pendingInteraction: pendingOf([{ ...single, multiSelect: true }]) }), null, '多选留给官方')
assert.equal(select({ pendingInteraction: pendingOf([{ ...single, intent: { kind: 'plan-review' } }]) }), null, '计划确认留给官方')
assert.equal(select({ pendingInteraction: pendingOf([single], { review: [] }) }), null, '已答只读卡留给官方')

// 2. 渲染与交互
function render(pending) {
  hookIndex = 0
  effects.length = 0
  tree = entry.component({ matched: pending })
  for (const run of effects) run()
  return tree
}
rerender = () => render(currentPending)
function flatten(node, out = []) {
  if (node === null || node === undefined || node === false) return out
  if (Array.isArray(node)) {
    for (const item of node) flatten(item, out)
    return out
  }
  if (typeof node !== 'object') return out
  out.push(node)
  if (node.props) flatten(node.props.children, out)
  return out
}
const nodes = () => flatten(tree)
const byClass = (name) => nodes().filter((n) => n.props && n.props.className === name)

let currentPending = carrier
render(carrier)
assert.equal(byClass('qc-card').length, 3, '三个选项应渲染三张卡片')
assert.equal(byClass('qc-input').length, 1, '应有自由输入框')
assert.equal(byClass('qc-send').length, 1, '应有发送按钮')
assert.equal(byClass('qc-send')[0].props.children, '发送')
assert.ok(byClass('qc-q')[0], '应显示题目原文')
assert.equal(byClass('qc-card')[0].props['aria-pressed'], false, '初始未选')

// 点第二张卡 → 选中
byClass('qc-card')[1].props.onClick()
assert.equal(byClass('qc-card')[1].props['aria-pressed'], true, '点击后第二张应为选中态')
assert.equal(byClass('qc-card')[0].props['aria-pressed'], false, '其他卡片保持未选')

// 再点一次 → 取消选中
byClass('qc-card')[1].props.onClick()
assert.equal(byClass('qc-card')[1].props['aria-pressed'], false, '再点一次应取消')

// 空提交 → 不发请求，显示提示
stateSlots = []
tree = render(carrier)
currentPending = carrier
byClass('qc-send')[0].props.onClick()
assert.equal(carrier.answers.length, 0, '没选也没打字时不应提交')
assert.ok(byClass('qc-err')[0], '应显示“先选一张卡片”的提示')

// 选卡后提交 → payload 形状
tree = render(carrier)
byClass('qc-card')[2].props.onClick()
byClass('qc-send')[0].props.onClick()
await Promise.resolve()
await Promise.resolve()
assert.equal(carrier.answers.length, 1, '应提交一次')
assert.deepEqual(carrier.answers[0], { answers: [{ id: 'q1', selected: ['分层嵌套'] }] })

// 自由输入提交 → custom 生效、selected 为空
const second = pendingOf([single])
currentPending = second
stateSlots = []
tree = render(second)
byClass('qc-input')[0].props.onChange({ target: { value: '我想要混合结构' } })
byClass('qc-send')[0].props.onClick()
await Promise.resolve()
await Promise.resolve()
assert.deepEqual(second.answers[0], { answers: [{ id: 'q1', selected: [], custom: '我想要混合结构' }] })

// 提交失败 → 显示错误原文、按钮恢复
const failing = pendingOf([single], { answer: () => Promise.reject(new Error('no channel accepts an answer yet')) })
currentPending = failing
stateSlots = []
tree = render(failing)
byClass('qc-card')[0].props.onClick()
byClass('qc-send')[0].props.onClick()
await new Promise((resolve) => setTimeout(resolve, 0))
await new Promise((resolve) => setTimeout(resolve, 0))
assert.equal(byClass('qc-send')[0].props.disabled, false, '失败后按钮应可重试')
assert.match(String(byClass('qc-err')[0].props.children), /no channel/, '应显示渠道错误')

// 3. 探针确实上报了（不阻塞功能）
const events = sent.filter((item) => item.body && item.body.action === 'log').map((item) => item.body.event)
assert.ok(events.includes('client-loaded'), '应上报 client-loaded')
assert.ok(events.includes('slot-registered'), '应上报 slot-registered')
assert.ok(events.includes('submitted'), '应上报 submitted')

console.log('question-cards sim: 通过（select 边界 / 渲染 / 选中 / 提交 payload / 失败重试 / 探针）')