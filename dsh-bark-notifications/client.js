// Browser half: the「只播紧急」switch on the Plugins page.
//
// 侧栏「插件」→ dsh-bark-notifications 那一行的「配置」→ 这个表单。
// 只做一件事：把开关写给宿主（/api/bark-notifications/config），由宿主决定
// 放不放行；队列的紧急判定不在这里，客户端也不读队列的存储。
window.__ModuleLoader__.load({
  id: 'dsh-bark-notifications',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'bark'
    const RPC = '/api/bark-notifications/config'

    const zh = { 'config.urgentOnly': '只播紧急', 'config.save': '保存' }
    const en = { 'config.urgentOnly': 'Urgent only', 'config.save': 'Save' }

    const CSS = `
      .bark-config{display:flex;align-items:center;gap:14px;padding:2px 0 6px;
        font-size:13px;color:var(--dsw-alias-label-primary)}
      .bark-config-toggle{display:flex;align-items:center;gap:8px;cursor:pointer}
      .bark-config-toggle input{margin:0;cursor:pointer}
      .bark-config-save{border:1px solid var(--dsw-alias-border-l2,#0000001f);border-radius:6px;
        padding:4px 12px;font-size:13px;cursor:pointer;color:var(--dsw-alias-label-primary);
        background:var(--dsw-alias-bg-layer-3,#eef0f3)}
      .bark-config-save:hover{background:var(--dsw-alias-bg-layer-2,#f5f6f8)}
      .bark-config-save:disabled{opacity:.55;cursor:default}
    `

    function Form(props) {
      const t = typeof props.t === 'function' ? props.t : (key) => zh[key] ?? key
      const [state, setState] = React.useState({ ready: false, value: false, busy: false })

      React.useEffect(() => {
        let alive = true
        fetch(RPC, { cache: 'no-store' })
          .then((response) => (response.ok ? response.json() : null))
          .then((body) => { if (alive) setState({ ready: true, value: body?.urgentOnly === true, busy: false }) })
          .catch(() => { if (alive) setState({ ready: true, value: false, busy: false }) })
        return () => { alive = false }
      }, [])

      const save = () => {
        setState((current) => ({ ...current, busy: true }))
        fetch(RPC, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ urgentOnly: state.value }),
        })
          .then((response) => (response.ok ? response.json() : null))
          .then((body) => setState({ ready: true, value: body?.urgentOnly === true, busy: false }))
          .catch(() => setState((current) => ({ ...current, busy: false })))
      }

      if (!state.ready) return null
      return h('div', { className: 'bark-config' },
        h('label', { className: 'bark-config-toggle' },
          h('input', {
            type: 'checkbox',
            checked: state.value,
            onChange: (event) => setState((current) => ({ ...current, value: event.target.checked })),
          }),
          h('span', null, t('config.urgentOnly'))),
        h('button', {
          type: 'button',
          className: 'bark-config-save',
          disabled: state.busy,
          onClick: save,
        }, t('config.save')))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const t = typeof ctx.locale?.bind === 'function' ? ctx.locale.bind(NS) : (key) => zh[key] ?? key
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'bark: dictionaries')
        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.plugin = 'dsh-bark-notifications'
          style.textContent = CSS
          document.head.appendChild(style)
          return () => { style.remove() }
        }, 'bark: stylesheet')
        // 关掉插件时不注册，配置控件跟着消失。
        ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: 'dsh-bark-notifications#dsh-bark-notifications',
          locale: NS,
        }, (props) => (props.view === 'summary' ? null : h(Form, { t: props.t ?? t }))))
      },
    }
  },
})