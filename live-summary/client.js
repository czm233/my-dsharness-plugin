window.__ModuleLoader__.load({
  id: '@local/live-summary',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useRef, useState, useSyncExternalStore } = React
    const h = React.createElement

    const NS = 'liveSummary'
    const LAYER = '[data-shell-overlay]'
    const CONV = '[data-conversation-session]'
    const POS_KEY = 'liveSummary.pos.v1'
    const STATE_URL = '/api/live-summary/state'
    const ENABLE_URL = '/api/live-summary/enable'
    const DISABLE_URL = '/api/live-summary/disable'
    const REFRESH_URL = '/api/live-summary/refresh'
    const SETTINGS_URL = '/api/live-summary/settings'
    const LOG_URL = '/api/live-summary/log'

    const WIDTH = 348
    const GAP = 16
    const POLL_MS = 1500

    const zh = {
      'menu.open': '实时总结',
      'card.title': '实时总结',
      'section.now': '现在在做什么',
      'section.done': '已完成',
      'section.block': '卡点',
      'state.running': '运行中',
      'state.loading': '更新中…',
      'state.starting': '正在生成第一份总结…',
      'state.idle': '已空闲 {n} 分钟',
      'state.failed': '总结失败：{msg}',
      'none': '暂无',
      'foot.next': '{n} 秒后更新',
      'refresh': '立刻更新',
      'close': '关闭',
      'openFailed': '这个会话打不开（已归档的会话不能总结）',
      'settings.nav': '实时总结',
      'settings.provider': '渠道',
      'settings.model': '模型',
      'settings.follow': '跟随当前会话',
      'settings.save': '保存',
      'settings.saved': '已保存',
      'settings.loading': '读取中…',
    }
    const en = {
      'menu.open': 'Live summary',
      'card.title': 'Live summary',
      'section.now': 'Doing now',
      'section.done': 'Done',
      'section.block': 'Stuck',
      'state.running': 'Running',
      'state.loading': 'Updating…',
      'state.starting': 'Writing the first summary…',
      'state.idle': 'Idle {n} min',
      'state.failed': 'Summary failed: {msg}',
      'none': 'None',
      'foot.next': '{n}s to update',
      'refresh': 'Update now',
      'close': 'Close',
      'openFailed': 'This session cannot be opened (archived sessions cannot be summarised)',
      'settings.nav': 'Live summary',
      'settings.provider': 'Provider',
      'settings.model': 'Model',
      'settings.follow': 'Follow the session',
      'settings.save': 'Save',
      'settings.saved': 'Saved',
      'settings.loading': 'Loading…',
    }

    const CSS = `
.ls_card{position:absolute;z-index:3;display:flex;flex-direction:column;box-sizing:border-box;
  width:${WIDTH}px;max-height:calc(100% - 24px);border-radius:16px;overflow:hidden;
  border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-2,#fff);
  box-shadow:0 20px 48px rgba(0,0,0,.16),0 2px 6px rgba(0,0,0,.05);pointer-events:auto;
  color:var(--dsw-alias-label-primary);
  font:var(--dsw-font-xs-13,13px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif)}
.ls_head{flex:none;height:40px;display:flex;align-items:center;gap:8px;padding:0 6px 0 14px;
  border-bottom:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.1));
  cursor:grab;user-select:none;-webkit-user-select:none}
.ls_head[data-dragging]{cursor:grabbing}
.ls_title{flex:1;min-width:0;font-size:13.5px;font-weight:600;line-height:1.4;letter-spacing:.01em;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ls_actions{flex:none;display:flex;align-items:center;gap:2px}
.ls_btn{width:28px;height:28px;border:0;border-radius:9px;background:transparent;padding:0;margin:0;
  display:flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary);cursor:pointer;
  transition:background .12s ease,color .12s ease}
.ls_btn:hover{background:var(--dsw-alias-fill-tsp-secondary,rgba(0,0,0,.06));color:var(--dsw-alias-label-primary)}
.ls_btn[data-spin] svg{animation:ls_spin .9s linear infinite}
@keyframes ls_spin{to{transform:rotate(360deg)}}
.ls_body{flex:1;min-height:0;overflow:auto;padding:13px 15px 13px;display:flex;flex-direction:column;gap:15px}
.ls_sec.ls_row{flex-direction:row;align-items:center;gap:9px}
.ls_now{display:flex;flex-direction:column;gap:5px;padding:12px 13px 13px;border-radius:12px;
  background:var(--dsw-alias-fill-tsp-secondary,rgba(0,0,0,.045));
  box-shadow:inset 0 0 0 1px color-mix(in srgb, var(--dsw-alias-state-business-primary,#4d6bfe) 10%, transparent);
  background:color-mix(in srgb, var(--dsw-alias-state-business-primary,#4d6bfe) 8%, transparent)}
.ls_sec{display:flex;flex-direction:column;gap:5px}
.ls_label{font-size:10.5px;font-weight:600;line-height:1.4;letter-spacing:.06em;
  color:var(--dsw-alias-label-tertiary)}
.ls_text{font-size:13px;line-height:1.68;color:var(--dsw-alias-label-primary);white-space:pre-wrap;word-break:break-word}
.ls_list{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:5px}
.ls_item{position:relative;padding-left:17px;font-size:12.5px;line-height:1.6;word-break:break-word;
  color:var(--dsw-alias-label-secondary)}
.ls_item::before{content:'';position:absolute;left:2px;top:.5em;width:8px;height:5px;
  border-left:1.8px solid var(--dsw-alias-label-tertiary,#81858c);
  border-bottom:1.8px solid var(--dsw-alias-label-tertiary,#81858c);
  transform:rotate(-45deg)}
.ls_none{font-size:12.5px;line-height:1.6;color:var(--dsw-alias-label-tertiary)}
.ls_err{font-size:11.5px;line-height:1.5;color:#d24b4b;word-break:break-word}
.ls_foot{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;
  padding:8px 14px;border-top:1px solid var(--dsw-alias-border-l1,#0000000d);
  font-size:11px;line-height:1.4;color:var(--dsw-alias-label-tertiary)}
.ls_state{display:flex;align-items:center;gap:6px;min-width:0}
.ls_dot{position:relative;flex:none;width:7px;height:7px;border-radius:50%;background:#22c55e}
.ls_dot[data-running]{background:var(--dsw-alias-state-business-primary,#4d6bfe)}
.ls_dot[data-running]::after{content:'';position:absolute;inset:-3px;border-radius:50%;
  border:1.5px solid var(--dsw-alias-state-business-primary,#4d6bfe);opacity:.35;
  animation:ls_pulse 1.8s ease-out infinite}
@keyframes ls_pulse{0%{transform:scale(.55);opacity:.45}70%{transform:scale(1.25);opacity:0}100%{opacity:0}}
.ls_time{flex:none;font-variant-numeric:tabular-nums}
.ls_track{position:absolute;left:0;right:0;bottom:0;height:3px;overflow:hidden;
  background:var(--dsw-alias-border-l1,rgba(0,0,0,.05))}
.ls_bar{display:block;height:100%;background:var(--dsw-alias-state-business-primary,#4d6bfe);
  opacity:.8;transition:width .3s linear}
.ls_set{display:flex;flex-direction:column;gap:10px;padding:2px 0}
.ls_setRow{display:flex;align-items:center;gap:10px}
.ls_setLabel{flex:none;width:64px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.ls_setSelect{flex:1;min-width:0;height:28px;font-size:12px;border-radius:6px;padding:0 6px;
  border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-2,#fff);color:inherit}
.ls_setActions{display:flex;align-items:center;gap:10px}
.ls_setSave{height:28px;padding:0 14px;border-radius:6px;border:0;cursor:pointer;
  background:var(--dsw-alias-state-business-primary,#4d6bfe);color:#fff;font-size:12px}
.ls_setSave[disabled]{opacity:.5;cursor:default}
.ls_setNote{font-size:11px;color:var(--dsw-alias-label-tertiary)}
`

    const listeners = new Set()
    let state = { cards: new Map(), version: 0 }
    const enabling = new Set()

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

    function trail(event, extra = {}) {
      try {
        void fetch(LOG_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ event, ...extra }),
          keepalive: true,
        }).catch(() => {})
      } catch {}
    }

    function resolveSessionModel(ctx, sessionId) {
      try {
        const binding = ctx.sessions?.binding?.(sessionId)
        const selection = binding?.session?.projections?.faceOf?.('modelSelection')?.getSnapshot?.()
        const chosen = selection?.next ?? selection?.lastUsed
        if (typeof chosen?.provider === 'string' && typeof chosen?.model === 'string') {
          return { provider: chosen.provider, model: chosen.model }
        }
      } catch {}
      return null
    }

    function closeCard(sessionId) {
      if (cardOf(sessionId) === null) return
      state.cards.delete(sessionId)
      emit()
      void fetch(DISABLE_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId }),
      }).catch(() => {})
      trail('card-close', { sessionId })
    }

    function openSessionCard(ctx, sessionId, notify, tr) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return
      if (cardOf(sessionId) !== null) return
      const model = resolveSessionModel(ctx, sessionId)
      putCard(sessionId, { state: null, pollError: null })
      enabling.add(sessionId)
      void fetch(ENABLE_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, ...(model === null ? {} : model) }),
      }).then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return response.json()
      }).then((data) => {
        if (cardOf(sessionId) !== null && data?.enabled === true) patchCard(sessionId, { state: data })
      }).catch((error) => {
        trail('enable-failed', { sessionId, error: String(error?.message ?? error) })
        if (cardOf(sessionId) !== null) patchCard(sessionId, { pollError: String(error?.message ?? error) })
      }).finally(() => {
        enabling.delete(sessionId)
      })
      trail('card-open', { sessionId })
      if (conversationOnScreen(sessionId)) return
      try { ctx.get?.('uiWorkspace')?.openSession?.(sessionId) } catch {}
      let tries = 0
      const watch = () => {
        if (cardOf(sessionId) === null) return
        if (conversationOnScreen(sessionId)) return
        tries += 1
        if (tries < 15) { window.setTimeout(watch, 100); return }
        closeCard(sessionId)
        if (typeof notify === 'function') notify(tr('openFailed'))
        trail('card-open-failed', { sessionId })
      }
      window.setTimeout(watch, 100)
    }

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
      try { window.localStorage.setItem(key, JSON.stringify(value)) } catch {}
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

    function activeSessionId() {
      for (const element of document.querySelectorAll(CONV)) {
        const id = element.getAttribute('data-conversation-session')
        if (id === null || id.length === 0) continue
        const rect = element.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) return id
      }
      return null
    }

    function visibleCardSession(cards) {
      for (const element of document.querySelectorAll(CONV)) {
        const id = element.getAttribute('data-conversation-session')
        if (id === null || !cards.has(id)) continue
        const rect = element.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) return id
      }
      return null
    }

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

    function RestoreWatcher({ ctx }) {
      useEffect(() => {
        let alive = true
        let last = ''
        const check = async () => {
          const id = activeSessionId()
          if (id === null || id === last) return
          last = id
          if (cardOf(id) !== null) return
          const model = resolveSessionModel(ctx, id)
          const query = new URLSearchParams({ session: id })
          if (model !== null) {
            query.set('provider', model.provider)
            query.set('model', model.model)
          }
          try {
            const response = await fetch(`${STATE_URL}?${query.toString()}`, { headers: { accept: 'application/json' } })
            if (!response.ok) return
            const data = await response.json()
            if (!alive || data?.enabled !== true) return
            if (cardOf(id) === null) putCard(id, { state: data, pollError: null })
          } catch {}
        }
        void check()
        const timer = window.setInterval(() => { void check() }, 1200)
        return () => { alive = false; window.clearInterval(timer) }
      }, [])
      return null
    }

    function LiveSummaryCard({ ctx, t }) {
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
        if (sessionId === null) return undefined
        let alive = true
        let timer = 0
        const poll = async () => {
          if (!alive) return
          const model = resolveSessionModel(ctx, sessionId)
          const query = new URLSearchParams({ session: sessionId })
          if (model !== null) {
            query.set('provider', model.provider)
            query.set('model', model.model)
          }
          try {
            const response = await fetch(`${STATE_URL}?${query.toString()}`, { headers: { accept: 'application/json' } })
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            const data = await response.json()
            if (!alive) return
            if (data?.enabled === false) {
              if (!enabling.has(sessionId)) { closeCard(sessionId); return }
            } else {
              patchCard(sessionId, { state: data, pollError: null })
            }
          } catch (error) {
            if (!alive) return
            patchCard(sessionId, { pollError: String(error?.message ?? error) })
          }
          if (!alive) return
          timer = window.setTimeout(() => { void poll() }, POLL_MS)
        }
        void poll()
        return () => { alive = false; window.clearTimeout(timer) }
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

      const view = card.state
      const running = view?.running === true
      const loading = view?.loading === true
      const error = view?.error ?? card.pollError ?? null
      const updatedAt = Number(view?.updatedAt) || 0
      const nextAt = Number(view?.nextAt) || 0
      const idleMinutes = updatedAt > 0 ? Math.max(0, Math.floor((Date.now() - updatedAt) / 60000)) : 0
      const nextIn = nextAt > 0 ? Math.max(0, Math.ceil((nextAt - Date.now()) / 1000)) : 0
      const status = loading
        ? t('state.loading')
        : (running ? t('state.running') : t('state.idle').replace('{n}', String(idleMinutes)))
      const countdown = running && !loading && nextAt > 0
        ? t('foot.next').replace('{n}', String(nextIn))
        : null
      const intervalSec = Math.max(1, Math.round((Number(view?.interval) || 30000) / 1000))
      const progress = running && !loading && nextAt > 0
        ? Math.min(100, Math.max(0, (nextIn / intervalSec) * 100))
        : null
      const done = Array.isArray(view?.done) ? view.done : []
      const block = typeof view?.block === 'string' ? view.block : ''

      const body = view === null
        ? h('div', { className: 'ls_sec' }, h('div', { className: 'ls_none' }, t('state.starting')))
        : h(React.Fragment, null,
          h('div', { className: 'ls_now', 'data-sec': 'now' },
            h('span', { className: 'ls_label' }, t('section.now')),
            view.now.length > 0
              ? h('div', { className: 'ls_text' }, view.now)
              : h('div', { className: 'ls_none' }, t('none'))),
          done.length === 0
            ? h('div', { className: 'ls_sec ls_row', 'data-sec': 'done' },
              h('span', { className: 'ls_label' }, t('section.done')),
              h('span', { className: 'ls_none' }, t('none')))
            : h('div', { className: 'ls_sec', 'data-sec': 'done' },
              h('span', { className: 'ls_label' }, t('section.done')),
              h('ul', { className: 'ls_list' },
                done.map((item, index) => h('li', { key: `d${index}`, className: 'ls_item' }, item)))),
          block.length === 0
            ? h('div', { className: 'ls_sec ls_row', 'data-sec': 'block' },
              h('span', { className: 'ls_label' }, t('section.block')),
              h('span', { className: 'ls_none' }, t('none')))
            : h('div', { className: 'ls_sec', 'data-sec': 'block' },
              h('span', { className: 'ls_label' }, t('section.block')),
              h('div', { className: 'ls_text' }, block)),
          error !== null
            ? h('div', { className: 'ls_err', title: String(error) }, t('state.failed').replace('{msg}', String(error).slice(0, 80)))
            : null)

      return h('div', {
        ref: cardRef,
        className: 'ls_card',
        style: { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` },
        role: 'dialog',
        'aria-label': t('card.title'),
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
      h('span', { className: 'ls_title' }, t('card.title')),
      h('div', { className: 'ls_actions' },
        h('button', {
          type: 'button',
          className: 'ls_btn',
          'aria-label': t('refresh'),
          title: t('refresh'),
          'data-spin': loading ? '' : undefined,
          onClick: () => {
            void fetch(REFRESH_URL, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ sessionId }),
            }).then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
              .then((data) => {
                if (data?.enabled === true) patchCard(sessionId, { state: data, pollError: null })
              })
              .catch(() => {})
          },
        }, h(RefreshIcon)),
        h('button', {
          type: 'button',
          className: 'ls_btn',
          'aria-label': t('close'),
          title: t('close'),
          onClick: () => closeCard(sessionId),
        }, h(CloseIcon)))),
      h('div', { className: 'ls_body' }, body),
      view === null
        ? null
        : h('div', { className: 'ls_foot' },
          h('span', { className: 'ls_state' },
            h('span', { className: 'ls_dot', 'data-running': running ? '' : undefined }),
            h('span', null, status)),
          countdown === null ? null : h('span', { className: 'ls_time' }, countdown)),
      progress === null
        ? null
        : h('span', { className: 'ls_track' }, h('span', { className: 'ls_bar', style: { width: `${Math.round(progress)}%` } })))
    }

    function LiveSummarySettings({ ctx, t, catalog }) {
      const [form, setForm] = useState(null)
      const [note, setNote] = useState('')
      const [busy, setBusy] = useState(false)

      const store = catalog?.store ?? null
      const subscribeCatalog = useCallback((listener) => (store === null ? () => {} : store.subscribe(listener)), [store])
      const readCatalog = useCallback(() => (store === null ? { status: 'idle', value: null } : store.getSnapshot()), [store])
      const catalogState = useSyncExternalStore(subscribeCatalog, readCatalog, readCatalog)

      useEffect(() => {
        let alive = true
        fetch(SETTINGS_URL, { headers: { accept: 'application/json' } })
          .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
          .then((data) => {
            if (!alive) return
            setForm({ provider: data.provider ?? '', model: data.model ?? '' })
          })
          .catch(() => { if (alive) setForm({ provider: '', model: '' }) })
        try { void catalog?.load?.() } catch {}
        return () => { alive = false }
      }, [catalog])

      const groups = Array.isArray(catalogState?.value?.groups) ? catalogState.value.groups : []
      const provider = form?.provider ?? ''
      const models = groups.find((group) => group.id === provider)?.models ?? []

      const save = async () => {
        if (form === null || busy) return
        setBusy(true)
        setNote('')
        try {
          const response = await fetch(SETTINGS_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ provider: form.provider, model: form.model }),
          })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          setNote(t('settings.saved'))
          trail('settings-save', { provider: form.provider })
        } catch (error) {
          setNote(String(error?.message ?? error))
        } finally {
          setBusy(false)
        }
      }

      if (form === null) return h('div', { className: 'ls_set' }, h('span', { className: 'ls_setNote' }, t('settings.loading')))
      const option = (value, label) => h('option', { key: value, value }, label)
      return h('div', { className: 'ls_set' },
        h('div', { className: 'ls_setRow' },
          h('span', { className: 'ls_setLabel' }, t('settings.provider')),
          h('select', {
            className: 'ls_setSelect',
            value: form.provider,
            onChange: (event) => setForm({ provider: event.target.value, model: '' }),
          },
          option('', t('settings.follow')),
          groups.map((group) => option(group.id, group.name ?? group.id)))),
        h('div', { className: 'ls_setRow' },
          h('span', { className: 'ls_setLabel' }, t('settings.model')),
          h('select', {
            className: 'ls_setSelect',
            value: form.model,
            disabled: form.provider.length === 0,
            onChange: (event) => setForm({ ...form, model: event.target.value }),
          },
          option('', ''),
          models.map((model) => option(model.id, model.name ?? model.id)))),
        h('div', { className: 'ls_setActions' },
          h('button', { type: 'button', className: 'ls_setSave', disabled: busy, onClick: () => { void save() } }, t('settings.save')),
          note.length > 0 ? h('span', { className: 'ls_setNote' }, note) : null))
    }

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
          id: '@local/live-summary/restore',
          order: 891,
          locale: NS,
          inject: () => ({}),
        }, (props) => h(RestoreWatcher, { ctx })))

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
                  run: () => { openSessionCard(ctx, sessionId, menus.notify, tr) },
                }]
              },
            }), 'live-summary: session menu')
            trail('menu-registered', {})
          })
        } catch (error) {
          console.error('[live-summary] session menu failed', error)
        }

        try {
          ctx.inject(['modelDirectories'], (scope) => {
            const catalog = scope.modelDirectories?.catalog ?? null
            scope.slots.inject('settings.section', () => scope.slots.register({
              name: 'settings.section',
              id: 'live-summary',
              order: 64,
              label: () => tr('settings.nav'),
              locale: NS,
            }, (props) => h(LiveSummarySettings, { ctx: scope, t: props.t ?? tr, catalog })))
          })
        } catch (error) {
          console.error('[live-summary] settings section failed', error)
        }

        trail('client-loaded', {})
      },
    }

    api.__test = { openSessionCard, closeCard, cardOf, snapshot, patchCard }
    return api
  },
})
