/**
 * Client-half test for business-flows 1.x. Loads the REAL client.js with a
 * small hook runtime (useState/useEffect with re-render), a fake ctx, and a
 * fake RPC that serves a plausible snapshot × template payload. Then it walks
 * the rendered tree: left column groups, template page actions, schedule menu,
 * snapshot version bar, compare view, and the collect button.
 *
 * Run: node business-flows/test/client-load-sim.cjs
 */
const fs = require('node:fs')
const path = require('node:path')

let failures = 0
function assert(condition, label) {
  if (!condition) {
    failures += 1
    console.error(`FAIL: ${label}`)
  }
}

// ---------------------------------------------------------------------------
// Mini React: elements are plain objects, hooks persist across re-renders.
// ---------------------------------------------------------------------------

const hookStore = new Map()
let hookState = []
let hookCursor = 0
let effectQueue = []
let rerenderFn = null

const React = {
  createElement: (type, props, ...children) => ({
    type,
    props: { ...(props ?? {}), children: children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false) },
    key: props?.key,
  }),
  Fragment: 'fragment',
  useState(init) {
    const index = hookCursor
    hookCursor += 1
    if (!(index in hookState)) hookState[index] = typeof init === 'function' ? init() : init
    const setter = (value) => {
      const next = typeof value === 'function' ? value(hookState[index]) : value
      if (Object.is(next, hookState[index])) return
      hookState[index] = next
      if (typeof rerenderFn === 'function') rerenderFn()
    }
    return [hookState[index], setter]
  },
  useRef(init) {
    const index = hookCursor
    hookCursor += 1
    if (!(index in hookState)) hookState[index] = { current: init }
    return hookState[index]
  },
  useMemo(fn, deps) {
    const index = hookCursor
    hookCursor += 1
    const previous = hookState[index]
    const same = previous !== undefined
      && Array.isArray(previous.deps) && Array.isArray(deps)
      && previous.deps.length === deps.length
      && previous.deps.every((dep, i) => Object.is(dep, deps[i]))
    if (same) return previous.value
    const value = fn()
    hookState[index] = { deps: Array.isArray(deps) ? deps : [], value }
    return value
  },
  useCallback(fn, deps) { return React.useMemo(() => fn, deps ?? []) },
  useEffect(fn, deps) {
    const index = hookCursor
    hookCursor += 1
    const previous = hookState[index]
    const same = previous !== undefined && previous.effect === true
      && Array.isArray(previous.deps) && Array.isArray(deps)
      && previous.deps.length === deps.length
      && previous.deps.every((dep, i) => Object.is(dep, deps[i]))
    if (same) return
    hookState[index] = { effect: true, deps: Array.isArray(deps) ? deps : [Math.random()], value: null }
    effectQueue.push(fn)
  },
  useLayoutEffect(fn, deps) { React.useEffect(fn, deps) },
}

/** Render once, run the collected effects, and repeat while state kept moving. */
async function settle(render, key = 'flows') {
  if (!hookStore.has(key)) hookStore.set(key, [])
  hookState = hookStore.get(key)
  let tree = null
  for (let round = 0; round < 24; round += 1) {
    hookCursor = 0
    effectQueue = []
    let dirty = false
    rerenderFn = () => { dirty = true }
    tree = render()
    const queued = effectQueue
    effectQueue = []
    for (const effect of queued) {
      try { await effect() } catch { /* effects may throw in the sim */ }
    }
    await new Promise(resolve => setTimeout(resolve, 0))
    if (!dirty) break
  }
  rerenderFn = null
  return tree
}

/** Depth-first search through the element tree. */
function walk(node, visit) {
  if (node === null || node === undefined || node === false) return
  if (Array.isArray(node)) { for (const child of node) walk(child, visit); return }
  if (typeof node !== 'object') return
  visit(node)
  // Function components have no children of their own; render them inline so
  // the assertions can see their output.
  if (typeof node.type === 'function') {
    const rendered = node.type(node.props)
    walk(rendered, visit)
    return
  }
  walk(node.props?.children, visit)
}

/** All elements whose type/props match. */
function findAll(tree, predicate) {
  const out = []
  walk(tree, (node) => { if (predicate(node)) out.push(node) })
  return out
}

function textOf(node) {
  let text = ''
  walk(node, (element) => {
    for (const child of element.props?.children ?? []) {
      if (typeof child === 'string' || typeof child === 'number') text += String(child)
    }
  })
  return text
}

