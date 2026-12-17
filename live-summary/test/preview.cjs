#!/usr/bin/env node
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { execFileSync } = require('node:child_process')

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'client.js'), 'utf8')
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

const out = process.argv[2] && !process.argv[2].startsWith('--')
  ? path.resolve(process.argv[2])
  : path.join(os.tmpdir(), 'live-summary-preview.png')
const dark = process.argv.includes('--dark')
const vizArg = process.argv.find((arg) => arg.startsWith('--viz='))
const vizKind = vizArg === undefined ? 'flow' : vizArg.slice(6)

const VISUALS = {
  flow: {
    kind: 'flow',
    steps: [{ label: '复现', state: 'done' }, { label: '定位', state: 'done' }, { label: '改重试', state: 'active' }, { label: '跑测试', state: 'pending' }],
    branch: { after: 3, label: '失败', node: { label: '回修', state: 'pending' } },
  },
  block: {
    kind: 'block',
    nodes: [{ label: '开始', state: 'done' }, { label: '发请求', state: 'active' }, { label: '成功?', state: 'decision' }, { label: '落盘', state: 'pending' }],
    loop: { from: 2, to: 1, label: '否' },
  },
  seq: {
    kind: 'seq',
    actors: ['你', '助手', '测试'],
    messages: [
      { from: 0, to: 1, label: '布置任务', state: 'done' },
      { from: 1, to: 2, label: '跑用例', state: 'done' },
      { from: 2, to: 1, label: '2 条失败', state: 'done' },
      { from: 1, to: 2, label: '重跑', state: 'active' },
    ],
  },
  git: {
    kind: 'git',
    branches: [{ name: 'main', commits: [{}, {}] }, { name: 'fix/login', commits: [{}, {}, {}] }],
    merge: { from: 1, to: 0, state: 'pending' },
  },
  diverged: {
    kind: 'git',
    branches: [{ name: 'main', commits: [{}, {}, {}], ahead: 44 }, { name: 'origin/main', commits: [{}], ahead: 10 }],
  },
  gantt: {
    kind: 'gantt',
    now: 0.56,
    tasks: [
      { label: '读文档', start: 0, end: 0.4, state: 'done' },
      { label: '试接口', start: 0.15, end: 0.7, state: 'blocked' },
      { label: '写结论', start: 0.55, end: 0.95, state: 'pending' },
    ],
  },
  kanban: {
    kind: 'kanban',
    cards: [
      { label: '删 17 个', col: 2, state: 'done' },
      { label: '扫引用', col: 2, state: 'done' },
      { label: '确认 6 个', col: 1, state: 'active' },
      { label: '改 lock', col: 0, state: 'pending' },
    ],
  },
  donut: {
    kind: 'donut',
    segments: [{ label: '通过', value: 128, tone: 'brand' }, { label: '失败', value: 6, tone: 'red' }, { label: '跳过', value: 3, tone: 'mute' }],
  },
}
const idle = process.argv.includes('--idle')
const overlay = process.argv.includes('--overlay')

const SVG_TAGS = new Set(['svg', 'path', 'rect', 'line', 'circle', 'polygon', 'polyline', 'text', 'g', 'defs', 'marker'])

const esc = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const styleOf = (style) => Object.entries(style || {}).map(([key, value]) => `${key}:${value}`).join(';')

