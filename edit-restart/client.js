/**
 * edit-restart（修改重发） · Client half
 *
 * 官方 Chat 不对外提供「用户消息操作行」的挂载点，所以这里走 DOM 装饰的路子，
 * 但严格守住两条底线（PITFALLS #6）：
 *   1. 只给「当前会话」的气泡列容器加 class / 属性，绝不往 Chat 里插陌生节点；
 *   2. 编辑框由应用内的独立 React 根渲染；「修改」按钮是纯 DOM 小按钮，都只搬自己渲染的节点。
 *
 * 交互：
 *   1. 每条用户消息的复制行旁边都有「修改」按钮；
 *   2. 点它就地展开编辑框（气泡列竖排：气泡 → 修改 → 复制 → 编辑框 → 标记）；
 *      回车（或点发送）直接落地，改旧消息也一样——不再有二次确认；
 *   3. 点发送：走 Host RPC（action 'resend'）在【同一会话内】追加遮蔽标记，盖住被改消息
 *      及其后的全部内容（与官方 /compact 同一条 surface replace 管线），再追加修改后的
 *      新消息——不 fork、不归档、不切会话，侧栏永远只有一条；被遮内容留在日志里可审计；
 *   4. 改完的会话原地继续跑，界面上旧消息消失、新消息出现。
 *
 * 定位方式：消息 id 取自官方 Chat 节点包装层的 data-chat-node-key
 * （`13:input-message<id>`，id 就是 user/message 事件的 data.id）。DOM 序号只代表
 * 「当前挂载了第几条」，会话一长就会被虚拟列表裁掉；表面被 replace 之后事件顺序也会漂移，
 * 所以定位只用 id，不用序号。
 */