function byClass(tree, className) {
  return findAll(tree, node => typeof node.props?.className === 'string' && node.props.className.split(/\s+/).includes(className))
}

function buttonByText(tree, label) {
  return findAll(tree, node => node.type === 'button' && textOf(node).trim() === label)[0] ?? null
}

// ---------------------------------------------------------------------------
// Fake services
// ---------------------------------------------------------------------------

const NOW = Date.UTC(2026, 11, 1, 7, 30, 0)
const rpcCalls = []
const TEMPLATE_ID = 't-1'
const SNAP_V1 = 'f-1'
const SNAP_V2 = 'f-2'
const SNAP_PLAIN = 'f-3'

const snapshots = [
  {
    id: SNAP_V2, title: '登录流程梳理 v2', file: '2026-12-01 1530 登录流程梳理 v2.md',
    createdAt: NOW - 3600e3, updatedAt: NOW - 3600e3,
    templateId: TEMPLATE_ID, templateName: '登录流程梳理', version: 2, trigger: 'timer',
    versions: [
      { version: 1, id: SNAP_V1, file: 'a.md', at: NOW - 86400e3, trigger: 'manual', delta: '首版快照' },
      { version: 2, id: SNAP_V2, file: 'b.md', at: NOW - 3600e3, trigger: 'timer', delta: '新增 2 行（三、下发令牌）' },
    ],
  },
  {
    id: SNAP_PLAIN, title: '2026-12-01 14:02:11', file: '2026-12-01 1402.md',
    createdAt: NOW - 7200e3, updatedAt: NOW - 7200e3,
    templateId: '', templateName: '', version: 0, trigger: '', versions: [],
  },
]

const templates = [
  {
    id: TEMPLATE_ID, name: '登录流程梳理', prompt: '读 src/auth，画出登录流程图。',
    createdAt: NOW - 90000e3, updatedAt: NOW - 90000e3,
    versions: snapshots[0].versions, latestVersion: 2,
    last: { at: NOW - 3600e3, status: 'ok', durationMs: 26000, trigger: 'timer', version: 2, delta: '新增 2 行' },
    schedule: { mode: 'every', enabled: true, everySeconds: 1800 },
    running: false,
  },
]

function readIndexCronShape(payload) { return payload.everySeconds === 0 || payload.everySeconds === undefined }

function listPayload() {
  return { snapshots, templates, project: { dir: '/vault/business-flows/test-project', cwd: '/Users/czm/githubProject/test-project', templates: 1 } }
}

const connection = {
  rpc: {
    async call(channel, method, payload) {
      rpcCalls.push({ channel, method, payload })
      const action = payload.action
      if (action === 'list') return { ok: true, value: listPayload() }
      if (action === 'snapshot') {
        const id = payload.id
        const row = snapshots.find(item => item.id === id) ?? snapshots[0]
        const isV1 = id === SNAP_V1
        return {
          ok: true,
          value: {
            snapshot: {
              id: row.id,
              title: isV1 ? '登录流程梳理 v1' : row.title,
              file: row.file,
              createdAt: row.createdAt,
              body: isV1
                ? '<!--bfc tpl=t-1 ver=1 trigger=manual at=2026-11-30T10:00:00Z -->\n\n# 登录流程\n\n一、输入账号'
                : (row.templateId !== ''
                  ? '<!--bfc tpl=t-1 ver=2 trigger=timer at=2026-12-01T07:30:00Z -->\n\n# 登录流程\n\n一、输入账号\n二、校验\n三、下发令牌'
                  : '# 手写\n\n一句话说明'),
            },
            marker: row.templateId === '' ? null : { templateId: TEMPLATE_ID, version: isV1 ? 1 : row.version, trigger: 'timer', at: '2026-12-01T07:30:00Z' },
            templateName: row.templateName,
            versions: row.versions,
          },
        }
      }
      if (action === 'template') {
        return {
          ok: true,
          value: {
            template: templates[0],
            versions: snapshots[0].versions,
            last: templates[0].last,
            schedule: templates[0].schedule,
            running: false,
            projectCwd: '/Users/czm/githubProject/test-project',
          },
        }
      }
      if (action === 'diff') {
        return {
          ok: true,
          value: {
            a: { id: SNAP_V1, title: 'v1' },
            b: { id: SNAP_V2, title: 'v2' },
            delta: '新增 2 行（三、下发令牌）',
            lines: [
              { kind: 'same', text: '# 登录流程' },
              { kind: 'same', text: '' },
              { kind: 'same', text: '一、输入账号' },
              { kind: 'same', text: '二、校验' },
              { kind: 'add', text: '三、下发令牌' },
            ],
          },
        }
      }
      if (action === 'schedule') return { ok: true, value: { schedule: { mode: 'commit', enabled: true } } }
      if (action === 'run') return { ok: true, value: { started: true, templateId: payload.templateId } }
      if (action === 'save') return { ok: true, value: { snapshot: snapshots[0] } }
      if (action === 'saveTemplate') return { ok: true, value: { template: templates[0] } }
      if (action === 'assets') return { ok: true, value: { images: {} } }
      if (action === 'create') return { ok: true, value: { snapshot: { id: 'f-9', title: 'x', file: 'x.md' } } }
      return { ok: true, value: {} }
    },
  },
}

