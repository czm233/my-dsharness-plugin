window.__ModuleLoader__.load({
  id: '@local/live-summary',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useState, useSyncExternalStore } = React
    const h = React.createElement

    const NS = 'liveSummary'
    const STATE_URL = '/api/live-summary/state'
    const ENABLE_URL = '/api/live-summary/enable'
    const DISABLE_URL = '/api/live-summary/disable'
    const REFRESH_URL = '/api/live-summary/refresh'
    const SETTINGS_URL = '/api/live-summary/settings'
    const LOG_URL = '/api/live-summary/log'

    const POLL_MS = 1500
    const IDLE_POLL_MS = 4000
    const TOGGLE_EVENT = 'dsh-live-summary:toggle'

    const zh = {
      'menu.open': '实时总结',
      'menu.close': '关闭实时总结',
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
      'menu.close': 'Turn off live summary',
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
 .ls_body{display:flex;flex-direction:column;gap:12px;padding:2px 6px 5px;
   color:var(--dsw-alias-label-primary);
   font:var(--dsw-font-xxs-12,12px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif)}
 .ls_now{display:flex;flex-direction:column;gap:5px;padding:10px 11px 11px;border-radius:10px;
   background:color-mix(in srgb, var(--dsw-alias-state-business-primary,#4d6bfe) 8%, transparent);
   box-shadow:inset 0 0 0 1px color-mix(in srgb, var(--dsw-alias-state-business-primary,#4d6bfe) 10%, transparent)}
 .ls_sec{display:flex;flex-direction:column;gap:5px}
 .ls_sec.ls_row{flex-direction:row;align-items:center;gap:8px;min-height:18px}
 .ls_label{font-size:10.5px;font-weight:600;line-height:1.4;letter-spacing:.05em;
   color:var(--dsw-alias-label-tertiary)}
 .ls_text{font-size:12.5px;line-height:1.66;color:var(--dsw-alias-label-primary);white-space:pre-wrap;word-break:break-word}
 .ls_list{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:5px}
 .ls_item{position:relative;padding-left:16px;font-size:12px;line-height:1.6;word-break:break-word;
   color:var(--dsw-alias-label-secondary)}
 .ls_item::before{content:'';position:absolute;left:1px;top:.5em;width:7px;height:4px;
   border-left:1.6px solid var(--dsw-alias-label-tertiary,#81858c);
   border-bottom:1.6px solid var(--dsw-alias-label-tertiary,#81858c);
   transform:rotate(-45deg)}
 .ls_none,.ls_placeholder{font-size:12px;line-height:1.6;color:var(--dsw-alias-label-tertiary)}
 .ls_placeholder{padding:2px 2px 6px}
 .ls_err{font-size:11.5px;line-height:1.5;color:#d24b4b;word-break:break-word}
 .ls_foot{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:22px}
 .ls_state{display:flex;align-items:center;gap:6px;min-width:0;font-size:11px;line-height:1.4;
   color:var(--dsw-alias-label-tertiary)}
 .ls_stateText{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
 .ls_dot{position:relative;flex:none;width:6px;height:6px;border-radius:50%;background:#22c55e}
 .ls_dot[data-running]{background:var(--dsw-alias-state-business-primary,#4d6bfe)}
 .ls_dot[data-running]::after{content:'';position:absolute;inset:-3px;border-radius:50%;
   border:1.5px solid var(--dsw-alias-state-business-primary,#4d6bfe);opacity:.35;
   animation:ls_pulse 1.8s ease-out infinite}
 @keyframes ls_pulse{0%{transform:scale(.55);opacity:.45}70%{transform:scale(1.25);opacity:0}100%{opacity:0}}
 .ls_tail{display:flex;align-items:center;gap:4px;min-width:0}
 .ls_time{flex:none;font-size:11px;line-height:1.4;font-variant-numeric:tabular-nums;
   color:var(--dsw-alias-label-tertiary)}
 .ls_btn{flex:none;width:22px;height:22px;border:0;border-radius:7px;background:transparent;padding:0;margin:0;
   display:flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary);cursor:pointer;
   transition:background .12s ease,color .12s ease}
 .ls_btn:hover{background:var(--dsw-alias-fill-tsp-secondary,rgba(0,0,0,.06));color:var(--dsw-alias-label-primary)}
 .ls_btn[data-spin] svg{animation:ls_spin .9s linear infinite}
 @keyframes ls_spin{to{transform:rotate(360deg)}}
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
    const disabling = new Set()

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
      try {
        window.dispatchEvent(new CustomEvent(TOGGLE_EVENT, { detail: { sessionId, on: true } }))
      } catch {}
    }

    function dropCard(sessionId) {
      if (!state.cards.has(sessionId)) return
      state.cards.delete(sessionId)
      emit()
      try {
        window.dispatchEvent(new CustomEvent(TOGGLE_EVENT, { detail: { sessionId, on: false } }))
      } catch {}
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
        if (typeof chosen?.provider === 'string' && typeof chosen.model === 'string') {
          return { provider: chosen.provider, model: chosen.model }
        }
      } catch {}
      return null
    }

    async function readState(ctx, sessionId) {
      const model = resolveSessionModel(ctx, sessionId)
      const query = new URLSearchParams({ session: sessionId })
      if (model !== null) {
        query.set('provider', model.provider)
        query.set('model', model.model)
      }
      const response = await fetch(`${STATE_URL}?${query.toString()}`, { headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return await response.json()
    }

    function conversationOnScreen(sessionId) {
      for (const element of document.querySelectorAll('[data-conversation-session]')) {
        if (element.getAttribute('data-conversation-session') !== sessionId) continue
        const rect = element.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) return true
      }
      return false
    }

    function openSessionPanel(ctx, sessionId, notify, tr) {
      const show = () => {
        let tries = 0
        const step = () => {
          if (conversationOnScreen(sessionId)) {
            const toggle = document.getElementById(`dsh-session-panel-toggle-${sessionId}`)
            if (toggle !== null) {
              if (toggle.getAttribute('aria-expanded') !== 'true') toggle.click()
              return
            }
          }
          tries += 1
          if (tries > 20) {
            if (typeof notify === 'function') notify(tr('openFailed'))
            trail('panel-open-failed', { sessionId })
            return
          }
          window.setTimeout(step, 100)
        }
        step()
      }
      if (conversationOnScreen(sessionId)) { show(); return }
      try { ctx.get?.('uiWorkspace')?.openSession?.(sessionId) } catch {}
      window.setTimeout(show, 100)
    }

    function disableSession(sessionId) {
      dropCard(sessionId)
      disabling.add(sessionId)
      void fetch(DISABLE_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId }),
      }).catch(() => {}).finally(() => { disabling.delete(sessionId) })
      trail('card-close', { sessionId })
    }

    function enableSession(ctx, sessionId, notify, tr) {
      if (cardOf(sessionId) !== null) return
      const model = resolveSessionModel(ctx, sessionId)
      enabling.add(sessionId)
      putCard(sessionId, { state: null, pollError: null })
      void fetch(ENABLE_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, ...(model === null ? {} : model) }),
      }).then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return response.json()
      }).then((data) => {
        if (data?.enabled === true) {
          if (cardOf(sessionId) !== null) patchCard(sessionId, { state: data, pollError: null })
        } else {
          dropCard(sessionId)
        }
      }).catch((error) => {
        const message = String(error?.message ?? error)
        trail('enable-failed', { sessionId, error: message })
        dropCard(sessionId)
        if (typeof notify === 'function') notify(tr('state.failed').replace('{msg}', message.slice(0, 80)))
      }).finally(() => {
        enabling.delete(sessionId)
      })
      trail('card-open', { sessionId })
      openSessionPanel(ctx, sessionId, notify, tr)
    }

    async function toggleSession(ctx, sessionId, notify, tr) {
      let current = null
      try { current = await readState(ctx, sessionId) } catch {}
      if (current?.enabled === true) disableSession(sessionId)
      else enableSession(ctx, sessionId, notify, tr)
    }

    function RefreshIcon() {
      return h('svg', {
        width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round',
      },
      h('path', { d: 'M13.5 8a5.5 5.5 0 1 1-1.7-3.97' }),
      h('path', { d: 'M13.6 2.6v3.5h-3.5' }))
    }

    function LiveSummarySection({ ctx, sessionId, t }) {
      const snap = useSyncExternalStore(subscribe, snapshot, snapshot)
      const card = snap.cards.get(sessionId) ?? null
      const [tick, setTick] = useState(0)
      const active = card !== null

      useEffect(() => {
        const timer = window.setInterval(() => setTick((value) => value + 1), 300)
        return () => { window.clearInterval(timer) }
      }, [])

      useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId.length === 0) return undefined
        if (active) return undefined
        let alive = true
        let timer = 0
        const check = async () => {
          try {
            const data = await readState(ctx, sessionId)
            if (!alive) return
            if (data?.enabled === true && !disabling.has(sessionId)) {
              if (cardOf(sessionId) === null) putCard(sessionId, { state: data, pollError: null })
              return
            }
          } catch {}
          if (alive) timer = window.setTimeout(() => { void check() }, IDLE_POLL_MS)
        }
        void check()
        return () => { alive = false; window.clearTimeout(timer) }
      }, [sessionId, active])

      useEffect(() => {
        if (!active) return undefined
        if (typeof sessionId !== 'string' || sessionId.length === 0) return undefined
        let alive = true
        let timer = 0
        const poll = async () => {
          try {
            const data = await readState(ctx, sessionId)
            if (!alive) return
            if (data?.enabled === true) {
              patchCard(sessionId, { state: data, pollError: null })
            } else if (!enabling.has(sessionId)) {
              dropCard(sessionId)
              return
            }
          } catch (error) {
            if (!alive) return
            patchCard(sessionId, { pollError: String(error?.message ?? error) })
          }
          if (alive) timer = window.setTimeout(() => { void poll() }, POLL_MS)
        }
        void poll()
        return () => { alive = false; window.clearTimeout(timer) }
      }, [sessionId, active])

      if (card === null) return null

      const view = card.state
      const running = view?.running === true
      const loading = view?.loading === true
      const error = card.pollError ?? view?.error ?? null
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
      const done = Array.isArray(view?.done) ? view.done : []
      const block = typeof view?.block === 'string' ? view.block : ''

      const body = view === null
        ? h('div', { className: 'ls_placeholder' }, t('state.starting'))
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

      return h('div', { className: 'ls_body', 'data-live-summary': '' },
        body,
        view === null
          ? null
          : h('div', { className: 'ls_foot' },
            h('span', { className: 'ls_state' },
              h('span', { className: 'ls_dot', 'data-running': running ? '' : undefined }),
              h('span', { className: 'ls_stateText' }, status)),
            h('span', { className: 'ls_tail' },
              countdown === null ? null : h('span', { className: 'ls_time' }, countdown),
              h('button', {
                type: 'button',
                className: 'ls_btn',
                'aria-label': t('refresh'),
                title: t('refresh'),
                'data-spin': loading ? '' : undefined,
                onClick: () => {
                  patchCard(sessionId, { state: { ...view, loading: true } })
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
              }, h(RefreshIcon)))))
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

        ctx.slots.inject('conversation.session.panel.section', () => ctx.slots.register({
          name: 'conversation.session.panel.section',
          id: 'live-summary',
          order: 60,
          label: () => tr('card.title'),
          locale: NS,
          inject: () => ({}),
        }, (props) => h(LiveSummarySection, { ctx, sessionId: props.sessionId, t: props.t ?? tr })))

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
              resolve: async (target) => {
                const sessionId = target?.sessionId
                if (typeof sessionId !== 'string' || sessionId.length === 0) return []
                let enabled = false
                try {
                  const current = await readState(ctx, sessionId)
                  enabled = current?.enabled === true
                } catch {}
                return [{
                  id: 'summary',
                  label: enabled ? tr('menu.close') : tr('menu.open'),
                  run: () => { void toggleSession(ctx, sessionId, menus.notify, tr) },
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

    api.__test = { cardOf, putCard, dropCard, patchCard, snapshot, toggleSession, readState }
    return api
  },
})
