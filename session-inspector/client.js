// Client half of the Session Inspector.
//
// One badge in `conversation.session.header.utilities`. It stays hidden while
// every session behaves, and shows the number of abnormal sessions otherwise -
// including sessions other than the one on screen, so a stuck turn behind
// another tab is still visible. Clicking opens the list; a row opens that
// session.

window.__ModuleLoader__.load({
  id: '@local/session-inspector',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const h = React.createElement

    const LOG = '[session-inspector]'
    const NS = 'session-inspector'
    const STATE_URL = '/api/session-inspector/state'
    const POLL_MS = 2500
    const MAX_ROWS = 3

    const DICTS = {
      zh: {
        'badge.title': '会话巡检：{n} 个会话有异常',
        'badge.idle': '巡检中：{n} 个会话在跑',
        'badge.idleLabel': '巡检',
        'badge.alert': '异常',
        'badge.watch': '留意',
        'row.running': '运行 {n}',
        'row.runningMinutes': '运行 {n} 分钟',
        'row.ended': '已结束',
        'row.more': '还有 {n} 条',
        'panel.empty': '没有异常',
      },
      en: {
        'badge.title': 'Session inspector: {n} sessions need a look',
        'badge.idle': 'Inspecting: {n} sessions running',
        'badge.idleLabel': 'Inspect',
        'badge.alert': 'alert',
        'badge.watch': 'watch',
        'row.running': 'running {n}m',
        'row.runningMinutes': 'running {n}m',
        'row.ended': 'ended',
        'row.more': '+{n} more',
        'panel.empty': 'Nothing abnormal',
      },
    }

    const CSS = `
      .siBadge {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 24px;
        padding: 0 8px 0 7px;
        box-sizing: border-box;
        border-radius: 8px;
        font-size: 12px;
        line-height: 24px;
        cursor: pointer;
        user-select: none;
        white-space: nowrap;
      }
      .siBadge[data-level="alert"] {
        color: var(--dsw-alias-state-error-primary, #e5484d);
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #e5484d) 12%, transparent);
      }
      .siBadge[data-level="watch"] {
        color: var(--dsw-alias-state-warn-primary, #f59e0b);
        background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #f59e0b) 14%, transparent);
      }
      .siBadge[data-level="idle"] {
        color: var(--dsw-alias-label-secondary, rgba(127, 127, 127, 0.9));
        background: transparent;
        opacity: 0.4;
        padding: 0 4px;
      }
      .siBadge[data-level="idle"]:hover { opacity: 0.75; }
      .siBadge:hover { filter: brightness(1.08); }
      .siDot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: currentColor;
        flex: none;
      }
      .siLabel { font-size: 11px; letter-spacing: 0.2px; }
      .siPanel {
        position: fixed;
        z-index: 9999;
        width: 360px;
        max-height: 60vh;
        overflow-y: auto;
        padding: 5px;
        box-sizing: border-box;
        border-radius: 12px;
        border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28));
        background: var(--dsw-alias-bg-layer-2, #262626);
        box-shadow: 0 12px 32px rgba(0, 0, 0, 0.24);
      }
      .siRow {
        display: flex;
        flex-direction: column;
        gap: 3px;
        padding: 8px 10px;
        border-radius: 8px;
        cursor: pointer;
      }
      .siRow:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.16)); }
      .siRowHead {
        display: flex;
        align-items: center;
        gap: 7px;
        font-size: 13px;
        line-height: 18px;
        color: var(--dsw-alias-label-primary, inherit);
      }
      .siRowTitle {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .siRowMeta {
        flex: none;
        font-size: 11px;
        color: var(--dsw-alias-label-secondary, rgba(127, 127, 127, 0.9));
      }
      .siRowLine {
        padding-left: 14px;
        font-size: 12px;
        line-height: 17px;
        color: var(--dsw-alias-label-secondary, rgba(127, 127, 127, 0.9));
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .siRowLine[data-level="alert"] { color: var(--dsw-alias-state-error-primary, #e5484d); }
    `

    /** Shared poller: any mounted badge keeps it alive, the last one stops it. */
    function createStore() {
      let snapshot = { counts: { alert: 0, watch: 0, running: 0 }, sessions: [], updatedAt: 0, error: null }
      const listeners = new Set()
      let timer = null
      let inflight = false

      const emit = () => { for (const listener of listeners) { try { listener(snapshot) } catch { /* one bad subscriber */ } } }

      async function poll() {
        if (inflight) return
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
        inflight = true
        try {
          const response = await fetch(STATE_URL, { cache: 'no-store' })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          const body = await response.json()
          snapshot = {
            counts: body?.counts ?? snapshot.counts,
            sessions: Array.isArray(body?.sessions) ? body.sessions : [],
            updatedAt: typeof body?.now === 'number' ? body.now : Date.now(),
            error: null,
          }
        } catch (error) {
          snapshot = { ...snapshot, error: String(error) }
        } finally {
          inflight = false
          emit()
        }
      }

      return {
        getSnapshot: () => snapshot,
        subscribe(listener) {
          listeners.add(listener)
          if (timer === null) {
            void poll()
            timer = setInterval(() => { void poll() }, POLL_MS)
          }
          return () => {
            listeners.delete(listener)
            if (listeners.size === 0 && timer !== null) {
              clearInterval(timer)
              timer = null
            }
          }
        },
      }
    }

    function relative(entry, t) {
      if (!entry.running) return t('row.ended')
      const minutes = Number(entry.minutes) || 0
      return minutes > 0 ? t('row.runningMinutes', { n: minutes }) : t('row.running')
    }

    function createBadge(store, ctx, t) {
      return function SessionInspectorBadge() {
        const [snapshot, setSnapshot] = React.useState(() => store.getSnapshot())
        const [open, setOpen] = React.useState(false)
        const [pos, setPos] = React.useState(null)
        const badgeRef = React.useRef(null)
        const panelRef = React.useRef(null)

        React.useEffect(() => store.subscribe(setSnapshot), [])

        React.useEffect(() => {
          if (!open) return undefined
          const onDown = (event) => {
            if (panelRef.current?.contains(event.target)) return
            if (badgeRef.current?.contains(event.target)) return
            setOpen(false)
          }
          document.addEventListener('mousedown', onDown)
          return () => document.removeEventListener('mousedown', onDown)
        }, [open])

        const counts = snapshot.counts ?? { alert: 0, watch: 0, running: 0 }
        const abnormal = (counts.alert ?? 0) + (counts.watch ?? 0)
        const level = abnormal === 0 ? 'idle' : (counts.alert ?? 0) > 0 ? 'alert' : 'watch'

        const toggle = () => {
          if (abnormal === 0) return
          if (open) { setOpen(false); return }
          const rect = badgeRef.current?.getBoundingClientRect()
          if (rect) {
            setPos({ top: Math.round(rect.bottom + 6), right: Math.round(Math.max(12, window.innerWidth - rect.right)) })
          }
          setOpen(true)
        }

        const openSession = (id) => {
          try { ctx.get('uiWorkspace')?.openSession?.(id) } catch (error) { console.error(LOG, 'openSession failed', error) }
          setOpen(false)
        }

        const rows = (snapshot.sessions ?? []).filter(entry => entry.level !== null)
        const panel = open && pos !== null
          ? ReactDOM.createPortal(
            h('div', { className: 'siPanel', ref: panelRef, style: { top: `${pos.top}px`, right: `${pos.right}px` } },
              rows.length === 0
                ? h('div', { className: 'siRow' }, t('panel.empty'))
                : rows.map(entry => {
                  const findings = Array.isArray(entry.findings) ? entry.findings : []
                  const shown = findings.slice(0, MAX_ROWS)
                  return h('div', {
                    key: entry.id,
                    className: 'siRow',
                    onClick: () => openSession(entry.id),
                  },
                  h('div', { className: 'siRowHead' },
                    h('span', { className: 'siDot', style: { color: entry.level === 'alert' ? 'var(--dsw-alias-state-error-primary, #e5484d)' : 'var(--dsw-alias-state-warn-primary, #f59e0b)' } }),
                    h('span', { className: 'siRowTitle', title: entry.title || entry.id }, entry.title || entry.id),
                    h('span', { className: 'siRowMeta' }, relative(entry, t)),
                  ),
                  shown.map((item, index) => h('div', {
                    key: `${item.code}-${index}`,
                    className: 'siRowLine',
                    'data-level': item.level,
                    title: item.detail ?? '',
                  }, item.label)),
                  findings.length > shown.length
                    ? h('div', { className: 'siRowLine' }, t('row.more', { n: findings.length - shown.length }))
                    : null)
                }),
            ),
            document.body,
          )
          : null

        return h('div', { className: 'siRoot', ref: badgeRef },
          h('div', {
            className: 'siBadge',
            'data-level': level,
            role: abnormal > 0 ? 'button' : undefined,
            tabIndex: abnormal > 0 ? 0 : undefined,
            title: abnormal > 0 ? t('badge.title', { n: abnormal }) : t('badge.idle', { n: counts.running ?? 0 }),
            onClick: toggle,
          }, h('span', { className: 'siDot' }), abnormal > 0 ? String(abnormal) : h('span', { className: 'siLabel' }, t('badge.idleLabel'))),
          panel,
        )
      }
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const fallback = (key, params) => {
          let text = DICTS.zh[key] ?? key
          for (const [name, value] of Object.entries(params ?? {})) text = text.replaceAll(`{${name}}`, String(value))
          return text
        }
        const t = typeof ctx.locale?.bind === 'function' ? ctx.locale.bind(NS) : fallback
        ctx.effect(() => ctx.locale?.register?.(NS, DICTS), 'session-inspector: dictionaries')
        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.plugin = '@local/session-inspector'
          style.textContent = CSS
          document.head.appendChild(style)
          return () => { style.remove() }
        }, 'session-inspector: stylesheet')

        const trace = (event, extra = {}) => {
          try {
            void fetch('/api/session-inspector/log', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ event, at: Date.now(), ...extra }),
            })
          } catch { /* diagnostics only */ }
        }
        trace('mount')

        const store = createStore()
        const Badge = createBadge(store, ctx, t)

        ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: '@local/session-inspector',
          order: -900,
        }, Badge))

        console.log(LOG, 'badge slot registered')
      },
    }
  },
})