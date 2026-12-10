#!/usr/bin/env node
/**
 * Client-half gate for Live Summary.
 *
 * Runs the real client.js inside a vm sandbox with a stubbed module loader, a
 * minimal DOM and a React stub that executes the render tree. It checks:
 * - the overlay card and the session-row menu entry register;
 * - the card renders the three sections and the running footer;
 * - refresh flips the footer to 更新中… and stamps a new time;
 * - close drops the card, and a card only shows for the session on screen.
 */
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'client.js'), 'utf8')

let failures = 0
function check(name, condition, detail) {
  if (condition) {
    console.log(`ok   ${name}`)
    return
  }
  failures += 1
  console.log(`FAIL ${name}${detail === undefined ? '' : `\n     ${detail}`}`)
}

function walk(node, visit) {
  if (node === null || node === undefined) return
  if (Array.isArray(node)) { for (const child of node) walk(child, visit); return }
  if (typeof node !== 'object') return
  visit(node)
  walk(node.children, visit)
}

function textOf(node) {
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node === null || typeof node !== 'object') return ''
  return textOf(node.children)
}

function makeElement() {
  return {
    dataset: {}, style: {}, children: [],
    appendChild(node) { this.children.push(node) },
    remove() {}, setAttribute() {}, getAttribute() { return null },
  }
}

