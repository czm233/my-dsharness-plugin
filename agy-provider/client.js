// agy-provider 客户端半：在对话标题栏显示「这个会话走过 agy」的状态胶囊。
//
// 只做状态展示，不提供任何关闭/清理入口：
//   - 活跃：会话背后有一个常驻 agy 进程（胶囊点上强调色）
//   - 休眠：没有进程，但绑定还记着 agy 会话；下次发消息会用 --conversation 恢复（灰点）
// 数据来自 /__agy-provider/v2/state，每 2 秒轮询一次；没有绑定也没有进程时不渲染。

window.__ModuleLoader__.load({
  id: '@local/agy-provider',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const STATE_URL = '/__agy-provider/v2/state'
    const POLL_MS = 2000

    const CSS = `
      .apPill {
        display: inline-flex; align-items: center; gap: 6px;
        height: 24px; padding: 0 9px; border-radius: 999px;
        border: 1px solid var(--dsh-border, rgba(127,127,127,.28));
        background: transparent; color: inherit; font: inherit; font-size: 12px;
        cursor: default; white-space: nowrap; user-select: none;
      }
      .apPill[data-live="true"] { border-color: var(--dsh-accent, #4c8dff); }
      .apDot { width: 6px; height: 6px; border-radius: 50%; background: #8a8f98; }
      .apPill[data-live="true"] .apDot { background: var(--dsh-accent, #4c8dff); }
    `

    function readCurrentSession(ctx) {
      try {
        return ctx.uiSession.current?.getSnapshot?.()?.key
      } catch {
        return undefined
      }
    }

    /** 轮询每次都拿到新对象；字段没变就不重新渲染。 */
    const sameEntry = (a, b) => a === null || b === null
      ? a === b
      : a.live === b.live && a.conversationId === b.conversationId && a.model === b.model

    function createIndicator(ctx) {
      return function AgyIndicator() {
        const [entry, setEntry] = React.useState(null)

        React.useEffect(() => {
          let alive = true
          const tick = async () => {
            const sessionId = readCurrentSession(ctx)
            if (typeof sessionId !== 'string' || sessionId.length === 0) {
              if (alive) setEntry(null)
              return
            }
            try {
              const response = await fetch(STATE_URL, { cache: 'no-store' })
              if (!response.ok) return
              const body = await response.json()
              const live = (body?.sessions ?? []).find((item) => item.sessionId === sessionId)
              const bound = (body?.bindings ?? []).find((item) => item.sessionId === sessionId)
              if (alive) {
                const next = live !== undefined
                  ? { live: true, conversationId: live.conversationId, model: live.model }
                  : bound !== undefined
                    ? { live: false, conversationId: bound.conversationId, model: bound.model }
                    : null
                setEntry((previous) => (sameEntry(previous, next) ? previous : next))
              }
            } catch {
              /* 宿主没起来或路由不在：安静地不显示 */
            }
          }
          void tick()
          const timer = setInterval(tick, POLL_MS)
          return () => { alive = false; clearInterval(timer) }
        }, [])

        if (entry === null) return null

        const state = entry.live ? '活跃' : '休眠'
        const short = entry.conversationId ? entry.conversationId.slice(0, 8) : '—'
        const title = [
          `agy ${state}`,
          entry.model ? `模型 ${entry.model}` : '',
          `agy 会话 ${short}`,
          entry.live ? '进程在跑，上下文在 agy 自己那里' : '进程已回收，下次发消息会恢复同一个 agy 会话',
        ].filter(Boolean).join(' · ')

        return h('span', {
          className: 'apPill',
          'data-live': entry.live ? 'true' : 'false',
          title,
        }, [
          h('span', { key: 'dot', className: 'apDot' }),
          h('span', { key: 'label' }, `agy · ${state}`),
        ])
      }
    }

    return {
      inject: ['slots', 'uiSession'],
      apply(ctx) {
        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.plugin = '@local/agy-provider'
          style.textContent = CSS
          document.head.appendChild(style)
          return () => { style.remove() }
        }, 'agy-provider: stylesheet')

        ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: '@local/agy-provider',
          order: 60,
        }, createIndicator(ctx)))
      },
    }
  },
})