const registered = []
const slotInjectors = {}
const effects = []

const ctx = {
  effect(fn, label) { effects.push(label); return fn() },
  locale: {
    register(ns, dicts) { registered.push(['locale', ns, Object.keys(dicts)]) },
    getLocale: () => ({ active: 'zh' }),
  },
  slots: {
    inject(name, fn) { slotInjectors[name] = fn },
    register(spec, component) { registered.push(['slot', spec, component]) },
  },
  get(name) { return name === 'connection' ? connection : undefined },
}

global.window = {
  __ModuleLoader__: { load(def) { global.__LOADED__ = def } },
}
global.document = {
  createElement: () => ({ dataset: {}, textContent: '', remove() {} }),
  head: { appendChild() {} },
  addEventListener() {}, removeEventListener() {},
}
global.requestAnimationFrame = (fn) => setTimeout(fn, 0)
global.FileReader = class { readAsDataURL() { this.onerror?.(new Error('not used')) } }

const source = fs.readFileSync(path.join(__dirname, '..', 'client.js'), 'utf8')
new Function('require', 'window', 'document', 'requestAnimationFrame', source)(undefined, global.window, global.document, global.requestAnimationFrame)
const def = global.__LOADED__
assert(def && def.id === '@local/business-flows', 'module id')

const module_ = def.factory((id) => {
  if (id === 'react') return React
  throw new Error(`module unavailable: ${id}`)
})
assert(typeof module_.apply === 'function', 'apply exported')
module_.apply(ctx)
for (const injector of Object.values(slotInjectors)) injector()

const viewReg = registered.find(([kind, spec]) => kind === 'slot' && spec.name === 'conversation.view')
const tailReg = registered.find(([kind, spec]) => kind === 'slot' && spec.name === 'conversation.chat.assistant-actions')
const settingsReg = registered.find(([kind, spec]) => kind === 'slot' && spec.name === 'settings.section')
assert(viewReg !== undefined, 'conversation.view registered')
assert(tailReg !== undefined, 'assistant-actions registered')
assert(settingsReg !== undefined, 'settings.section registered')
assert(settingsReg[1].label() === '业务流程', 'settings section label')
assert(viewReg[1].id === '@local/business-flows/tab', 'tab id')
assert(viewReg[1].label() === '业务流程', 'tab label')

const FlowsPage = viewReg[2]
const CollectTail = tailReg[2]
const t = (key) => key