async function main() {
  const slots = []
  const styles = []
  const head = { appendChild(node) { styles.push(node) } }
  const layer = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 1440, height: 900, right: 1440, bottom: 900 }) }
  const scroll = { getBoundingClientRect: () => ({ left: 120, top: 40, width: 820, height: 760, right: 940, bottom: 800 }) }
  let sessionVisible = true
  const root = {
    getAttribute: (name) => (name === 'data-conversation-session' ? 's1' : null),
    getBoundingClientRect: () => (sessionVisible
      ? { left: 120, top: 40, width: 820, height: 760, right: 940, bottom: 800 }
      : { left: 120, top: 40, width: 0, height: 0, right: 120, bottom: 40 }),
    closest: (selector) => (selector === '[data-conversation-scroll]' ? scroll : null),
    querySelector: () => null,
  }
  const document = {
    head,
    createElement: () => makeElement(),
    querySelector: (selector) => (selector === '[data-shell-overlay]' ? layer : null),
    querySelectorAll: (selector) => (selector === '[data-conversation-session]' ? [root] : []),
    addEventListener() {}, removeEventListener() {},
  }

  const React = {
    createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat(9) }),
    useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
    useRef: (value) => ({ current: value }),
    useEffect: () => {},
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
    useSyncExternalStore: (_subscribe, get) => get(),
  }

  let captured = null
  const window = {
    __ModuleLoader__: { load: (entry) => { captured = entry } },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout: (fn) => { timers.push(fn); return 0 },
    clearTimeout: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    innerWidth: 1440,
    innerHeight: 900,
  }
  const timers = []

  const sandbox = {
    window,
    document,
    console,
    fetch: () => Promise.resolve(new Response(null, { status: 204 })),
    Response,
    setTimeout: window.setTimeout,
    clearTimeout: window.clearTimeout,
    setInterval: window.setInterval,
    clearInterval: window.clearInterval,
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(SOURCE, sandbox, { filename: 'live-summary/client.js' })

  check('module registered', captured !== null && captured.id === '@local/live-summary')
  const mod = captured.factory((id) => (id === 'react' ? React : {}))
  check('exports apply', typeof mod.apply === 'function')

  const dict = {
    'menu.open': '实时总结', 'card.title': '实时总结', 'section.now': '现在在做什么', 'section.done': '已完成',
    'section.block': '卡点', 'state.running': '运行中', 'state.loading': '更新中…', 'state.idle': '已空闲 {n} 分钟',
    'none': '暂无', refresh: '立刻更新', close: '关闭', 'foot.next': '{n} 秒后更新',
    'foot.lastUpdate': '上次更新 {time}', openFailed: '打不开',
  }
  const locale = {
    register() {},
    bind: () => (key) => dict[key] ?? key,
  }
  const t = (key) => dict[key] ?? key
  const menuRegistrations = []
  const openedSessions = []
  const ctx = {
    effect(fn) { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
    get(name) {
      if (name === 'uiWorkspace') return { openSession(id) { openedSessions.push(id) } }
      return undefined
    },
    slots: {
      inject(_name, fn) { fn() },
      register(entry, component) { slots.push({ entry, component }); return () => {} },
    },
    locale,
    sessions: { binding: () => undefined },
    inject(_services, callback) {
      callback({
        effect: ctx.effect,
        contextMenus: {
          register(input) { menuRegistrations.push(input); return () => {} },
          notify() {},
        },
      })
    },
  }

  mod.apply(ctx)

  check('overlay card registered', slots.some((slot) => slot.entry.name === 'shell.overlay' && slot.entry.id === '@local/live-summary/card'))
  check('stylesheet injected', styles.length === 1 && styles[0].textContent.includes('.ls_card'))

  const menu = menuRegistrations.find((entry) => entry.id === 'live-summary.summary')
  check('session row menu registered', menu !== undefined && menu.target === 'session')
  const items = menu === undefined ? [] : menu.resolve({ sessionId: 's1' })
  check('menu item is 实时总结', items.length === 1 && items[0].label === '实时总结')
  check('menu stays empty without a session id', menu !== undefined && menu.resolve({}).length === 0)

  const cardSlot = slots.find((slot) => slot.entry.id === '@local/live-summary/card')
  const renderCard = () => {
    let tree = cardSlot.component({ t })
    while (tree !== null && typeof tree.tag === 'function') tree = tree.tag(tree.props)
    return tree
  }
  check('nothing renders before a card is opened', renderCard() === null)

  items[0].run()
  const state = mod.__test.snapshot()
  check('card opened for the session', state.cards.has('s1'))
  check('first card is already stamped', state.cards.get('s1').updatedAt > 0)

  const tree = renderCard()
  const nodes = []
  walk(tree, (node) => nodes.push(node))
  const text = textOf(tree)
  check('card renders', nodes.some((node) => node.props?.className === 'ls_card'))
  check('three section labels', ['现在在做什么', '已完成', '卡点'].every((key) => text.includes(key)))
  check('task line sits under the title', nodes.some((node) => node.props?.className === 'ls_task' && node.props.title.includes('浮窗')))
  check('done items are a list', nodes.filter((node) => node.props?.className === 'ls_item').length === 3)
  check('empty block shows 暂无', text.includes('暂无'))
  check('footer says running', text.includes('运行中'))
  check('footer counts down to the next update', nodes.some((node) => node.props?.className === 'ls_time' && /秒后更新/.test(textOf(node))))
  check('countdown tooltip keeps the last stamp', nodes.some((node) => node.props?.className === 'ls_time' && /上次更新 \d{2}:\d{2}:\d{2}/.test(String(node.props.title))))
  check('header is separated from the body', styles[0].textContent.includes('border-bottom:1px solid var(--dsw-alias-border-l2'))

  // Refresh: loading flips the footer, then the clock is re-stamped.
  const oldStamp = state.cards.get('s1').updatedAt
  nodes.find((node) => node.props?.['aria-label'] === '立刻更新').props.onClick()
  check('refresh marks the card busy', mod.__test.cardOf('s1').loading === true)
  const loadingTree = renderCard()
  check('busy footer says 更新中…', textOf(loadingTree).includes('更新中…'))
  check('countdown hides while updating', !/秒后更新/.test(textOf(loadingTree)))
  check('busy button spins', (() => {
    const list = []
    walk(loadingTree, (node) => list.push(node))
    return list.some((node) => node.props?.className === 'ls_btn' && node.props['data-spin'] === '')
  })())
  timers.forEach((fn) => fn())
  check('refresh settles with a new stamp', mod.__test.cardOf('s1').loading === false
    && mod.__test.cardOf('s1').updatedAt >= oldStamp)

  // A card for a session that is not on screen must not render.
  sessionVisible = false
  check('card hides when its session is off screen', renderCard() === null)
  sessionVisible = true

  // Idle footer.
  const card = mod.__test.cardOf('s1')
  card.running = false
  card.updatedAt = Date.now() - 3 * 60_000
  const idleTree = renderCard()
  check('idle footer shows the idle time', /已空闲 3 分钟/.test(textOf(idleTree)))
  check('idle has no countdown', !/秒后更新/.test(textOf(idleTree)))
  check('idle dot goes grey', (() => {
    const list = []
    walk(idleTree, (node) => list.push(node))
    return list.some((node) => node.props?.className === 'ls_dot' && node.props['data-idle'] === '')
  })())

  // Close drops it.
  const closeButton = (() => {
    const list = []
    walk(idleTree, (node) => list.push(node))
    return list.find((node) => node.props?.['aria-label'] === '关闭')
  })()
  closeButton.props.onClick()
  check('close drops the card', mod.__test.cardOf('s1') === null)
  check('nothing renders after close', renderCard() === null)

  // Menu on a session that is not on screen opens it first.
  sessionVisible = false
  items[0].run()
  check('opening an off-screen session reveals it', openedSessions.includes('s1'))
  sessionVisible = true

  if (failures > 0) {
    console.log(`\n${failures} check(s) failed`)
    process.exit(1)
  }
  console.log('\nall checks passed')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})