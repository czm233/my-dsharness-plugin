// agy-provider 客户端半：在对话标题栏显示「这个会话背后的 agy 进程」，可手动结束。
//
// 数据来自宿主路由 /__agy-provider/state（每 2 秒轮询一次）；只显示当前会话那一条，
// 没有 agy 进程时不渲染任何东西。

window.__ModuleLoader__.load({
  id: '@local/agy-provider',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const STATE_URL = '/__agy-provider/v2/state'
    const KILL_URL = '/__agy-provider/v2/kill'
    const POLL_MS = 2000

    const CSS = `
      .apWrap { position: relative; display: inline-flex; align-items: center; }
      .apPill {
        display: inline-flex; align-items: center; gap: 6px;
        height: 24px; padding: 0 9px; border-radius: 999px;
        border: 1px solid var(--dsh-border, rgba(127,127,127,.28));
        background: transparent; color: inherit; font: inherit; font-size: 12px;
        cursor: pointer; white-space: nowrap;
      }
      .apPill[data-busy="true"] { border-color: var(--dsh-accent, #4c8dff); }
      .apDot { width: 6px; height: 6px; border-radius: 50%; background: #8a8f98; }
      .apPill[data-busy="true"] .apDot { background: var(--dsh-accent, #4c8dff); }
      .apPop {
        position: absolute; top: 30px; right: 0; z-index: 40; min-width: 220px;
        padding: 10px 12px; border-radius: 10px; font-size: 12px; line-height: 1.7;
        border: 1px solid var(--dsh-border, rgba(127,127,127,.3));
        background: var(--dsh-surface, Canvas); color: inherit;
        box-shadow: 0 8px 24px rgba(0,0,0,.18);
      }
      .apRow { display: flex; justify-content: space-between; gap: 16px; }
      .apKey { opacity: .6; }
      .apKill {
        margin-top: 8px; width: 100%; height: 26px; border-radius: 7px; cursor: pointer;
        border: 1px solid var(--dsh-border, rgba(127,127,127,.3));
        background: transparent; color: inherit; font: inherit; font-size: 12px;
      }
      .apKill:hover { border-color: #d05555; color: #d05555; }
    `

    function readCurrentSession(ctx) {
      try {
        return ctx.uiSession.current?.getSnapshot?.()?.key
      } catch {
        return undefined
      }
    }

    function formatIdle(seconds) {
      if (seconds < 60) return `${seconds} 秒`
      if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟`
      return `${Math.floor(seconds / 3600)} 小时`
    }

    function createIndicator(ctx) {
      return function AgyIndicator() {
        const [entry, setEntry] = React.useState(null)
        const [open, setOpen] = React.useState(false)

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
              const hit = (body?.sessions ?? []).find((item) => item.sessionId === sessionId)
              if (alive) setEntry(hit ?? null)
            } catch {
              /* 宿主没起来或路由不在：安静地不显示 */
            }
          }
          void tick()
          const timer = setInterval(tick, POLL_MS)
          return () => { alive = false; clearInterval(timer) }
        }, [])

        if (entry === null) return null

        const kill = async () => {
          try {
            await fetch(KILL_URL, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ sessionId: entry.sessionId }),
            })
          } finally {
            setOpen(false)
            setEntry(null)
          }
        }

        const cells = [
          h('span', { key: 'dot', className: 'apDot' }),
          h('span', { key: 'label' }, `agy · ${entry.turn} 轮`),
        ]

        return h('div', { className: 'apWrap' }, [
          h('button', {
            key: 'pill',
            type: 'button',
            className: 'apPill',
            'data-busy': entry.running ? 'true' : 'false',
            title: `${entry.model || 'agy 默认模型'} · 空闲 ${formatIdle(entry.idleSeconds)}`,
            onClick: () => setOpen((value) => !value),
          }, cells),
          open ? h('div', { key: 'pop', className: 'apPop' }, [
            h('div', { key: 'model', className: 'apRow' }, [
              h('span', { key: 'k', className: 'apKey' }, '模型'),
              h('span', { key: 'v' }, entry.model || '默认'),
            ]),
            h('div', { key: 'pid', className: 'apRow' }, [
              h('span', { key: 'k', className: 'apKey' }, '进程'),
              h('span', { key: 'v' }, String(entry.pid ?? '—')),
            ]),
            h('div', { key: 'conv', className: 'apRow' }, [
              h('span', { key: 'k', className: 'apKey' }, 'agy 会话'),
              h('span', { key: 'v' }, entry.conversationId ? entry.conversationId.slice(0, 8) : '—'),
            ]),
            h('div', { key: 'idle', className: 'apRow' }, [
              h('span', { key: 'k', className: 'apKey' }, '空闲'),
              h('span', { key: 'v' }, formatIdle(entry.idleSeconds)),
            ]),
            h('button', { key: 'kill', type: 'button', className: 'apKill', onClick: kill }, '结束这个 agy 进程'),
          ]) : null,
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