function html(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return esc(node)
  if (Array.isArray(node)) return node.map(html).join('')
  if (typeof node.tag === 'function') return html(node.tag(node.props))
  if (node.tag === 'fragment') return html(node.children)
  const tag = typeof node.tag === 'string' ? node.tag : 'div'
  const props = node.props || {}
  const attrs = []
  if (props.className) attrs.push(`class="${esc(props.className)}"`)
  if (props.style) attrs.push(`style="${esc(styleOf(props.style))}"`)
  for (const key of ['title', 'role', 'aria-label']) if (typeof props[key] === 'string') attrs.push(`${key}="${esc(props[key])}"`)
  for (const key of Object.keys(props)) {
    if (!key.startsWith('data-')) continue
    if (typeof props[key] === 'string') attrs.push(`${key}="${esc(props[key])}"`)
  }
  if (SVG_TAGS.has(tag)) {
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue
      if (key === 'className' || key === 'style' || key === 'key' || key === 'children') continue
      if (key.startsWith('data-') || key.startsWith('aria-')) continue
      if (typeof value === 'function' || typeof value === 'object') continue
      const name = key === 'viewBox' ? 'viewBox' : key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
      attrs.push(`${name}="${esc(value)}"`)
    }
  }
  return `<${tag}${attrs.length ? ` ${attrs.join(' ')}` : ''}>${html(node.children)}</${tag}>`
}

