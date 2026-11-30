// Browser half of the mistake-note plugin: display only. The host scans every closed turn on
// `turn/end` and stores the verdict; this row just reads it, so detection never depends on the
// client being loaded or on the model choosing to reproduce the note.
window.__ModuleLoader__.load({
  id: '@local/mistake-note',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef } = React

    const NS = 'mistakeNote'
    const ROUTE = '/api/mistake-note/rpc'

    const zh = { label: '犯错提示' }
    const en = { label: 'Mistake notice' }

    const CSS = `
      .mnh-row{display:flex;flex-direction:column;gap:4px;margin:6px 0 2px;padding:8px 10px;border-radius:8px;border:1px solid var(--dsw-alias-state-warning-border,rgba(217,119,6,.35));background:var(--dsw-alias-bg-secondary,rgba(127,127,127,.08))}
      .mnh-label{font-size:11px;line-height:16px;letter-spacing:.4px;color:var(--dsw-alias-label-tertiary);text-transform:uppercase}
      .mnh-text{font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);white-space:pre-wrap;word-break:break-word;margin:0}
    `

    /** One POST to the host route; plain fetch so it works without any client service. */
    function makeRpc() {
      return async function callRpc(action, args) {
        const response = await fetch(ROUTE, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action, ...args }),
        })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const result = await response.json()
        if (result === null || typeof result !== 'object' || result.ok !== true) {
          throw new Error(String(result?.error?.message ?? 'rpc returned no payload'))
        }
        return result.value
      }
    }

    function MistakeNotice(props) {
      const location = props.turn
      const turnNo = typeof location?.turn === 'number' ? location.turn : undefined
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId
        : (typeof location?.sessionId === 'string' ? location.sessionId : undefined)
      const status = location?.status
      const t = props.t
      const fetchTurn = props.fetchTurn
      const reportError = props.reportError
      const [state, setState] = useState({ kind: 'idle' })
      const fetchRef = useRef({ fetchTurn, reportError })
      fetchRef.current = { fetchTurn, reportError }

      useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId === '' || turnNo === undefined) {
          setState({ kind: 'idle' })
          return undefined
        }
        if (status === 'running' || status === 'streaming') return undefined
        let cancelled = false
        // The host writes the verdict right after turn/end; retry briefly if it is not there yet.
        const RETRIES = 3
        const RETRY_DELAY = 500
        const run = (triesLeft) => {
          fetchRef.current.fetchTurn(sessionId, turnNo).then((value) => {
            if (cancelled) return
            if (value?.triggered === true && typeof value.note === 'string' && value.note !== '') {
              setState({ kind: 'ready', note: value.note })
            } else if (value === null && triesLeft > 0) setTimeout(() => { if (!cancelled) run(triesLeft - 1) }, RETRY_DELAY)
            else setState({ kind: 'idle' })
          }).catch((error) => {
            if (!cancelled) setState({ kind: 'idle' })
            fetchRef.current.reportError?.(`turn ${turnNo}: ${String(error?.message ?? error)}`)
          })
        }
        run(RETRIES)
        return () => { cancelled = true }
      }, [sessionId, turnNo, status])

      if (state.kind !== 'ready') return null
      return h('div', { className: 'mnh-row', 'data-mistake-note': '' },
        h('span', { className: 'mnh-label' }, t('label')),
        h('p', { className: 'mnh-text' }, state.note))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const callRpc = makeRpc()
        const beat = (detail) => callRpc('hello', { detail }).catch(() => {})

        // 心跳放最前面：只要这一半被加载并执行，宿主就会留下记录。
        beat('apply-start')

        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'mistake-note: dictionaries')

        ctx.effect(() => {
          const tag = document.createElement('style')
          tag.dataset.plugin = '@local/mistake-note'
          tag.textContent = CSS
          document.head.appendChild(tag)
          return () => { tag.remove() }
        }, 'mistake-note: stylesheet')

        beat('apply-end')

        ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
          name: 'conversation.chat.turnTail',
          id: '@local/mistake-note',
          order: 20,
          locale: NS,
          inject: () => ({
            fetchTurn: (sessionId, turn) => callRpc('result', { sessionId: String(sessionId), turn }),
            reportError: (detail) => callRpc('client-error', { detail }).catch(() => {}),
          }),
        }, MistakeNotice))
      },
    }
  },
})