window.__ModuleLoader__.load({
  id: '@local/edit-restart',
  factory(require) {
    const React = require('react')
    const { createRoot } = require('react-dom/client')
    const h = React.createElement

    const NS = 'editRestart'
    const LOG = '[edit-restart]'
    const P = 'dsh-edit-restart'
    const HOST_ATTR = 'data-edit-restart-host'
    const LAYER_ATTR = 'data-edit-restart-layer'
    // React 根容器（真正挂进 DOM 的那一层）与内部卡片是两层节点，两层都要能被识别
    const LAYER_HOST_ATTR = 'data-edit-restart-layer-host'
    const ACTION_ATTR = 'data-edit-restart-action'
    const READY_ATTR = 'data-edit-restart-ready'
    const TARGET_ATTR = 'data-edit-restart-message'
    const CHAT_NODE_KEY_ATTR = 'data-chat-node-key'
    // 官方 conversationContextKey(kind, id) = `${kind.length}:${kind}${id}`；人发消息 kind = input-message
    const INPUT_NODE_KEY = /^\d+:input-message(.+)$/
    const COLUMN_CLASS = `${P}-column`
    // 已移出上下文（被本插件遮蔽）的旧内容：整轮置灰，只做视觉标记，不动 DOM 结构。
    const SHADOW_ATTR = 'data-edit-restart-shadowed'
    const SHADOW_TURN_ATTR = 'data-edit-restart-shadowed-turn'

    const zh = {
      'action': '修改',
      'title': '修改这条消息并重发',
      'cancel': '取消',
      'send': '发送',
      'sending': '正在替换并重发…',
      'needText': '内容不能为空',
      'busy': '会话正在运行，结束后再修改',
      'stale': '找不到这条消息，可能已不在当前记录里',
      'sessionUnavailable': '拿不到这个会话，请稍后重试',
      'timeout': '读取会话超时，请稍后重试',
      'close': '知道了',
      'sendFailed': '重发失败：{message}',
      'shadowed': '已移出上下文（修改重发）',
    }
    const en = {
      'action': 'Edit',
      'title': 'Edit this message and resend',
      'cancel': 'Cancel',
      'send': 'Send',
      'sending': 'Replacing and resending…',
      'needText': 'Message cannot be empty',
      'busy': 'Wait for the session to finish running',
      'stale': 'This message is no longer in the session record',
      'sessionUnavailable': 'This session is not available right now',
      'timeout': 'Reading the session timed out. Try again.',
      'close': 'OK',
      'sendFailed': 'Resend failed: {message}',
      'shadowed': 'No longer in context (edit & resend)',
    }

    /** 正在重发的源会话 id。 */
    const resending = new Set()

    // ---- 官方 DOM 的发现与校验（0.2.1-rc.5 实测结构）----
    // 一条用户消息的真实 DOM：
    //   [class*="_userRow"]（气泡列：竖排 flex、右对齐）
    //     ├─ [class*="_userStack"]（气泡本体：文字/附件）
    //     └─ [class*="_actions"]（操作行：复制等图标按钮）
    // 哈希前缀随版本变，只认类名后缀。
    const tagOf = (node) => String(node?.localName ?? node?.tagName ?? '').toLowerCase()
    const isTag = (node, tag) => !!node && node.nodeType === 1 && tagOf(node) === tag
    const classListOf = (node) => String(node?.getAttribute?.('class') || '').split(/\s+/).filter(Boolean)
    const hasClassLike = (node, suffix) => classListOf(node).some((name) => name.endsWith(suffix))

    /**
     * 认出一条用户消息：气泡列（_userRow）、气泡本体（_userStack）、操作行（含按钮）与按钮列表。
     * 结构对不上一律返回 null，调用方不得装饰。
     */
    function userMessageIn(row) {
      if (!hasClassLike(row, '_userRow')) return null
      let bubble = null
      let actions = null
      for (const child of Array.from(row.children)) {
        // 跳过我们自己的节点：编辑器里也有按钮，否则会被误当成官方操作行
        if (child.hasAttribute(LAYER_ATTR) || child.hasAttribute(LAYER_HOST_ATTR)
          || child.hasAttribute(ACTION_ATTR) || child.querySelector(`[${LAYER_ATTR}]`) !== null) continue
        if (hasClassLike(child, '_userStack') && bubble === null && child.querySelector('button') === null) {
          bubble = child
          continue
        }
        if (actions === null && child.querySelector('button') !== null) actions = child
      }
      if (bubble === null || actions === null) return null
      const buttons = Array.from(actions.querySelectorAll('button'))
      if (buttons.length === 0) return null
      const copyClass = buttons[0].getAttribute('class') || undefined
      return { row, bubble, actions, buttons, copyClass }
    }

    /** 枚举当前会话内容区里每一条用户消息（返回顺序即先后）。 */
    function scanChat(host) {
      const found = []
      for (const node of host.querySelectorAll('div')) {
        if (!hasClassLike(node, '_userRow')) continue
        const hit = userMessageIn(node)
        if (hit !== null) found.push(hit)
      }
      return found
    }

    /** 消息所属会话：取最近的 data-conversation-session 宿主。 */
    const sessionIdOfHost = (host) => {
      const value = host.getAttribute('data-conversation-session')
      return value === null || value === '' ? null : value
    }

    // ---- 会话记录读取（走 client session 正式接口，不解析 DOM 内容） ----
    const isHumanMessage = (event) => !!event && typeof event === 'object'
      && event.type === 'user/message'
      && event.surfaceOp === 'append'
      && event.data?.source?.kind === 'user'

    /** 把可编辑部分拼回文本；附件用占位符表达（编辑器不复制二进制）。 */
    function editableText(content) {
      const parts = []
      for (const block of Array.isArray(content) ? content : []) {
        if (block?.type === 'text' && typeof block.text === 'string' && block.text !== '') parts.push(block.text)
        else if (block?.type === 'image') parts.push('[图片]')
        else if (block?.type === 'file') parts.push(`[文件 ${block.file?.name ?? ''}]`)
      }
      return parts.join('\n\n')
    }

    const entriesOf = (session) => {
      const snapshot = session?.events?.getSnapshot?.()
      const entries = snapshot?.entries
      return Array.isArray(entries) ? entries : []
    }

    /** 兼容两种装载方式：entries 里直接是事件，或包一层 { event }。 */
    const eventOf = (entry) => {
      if (!entry || typeof entry !== 'object') return undefined
      if (typeof entry.type === 'string' && typeof entry.seq === 'number') return entry
      if (entry.event && typeof entry.event.type === 'string') return entry.event
      return undefined
    }

    /**
     * 这条气泡列对应的官方消息 id。id 来自 Chat 节点包装层的 data-chat-node-key，
     * 不依赖「DOM 里当前挂了第几条」——长会话的虚拟列表只挂可见的几行。
     * 乐观回显等没有官方节点键的气泡返回 null，调用方不得给它挂修改按钮。
     */
    function messageIdOf(row) {
      if (!row || typeof row.closest !== 'function') return null
      const wrapper = row.closest(`[${CHAT_NODE_KEY_ATTR}]`)
      const key = wrapper === null ? null : wrapper.getAttribute(CHAT_NODE_KEY_ATTR)
      const match = typeof key === 'string' ? INPUT_NODE_KEY.exec(key) : null
      return match ? match[1] : null
    }

    /** 记录里按消息 id 找人发消息（与挂载顺序、事件先后序号都无关）。 */
    function humanMessageById(entries, messageId) {
      if (typeof messageId !== 'string' || messageId === '') return undefined
      for (const entry of entries) {
        const event = eventOf(entry)
        if (!isHumanMessage(event)) continue
        if (String(event.data?.id ?? '') === messageId) return event
      }
      return undefined
    }

    const PENCIL = 'M9.9 2.6a1.3 1.3 0 0 1 1.85 0l1.65 1.65a1.3 1.3 0 0 1 0 1.85L6.1 13.4l-3.35.7.7-3.35L9.9 2.6Z'
    const CHECK = 'M3.5 8.5l3 3 6-6.5'

    const CSS = [
      // 编辑器在流内展开（就是气泡被替换成输入区），高度随内容长
      // 宽度必须挂在真正参与布局的外层容器上，且只用 px 计算：
      // 百分比会相对于「由内容决定宽度」的父容器求解，等于没给宽度，于是缩成竖条。
      `[${LAYER_HOST_ATTR}]{box-sizing:border-box;align-self:flex-end;
  width:calc(var(--dsh-chat-content-width,748px) * .702);max-width:100%;}`,
      `[${LAYER_ATTR}]{box-sizing:border-box;display:flex;flex-direction:column;gap:6px;
  width:100%;padding:10px 12px 8px;border-radius:var(--dsw-radius-xl,14px);
  background:var(--dsw-specific-bubble,rgba(255,255,255,.06));
  border:1px solid var(--dsw-alias-border-l3,rgba(255,255,255,.14));color:var(--dsw-alias-label-primary,#e8e8ea);}`,
      `[${LAYER_ATTR}][data-error="true"]{position:static;background:transparent;border-color:transparent;padding:0;
  width:100% !important;height:auto !important;left:auto !important;top:auto !important;}`,
      `[${LAYER_ATTR}] textarea{box-sizing:border-box;display:block;width:100%;min-height:44px;resize:none;overflow:hidden;
  border:none;outline:none;background:transparent;color:inherit;font:inherit;
  font-size:var(--dsh-content-font-size,14px);line-height:calc(22px + var(--dsh-content-font-delta,0px));
  white-space:pre-wrap;padding:0;}`,
      `[${LAYER_ATTR}] .${P}-bar{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex:0 0 auto;}`,
      `[${LAYER_ATTR}] .${P}-note{flex:1;min-width:0;font-size:12px;line-height:18px;
  color:var(--dsw-alias-state-error-primary,#f28b82);}`,
      `[${LAYER_ATTR}] .${P}-hint{flex:1;min-width:0;font-size:12px;line-height:18px;
  color:var(--dsw-alias-label-tertiary,#8f8f97);}`,
      `[${LAYER_ATTR}] button{appearance:none;cursor:pointer;font:inherit;font-size:12px;line-height:18px;
  border-radius:999px;padding:4px 12px;border:1px solid transparent;}`,
      `[${LAYER_ATTR}] .${P}-cancel{background:transparent;border-color:var(--dsw-alias-border-l3,rgba(255,255,255,.14));
  color:var(--dsw-alias-label-secondary,#cfcfd4);}`,
      `[${LAYER_ATTR}] .${P}-send{background:var(--dsw-alias-button-primary-fill,#4c8bf5);
  color:var(--dsw-alias-label-primary-foreground,#fff);font-weight:500;}`,
      `[${LAYER_ATTR}] button:disabled{opacity:.5;cursor:default;}`,
      // 「修改」按钮：类名照抄官方复制按钮；拿不到时用下面这套兜底，长得和它一致
      `.${P}-action{appearance:none;-webkit-appearance:none;background:0 0;border:0;padding:6px;margin:0;
  display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;cursor:pointer;
  width:calc(28px + var(--dsh-content-font-delta,0px));height:calc(28px + var(--dsh-content-font-delta,0px));
  border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-tertiary);font:inherit;line-height:0;}`,
      `.${P}-action:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);}`,
      `.${P}-action svg{width:calc(15px + var(--dsh-content-font-delta,0px));height:calc(15px + var(--dsh-content-font-delta,0px));display:block;}`,
      // 官方对「后面还跟着用户消息」的行把操作行藏到悬停才亮（opacity:0）：
      // 「修改」就在操作行里，于是只有最新一条看得见、点得到。我们装饰过的行直接常亮，
      // 时间 / 复制 / 修改对每条消息都一致可用。
      `[${READY_ATTR}] div:has(> [${ACTION_ATTR}]){opacity:1 !important;transition:none;}`,
      // 已移出上下文的旧内容：降透明度 + 去色，悬停由 title 说明；不隐藏、不删除。
      `[${SHADOW_ATTR}],[${SHADOW_TURN_ATTR}]{opacity:.42;filter:grayscale(1);transition:opacity .15s ease;}`,
    ].join('\n')

    /** 失败提示卡：让"点不动"变成看得见的一句话（不写进 Chat，只借同一个装饰落点）。 */
    function ErrorCard(props) {
      const { t, message, onClose } = props
      return h('div', { [LAYER_ATTR]: '', 'data-active': 'true', 'data-error': 'true' },
        h('div', { className: `${P}-bar`, style: { alignItems: 'center' } },
          h('span', { className: `${P}-note`, style: { flex: '1' } }, message),
          h('button', { type: 'button', className: `${P}-cancel`, onClick: onClose }, t('close'))))
    }

    // ---- 「修改」按钮 ----
    /** 铅笔图标：每条消息一个按钮，按钮与图标都是纯 DOM，不额外占 React 根。 */
    function pencilSvg() {
      const NS = 'http://www.w3.org/2000/svg'
      const svg = document.createElementNS(NS, 'svg')
      svg.setAttribute('width', '15')
      svg.setAttribute('height', '15')
      svg.setAttribute('viewBox', '0 0 16 16')
      svg.setAttribute('fill', 'none')
      svg.setAttribute('aria-hidden', 'true')
      const path = document.createElementNS(NS, 'path')
      path.setAttribute('d', PENCIL)
      path.setAttribute('stroke', 'currentColor')
      path.setAttribute('stroke-width', '1.3')
      path.setAttribute('stroke-linejoin', 'round')
      svg.appendChild(path)
      return svg
    }

    /** 编辑框：回车发送（direct），或点「保存草稿」交给 Host（save）。 */
    function MessageLayer(props) {
      const { t, initial, onClose, onSubmit } = props
      const [text, setText] = React.useState(initial)
      const [error, setError] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const boxRef = React.useRef(null)
      // 原生监听登记 + 最新按键处理器（处理器每次渲染都换，闭包里要拿到最新的 text/busy）
      const listenersRef = React.useRef(null)
      const keyHandlerRef = React.useRef(null)
      const closedRef = React.useRef(false)

      // 输入区随内容长高（不多出滚动条），并自动聚焦到末尾
      const autosize = () => {
        const box = boxRef.current
        if (box === null) return
        box.style.height = 'auto'
        box.style.height = `${Math.min(box.scrollHeight, Math.round(window.innerHeight * 0.42))}px`
      }
      React.useLayoutEffect(() => {
        const box = boxRef.current
        if (box === null) return
        autosize()
        box.focus()
        box.setSelectionRange(box.value.length, box.value.length)
      }, [])
      React.useEffect(() => { autosize() }, [text])

      const cancel = () => {
        if (busy || closedRef.current) return
        closedRef.current = true
        onClose()
      }

      const submit = async () => {
        if (busy || closedRef.current) return
        const next = text.trim()
        if (next === '') {
          setError(t('needText'))
          return
        }
        setBusy(true)
        setError('')
        try {
          const result = await onSubmit(next, 'direct')
          closedRef.current = true
          onClose()
          window.setTimeout(() => { void result }, 0)
        } catch (failure) {
          setBusy(false)
          setError(String(failure?.message ?? failure))
        }
      }

      // 输入法上屏的时间点：只用来识别「刚上屏的同一下回车」，不再用「组合中」布尔标记
      // （标记一旦因为漏掉 compositionend 卡住，之后所有回车都会被当成上屏吞掉）。
      const compositionEndAt = React.useRef(0)

      /**
       * 回车 = 发送；Shift+回车 = 换行。
       *
       * 按键走原生监听（捕获阶段挂在整张卡片上），不走 React 的合成事件：
       * 编辑框嵌在官方消息行里，合成事件要先冒泡到本插件的 React 根，链路上任何一层
       * 被上层截断都会静默失效；原生捕获只要按键进了卡片就一定先到这里。
       */
      const onKeyDown = (event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          event.preventDefault()
          cancel()
          return
        }
        if (event.key !== 'Enter') return
        if (event.target !== boxRef.current) return // 只认输入框里的回车，按钮上的回车交给按钮
        const native = event.nativeEvent ?? event
        // 输入法组合中（Chromium 组合期间的 keydown 一律是 229）：这一下回车是上屏，交给输入法
        if (native.isComposing === true || event.isComposing === true || native.keyCode === 229) {
          diag('enter while composing (left to ime)')
          return
        }
        // Shift+回车 = 换行：不拦，走浏览器默认
        if (event.shiftKey) return
        // 其余回车一律不换行（哪怕这一下不发送）
        event.preventDefault()
        diag('enter', { shift: event.shiftKey === true, sinceCompositionEnd: Date.now() - compositionEndAt.current })
        // 有的输入法先 compositionend、再派发这同一下回车：只吞掉，不发送。
        // 窗口只覆盖「同一下按键的同一次派发」（几毫秒），不是给「上屏后停一下再按回车」用的：
        // 120ms 会把「打完字 100ms 后按回车发送」也吞掉，用户看到的就是按了没反应。
        if (Date.now() - compositionEndAt.current < 50) {
          diag('enter right after composition end (swallowed)')
          return
        }
        submit()
      }
      keyHandlerRef.current = onKeyDown

      /** 卡片节点换掉/卸载时，把原生监听一起搬走。 */
      const bindLayer = React.useCallback((node) => {
        const previous = listenersRef.current
        if (previous !== null && previous.node === node) return
        if (previous !== null) {
          previous.node.removeEventListener('keydown', previous.keydown, true)
          previous.node.removeEventListener('compositionstart', previous.start, true)
          previous.node.removeEventListener('compositionend', previous.end, true)
          listenersRef.current = null
        }
        if (node === null || node === undefined) return
        const keydown = (event) => { keyHandlerRef.current(event) }
        const start = () => { compositionEndAt.current = 0 }
        const end = () => { compositionEndAt.current = Date.now() }
        // 捕获阶段：按键还没落到输入框/按钮时先过这里，不依赖任何冒泡链路
        node.addEventListener('keydown', keydown, true)
        node.addEventListener('compositionstart', start, true)
        node.addEventListener('compositionend', end, true)
        listenersRef.current = { node, keydown, start, end }
      }, [])

      return h('div', { [LAYER_ATTR]: '', 'data-active': 'true', ref: bindLayer },
        h('textarea', {
          ref: boxRef,
          value: text,
          'aria-label': t('title'),
          onChange: (event) => setText(event.target.value),
        }),
        h('div', { className: `${P}-bar` },
          error !== '' ? h('span', { className: `${P}-note` }, error)
            : busy ? h('span', { className: `${P}-hint` }, t('sending')) : null,
          h('button', {
            type: 'button',
            className: `${P}-cancel`,
            'data-edit-restart-mode': 'cancel',
            disabled: busy,
            onClick: cancel,
          }, t('cancel')),
          h('button', {
            type: 'button',
            className: `${P}-send`,
            'data-edit-restart-mode': 'send',
            disabled: busy,
            onClick: submit,
          }, busy ? t('sending') : t('send'))))
    }

    // ---- 诊断：桌面端没有控制台，客户端把面包屑 POST 到 Host 落盘（~/.dsh/storages/edit-restart/client.log） ----
    const diagBuffer = []
    function diag(...parts) {
      const line = parts.map((part) => {
        if (typeof part === 'string') return part
        try { return JSON.stringify(part) } catch (_circular) { return String(part) }
      }).join(' ')
      diagBuffer.push(line)
      if (diagBuffer.length > 40) diagBuffer.splice(0, diagBuffer.length - 40)
      try {
        fetch('/api/edit-restart/rpc', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'log', lines: [line] }),
        }).catch(() => {})
      } catch (_noFetch) { /* 离线时不留痕 */ }
    }
    function describe(el) {
      if (!el) return String(el)
      const cls = String(el.getAttribute?.('class') || '')
      return `${String(el.tagName || '').toLowerCase()}${cls ? '.' + cls.split(/\s+/).filter(Boolean).join('.') : ''}`
    }

    function apply(ctx) {
      const t = ctx.locale.bind(NS)

      const styleEl = document.createElement('style')
      styleEl.dataset.plugin = '@local/edit-restart'
      styleEl.textContent = CSS
      document.head.appendChild(styleEl)

      // 编辑框只有一个 React 根（同一时刻只开一个编辑框）；「修改」按钮每条消息一个，纯 DOM。
      // 装饰落点就是官方气泡列（_userRow）：气泡本体与操作行都在它里面。
      const slotOf = (hit) => hit.row

      const layerEl = document.createElement('div')
      layerEl.setAttribute(LAYER_HOST_ATTR, '')
      const layerRoot = createRoot(layerEl)

      let host = null // 当前内容区
      let sessionId = null // 当前会话
      let current = null // 打开中的编辑框：{ slot, messageId }
      let frame = 0

      const sessionsOf = () => {
        const service = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
        if (!service || typeof service.retain !== 'function') throw new Error('session service is unavailable')
        return service
      }
      /**
       * 在某个会话的作用域里执行操作。
       * 关键：client 端 `using(target, options, fn)` 回调拿到的**不是** Session 对象
       * （官方实现是 retain 出来的 reference），所以这里用 scope(id) 借已保留的作用域上下文，
       * 再用 sessionOf(ctx) 取这个作用域绑定的 Session。
       */
      const withSession = async (id, operation) => {
        const service = sessionsOf()
        const asSession = (candidate) => (candidate && typeof candidate.getSnapshot === 'function'
          && typeof candidate.prompt === 'function' ? candidate : null)
        const viaBinding = () => {
          try {
            const binding = typeof service.binding === 'function' ? service.binding(id) : undefined
            return asSession(binding?.session) ?? asSession(binding)
          } catch (_noBinding) { return null }
        }
        const viaScope = () => {
          try {
            const scoped = typeof service.scope === 'function' ? service.scope(id) : undefined
            if (!scoped) return null
            const fromScope = typeof service.sessionOf === 'function' ? service.sessionOf(scoped) : undefined
            return asSession(fromScope) ?? asSession(scoped)
          } catch (_noScope) { return null }
        }
        const resolve = () => viaBinding() ?? viaScope()
        const immediate = resolve()
        if (immediate) return operation(immediate)
        diag('session not retained yet', id)
        // 作用域还没建立：临时 retain 一次，等它就绪后再取，最后释放。
        const reference = service.retain(id, {})
        try {
          await reference.ready
          for (let attempt = 0; attempt < 20; attempt += 1) {
            const found = resolve()
            if (found) return await operation(found)
            await new Promise((done) => setTimeout(done, 50))
          }
          diag('session binding unavailable', id)
          throw new Error(t('sessionUnavailable'))
        } finally {
          try { reference.release() } catch (_released) { /* already released */ }
        }
      }

      /**
       * 编辑区宽度兜底：CSS 用 --dsh-chat-content-width 算宽（约 525px）；
       * 若该变量在当前装配里没有值，就按气泡列自身宽度取 70% 并给下限，
       * 避免又退回成一条竖高条。
       */
      function applyEditorWidth(layer, row) {
        const base = row && typeof row.getBoundingClientRect === 'function'
          ? row.getBoundingClientRect().width
          : 0
        const computed = typeof window.getComputedStyle === 'function'
          ? parseFloat(window.getComputedStyle(layer).width)
          : NaN
        if (Number.isFinite(computed) && computed >= 240) {
          layer.style.width = ''
          return
        }
        const fallback = Math.max(240, Math.round((base > 0 ? base : 748) * 0.702))
        layer.style.width = `${fallback}px`
        diag('editor width fallback', { base: Math.round(base), fallback })
      }

      function closeEditor() {
        if (current === null) return
        if (current.bubble && current.bubble.isConnected !== false) {
          current.bubble.style.display = current.bubbleDisplay ?? ''
        }
        if (current.error === true) {
          current = null
          layerRoot.render(null)
          layerEl.remove()
          return
        }
        current = null
        layerRoot.render(null)
        layerEl.remove()
      }

      /** 在当前落点显示一张失败卡，替换掉静默失败。 */
      function showError(slot, message) {
        if (!slot) return
        if (current !== null && current.error !== true) return // 已有编辑器开着，别拿错误卡盖掉它
        const hit = hits.get(slot)
        const bubble = hit ? hit.bubble : null
        current = { slot, messageId: slot.getAttribute(TARGET_ATTR), error: true, bubble }
        if (layerEl.parentElement !== slot) slot.appendChild(layerEl)
        layerEl.style.position = 'static'
        layerEl.style.width = '100%'
        layerRoot.render(h(ErrorCard, { t, message, onClose: () => closeEditor() }))
      }

      /** 先问 Host 要这条消息（Host 从当前表面按 id 解析，不依赖 client 的会话绑定）。 */
      async function resolveViaHost(id, messageId) {
        const response = await fetch('/api/edit-restart/rpc', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'resolve', sessionId: id, messageId }),
        })
        const payload = await response.json().catch(() => null)
        if (!payload || payload.ok !== true) throw new Error(String(payload?.error ?? `HTTP ${response.status}`))
        if (payload.found !== true) throw new Error(t('stale'))
        return {
          initial: String(payload.initial ?? ''),
          laterHumans: Number.isSafeInteger(payload.laterHumans) ? payload.laterHumans : null,
        }
      }

      /** 按消息 id 取正文；会话在跑直接拒绝。 */
      async function resolveTarget(id, messageId) {
        try {
          const viaHost = await resolveViaHost(id, messageId)
          diag('resolve via host ok', { messageId })
          return viaHost
        } catch (hostFailure) {
          diag('resolve via host failed, falling back', String(hostFailure?.message ?? hostFailure))
        }
        return withSession(id, async (session) => {
          const snapshot = typeof session.getSnapshot === 'function' ? session.getSnapshot() : null
          if (snapshot && snapshot.running === true) throw new Error(t('busy'))
          let entries = entriesOf(session)
          let event = humanMessageById(entries, messageId)
          if (!isHumanMessage(event) && typeof session.loadThrough === 'function') {
            // 窗口没覆盖到这条消息：按已有起始 seq 往前翻页，最多 40 页。
            for (let page = 0; page < 40 && !isHumanMessage(event); page += 1) {
              const first = entries.length > 0 ? eventOf(entries[0]) : undefined
              const from = typeof first?.seq === 'number' ? first.seq : -1
              if (from <= 0) break
              try { await session.loadThrough(from - 1) } catch (error) {
                console.warn(LOG, 'loadThrough failed', error)
                break
              }
              entries = entriesOf(session)
              event = humanMessageById(entries, messageId)
            }
          }
          if (!isHumanMessage(event)) throw new Error(t('stale'))
          // 客户端窗口不一定覆盖完整表面：算不准这条之后还有几条，按「未知」处理（发送前必须确认）。
          return { initial: editableText(event.data.content), laterHumans: null }
        })
      }

      /**
       * 同会话遮蔽重发：整条链路走 Host RPC（action 'resend'）。
       * Host 追加遮蔽标记盖住被改消息及其后内容，再追加修改后的新消息——
       * 不 fork、不归档、不切会话；成功后界面原地刷新（旧消息消失、新消息出现）。
       */
      async function resend(id, messageId, text) {
        if (resending.has(id)) throw new Error(t('busy'))
        resending.add(id)
        try {
          const response = await fetch('/api/edit-restart/rpc', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'resend', sessionId: id, messageId, text }),
          })
          const payload = await response.json().catch(() => null)
          if (!payload || payload.ok !== true || payload.sent !== true) {
            const message = String(payload?.error ?? `HTTP ${response.status}`)
            diag('resend not ok', { id, messageId, message })
            throw new Error(t('sendFailed').replace('{message}', message))
          }
          diag('resend ok', { id, messageId, shadowedCount: payload.shadowedCount, droppedInbox: payload.droppedInbox })
          // Host 顺手把这一刀遮掉的轮次 / 消息 id 一起带回来：不用再问一次就能置灰。
          mergeShadow(id, payload)
          schedule()
          return id
        } finally {
          resending.delete(id)
        }
      }

      // ---- 已移出上下文的旧内容：把被遮蔽的那几轮置灰 ----
      // 真相在 Host：日志里 edit-restart 遮蔽标记的 sourceEventSeqs 就是被遮的事件序号，
      // 用 assistant/message 的 turn 认整轮、用 user/message 的 data.id 认单条气泡。
      // Client 只持有会话窗口（历史按页加载，窗口里没有旧标记），所以一律问 Host。
      let shadow = { sessionId: null, ids: new Set(), turns: new Set() }
      let shadowPending = null

      /** 合并一次 Host 汇总：同一会话只并集，滚回来的旧内容照样是灰的。 */
      function mergeShadow(id, payload) {
        if (shadow.sessionId !== id) shadow = { sessionId: id, ids: new Set(), turns: new Set() }
        for (const value of Array.isArray(payload?.ids) ? payload.ids : []) shadow.ids.add(String(value))
        for (const value of Array.isArray(payload?.turns) ? payload.turns : []) {
          if (Number.isSafeInteger(value)) shadow.turns.add(value)
        }
      }

      /** 会话切过来时问一次 Host（resend 的响应里也会带同一份汇总，省一次请求）。 */
      function loadShadow(id) {
        if (shadowPending === id) return
        shadowPending = id
        fetch('/api/edit-restart/rpc', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'shadowed', sessionId: id }),
        }).then((response) => response.json()).then((payload) => {
          if (!payload || payload.ok !== true) return
          if (shadow.sessionId !== id) return
          mergeShadow(id, payload)
          diag('shadowed', { id, ids: shadow.ids.size, turns: shadow.turns.size })
          schedule()
        }).catch((error) => {
          diag('shadowed failed', String(error?.message ?? error))
        }).finally(() => {
          if (shadowPending === id) shadowPending = null
        })
      }

      /** 清掉上一轮扫描打的灰：React 会复用节点，属性每次重算，不能只加不减。 */
      function clearShadow(contentHost) {
        for (const el of contentHost.querySelectorAll(`[${SHADOW_TURN_ATTR}]`)) {
          el.removeAttribute(SHADOW_TURN_ATTR)
          if (el.getAttribute('title') === t('shadowed')) el.removeAttribute('title')
        }
        for (const el of contentHost.querySelectorAll(`[${SHADOW_ATTR}]`)) {
          el.removeAttribute(SHADOW_ATTR)
          if (el.getAttribute('title') === t('shadowed')) el.removeAttribute('title')
        }
      }

      /** 整轮置灰：turn 认得出的按轮标，认不出的由 scan 按消息 id 标单条。 */
      function paintShadowTurns(contentHost, sets) {
        if (sets.turns.size === 0) return
        for (const el of contentHost.querySelectorAll('[data-chat-turn]')) {
          const turn = Number(el.getAttribute('data-chat-turn'))
          if (!Number.isSafeInteger(turn) || !sets.turns.has(turn)) continue
          el.setAttribute(SHADOW_TURN_ATTR, '')
          if (!el.hasAttribute('title')) el.setAttribute('title', t('shadowed'))
        }
      }

      /** row → 这条消息的官方零件（气泡本体、操作行、复制按钮类名），scan 时刷新。 */
      const hits = new Map()

      /** 点击序号与在飞请求：晚到的结果不能覆盖更新的状态（否则会把已打开的编辑器盖成错误卡）。 */
      let attemptSeq = 0
      let pendingSlot = null

      async function openEditor(slot, messageId) {
        if (sessionId === null || slot === null) return
        if (current !== null && current.slot === slot) return
        if (pendingSlot === slot) return // 同一位置已有请求在飞，不重复发起
        const id = sessionId
        const attempt = ++attemptSeq
        pendingSlot = slot
        const hit = hits.get(slot)
        const bubble = hit ? hit.bubble : null
        let timer = null
        let target
        try {
          target = await Promise.race([
            resolveTarget(id, messageId),
            new Promise((_resolve, reject) => {
              timer = setTimeout(() => reject(new Error(t('timeout'))), 20000)
            }),
          ])
        } catch (failure) {
          diag('resolveTarget failed', String(failure?.message ?? failure))
          // 已经被更晚的点击取代：这条错误没有意义，丢掉。
          if (attempt === attemptSeq) showError(slot, String(failure?.message ?? failure))
          return
        } finally {
          if (timer !== null) clearTimeout(timer)
          if (pendingSlot === slot) pendingSlot = null
        }
        // 解析期间用户又点了别处：放弃这次结果，避免覆盖新状态。
        if (attempt !== attemptSeq) return
        diag('resolveTarget ok', { messageId })
        closeEditor()
        // 关键：从实时 DOM 里重新找气泡本体（React 可能已经换过节点，缓存的 hits 会指向已卸载的旧节点）
        const liveBubble = Array.from(slot.children).find((child) => hasClassLike(child, '_userStack')
          && child.querySelector('button') === null) ?? null
        current = { slot, messageId, bubble: liveBubble, bubbleDisplay: liveBubble ? liveBubble.style.display : '' }
        if (liveBubble) {
          // 宽度交给 CSS（与气泡同一套公式），所以行内其它元素只受"同一行右对齐"影响，不会横向乱跑。
          liveBubble.style.display = 'none'
          slot.insertBefore(layerEl, liveBubble)
          layerEl.style.width = ''
        } else {
          slot.appendChild(layerEl)
        }
        layerEl.style.position = 'static'
        layerEl.style.width = ''
        applyEditorWidth(layerEl, slot)
        layerRoot.render(h(MessageLayer, {
          t,
          initial: target.initial,
          onClose: () => closeEditor(),
          onSubmit: (text) => resend(id, messageId, text),
        }))
        const chain = []
        let cursor = actionEls.get(slot) ?? slot
        for (let hop = 0; cursor && hop < 4; hop += 1, cursor = cursor.parentElement) chain.push(describe(cursor))
        diag('editor rendered', {
          bubble: describe(liveBubble),
          width: layerEl.style.width,
          buttonChain: chain.join(' < '),
        })
      }

      /** 每条用户消息一个「修改」按钮（挂在官方操作行、复制按钮旁边）。 */
      const actionEls = new Map() // row -> button
      function actionFor(item) {
        let button = actionEls.get(item.row)
        if (!button) {
          button = document.createElement('button')
          button.type = 'button'
          button.setAttribute(ACTION_ATTR, '')
          button.setAttribute('aria-label', t('action'))
          button.title = t('action')
          button.appendChild(pencilSvg())
          /**
           * 按下即认：官方悬停 / 重画时可能整行换节点，click 要求同一节点上按下并抬起，
           * 按钮被换掉就会吞掉点击（表现是「点了没反应」）。pointerdown 一按下就到手。
           */
          const fire = (event) => {
            event?.stopPropagation?.()
            event?.preventDefault?.()
            let row = button.parentElement
            while (row && !hasClassLike(row, '_userRow')) row = row.parentElement
            if (row === null) return
            // 行被 React 整个换过时属性会丢：按官方节点键再解析一次，别静默点空。
            const messageId = row.getAttribute(TARGET_ATTR) ?? messageIdOf(row)
            diag('click', { row: describe(row), messageId })
            if (messageId === null) return
            openEditor(row, messageId).catch((error) => {
              console.warn(LOG, 'open editor failed', error)
              diag('open editor failed (visible)', String(error?.message ?? error))
              showError(row, String(error?.message ?? error))
            })
          }
          button.addEventListener('pointerdown', (event) => {
            if (event.button !== undefined && event.button !== 0) return
            fire(event)
          })
          button.addEventListener('click', fire) // 键盘回车/空格只派发 click
          actionEls.set(item.row, button)
        }
        const wanted = item.copyClass ? `${item.copyClass} ${P}-action` : `${P}-action`
        if (button.className !== wanted) button.className = wanted
        return button
      }

      /** 枚举当前会话的用户消息，把「修改」按钮挂进官方操作行（复制按钮旁边）。 */
      function scan() {
        const contentHost = document.querySelector('[data-conversation-content]')
        const next = contentHost === null ? null : sessionIdOfHost(contentHost)
        const items = contentHost === null ? [] : scanChat(contentHost)
        // 只有能拿到官方消息 id 的气泡才可编辑：乐观回显没有节点键，按序号猜会改错消息。
        const editable = []
        for (const item of items) {
          const messageId = messageIdOf(item.row)
          if (messageId !== null) editable.push({ item, messageId })
        }
        if (contentHost === null || next === null || editable.length === 0) {
          // temporary diag (0.22.7-diag): why did the scan find nothing?
          if (contentHost !== null) {
            const all = Array.from(contentHost.querySelectorAll('div'))
            const rowsLike = all.filter((n) => hasClassLike(n, '_userRow'))
            const suffix = {}
            for (const n of all) {
              for (const c of classListOf(n)) {
                if (c.endsWith('_userRow') || c.endsWith('_userStack') || c.endsWith('_actions') || c.endsWith('_action')) suffix[c] = (suffix[c] || 0) + 1
              }
            }
            const detail = rowsLike.slice(0, 2).map((row) => ({
              children: Array.from(row.children).slice(0, 8).map((c) => ({
                tag: tagOf(c), cls: classListOf(c).join('.').slice(0, 140),
                buttons: c.querySelectorAll('button').length,
                inner: Array.from(c.querySelectorAll('div')).slice(0, 8).map((d) => classListOf(d).join('.') || '(none)'),
                innerBtn: c.querySelectorAll('div button').length,
              })),
              key: (() => { const w = row.closest(`[${CHAT_NODE_KEY_ATTR}]`); return w === null ? null : w.getAttribute(CHAT_NODE_KEY_ATTR) })(),
              parentKey: row.parentElement === null ? null : row.parentElement.getAttribute(CHAT_NODE_KEY_ATTR),
            }))
            report(`diag0.22.7 host=yes session=${next} items=${items.length} editable=${editable.length} allDiv=${all.length} rowsLike=${rowsLike.length} keyEls=${contentHost.querySelectorAll('[data-chat-node-key]').length} suffix=${JSON.stringify(suffix)} detail=${JSON.stringify(detail)}`)
          } else {
            report(`diag0.22.7 host=no content=${document.querySelectorAll('[data-conversation-content]').length} anySentence=${Array.from(document.querySelectorAll('main,section')).length} attrs=${Array.from(new Set(Array.from(document.querySelectorAll('*')).flatMap((n) => Array.from(n.attributes || []).map((a) => a.name)).filter((x) => x.startsWith('data-conversation')))).join(',')}`)
          }
          if (current !== null) closeEditor()
          for (const button of actionEls.values()) button.remove()
          actionEls.clear()
          hits.clear()
          return
        }
        contentHost.setAttribute(HOST_ATTR, '')
        host = contentHost
        hits.clear()
        if (shadow.sessionId !== next) {
          shadow = { sessionId: next, ids: new Set(), turns: new Set() }
          loadShadow(next)
        }
        clearShadow(contentHost)
        paintShadowTurns(contentHost, shadow)
        const liveRows = new Set()
        for (const { item, messageId } of editable) {
          hits.set(item.row, item)
          if (!item.row.hasAttribute(READY_ATTR)) {
            item.row.setAttribute(READY_ATTR, '')
            item.row.classList.add(COLUMN_CLASS)
          }
          item.row.setAttribute(TARGET_ATTR, messageId)
          // 已移出上下文：不再给「修改」（点了只会报“已不在当前会话记录里”），整条降透明度。
          const inShadowTurn = item.row.closest(`[${SHADOW_TURN_ATTR}]`) !== null
          if (inShadowTurn || shadow.ids.has(messageId)) {
            if (!inShadowTurn) {
              item.row.setAttribute(SHADOW_ATTR, '')
              if (!item.row.hasAttribute('title')) item.row.setAttribute('title', t('shadowed'))
            }
            const stale = actionEls.get(item.row)
            if (stale) {
              stale.remove()
              actionEls.delete(item.row)
            }
            liveRows.add(item.row)
            continue
          }
          const button = actionFor(item)
          if (button.parentElement !== item.actions) item.actions.appendChild(button)
          liveRows.add(item.row)
        }
        // 行被 React 换掉或滚出虚拟列表：连同按钮一起清理
        for (const [row, button] of actionEls) {
          if (!liveRows.has(row)) {
            button.remove()
            actionEls.delete(row)
          }
        }
        if (sessionId !== next) {
          if (current !== null) closeEditor()
          sessionId = next
        }
        const shadowTotal = shadow.ids.size + shadow.turns.size
        const painted = shadowTotal > 0
          ? contentHost.querySelectorAll(`[${SHADOW_TURN_ATTR}]`).length + contentHost.querySelectorAll(`[${SHADOW_ATTR}]`).length
          : 0
        report(`scan session=${next} users=${items.length} editable=${editable.length}`
          + `${shadowTotal > 0 ? ` shadowed=${shadow.ids.size}/${shadow.turns.size} painted=${painted}` : ''}`)
        if (current !== null && current.slot.isConnected === false) closeEditor()
      }

      let lastReport = ''
      const report = (text) => {
        if (text === lastReport) return
        lastReport = text
        diag(text)
      }

      const schedule = () => {
        if (frame !== 0) return
        frame = window.requestAnimationFrame(() => {
          frame = 0
          scan()
        })
      }

      const observer = new MutationObserver(schedule)
      observer.observe(document.body, { childList: true, subtree: true })
      diag('boot 0.22.7-diag', `host=${describe(document.querySelector('[data-conversation-content]'))}`, `fetch=${typeof fetch}`)
      scan()

      return () => {
        observer.disconnect()
        if (frame !== 0) window.cancelAnimationFrame(frame)
        layerRoot.unmount()
        for (const button of actionEls.values()) button.remove()
        actionEls.clear()
        layerEl.remove()
        styleEl.remove()
        if (host !== null) host.removeAttribute(HOST_ATTR)
      }
    }

    return {
      inject: ['locale', 'sessions'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'edit-restart: dictionaries')
        ctx.effect(() => apply(ctx), 'edit-restart: chat wiring')
      },
    }
  },
})
