// Browser half of Live Summary (实时总结).
//
// One surface: a small draggable card floating in the right gutter of the
// conversation. It is opened from a session-row context-menu entry and belongs
// to that session — switching away hides it, switching back restores it,
// closing it drops it.
//
// Preview stage: the card is driven by MOCK content so the look and the
// interactions can be judged before the summariser exists. The data path will
// be replaced by a host route; the layout, store and menu entry stay.

window.__ModuleLoader__.load({
  id: '@local/live-summary',
  factory(require) {
    const React = require('react')
    const { useEffect, useRef, useState, useSyncExternalStore } = React
    const h = React.createElement

    const NS = 'liveSummary'
    const LOG = '[live-summary]'
    const LAYER = '[data-shell-overlay]'
    const CONV = '[data-conversation-session]'
    const POS_KEY = 'liveSummary.pos.v1'
    const LOG_URL = '/api/live-summary/log'

    const WIDTH = 336
    const GAP = 16
    const REFRESH_MS = 700
    const REFRESH_EVERY = 30_000

    const zh = {
      'menu.open': '实时总结',
      'card.title': '实时总结',
      'section.now': '现在在做什么',
      'section.done': '已完成',
      'section.block': '卡点',
      'state.running': '运行中',
      'state.loading': '更新中…',
      'state.idle': '已空闲 {n} 分钟',
      'none': '暂无',
      'refresh': '立刻更新',
      'foot.next': '{n} 秒后更新',
      'foot.lastUpdate': '上次更新 {time}',
      'close': '关闭',
      'openFailed': '这个会话打不开（已归档的会话不能总结）',
    }
    const en = {
      'menu.open': 'Live summary',
      'card.title': 'Live summary',
      'section.now': 'Doing now',
      'section.done': 'Done',
      'section.block': 'Stuck',
      'state.running': 'Running',
      'state.loading': 'Updating…',
      'state.idle': 'Idle {n} min',
      'none': 'None',
      'refresh': 'Update now',
      'foot.next': '{n}s to update',
      'foot.lastUpdate': 'Updated {time}',
      'close': 'Close',
      'openFailed': 'This session cannot be opened (archived sessions cannot be summarised)',
    }

    const CSS = `
.ls_card{position:absolute;z-index:3;display:flex;flex-direction:column;box-sizing:border-box;
  width:${WIDTH}px;max-height:calc(100% - 24px);border-radius:14px;overflow:hidden;
  border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-2,#fff);
  box-shadow:0 16px 40px rgba(0,0,0,.18);pointer-events:auto;color:var(--dsw-alias-label-primary);
  font:var(--dsw-font-xs-13,13px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif)}
.ls_head{flex:none;display:flex;align-items:flex-start;gap:8px;padding:10px 6px 9px 14px;
  border-bottom:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));
  cursor:grab;user-select:none;-webkit-user-select:none}
.ls_head[data-dragging]{cursor:grabbing}
.ls_titles{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.ls_title{font-size:12.5px;font-weight:600;line-height:1.4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ls_task{font-size:11.5px;line-height:1.4;color:var(--dsw-alias-label-tertiary);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ls_actions{flex:none;display:flex;align-items:center;gap:2px;margin-top:-4px}
.ls_btn{width:28px;height:28px;border:0;border-radius:8px;background:transparent;padding:0;margin:0;
  display:flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary);cursor:pointer}
.ls_btn:hover{background:var(--dsw-alias-fill-tsp-secondary,rgba(0,0,0,.06));color:var(--dsw-alias-label-primary)}
.ls_btn[data-spin] svg{animation:ls_spin .9s linear infinite}
@keyframes ls_spin{to{transform:rotate(360deg)}}
.ls_body{flex:1;min-height:0;overflow:auto;padding:12px 14px;display:flex;flex-direction:column;gap:13px}
.ls_sec{display:flex;flex-direction:column;gap:3px}
.ls_label{font-size:11px;font-weight:600;line-height:1.4;color:var(--dsw-alias-label-tertiary)}
.ls_text{font-size:12.5px;line-height:1.6;color:var(--dsw-alias-label-primary);white-space:pre-wrap;word-break:break-word}
.ls_sec[data-sec=now] .ls_text{font-size:13px}
.ls_list{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:3px}
.ls_item{position:relative;padding-left:12px;font-size:12.5px;line-height:1.6;word-break:break-word}
.ls_item::before{content:'';position:absolute;left:2px;top:.62em;width:4px;height:4px;border-radius:50%;
  background:var(--dsw-alias-label-quaternary,#c2c6cf)}
.ls_none{font-size:12.5px;line-height:1.6;color:var(--dsw-alias-label-tertiary)}
.ls_foot{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;
  padding:7px 14px;border-top:1px solid var(--dsw-alias-border-l1,#0000000d);
  font-size:11px;line-height:1.4;color:var(--dsw-alias-label-tertiary)}
.ls_state{display:flex;align-items:center;gap:5px;min-width:0}
.ls_dot{flex:none;width:6px;height:6px;border-radius:50%;background:#22c55e}
.ls_dot[data-idle]{background:var(--dsw-alias-label-quaternary,#c2c6cf)}
.ls_time{flex:none;font-variant-numeric:tabular-nums}
`

    // ---- preview content ---------------------------------------------------

    const MOCK = {
      task: '把「实时总结」浮窗的前端做出来',
      now: '正在摆浮窗的样式：三段文字、拖拽位置和两个按钮，先让你看个大概。',
      done: [
        '入口定在左栏会话右键菜单',
        '结构定成现在 / 已完成 / 卡点',
        '节奏定成 30 秒一次，空闲不调用',
      ],
      block: '',
    }

    // ---- per-session cards -------------------------------------------------

    const listeners = new Set()
    let state = { cards: new Map(), version: 0 }

    function emit() {
      state = { ...state, version: state.version + 1 }
      for (const listener of listeners) listener()
    }

    function subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }

    function snapshot() {
      return state
    }

    function cardOf(sessionId) {
      return state.cards.get(sessionId) ?? null
    }

    function putCard(sessionId, card) {
      state.cards.set(sessionId, card)
      emit()
    }

    function patchCard(sessionId, patch) {
      const card = state.cards.get(sessionId)
      if (card === undefined) return
      state.cards.set(sessionId, { ...card, ...patch })
      emit()
    }

    function closeCard(sessionId) {
      state.cards.delete(sessionId)
      emit()
      trail('card-close', {})
    }

    /** Preview: pretend one round trip, then re-stamp the time. */
    function refreshCard(sessionId) {
      const card = cardOf(sessionId)
      if (card === null || card.loading) return
      patchCard(sessionId, { loading: true })
      window.setTimeout(() => {
        patchCard(sessionId, { loading: false, updatedAt: Date.now() })
        trail('card-refresh', {})
      }, REFRESH_MS)
    }

    function openSessionCard(ctx, sessionId, notify) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return
      if (cardOf(sessionId) !== null) { refreshCard(sessionId); return }
      putCard(sessionId, { ...MOCK, running: true, loading: false, updatedAt: Date.now() })
      trail('card-open', { sessionId })
      if (conversationOnScreen(sessionId)) return
      try { ctx.get?.('uiWorkspace')?.openSession?.(sessionId) } catch { /* archived or declined */ }
      let tries = 0
      const watch = () => {
        if (cardOf(sessionId) === null) return
        if (conversationOnScreen(sessionId)) return
        tries += 1
        if (tries < 15) { window.setTimeout(watch, 100); return }
        closeCard(sessionId)
        if (typeof notify === 'function') notify(t('openFailed'))
        trail('card-open-failed', { sessionId })
      }
      window.setTimeout(watch, 100)
    }

    // ---- geometry ----------------------------------------------------------

    const t = (key) => zh[key] ?? key

    function readJson(key, fallback) {
      try {
        const raw = window.localStorage.getItem(key)
        if (raw === null) return fallback
        const parsed = JSON.parse(raw)
        return parsed !== null && typeof parsed === 'object' ? parsed : fallback
      } catch {
        return fallback
      }
    }

    function writeJson(key, value) {
      try { window.localStorage.setItem(key, JSON.stringify(value)) } catch { /* storage off */ }
    }

    function readPosition() {
      const position = readJson(POS_KEY, null)
      if (position === null || typeof position.dx !== 'number' || typeof position.dy !== 'number') return { dx: 0, dy: 0 }
      return { dx: position.dx, dy: position.dy }
    }

    function sessionElement(sessionId) {
      let fallback = null
      for (const element of document.querySelectorAll(CONV)) {
        if (element.getAttribute('data-conversation-session') !== sessionId) continue
        const rect = element.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) return element
        fallback ??= element
      }
      return fallback
    }

    function bandOf(sessionId) {
      const root = sessionElement(sessionId)
      if (root === null) return null
      const scroll = root.closest('[data-conversation-scroll]') ?? root.querySelector('[data-conversation-scroll]')
      if (scroll === null) return null
      const rect = scroll.getBoundingClientRect()
      if (rect.width < 200 || rect.height < 160) return null
      const layer = document.querySelector(LAYER)
      if (layer === null) return null
      const frame = layer.getBoundingClientRect()
      return {
        left: rect.left - frame.left,
        top: rect.top - frame.top,
        right: rect.right - frame.left,
        bottom: rect.bottom - frame.top,
        width: rect.width,
        height: rect.height,
        frameW: frame.width,
        frameH: frame.height,
      }
    }

    function clamp(value, low, high) {
      if (high < low) return low
      return Math.min(Math.max(value, low), high)
    }

    function conversationOnScreen(sessionId) {
      for (const element of document.querySelectorAll(CONV)) {
        if (element.getAttribute('data-conversation-session') !== sessionId) continue
        const rect = element.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) return true
      }
      return false
    }

    /** The one card whose conversation is actually on screen right now. */
    function visibleCardSession(cards) {
      for (const element of document.querySelectorAll(CONV)) {
        const id = element.getAttribute('data-conversation-session')
        if (id === null || !cards.has(id)) continue
        const rect = element.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) return id
      }
      return null
    }

    function clockText(at) {
      const date = new Date(at)
      const pad = (value) => String(value).padStart(2, '0')
      return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    }

    // ---- icons -------------------------------------------------------------

    function RefreshIcon() {
      return h('svg', {
        width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round',
      },
      h('path', { d: 'M13.5 8a5.5 5.5 0 1 1-1.7-3.97' }),
      h('path', { d: 'M13.6 2.6v3.5h-3.5' }))
    }

    function CloseIcon() {
      return h('svg', {
        width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round',
      },
      h('path', { d: 'M4 4l8 8' }),
      h('path', { d: 'M12 4l-8 8' }))
    }

    // ---- card --------------------------------------------------------------

    function LiveSummaryCard({ ctx, t: tr }) {
      const snap = useSyncExternalStore(subscribe, snapshot, snapshot)
      const sessionId = visibleCardSession(snap.cards)
      const card = sessionId === null ? null : snap.cards.get(sessionId) ?? null
      const [tick, setTick] = useState(0)
      const [position, setPosition] = useState(readPosition)
      const [dragging, setDragging] = useState(false)
      const dragRef = useRef(null)
      const cardRef = useRef(null)
      const positionRef = useRef(position)
      positionRef.current = position

      useEffect(() => {
        const timer = window.setInterval(() => setTick((value) => value + 1), 300)
        const onResize = () => setTick((value) => value + 1)
        window.addEventListener('resize', onResize)
        return () => {
          window.clearInterval(timer)
          window.removeEventListener('resize', onResize)
        }
      }, [])

      useEffect(() => {
        if (sessionId === null) return
        const timer = window.setInterval(() => {
          const current = cardOf(sessionId)
          if (current === null || current.running !== true || current.loading) return
          if (Date.now() - current.updatedAt >= REFRESH_EVERY) refreshCard(sessionId)
        }, 1000)
        return () => { window.clearInterval(timer) }
      }, [sessionId])

      if (sessionId === null || card === null) return null
      const band = bandOf(sessionId)
      if (band === null) return null

      const width = Math.min(WIDTH, Math.max(260, band.frameW - 24))
      const baseLeft = band.right - width - GAP
      const baseTop = band.top + 16
      const cardHeight = cardRef.current?.offsetHeight || 280
      const left = clamp(baseLeft + position.dx, 8, band.frameW - width - 8)
      const top = clamp(baseTop + position.dy, 8, band.frameH - cardHeight - 8)

      const onHeaderPointerDown = (event) => {
        if (event.button !== 0) return
        if (event.target.closest?.('button, a, input, textarea')) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        dragRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: positionRef.current.dx, dy: positionRef.current.dy }
        setDragging(true)
      }
      const onHeaderPointerMove = (event) => {
        const drag = dragRef.current
        if (drag === null || drag.id !== event.pointerId) return
        const dx = clamp(drag.dx + (event.clientX - drag.x), 8 - baseLeft, band.frameW - width - 8 - baseLeft)
        const dy = clamp(drag.dy + (event.clientY - drag.y), 8 - baseTop, band.frameH - cardHeight - 8 - baseTop)
        setPosition({ dx, dy })
      }
      const onHeaderPointerUp = (event) => {
        const drag = dragRef.current
        if (drag === null || drag.id !== event.pointerId) return
        dragRef.current = null
        setDragging(false)
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
        setPosition((value) => { writeJson(POS_KEY, value); return value })
      }

      const idleMinutes = Math.max(0, Math.floor((Date.now() - card.updatedAt) / 60000))
      const idle = card.running !== true
      const nextIn = Math.max(0, Math.ceil((card.updatedAt + REFRESH_EVERY - Date.now()) / 1000))
      const status = card.loading
        ? tr('state.loading')
        : (idle ? tr('state.idle').replace('{n}', String(idleMinutes)) : tr('state.running'))

      return h('div', {
        ref: cardRef,
        className: 'ls_card',
        style: { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` },
        role: 'dialog',
        'aria-label': tr('card.title'),
        'data-live-summary': '',
        onKeyDown: (event) => {
          if (event.key !== 'Escape') return
          event.stopPropagation()
          closeCard(sessionId)
        },
      },
      h('div', {
        className: 'ls_head',
        'data-dragging': dragging ? '' : undefined,
        onPointerDown: onHeaderPointerDown,
        onPointerMove: onHeaderPointerMove,
        onPointerUp: onHeaderPointerUp,
        onPointerCancel: onHeaderPointerUp,
      },
      h('div', { className: 'ls_titles' },
        h('span', { className: 'ls_title' }, tr('card.title')),
        h('span', { className: 'ls_task', title: card.task }, card.task)),
      h('div', { className: 'ls_actions' },
        h('button', {
          type: 'button',
          className: 'ls_btn',
          'aria-label': tr('refresh'),
          title: tr('refresh'),
          'data-spin': card.loading ? '' : undefined,
          onClick: () => refreshCard(sessionId),
        }, h(RefreshIcon)),
        h('button', {
          type: 'button',
          className: 'ls_btn',
          'aria-label': tr('close'),
          title: tr('close'),
          onClick: () => closeCard(sessionId),
        }, h(CloseIcon)))),
      h('div', { className: 'ls_body' },
        h('div', { className: 'ls_sec', 'data-sec': 'now' },
          h('span', { className: 'ls_label' }, tr('section.now')),
          h('div', { className: 'ls_text' }, card.now)),
        h('div', { className: 'ls_sec', 'data-sec': 'done' },
          h('span', { className: 'ls_label' }, tr('section.done')),
          card.done.length === 0
            ? h('div', { className: 'ls_none' }, tr('none'))
            : h('ul', { className: 'ls_list' },
              card.done.map((item, index) => h('li', { key: `d${index}`, className: 'ls_item' }, item)))),
        h('div', { className: 'ls_sec', 'data-sec': 'block' },
          h('span', { className: 'ls_label' }, tr('section.block')),
          card.block.length === 0
            ? h('div', { className: 'ls_none' }, tr('none'))
            : h('div', { className: 'ls_text' }, card.block))),
      h('div', { className: 'ls_foot' },
        h('span', { className: 'ls_state' },
          h('span', { className: 'ls_dot', 'data-idle': idle ? '' : undefined }),
          h('span', null, status)),
        card.running === true && card.loading !== true
          ? h('span', {
            className: 'ls_time',
            title: tr('foot.lastUpdate').replace('{time}', clockText(card.updatedAt)),
          }, tr('foot.next').replace('{n}', String(nextIn)))
          : null))
    }

    // ---- diagnostics -------------------------------------------------------

    function trail(event, extra = {}) {
      try {
        void fetch(LOG_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ event, ...extra }),
          keepalive: true,
        }).catch(() => {})
      } catch { /* diagnostics only */ }
    }

    // ---- plugin ------------------------------------------------------------

    const api = {
      inject: ['slots', 'locale', 'sessions'],
      apply(ctx) {
        const tr = typeof ctx.locale?.bind === 'function'
          ? ctx.locale.bind(NS)
          : (key) => zh[key] ?? key

        ctx.effect(() => ctx.locale?.register?.(NS, { zh, en }), 'live-summary: dictionaries')

        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.plugin = '@local/live-summary'
          style.textContent = CSS
          document.head.appendChild(style)
          return () => { style.remove() }
        }, 'live-summary: stylesheet')

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: '@local/live-summary/card',
          order: 892,
          locale: NS,
          inject: () => ({}),
        }, (props) => h(LiveSummaryCard, { ctx, t: props.t ?? tr })))

        try {
          ctx.inject(['contextMenus'], (scope) => {
            const menus = scope.contextMenus
            if (menus === undefined || typeof menus.register !== 'function') {
              trail('menu-unavailable', {})
              return
            }
            const effect = typeof scope.effect === 'function' ? scope.effect : ctx.effect
            effect(() => menus.register({
              id: 'live-summary.summary',
              target: 'session',
              order: 351,
              resolve: (target) => {
                const sessionId = target?.sessionId
                if (typeof sessionId !== 'string' || sessionId.length === 0) return []
                return [{
                  id: 'summary',
                  label: tr('menu.open'),
                  run: () => { openSessionCard(ctx, sessionId, menus.notify) },
                }]
              },
            }), 'live-summary: session menu')
            trail('menu-registered', { order: 351 })
          })
        } catch (error) {
          console.error(LOG, 'session menu failed', error)
        }

        trail('client-loaded', {})
        console.log(LOG, 'registered')
      },
    }

    api.__test = { openSessionCard, closeCard, refreshCard, cardOf, snapshot, register: undefined }
    return api
  },
})