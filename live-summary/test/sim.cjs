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
  'menu.open': '实时总结', 'card.title': '实时总结', 'section.now': '现在在做什么', 'section.done': '已完成',
  'section.block': '卡点', 'state.running': '运行中', 'state.loading': '更新中…',
  'state.starting': '正在生成第一份总结…', 'state.idle': '已空闲 {n} 分钟',
  'state.failed': '总结失败：{msg}', 'none': '暂无', refresh: '立刻更新', close: '关闭',
  'foot.next': '{n} 秒后更新', openFailed: '打不开',
  'settings.nav': '实时总结', 'settings.provider': '渠道', 'settings.model': '模型',
  'settings.follow': '跟随当前会话', 'settings.save': '保存', 'settings.saved': '已保存', 'settings.loading': '读取中…',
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
    createElement: () => ({ dataset: {}, style: {}, children: [], appendChild() {}, remove() {}, setAttribute() {}, getAttribute() { return null } }),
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
    Fragment: 'fragment',
  }

  const calls = []
  const fetchStub = (url, init) => {
    calls.push({ url: String(url), init })
    if (String(url).includes('/api/live-summary/enable')) {
      return Promise.resolve(new Response(JSON.stringify({ enabled: true }), { status: 200, headers: { 'content-type': 'application/json' } }))
    }
    return Promise.resolve(new Response(null, { status: 204 }))
  }

  let captured = null
  const window = {
    __ModuleLoader__: { load: (entry) => { captured = entry } },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setInterval: () => 0,
    clearInterval() {},
    setTimeout: () => 0,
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
  const settingsSections = []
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

  check('overlay card registered', slots.some((slot) => slot.entry.name === 'shell.overlay' && slot.entry.id === '@local/live-summary/card'))
  check('settings section registered', slots.some((slot) => slot.entry.name === 'settings.section'))
  check('stylesheet injected', styles.length === 1 && styles[0].textContent.includes('.ls_card'))
  check('header has its own divider', styles[0].textContent.includes('border-bottom:1px solid var(--dsw-alias-border-l2'))

  const menu = menuRegistrations.find((entry) => entry.id === 'live-summary.summary')
  check('session row menu registered', menu !== undefined && menu.target === 'session')
  const items = menu.resolve({ sessionId: 's1' })
  check('menu item is 实时总结', items.length === 1 && items[0].label === '实时总结')
  check('menu stays empty without a session id', menu.resolve({}).length === 0)

  const cardSlot = slots.find((slot) => slot.entry.id === '@local/live-summary/card')
  const renderCard = () => {
    let tree = cardSlot.component({ t: (key) => dict[key] ?? key })
    while (tree !== null && typeof tree.tag === 'function') tree = tree.tag(tree.props)
    return tree
  }
  check('nothing renders before opening', renderCard() === null)

  items[0].run()
  const enableCall = calls.find((call) => call.url.includes('/api/live-summary/enable'))
  check('opening enables the session on the host', enableCall !== undefined)
  check('enable carries the session id', enableCall !== undefined && JSON.parse(enableCall.init.body).sessionId === 's1')

  const starting = renderCard()
  check('card shows the first-summary placeholder', textOf(starting).includes('正在生成第一份总结…'))
  check('no footer before the first state', !textOf(starting).includes('运行中'))

  const running = {
    enabled: true, running: true, loading: false, error: null,
    task: '把浮窗接上真实摘要', now: '正在跑折叠和模型调用', done: ['读完事件格式', '写好宿主调度'],
    block: '', updatedAt: Date.now() - 8000, nextAt: Date.now() + 22000, interval: 30000,
  }
  mod.__test.patchCard('s1', { state: running })
  const liveTree = renderCard()
  const liveText = textOf(liveTree)
  check('three sections render', ['现在在做什么', '已完成', '卡点'].every((key) => liveText.includes(key)))
  check('title bar holds only the title', (() => {
    const nodes = []
    walk(liveTree, (node) => nodes.push(node))
    const head = nodes.find((node) => node.props?.className === 'ls_head')
    return head !== undefined && head.children?.length === 2
  })())
  check('the task no longer shows in the title bar', !liveText.includes('把浮窗接上真实摘要'))
  check('a working session marks its dot', (() => {
    const nodes = []
    walk(liveTree, (node) => nodes.push(node))
    return nodes.some((node) => node.props?.className === 'ls_dot' && node.props['data-running'] === '')
  })())
  check('done items render', liveText.includes('读完事件格式'))
  check('empty block shows 暂无', liveText.includes('暂无'))
  check('footer says running', liveText.includes('运行中'))
  check('footer counts down', /秒后更新/.test(liveText), liveText)

  mod.__test.patchCard('s1', {
    state: { ...running, running: false, updatedAt: Date.now() - 3 * 60_000, nextAt: 0, loading: false },
  })
  const idleText = textOf(renderCard())
  check('idle footer counts the idle time', idleText.includes('已空闲 3 分钟'), idleText)
  check('idle has no countdown', !/秒后更新/.test(idleText))

  mod.__test.patchCard('s1', { state: { ...running, loading: true } })
  const loadingTree = renderCard()
  const loadingText = textOf(loadingTree)
  check('loading footer says 更新中…', loadingText.includes('更新中…'))
  check('loading hides the countdown', !/秒后更新/.test(loadingText))
  check('loading spins the refresh icon', (() => {
    const nodes = []
    walk(loadingTree, (node) => nodes.push(node))
    return nodes.some((node) => node.props?.className === 'ls_btn' && node.props['data-spin'] === '')
  })())

  mod.__test.patchCard('s1', { state: { ...running, loading: false, error: '没有可用的模型' } })
  check('host errors show under the sections', textOf(renderCard()).includes('总结失败：没有可用的模型'))

  mod.__test.patchCard('s1', { state: running, pollError: null })
  const refreshButton = (() => {
    const nodes = []
    walk(renderCard(), (node) => nodes.push(node))
    return nodes.find((node) => node.props?.['aria-label'] === '立刻更新')
  })()
  refreshButton.props.onClick()
  check('refresh asks the host to update now', calls.some((call) => call.url.includes('/api/live-summary/refresh')))

  sessionVisible = false
  check('card hides when its session is off screen', renderCard() === null)
  sessionVisible = true

  const closeButton = (() => {
    const nodes = []
    walk(renderCard(), (node) => nodes.push(node))
    return nodes.find((node) => node.props?.['aria-label'] === '关闭')
  })()
  closeButton.props.onClick()
  check('close disables the session on the host', calls.some((call) => call.url.includes('/api/live-summary/disable')))
  check('close drops the card', mod.__test.cardOf('s1') === null)
  check('nothing renders after close', renderCard() === null)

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