async function main() {
  // ---- 1. empty-state / populated render ----
  let props = viewReg[1].inject('session-abc')
  assert(props.sessionId === 'session-abc' && typeof props.callRpc === 'function', 'inject passes sessionId + callRpc')

  let tree = await settle(() => FlowsPage({ ...props, t }))
  assert(byClass(tree, 'bfc').length === 1, 'page root rendered')
  assert(textOf(byClass(tree, 'bfc-proj')[0]) === 'test-project', 'project name from cwd')
  assert(textOf(byClass(tree, 'bfc-reader-empty')[0]) === 'empty', 'empty state when nothing selected')

  const groupTexts = byClass(tree, 'bfc-group').map(group => textOf(group))
  assert(groupTexts[0]?.startsWith('templates'), `templates group first, got ${groupTexts[0]}`)
  assert(groupTexts[1]?.startsWith('snapshots'), `snapshots group second, got ${groupTexts[1]}`)

  const cardTitles = byClass(tree, 'bfc-card-title').map(node => textOf(node))
  assert(cardTitles.includes('登录流程梳理'), 'template listed')
  assert(cardTitles.includes('登录流程梳理 v2'), 'snapshot listed')
  assert(cardTitles.includes('2026-12-01 14:02:11'), 'collected snapshot listed')
  assert(byClass(tree, 'bfc-ver').length >= 2, 'version badges shown')

  // ---- 2. open a template ----
  const templateCard = findAll(tree, node => node.props?.className === 'bfc-card' && textOf(node).includes('登录流程梳理'))[0]
  assert(templateCard !== undefined, 'template card present')
  templateCard.props.onClick()
  tree = await settle(() => FlowsPage({ ...props, t }))
  assert(rpcCalls.some(call => call.payload.action === 'template' && call.payload.id === TEMPLATE_ID), 'opening a template asks the host')

  const heading = findAll(tree, node => node.type === 'h1').map(node => textOf(node))
  assert(heading.includes('登录流程梳理'), `template page heading, got ${heading}`)
  assert(buttonByText(tree, 'run') !== null, 'run button')
  assert(buttonByText(tree, 'schedule') !== null, 'schedule button')
  assert(buttonByText(tree, 'del') !== null, 'delete button')
  const lastLine = byClass(tree, 'bfc-last')[0]
  assert(lastLine !== undefined && /lastOk/.test(textOf(lastLine)), `last-run line shows success, got ${lastLine && textOf(lastLine)}`)

  // ---- 3. run now ----
  const templateCallsBeforeRun = rpcCalls.filter(call => call.payload.action === 'template').length
  await buttonByText(tree, 'run').props.onClick()
  tree = await settle(() => FlowsPage({ ...props, t }))
  assert(rpcCalls.some(call => call.payload.action === 'run' && call.payload.templateId === TEMPLATE_ID), 'run now reaches the host')
  assert(rpcCalls.filter(call => call.payload.action === 'template').length > templateCallsBeforeRun,
    'after a run the page refreshes the template itself (a fast run must not leave a stale page)')

  // ---- 4. schedule menu ----
  await buttonByText(tree, 'schedule').props.onClick()
  tree = await settle(() => FlowsPage({ ...props, t }))
  const select = findAll(tree, node => node.type === 'select')[0]
  assert(select !== undefined, 'schedule select appears')
  const optionValues = select.props.children.map(option => option.props.value)
  assert(optionValues.includes('every:600') && optionValues.includes('commit') && optionValues.includes('custom'), `schedule presets, got ${optionValues}`)
  assert(select.props.value === 'every:1800', `current schedule preselected, got ${select.props.value}`)
  select.props.onChange({ target: { value: 'commit' } })
  tree = await settle(() => FlowsPage({ ...props, t }))
  const schedCall = rpcCalls.filter(call => call.payload.action === 'schedule').pop()
  assert(schedCall !== undefined && schedCall.payload.mode === 'commit', 'choosing a schedule reaches the host')

  // ---- 4b. 自定义 cron: 选得中、输入框出现、回车按 cron 模式发出去 ----
  await buttonByText(tree, 'schedule').props.onClick()
  tree = await settle(() => FlowsPage({ ...props, t }))
  let picker = findAll(tree, node => node.type === 'select')[0]
  picker.props.onChange({ target: { value: 'custom' } })
  tree = await settle(() => FlowsPage({ ...props, t }))
  const cronField = findAll(tree, node => node.type === 'input' && String(node.props.placeholder ?? '').includes('customPh'))[0]
  assert(cronField !== undefined, 'choosing 自定义 reveals the cron field')
  picker = findAll(tree, node => node.type === 'select')[0]
  assert(picker.props.value === 'custom', `the picker stays on 自定义, got ${picker.props.value}`)
  cronField.props.onChange({ target: { value: '0 9 * * 1-5' } })
  tree = await settle(() => FlowsPage({ ...props, t }))
  const saveButton = buttonByText(tree, 'save')
  assert(saveButton !== null, 'custom mode offers a save button')
  await saveButton.props.onClick()
  tree = await settle(() => FlowsPage({ ...props, t }))
  const cronCall = rpcCalls.filter(call => call.payload.action === 'schedule').pop()
  assert(cronCall.payload.mode === 'cron' && cronCall.payload.cron === '0 9 * * 1-5', `custom cron reaches the host, got ${JSON.stringify(cronCall.payload)}`)
  assert(readIndexCronShape(cronCall.payload), 'custom cron carries no interval')

  // ---- 5. open a generated snapshot ----
  props = viewReg[1].inject('session-abc')
  tree = await settle(() => FlowsPage({ ...props, t }))
  const snapshotCard = findAll(tree, node => node.props?.className === 'bfc-card' && textOf(node).includes('登录流程梳理 v2'))[0]
  assert(snapshotCard !== undefined, 'generated snapshot card')
  snapshotCard.props.onClick()
  tree = await settle(() => FlowsPage({ ...props, t }))
  assert(rpcCalls.some(call => call.payload.action === 'snapshot' && call.payload.id === SNAP_V2), 'opening a snapshot asks the host')

  const metaText = byClass(tree, 'bfc-meta').map(node => textOf(node)).join(' | ')
  assert(metaText.includes('v2'), `snapshot meta shows the version, got ${metaText}`)
  assert(metaText.includes('triggerTimer'), `snapshot meta shows how it ran, got ${metaText}`)

  const chips = byClass(tree, 'bfc-vchip').map(node => textOf(node))
  assert(chips.length === 2 && chips[0].startsWith('v2') && chips[1].startsWith('v1'), `version bar lists both versions, got ${chips}`)
  assert(byClass(tree, 'bfc-vchip').find(node => textOf(node).startsWith('v2')).props.className.includes('on'), 'current version marked')

  const delta = byClass(tree, 'bfc-delta')[0]
  assert(delta !== undefined && textOf(delta).includes('新增 2 行'), 'delta sentence rendered')

  const readerText = textOf(byClass(tree, 'bfc-reader')[0])
  assert(!readerText.includes('<!--bfc'), 'marker line never rendered')
  assert(readerText.includes('三、下发令牌'), 'snapshot body rendered')

  // collected snapshots do not offer compare / have no version bar
  assert(buttonByText(tree, 'compare') !== null, 'compare offered when a previous version exists')
  assert(buttonByText(tree, 'distill') === null, 'distill hidden for a template-produced snapshot')

  // ---- 6. compare ----
  await buttonByText(tree, 'compare').props.onClick()
  tree = await settle(() => FlowsPage({ ...props, t }))
  const diffLines = byClass(tree, 'bfc-diff-line')
  assert(diffLines.length === 5, `diff lines rendered, got ${diffLines.length}`)
  assert(diffLines.some(node => node.props.className.includes('add') && textOf(node).includes('三、下发令牌')), 'added line highlighted')
  assert(byClass(tree, 'bfc-diff')[0] !== undefined, 'diff container')
  assert(buttonByText(tree, 'back') !== null, 'back from compare')

  // ---- 7. a collected snapshot offers distill, not compare ----
  props = viewReg[1].inject('session-abc')
  tree = await settle(() => FlowsPage({ ...props, t }))
  const plainCard = findAll(tree, node => node.props?.className === 'bfc-card' && textOf(node).includes('2026-12-01 14:02:11'))[0]
  plainCard.props.onClick()
  tree = await settle(() => FlowsPage({ ...props, t }))
  assert(buttonByText(tree, 'distill') !== null, 'distill offered for a hand-made snapshot')
  assert(byClass(tree, 'bfc-vchip').length === 0, 'no version bar on a plain snapshot')

  // ---- 8. collect button ----
  const tailProps = tailReg[1].inject('session-abc')
  const button = await settle(() => CollectTail({ ...tailProps, t, sessionId: 'session-abc', messageId: 'm-1' }), 'tail')
  assert(button.type === 'button' && button.props.className === 'bfc-tail-btn', 'collect is a plain button')
  await button.props.onClick()
  const collected = rpcCalls.filter(call => call.payload.action === 'collect').pop()
  assert(collected !== undefined && collected.payload.messageId === 'm-1', 'collect sends the message id')
  assert(collected.payload.title === undefined && collected.payload.turn === undefined && collected.payload.snapshotId === undefined, 'collect sends no picker params')

  // ---- 9. rpc envelope ----
  assert(rpcCalls.every(call => call.channel === '/api' && call.method === 'business-flows/rpc'), 'every call rides the plugin rpc carrier')

  console.log(failures === 0 ? 'client-load-sim: all assertions passed' : 'client-load-sim: FAILURES above')
  process.exit(failures === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error('client-load-sim crashed:', error)
  process.exit(1)
})