async function main() {
  const slots = []
  const styles = []
  const head = { appendChild(node) { styles.push(node) } }
  const root = {
    getAttribute: (name) => (name === 'data-conversation-session' ? 's1' : null),
    getBoundingClientRect: () => ({ left: 120, top: 40, width: 820, height: 760, right: 940, bottom: 800 }),
  }
  const document = {
    head,
    createElement: () => ({
      dataset: {}, style: {}, children: [], appendChild(node) { this.children.push(node) },
      remove() {}, setAttribute() {}, getAttribute() { return null },
    }),
    querySelectorAll: (selector) => (selector === '[data-conversation-session]' ? [root] : []),
    getElementById: () => null,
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
  let captured = null
  const window = {
    __ModuleLoader__: { load: (entry) => { captured = entry } },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail } },
    dispatchEvent() {},
    setInterval: () => 0,
    clearInterval() {},
    setTimeout: () => 0,
    clearTimeout() {},
    addEventListener() {}, removeEventListener() {},
    innerWidth: 1440, innerHeight: 900,
  }
  const sandbox = {
    window, document, console,
    fetch: () => Promise.resolve(new Response(JSON.stringify({ enabled: true }), { status: 200, headers: { 'content-type': 'application/json' } })),
    Response, URLSearchParams,
    setTimeout: window.setTimeout, clearTimeout: window.clearTimeout,
    setInterval: window.setInterval, clearInterval: window.clearInterval,
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(SOURCE, sandbox, { filename: 'live-summary/client.js' })

  const mod = captured.factory((id) => (id === 'react' ? React : {}))
  const ctx = {
    effect(fn) { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
    get: () => undefined,
    slots: { inject(_n, fn) { fn() }, register(entry, component) { slots.push({ entry, component }); return () => {} } },
    locale: { register() {}, bind: () => (key) => key },
    sessions: { binding: () => undefined },
    inject(_s, callback) { callback({ effect: ctx.effect, slots: ctx.slots, contextMenus: { register() { return () => {} }, notify() {} } }) },
  }
  mod.apply(ctx)
  const sectionSlot = slots.find((slot) => slot.entry.id === 'live-summary')
  mod.__test.putCard('s1', {
    state: {
      enabled: true,
      running: !idle,
      loading: false,
      error: null,
      task: '把「实时总结」搬进会话面板',
      now: '正在把会话面板的分栏接上宿主状态，开关和轮询已经通了，正在核对停靠与浮层两种宽度。',
      done: ['定好右键开关语义', '接上会话面板分栏', '保留三段摘要与刷新'],
      block: '',
      viz: VISUALS[vizKind] ?? null,
      updatedAt: idle ? Date.now() - 3 * 60_000 : Date.now() - 8000,
      nextAt: idle ? 0 : Date.now() + 22_000,
      interval: 30000,
    },
  })

  let tree = sectionSlot.component({
    sessionId: 's1',
    t: (key) => ({
      'menu.open': '实时总结', 'menu.close': '关闭实时总结', 'card.title': '实时总结', 'section.now': '现在在做什么',
      'section.done': '已完成', 'section.block': '卡点', 'state.running': '运行中', 'state.loading': '更新中…',
      'state.starting': '正在生成第一份总结…', 'state.idle': '已空闲 {n} 分钟', 'state.failed': '总结失败：{msg}',
      none: '暂无', refresh: '立刻更新', 'foot.next': '{n} 秒后更新', openFailed: '打不开',
    }[key] ?? key),
  })
  while (tree !== null && typeof tree.tag === 'function') tree = tree.tag(tree.props)

  const tokens = dark
    ? { primary: '#f5f6f7', secondary: '#c9ccd1', tertiary: '#a3a7ad', quaternary: '#6b6f76', bg: '#2c2c2e', page: '#1b1b1d', border: 'rgba(255,255,255,.16)', borderL1: 'rgba(255,255,255,.06)', borderL2: 'rgba(255,255,255,.14)', borderL3: 'rgba(255,255,255,.18)', fill: 'rgba(255,255,255,.08)', business: '#6f8cff' }
    : { primary: '#0f1115', secondary: '#4b4f55', tertiary: '#81858c', quaternary: '#adb2b8', bg: '#ffffff', page: '#f2f3f5', border: 'rgba(0,0,0,.12)', borderL1: 'rgba(0,0,0,.04)', borderL2: 'rgba(0,0,0,.1)', borderL3: 'rgba(0,0,0,.16)', fill: 'rgba(0,0,0,.06)', business: '#4d6bfe' }

  const width = overlay ? 280 : 336
  const extra = vizKind === 'none' ? 0 : 150
  const css = styles[0]?.textContent ?? ''
  const page = `<!doctype html><html><head><meta charset="utf-8"><style>
:root{--dsw-alias-label-primary:${tokens.primary};--dsw-alias-label-secondary:${tokens.secondary};
--dsw-alias-label-tertiary:${tokens.tertiary};--dsw-alias-label-quaternary:${tokens.quaternary};
--dsw-alias-bg-layer-1:${tokens.bg};--dsw-alias-bg-layer-2:${tokens.bg};
--dsw-alias-border-l1:${tokens.borderL1};--dsw-alias-border-l2:${tokens.borderL2};--dsw-alias-border-l3:${tokens.borderL3};
--dsw-alias-fill-tsp-secondary:${tokens.fill};--dsw-alias-state-business-primary:${tokens.business};
--dsw-font-xxs-12:12px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}
*{box-sizing:border-box}body{margin:0;width:${width + 40}px;height:${(idle ? 300 : 360) + extra}px;background:${tokens.page};
display:flex;align-items:flex-start;justify-content:flex-end;padding:20px;
font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}
${css}
.panel{width:${width}px;padding:6px 8px;border-radius:16px;background:${tokens.bg};
box-shadow:0 12px 32px rgba(0,0,0,.12),0 1px 3px rgba(0,0,0,.06)}
.head{display:flex;align-items:center;gap:6px;height:24px;margin:0 -2px 2px;padding:0 2px}
.title{font:var(--dsw-font-xxs-12);font-weight:500;color:${tokens.secondary}}
.fold{margin-left:auto;width:14px;height:14px;color:${tokens.tertiary};font-size:12px;line-height:14px;text-align:center}
.grip{width:14px;height:14px;color:${tokens.tertiary};font-size:10px;line-height:14px;text-align:center}
</style></head><body><div class="panel"><div class="head"><span class="title">实时总结</span><span class="fold">⌄</span><span class="grip">⠿</span></div>${html(tree)}</div></body></html>`

  const htmlPath = path.join(os.tmpdir(), 'live-summary-preview.html')
  fs.writeFileSync(htmlPath, page, 'utf8')
  const height = (idle ? 300 : 360) + extra
  execFileSync(CHROME, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars',
    `--window-size=${width + 40},${height}`, '--force-device-scale-factor=2',
    `--screenshot=${out}`, `file://${htmlPath}`,
  ], { stdio: 'ignore' })
  console.log(out)
}

main().catch((error) => { console.error(error); process.exit(1) })