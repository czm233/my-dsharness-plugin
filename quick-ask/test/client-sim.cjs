#!/usr/bin/env node
/**
 * Client-half gate for Quick Ask.
 *
 * Runs the real client.js inside a vm sandbox with a stubbed module loader, a
 * minimal DOM and a React stub that executes the render tree. It checks:
 * - both overlay entries register, plus the settings section and stylesheet;
 * - the card renders with the quote and the streamed markdown;
 * - the disposable store opens, keeps and drops a session thread;
 * - the pill placement falls back under the quote bar at the frame edge.
 */
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'client.js'), 'utf8')
const APP_ASAR = '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar'

/** Read one file out of app.asar without depending on the asar package. */
function asarReader(file) {
  const fd = fs.openSync(file, 'r')
  const head = Buffer.alloc(16)
  fs.readSync(fd, head, 0, 16, 0)
  const headerSize = head.readUInt32LE(4)
  const raw = Buffer.alloc(headerSize)
  fs.readSync(fd, raw, 0, headerSize, 8)
  const header = JSON.parse(raw.slice(raw.indexOf(0x7b), raw.lastIndexOf(0x7d) + 1).toString())
  const base = 8 + headerSize
  return (entryPath) => {
    let node = header
    for (const segment of entryPath.split('/')) {
      node = node.files?.[segment]
      if (node === undefined) return null
    }
    if (node.offset === undefined) return null
    const body = Buffer.alloc(node.size)
    fs.readSync(fd, body, 0, node.size, base + Number(node.offset))
    return body.toString('utf8')
  }
}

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

function makeElement(className) {
  return {
    className,
    dataset: {},
    style: {},
    children: [],
    appendChild(node) { this.children.push(node) },
    remove() {},
    setAttribute() {},
    getAttribute() { return null },
  }
}

