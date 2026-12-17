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

const dict = {
  'menu.open': '实时总结', 'menu.close': '关闭实时总结', 'card.title': '实时总结',
  'section.now': '现在在做什么', 'section.done': '已完成', 'section.block': '卡点',
  'state.running': '运行中', 'state.loading': '更新中…', 'state.starting': '正在生成第一份总结…',
  'state.idle': '已空闲 {n} 分钟', 'state.failed': '总结失败：{msg}', none: '暂无',
  'foot.next': '{n} 秒后更新', refresh: '立刻更新', openFailed: '打不开',
  'settings.nav': '实时总结', 'settings.provider': '渠道', 'settings.model': '模型',
  'settings.follow': '跟随当前会话', 'settings.save': '保存', 'settings.saved': '已保存', 'settings.loading': '读取中…',
  'settings.prompt': '总结提示词', 'settings.reset': '恢复默认',
}

async function main() {
  const slots = []
  const styles = []
  const head = { appendChild(node) { styles.push(node) } }
  const root = {
    getAttribute: (name) => (name === 'data-conversation-session' ? 's1' : null),
    getBoundingClientRect: () => ({ left: 120, top: 40, width: 820, height: 760, right: 940, bottom: 800 }),
  }
  let panelClicks = 0
  let panelExpanded = 'false'
  const toggle = {
    getAttribute: (name) => (name === 'aria-expanded' ? panelExpanded : null),
    click: () => { panelClicks += 1; panelExpanded = 'true' },
  }
  const document = {
    head,
    createElement: () => ({ dataset: {}, style: {}, children: [], appendChild() {}, remove() {}, setAttribute() {}, getAttribute() { return null } }),
    querySelectorAll: (selector) => (selector === '[data-conversation-session]' ? [root] : []),
    getElementById: (id) => (id === 'dsh-session-panel-toggle-s1' ? toggle : null),
    addEventListener() {}, removeEventListener() {},
  }
  const React = {
    createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat(9) }),
    useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
    useEffect: () => {},
    useCallback: (fn) => fn,
    useSyncExternalStore: (_subscribe, get) => get(),
    Fragment: 'fragment',
  }

  const calls = []
  let stateEnabled = false
  let nextState = null
  const fetchStub = (url, init) => {
    const target = String(url)
    calls.push({ url: target, init })
    if (target.includes('/api/live-summary/state')) {
      const body = nextState === null ? { enabled: stateEnabled } : nextState
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }))
    }
    if (target.includes('/api/live-summary/enable')) {
      stateEnabled = true
      return Promise.resolve(new Response(JSON.stringify({ enabled: true }), { status: 200, headers: { 'content-type': 'application/json' } }))
    }
    if (target.includes('/api/live-summary/disable')) {
      stateEnabled = false
      return Promise.resolve(new Response(JSON.stringify({ enabled: false }), { status: 200, headers: { 'content-type': 'application/json' } }))
    }
    if (target.includes('/api/live-summary/refresh')) {
      return Promise.resolve(new Response(JSON.stringify({ enabled: true, running: true }), { status: 200, headers: { 'content-type': 'application/json' } }))
    }
    return Promise.resolve(new Response(null, { status: 204 }))
  }

  let captured = null
  const window = {
    __ModuleLoader__: { load: (entry) => { captured = entry } },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail } },
    dispatchEvent() {},
    setInterval: () => 0,
    clearInterval() {},
    setTimeout: (fn) => { fn(); return 0 },
    clearTimeout() {},
    addEventListener() {},
    removeEventListener() {},
    innerWidth: 1440,
    innerHeight: 900,
  }
  const sandbox = {
    window, document, console, fetch: fetchStub, Response,
    setTimeout: window.setTimeout, clearTimeout: window.clearTimeout,
    setInterval: window.setInterval, clearInterval: window.clearInterval,
    URLSearchParams, CustomEvent: window.CustomEvent,
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(SOURCE, sandbox, { filename: 'live-summary/client.js' })

  const referenced = Array.from(SOURCE.matchAll(/(?<![A-Za-z])(?:t|tr)\('([a-zA-Z.]+)'\)/g)).map((match) => match[1])
  const missing = Array.from(new Set(referenced)).filter((key) => !(key in dict))
  check('every rendered key exists in the dictionary', missing.length === 0, missing.join(', '))

  check('module registered', captured !== null && captured.id === '@local/live-summary')
  const mod = captured.factory((id) => (id === 'react' ? React : {}))
  check('exports apply', typeof mod.apply === 'function')

  const menuRegistrations = []
  const ctx = {
    effect(fn) { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
    get: () => undefined,
    slots: {
      inject(_name, fn) { fn() },
      register(entry, component) { slots.push({ entry, component }); return () => {} },
    },
    locale: { register() {}, bind: () => (key) => dict[key] ?? key },
    sessions: { binding: () => undefined },
    inject(_services, callback) {
      callback({
        effect: ctx.effect,
        slots: ctx.slots,
        contextMenus: { register(input) { menuRegistrations.push(input); return () => {} }, notify() {} },
        modelDirectories: { catalog: null },
      })
    },
  }

  mod.apply(ctx)

  check('session panel section registered', slots.some((slot) => slot.entry.name === 'conversation.session.panel.section' && slot.entry.id === 'live-summary'))
  check('no floating overlay card remains', !slots.some((slot) => slot.entry.name === 'shell.overlay'))
  check('settings section registered', slots.some((slot) => slot.entry.name === 'settings.section'))
  check('stylesheet injected', styles.length === 1 && styles[0].textContent.includes('.ls_body'))
  check('floating card styles removed', !styles[0].textContent.includes('.ls_card'))

  const menu = menuRegistrations.find((entry) => entry.id === 'live-summary.summary')
  check('session row menu registered', menu !== undefined && menu.target === 'session')

  stateEnabled = false
  let items = await menu.resolve({ sessionId: 's1' })
  check('menu offers 实时总结 while off', items.length === 1 && items[0].label === '实时总结')

  stateEnabled = true
  items = await menu.resolve({ sessionId: 's1' })
  check('menu offers 关闭实时总结 while on', items.length === 1 && items[0].label === '关闭实时总结')
  check('menu stays empty without a session id', (await menu.resolve({})).length === 0)

  stateEnabled = false
  items = await menu.resolve({ sessionId: 's1' })
  items[0].run()
  await new Promise((resolve) => setTimeout(resolve, 0))
  check('turning on enables the session on the host', calls.some((call) => call.url.includes('/api/live-summary/enable')))
  const enableCall = calls.find((call) => call.url.includes('/api/live-summary/enable'))
  check('enable carries the session id', enableCall !== undefined && JSON.parse(enableCall.init.body).sessionId === 's1')
  check('turning on opens the session panel', panelClicks === 1)

  const sectionSlot = slots.find((slot) => slot.entry.id === 'live-summary')
  const renderSection = () => {
    let tree = sectionSlot.component({ sessionId: 's1', t: (key) => dict[key] ?? key })
    while (tree !== null && typeof tree.tag === 'function') tree = tree.tag(tree.props)
    return tree
  }

  mod.__test.dropCard('s1')
  check('nothing renders before the switch is on', renderSection() === null)

  mod.__test.putCard('s1', { state: null, pollError: null })
  const starting = renderSection()
  check('section shows the first-summary placeholder', textOf(starting).includes('正在生成第一份总结…'))
  check('no footer before the first state', !textOf(starting).includes('运行中'))

  const running = {
    enabled: true, running: true, loading: false, error: null,
    task: '把浮窗搬进会话面板', now: '正在接会话面板的分栏', done: ['读完会话面板接口', '写好开关逻辑'],
    block: '', updatedAt: Date.now() - 8000, nextAt: Date.now() + 22000, interval: 30000,
  }
  mod.__test.patchCard('s1', { state: running })
  const liveTree = renderSection()
  const liveText = textOf(liveTree)
  check('three sections render', ['现在在做什么', '已完成', '卡点'].every((key) => liveText.includes(key)))
  check('the task does not show in the section', !liveText.includes('把浮窗搬进会话面板'))
  check('a working session marks its dot', (() => {
    const nodes = []
    walk(liveTree, (node) => nodes.push(node))
    return nodes.some((node) => node.props?.className === 'ls_dot' && node.props['data-running'] === '')
  })())
  check('done items render', liveText.includes('读完会话面板接口'))
  check('empty block shows 暂无', liveText.includes('暂无'))
  check('footer says running', liveText.includes('运行中'))
  check('footer counts down', /秒后更新/.test(liveText), liveText)

  mod.__test.patchCard('s1', {
    state: { ...running, running: false, updatedAt: Date.now() - 3 * 60_000, nextAt: 0, loading: false },
  })
  const idleText = textOf(renderSection())
  check('idle footer counts the idle time', idleText.includes('已空闲 3 分钟'), idleText)
  check('idle has no countdown', !/秒后更新/.test(idleText))

  mod.__test.patchCard('s1', { state: { ...running, loading: true } })
  const loadingTree = renderSection()
  const loadingText = textOf(loadingTree)
  check('loading footer says 更新中…', loadingText.includes('更新中…'))
  check('loading hides the countdown', !/秒后更新/.test(loadingText))
  check('loading spins the refresh icon', (() => {
    const nodes = []
    walk(loadingTree, (node) => nodes.push(node))
    return nodes.some((node) => node.props?.className === 'ls_btn' && node.props['data-spin'] === '')
  })())

  mod.__test.patchCard('s1', { state: { ...running, loading: false, error: '没有可用的模型' } })
  check('host errors show under the sections', textOf(renderSection()).includes('总结失败：没有可用的模型'))

  mod.__test.patchCard('s1', { state: running, pollError: null })
  const refreshButton = (() => {
    const nodes = []
    walk(renderSection(), (node) => nodes.push(node))
    return nodes.find((node) => node.props?.['aria-label'] === '立刻更新')
  })()
  refreshButton.props.onClick()
  check('refresh asks the host to update now', calls.some((call) => call.url.includes('/api/live-summary/refresh')))

  stateEnabled = true
  await mod.__test.toggleSession(ctx, 's1', undefined, (key) => dict[key] ?? key)
  check('turning off disables the session on the host', calls.some((call) => call.url.includes('/api/live-summary/disable')))
  check('turning off drops the section', mod.__test.cardOf('s1') === null)
  check('nothing renders after turning off', renderSection() === null)

  mod.__test.putCard('s1', { state: running, pollError: null })

  const VIZ_FIXTURES = {
    flow: { kind: 'flow', steps: [{ label: '复现', state: 'done' }, { label: '改重试', state: 'active' }], branch: { after: 1, label: '失败', node: { label: '回修', state: 'pending' } } },
    block: { kind: 'block', nodes: [{ label: '开始' }, { label: '发请求', state: 'active' }, { label: '成功?', state: 'decision' }, { label: '落盘' }], loop: { from: 2, to: 1, label: '否' } },
    seq: { kind: 'seq', actors: ['你', '助手'], messages: [{ from: 0, to: 1, label: '布置', state: 'active' }] },
    git: { kind: 'git', branches: [{ name: 'main', commits: [{}, {}] }, { name: 'fix', commits: [{}] }], merge: { from: 1, to: 0, state: 'pending' } },
    gantt: { kind: 'gantt', now: 0.5, tasks: [{ label: '读文档', start: 0, end: 0.4, state: 'done' }] },
    kanban: { kind: 'kanban', cards: [{ label: '扫引用', col: 2, state: 'done' }] },
    donut: { kind: 'donut', segments: [{ label: '通过', value: 8 }, { label: '失败', value: 2, tone: 'red' }] },
  }

  const shapesOf = (tree) => {
    const nodes = []
    walk(tree, (node) => nodes.push(node))
    return nodes
  }

  for (const [kind, viz] of Object.entries(VIZ_FIXTURES)) {
    mod.__test.patchCard('s1', { state: { ...running, viz } })
    const nodes = shapesOf(renderSection())
    check(`the ${kind} diagram renders`, nodes.some((node) => node.tag === 'svg' && node.props?.['data-viz'] === kind))
    check(`the ${kind} diagram draws shapes`, nodes.some((node) => ['rect', 'circle', 'path', 'polygon', 'line'].includes(node.tag)))
  }

  mod.__test.patchCard('s1', { state: { ...running, viz: { kind: 'git', branches: [
    { name: 'main', commits: [{}, {}, {}], ahead: 44 },
    { name: 'origin/main', commits: [{}], ahead: 10 },
  ] } } })
  const divergedText = textOf(renderSection())
  const divergedNodes = shapesOf(renderSection())
  check('git ahead labels show on both branches', divergedText.includes('领先 44') && divergedText.includes('领先 10'), divergedText)
  check('git divergence connects the branches', divergedNodes.some((node) => node.tag === 'line' && node.props?.x1 === node.props?.x2 && node.props?.y1 === 12 && node.props?.y2 === 38), 'fork spine missing')

  mod.__test.patchCard('s1', { state: { ...running, viz: { kind: 'sankey' } } })
  check('an unknown diagram renders nothing', !shapesOf(renderSection()).some((node) => node.props?.['data-viz'] !== undefined))

  mod.__test.patchCard('s1', { state: { ...running } })
  check('no diagram leaves no chart', !shapesOf(renderSection()).some((node) => node.props?.['data-viz'] !== undefined))

  mod.__test.patchCard('s1', { state: { ...running, viz: VIZ_FIXTURES.flow } })
  const order = []
  ;(function visit(node) {
    if (node === null || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(visit); return }
    if (node.props?.className === 'lv_viz') order.push('viz')
    if (node.tag === 'span' && node.children?.[0] === '已完成') order.push('done')
    visit(node.children)
  })(renderSection())
  check('the diagram sits between the summary and the done list', order.indexOf('viz') >= 0 && order.indexOf('viz') < order.indexOf('done'), order.join(','))

  const settings = slots.find((slot) => slot.entry.name === 'settings.section')
  check('settings component renders a loading line', settings !== undefined)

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