async function main() {
  const slots = []
  const styles = []
  const head = { children: [], appendChild(node) { this.children.push(node); styles.push(node) }, removeChild() {} }
  const layer = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 1440, height: 900, right: 1440, bottom: 900 }) }
  const scroll = { getBoundingClientRect: () => ({ left: 120, top: 40, width: 820, height: 760, right: 940, bottom: 800 }) }
  let sessionVisible = true
  let sources = []
  const root = {
    getAttribute: (name) => (name === 'data-conversation-session' ? 's1' : null),
    getBoundingClientRect: () => (sessionVisible
      ? { left: 120, top: 40, width: 820, height: 760, right: 940, bottom: 800 }
      : { left: 120, top: 40, width: 0, height: 0, right: 120, bottom: 40 }),
    closest: (selector) => (selector === '[data-conversation-scroll]' ? scroll : null),
    querySelector: () => null,
    querySelectorAll: (selector) => (selector === '[data-text-interaction-source]' ? sources : []),
    contains: () => false,
    isConnected: true,
  }
  const document = {
    head,
    createElement: (tag) => { const element = makeElement(''); element.tag = tag; return element },
    querySelector: (selector) => (selector === '[data-shell-overlay]' ? layer : null),
    querySelectorAll: (selector) => (selector === '[data-conversation-session]' ? [root] : []),
    addEventListener() {},
    removeEventListener() {},
  }

  const React = {
    createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat(9) }),
    useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
    useRef: (value) => ({ current: value }),
    useEffect: () => {},
    useLayoutEffect: () => {},
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
    useSyncExternalStore: (_subscribe, get) => get(),
  }

  let captured = null
  const window = {
    __ModuleLoader__: { load: (entry) => { captured = entry } },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    getSelection: () => ({ toString: () => '', removeAllRanges() {} }),
    getComputedStyle: () => ({ visibility: 'visible', display: 'block' }),
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    innerWidth: 1440,
    innerHeight: 900,
    open: () => null,
  }

  let askResponse = null
  let lastAskBody = null
  const sandbox = {
    window,
    document,
    console,
    fetch: (url, init) => {
      if (String(url).includes('/api/quick-ask/ask') && askResponse !== null) {
        try { lastAskBody = JSON.parse(init.body) } catch { /* ignore */ }
        return Promise.resolve(askResponse())
      }
      return Promise.resolve(new Response(null, { status: 204 }))
    },
    AbortController,
    TextDecoder,
    Response,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    ResizeObserver: class { observe() {} disconnect() {} },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(SOURCE, sandbox, { filename: 'quick-ask/client.js' })

  check('module registered', captured !== null && captured.id === '@local/quick-ask')
  const mod = captured.factory((id) => {
    if (id === 'react') return React
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return { IconQuestionOutlineRegular: 'IconQuestion' }
    return {}
  })
  check('exports apply', typeof mod.apply === 'function')

  const locale = {
    dictionaries: {},
    register(namespace, dictionaries) { this.dictionaries[namespace] = dictionaries },
    bind: () => (key) => key,
    t: (_namespace, key) => key,
  }
  const menuRegistrations = []
  const openedSessions = []
  const ctx = {
    effect(fn) { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
    get(name) {
      if (name === 'uiWorkspace') return { openSession(id) { openedSessions.push(id) } }
      return undefined
    },
    slots: {
      inject(_name, fn) {
        const result = fn()
        if (result !== null && typeof result?.next === 'function') { for (const _entry of result) { /* drain the keyed icon registrations */ } }
      },
      register(entry, component) { slots.push({ entry, component }); return () => {} },
    },
    locale,
    sessions: { binding: () => undefined },
    inject(_services, callback) {
      callback({
        slots: ctx.slots,
        effect: ctx.effect,
        modelDirectories: { catalog: null },
        contextMenus: {
          register(input) { menuRegistrations.push(input); return () => {} },
          resolve: () => ({ source: { getSnapshot: () => [] }, ready: Promise.resolve(), dispose() {} }),
        },
      })
    },
  }

  mod.apply(ctx)

  check('two overlay entries registered', slots.filter((slot) => slot.entry.name === 'shell.overlay').length === 2)
  const sessionMenu = menuRegistrations.find((entry) => entry.id === 'quick-ask.ask')
  check('session row menu registered', sessionMenu !== undefined && sessionMenu.target === 'session' && sessionMenu.order === 350)
  check('menu icon slot registered', slots.some((slot) => slot.entry.name === 'contextMenu.icon' && slot.entry.key === 'quick-ask.ask'))
  const menuItems = sessionMenu === undefined ? [] : sessionMenu.resolve({ sessionId: 's1' })
  check('menu item is 临时提问 with its icon', menuItems.length === 1
    && menuItems[0].label === 'ask.trigger'
    && menuItems[0].icon?.key === 'quick-ask.ask')
  check('menu stays empty without a session id', sessionMenu !== undefined && sessionMenu.resolve({}).length === 0)
  check('settings section registered', slots.some((slot) => slot.entry.name === 'settings.section'))
  check('stylesheet injected', styles.length === 1 && styles[0].textContent.includes('.qa_card'))

  const cardSlot = slots.find((slot) => slot.entry.id === '@local/quick-ask/card')
  check('card component exists', cardSlot !== undefined)
  const tailSlot = slots.find((slot) => slot.entry.id === '@local/quick-ask/suggest')
  check('turn-tail suggestion slot registered', tailSlot !== undefined
    && tailSlot.entry.name === 'conversation.chat.turnTail'
    && tailSlot.entry.order === 60)
  const tailWrapper = tailSlot.component({ turn: undefined, sessionId: undefined, t: (key) => key })
  const looseActions = { setDraft() {} }
  const forwardedTail = tailSlot.component({ turn: undefined, sessionId: undefined, t: (key) => key, useInput: () => '', inputActions: looseActions })
  check('turn tail receives the composer input actions', forwardedTail.props.inputActions === looseActions
    && typeof forwardedTail.props.useInput === 'function')
  const tailRendered = typeof tailWrapper?.tag === 'function' ? tailWrapper.tag(tailWrapper.props) : tailWrapper
  check('suggestion tail renders nothing without a turn', tailRendered === null)
  check('quiz row keeps its 你知道吗 label', SOURCE.includes("t('quiz.title')"))

  // 只有最后一轮显示占位与追问；老轮次靠 Chat 快照的 turnOrder 直接跳过。
  const snapshotWith = (last) => ({ timeline: { turnOrder: [1, 2, last] } })
  const latestWrapper = tailSlot.component({
    turn: { turn: 3 }, sessionId: 's1', t: (key) => key,
    useChat: (selector) => selector(snapshotWith(3)),
  })
  const latestRendered = typeof latestWrapper?.tag === 'function' ? latestWrapper.tag(latestWrapper.props) : latestWrapper
  const staleWrapper = tailSlot.component({
    turn: { turn: 2 }, sessionId: 's1', t: (key) => key,
    useChat: (selector) => selector(snapshotWith(3)),
  })
  const staleRendered = typeof staleWrapper?.tag === 'function' ? staleWrapper.tag(staleWrapper.props) : staleWrapper
  const latestNodes = []
  walk(latestRendered, (node) => latestNodes.push(node))
  check('latest turn shows the loading placeholder', textOf(latestRendered).includes('suggest.loading'))
  check('placeholder is a muted hint, not a chip', latestNodes.some((node) => node.props?.className === 'qa_sgHint qa_sgLoading'))
  check('an older turn never shows the placeholder', staleRendered === null)

  // 正在跑的轮次也出现在 turnOrder 里：应跳过它，认最后一个已结束的轮次。
  const openSnapshot = { timeline: { turnOrder: [1, 2, 3], turns: new Map([[2, { status: 'closed' }], [3, { status: 'open' }]]) } }
  const openLatestWrapper = tailSlot.component({
    turn: { turn: 2 }, sessionId: 's1', t: (key) => key,
    useChat: (selector) => selector(openSnapshot),
  })
  const openLatestRendered = typeof openLatestWrapper?.tag === 'function' ? openLatestWrapper.tag(openLatestWrapper.props) : openLatestWrapper
  const runningWrapper = tailSlot.component({
    turn: { turn: 3 }, sessionId: 's1', t: (key) => key,
    useChat: (selector) => selector(openSnapshot),
  })
  const runningRendered = typeof runningWrapper?.tag === 'function' ? runningWrapper.tag(runningWrapper.props) : runningWrapper
  check('a running turn does not hide the last finished turn placeholder', textOf(openLatestRendered).includes('suggest.loading'))
  check('the running turn itself has no placeholder', runningRendered === null)

  askResponse = () => {
    const body = [
      JSON.stringify({ type: 'delta', text: '先' }),
      JSON.stringify({ type: 'delta', text: '答这个' }),
      JSON.stringify({ type: 'done' }),
    ].join('\n') + '\n'
    return {
      ok: true,
      status: 200,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(body))
          controller.close()
        },
      }),
    }
  }

  mod.__test.openCard(ctx, 's1', '引用的原文', '门禁那段话的前文')
  const state = mod.__test.snapshot()
  check('card opened for session', state.cards.has('s1') && state.cards.get('s1').quote === '引用的原文')
  check('card keeps the conversation context', state.cards.get('s1').context === '门禁那段话的前文')

  let tree = cardSlot.component({ t: (key) => key })
  if (tree !== null && typeof tree.tag === 'function') tree = tree.tag(tree.props)
  const nodes = []
  walk(tree, (node) => nodes.push(node))
  const card = nodes.find((node) => node.props?.className === 'qa_card')
  check('card renders for the visible session', card !== undefined)
  check('card keeps the quote', textOf(tree).includes('“引用的原文”'))
  check('card is titled 临时会话', nodes.some((node) => node.props?.className === 'qa_title' && node.children?.includes('ask.title')))
  check('quote no longer carries its own remove button', nodes.every((node) => node.props?.className !== 'qa_qx'))
  check('close lives in the title bar', nodes.some((node) => node.props?.className === 'qa_x'))
  check('pending quote sits in the composer', nodes.some((node) => node.props?.className === 'qa_pending')
    && nodes.some((node) => node.props?.className === 'qa_compose'))
  const quoteRow = nodes.find((node) => node.props?.className === 'qa_quote')
  check('context starts folded under the quote row', quoteRow !== undefined
    && !nodes.some((node) => node.props?.className === 'qa_contextText')
    && !textOf(tree).includes('门禁那段话的前文'))
  check('quote row is the control, no separate button', nodes.every((node) => node.props?.className !== 'qa_qctx'))

  quoteRow.props.onClick()
  let openedTree = cardSlot.component({ t: (key) => key })
  if (openedTree !== null && typeof openedTree.tag === 'function') openedTree = openedTree.tag(openedTree.props)
  const openedNodes = []
  walk(openedTree, (node) => openedNodes.push(node))
  check('clicking the quote row reveals the context', textOf(openedTree).includes('门禁那段话的前文')
    && openedNodes.some((node) => node.props?.className === 'qa_contextText'))

  openedNodes.find((node) => node.props?.className === 'qa_quote').props.onClick()
  let foldedTree = cardSlot.component({ t: (key) => key })
  if (foldedTree !== null && typeof foldedTree.tag === 'function') foldedTree = foldedTree.tag(foldedTree.props)
  check('clicking again folds it back', !textOf(foldedTree).includes('门禁那段话的前文'))

  const markdown = mod.__test.renderMarkdown('**粗体**\n\n```js\nlet a = 1\n```\n\n- 一\n- 二')
  const markdownNodes = []
  walk(markdown, (node) => markdownNodes.push(node))
  check('markdown renders bold', markdownNodes.some((node) => node.tag === 'strong'))
  check('markdown renders code block', markdownNodes.some((node) => node.tag === 'pre'))
  check('markdown renders list', markdownNodes.some((node) => node.tag === 'ul'))

  let selectedText = '  引用的原文  '
  window.getSelection = () => ({ toString: () => selectedText, rangeCount: 0, getRangeAt: () => null, removeAllRanges() {} })
  const surfaceLike = { closest: (selector) => (selector === '[data-conversation-session]' ? root : null) }
  const pressed = mod.__test.triggerContext(surfaceLike)
  check('press reads the selection and its session', pressed !== null && pressed.text === '引用的原文' && pressed.sessionId === 's1')
  selectedText = ''
  check('press is inert without a selection', mod.__test.triggerContext(surfaceLike) === null)

  const previousMessage = { innerText: '上一段在讲权限检查。', closest: (selector) => (selector === '[data-conversation-session]' ? root : null) }
  const sourceMessage = {
    innerText: '门禁是项目里的审批关卡，超过预算就要走它。',
    closest: (selector) => (selector === '[data-text-interaction-source]' ? sourceMessage : (selector === '[data-conversation-session]' ? root : null)),
  }
  sources = [previousMessage, sourceMessage]
  selectedText = '门禁'
  window.getSelection = () => ({
    toString: () => selectedText,
    rangeCount: 1,
    getRangeAt: () => ({ startContainer: { nodeType: 3, parentElement: sourceMessage } }),
    removeAllRanges() {},
  })
  const contextual = mod.__test.triggerContext(surfaceLike)
  check('press carries the quoted message and what came before it', contextual !== null
    && contextual.text === '门禁'
    && contextual.context.includes('上一段在讲权限检查')
    && contextual.context.includes('门禁是项目里的审批关卡'))
  window.getSelection = () => ({ toString: () => selectedText, rangeCount: 0, getRangeAt: () => null, removeAllRanges() {} })

  const beside = mod.__test.pillPlacement({ left: 0, top: 0, width: 1440, height: 900 }, { left: 600, top: 200, right: 700, bottom: 230, width: 100, height: 30 }, 84, 27)
  check('pill sits beside the quote bar', beside !== null && beside.left === 706 && beside.top === 200)
  const below = mod.__test.pillPlacement({ left: 0, top: 0, width: 800, height: 900 }, { left: 700, top: 200, right: 795, bottom: 230, width: 95, height: 30 }, 84, 27)
  check('pill falls under the bar at the edge', below !== null && below.left === 700 && below.top === 236)
  const offscreen = mod.__test.pillPlacement({ left: 0, top: 0, width: 800, height: 260 }, { left: 700, top: 200, right: 795, bottom: 230, width: 95, height: 30 }, 84, 27)
  check('pill hides when there is no room', offscreen === null)

  mod.__test.patchCard('s1', { draft: '这是什么意思？' })
  await mod.__test.send('s1')
  const asked = mod.__test.snapshot().cards.get('s1')
  check('streamed answer lands in the thread', asked.thread.length === 2 && asked.thread[1].text === '先答这个')
  check('context rides with the ask', lastAskBody !== null && lastAskBody.context === '门禁那段话的前文')
  check('first question owns the quote and context', asked.thread[0].quote === '引用的原文'
    && asked.thread[0].context === '门禁那段话的前文')

  let afterTree = cardSlot.component({ t: (key) => key })
  if (afterTree !== null && typeof afterTree.tag === 'function') afterTree = afterTree.tag(afterTree.props)
  const afterNodes = []
  walk(afterTree, (node) => afterNodes.push(node))
  check('quote leaves the composer once asked', !afterNodes.some((node) => node.props?.className === 'qa_quote')
    && !afterNodes.some((node) => node.props?.className === 'qa_pending'))
  check('quote lives inside the question bubble', afterNodes.some((node) => typeof node.props?.className === 'string' && node.props.className.includes('qa_uRich'))
    && textOf(afterTree).includes('“引用的原文”'))
  const firstGroup = afterNodes.find((node) => node.props?.className === 'qa_uGroup')
  check('question bubble keeps its own right-aligned group', firstGroup !== undefined
    && firstGroup.children[0].props.className.includes('qa_uRich'))
  firstGroup.children[0].props.onClick()
  let grownTree = cardSlot.component({ t: (key) => key })
  if (grownTree !== null && typeof grownTree.tag === 'function') grownTree = grownTree.tag(grownTree.props)
  const grownNodes = []
  walk(grownTree, (node) => grownNodes.push(node))
  const grownGroup = grownNodes.find((node) => node.props?.className === 'qa_uGroup')
  check('context opens under the bubble without replacing it', grownGroup !== undefined
    && grownGroup.children.length === 2
    && grownGroup.children[0].props.className.includes('qa_uRich')
    && grownGroup.children[1].props.className === 'qa_uCtx')
  mod.__test.patchCard('s1', { contextOpen: false })
  check('busy clears after done', asked.busy === false && asked.error === null)

  askResponse = () => ({ ok: false, status: 409, json: async () => ({ error: '没有可用的模型，请先在设置里选一个' }) })
  mod.__test.patchCard('s1', { draft: '再问一次' })
  await mod.__test.send('s1')
  const failed = mod.__test.snapshot().cards.get('s1')
  check('route refusal surfaces in the card', failed.error === '没有可用的模型，请先在设置里选一个' && failed.busy === false)

  sessionVisible = false
  const hiddenTree = cardSlot.component({ t: (key) => key })
  const hidden = hiddenTree !== null && typeof hiddenTree.tag === 'function' ? hiddenTree.tag(hiddenTree.props) : hiddenTree
  check('card hides when its session is not on screen', hidden === null)

  sessionVisible = true
  const restored = cardSlot.component({ t: (key) => key })
  check('card returns when the session comes back', restored !== null)

  mod.__test.closeCard('s1')
  check('closing drops the thread', mod.__test.snapshot().cards.get('s1') === undefined)

  // ---- 「我想知道」：引用只喂给模型，不在浮窗里显示出来 -------------------
  const suggestedBody = [
    JSON.stringify({ type: 'delta', text: '因为那是上一轮。' }),
    JSON.stringify({ type: 'done' }),
  ].join('\n') + '\n'
  askResponse = () => ({
    ok: true,
    status: 200,
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(suggestedBody))
        controller.close()
      },
    }),
  })
  await mod.__test.askSuggestion(ctx, 's1', '上一轮回答的原文', '为什么说这样算修好？')
  const suggested = mod.__test.snapshot().cards.get('s1')
  check('suggestion ask still carries the answer as quote', lastAskBody?.quote === '上一轮回答的原文')
  check('suggestion ask keeps the question as the visible message', lastAskBody?.messages.length === 1
    && lastAskBody.messages[0].text === '为什么说这样算修好？')
  check('suggestion card remembers to hide the quote', suggested.hideQuote === true
    && suggested.thread[0].quote === '上一轮回答的原文')
  let suggestedTree = cardSlot.component({ t: (key) => key })
  if (suggestedTree !== null && typeof suggestedTree.tag === 'function') suggestedTree = suggestedTree.tag(suggestedTree.props)
  check('suggestion ask hides the quoted answer from the bubble', !textOf(suggestedTree).includes('上一轮回答的原文')
    && !textOf(suggestedTree).includes('“上一轮回答的原文”'))
  check('suggestion ask shows the question bubble without a quote block', textOf(suggestedTree).includes('为什么说这样算修好？')
    && !textOf(suggestedTree).includes('“'))
  mod.__test.closeCard('s1')

  // ---- 「继续推进」：把问句塞进主输入框，不发送 -----------------------------
  const beforePaste = lastAskBody
  const drafts = []
  const composer = { setDraft: (text) => drafts.push(text) }
  check('a suggestion goes into an empty composer', mod.__test.pasteSuggestion(composer, '', '为什么说这样算修好？') === true
    && drafts.at(-1) === '为什么说这样算修好？')
  check('a suggestion appends to an existing draft', mod.__test.pasteSuggestion(composer, '已经在写的草稿\n', '另一句问题？') === true
    && drafts.at(-1) === '已经在写的草稿\n另一句问题？')
  check('pasting a suggestion does not send it', lastAskBody === beforePaste)
  check('pasting a suggestion without input actions is a no-op', mod.__test.pasteSuggestion(undefined, '', 'x') === false)
  check('the third row is 我想知道', SOURCE.includes("t('wonder.title')") && SOURCE.includes('qa_sgWonder'))
  check('the first row is 继续推进', SOURCE.includes("'suggest.title': '继续推进'"))

  // ---- whole-session mode -------------------------------------------------
  menuItems[0].run()
  const sessionCard = mod.__test.snapshot().cards.get('s1')
  check('menu opens a session-scope card', sessionCard !== undefined
    && sessionCard.scope === 'session'
    && sessionCard.quote === '')

  let sessionTree = cardSlot.component({ t: (key) => key })
  if (sessionTree !== null && typeof sessionTree.tag === 'function') sessionTree = sessionTree.tag(sessionTree.props)
  const sessionNodes = []
  walk(sessionTree, (node) => sessionNodes.push(node))
  check('session card renders without a quote row', sessionNodes.some((node) => node.props?.className === 'qa_card')
    && !sessionNodes.some((node) => node.props?.className === 'qa_quote'))

  const sessionBody = [
    JSON.stringify({ type: 'delta', text: '这个会话' }),
    JSON.stringify({ type: 'delta', text: '在改插件。' }),
    JSON.stringify({ type: 'done' }),
  ].join('\n') + '\n'
  askResponse = () => ({
    ok: true,
    status: 200,
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(sessionBody))
        controller.close()
      },
    }),
  })
  mod.__test.patchCard('s1', { draft: '这个会话在做什么？' })
  await mod.__test.send('s1')
  check('session ask carries its scope and no quote', lastAskBody !== null
    && lastAskBody.scope === 'session'
    && lastAskBody.quote === '')
  check('session answer lands in the thread', mod.__test.snapshot().cards.get('s1').thread.length === 2
    && mod.__test.snapshot().cards.get('s1').thread[1].text === '这个会话在改插件。')

  mod.__test.closeCard('s1')
  check('closing drops the session thread', mod.__test.snapshot().cards.get('s1') === undefined)

  // ---- 判卷模式 ----
  mod.__test.openQuiz(ctx, 's1', '那段回答正文', '它为什么这么设计？')
  const quizState = mod.__test.snapshot().cards.get('s1')
  check('quiz opens in quiz scope', quizState?.scope === 'quiz')
  check('quiz keeps the question', quizState?.question === '它为什么这么设计？')
  check('quiz puts the question in the thread', quizState?.thread.length === 1
    && quizState.thread[0].role === 'assistant'
    && quizState.thread[0].quiz === true
    && quizState.thread[0].text === '它为什么这么设计？')

  let quizTree = cardSlot.component({ t: (key) => key })
  if (quizTree !== null && typeof quizTree.tag === 'function') quizTree = quizTree.tag(quizTree.props)
  const quizNodes = []
  walk(quizTree, (node) => quizNodes.push(node))
  check('quiz card is titled 自测', quizNodes.some((node) => node.props?.className === 'qa_title' && node.children?.includes('quiz.card')))
  check('quiz shows the question', textOf(quizTree).includes('它为什么这么设计？'))

  mod.__test.patchCard('s1', { draft: '因为要隔离状态' })
  await mod.__test.send('s1')
  check('quiz ask carries its scope', lastAskBody?.scope === 'quiz')
  check('quiz ask carries the question', lastAskBody?.question === '它为什么这么设计？')
  check('quiz ask sends only the answer', lastAskBody?.messages.length === 1
    && lastAskBody.messages[0].role === 'user'
    && lastAskBody.messages[0].text === '因为要隔离状态')
  mod.__test.closeCard('s1')

  mod.__test.openSessionCard(ctx, 's2')
  check('menu reveals another session before opening its card', openedSessions.includes('s2')
    && mod.__test.snapshot().cards.get('s2')?.scope === 'session')

  if (fs.existsSync(APP_ASAR)) {
    try {
      const read = asarReader(APP_ASAR)
      const chat = read('dsh/node_modules/@deepseek-ai/dsh-client-ui-chat/lib/client.js')
      const conversation = read('dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js')
      const quotes = read('dsh/node_modules/@deepseek-ai/dsh-message-quotes/lib/client.js')
      check('quote surface still published', chat !== null && chat.includes('data-text-interaction-surface'))
      check('surface still keyed by the active interaction', chat !== null
        && /entryKey:\s*textInteraction\.active\.id/.test(chat))
      check('conversation still marks its session', conversation !== null && conversation.includes('data-conversation-session'))
      check('quote bar still keyed "quote"', quotes !== null
        && quotes.includes('conversation.chat.text-interaction')
        && /key:\s*[`"']quote[`"']/.test(quotes))
    } catch (error) {
      check('asar contract readable', false, String(error))
    }
  } else {
    console.log('skip asar contract check (app not at the default path)')
  }

  console.log(failures === 0 ? '\nall client checks passed' : `\n${failures} client check(s) failed`)
  process.exit(failures === 0 ? 0 : 1)
}

main().catch((error) => { console.error(error); process.exit(1) })
