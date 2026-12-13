// Browser half of 插件同步 (plugin-sync): one section in Settings.
//
// It shows the list against this machine (GET /api/plugin-sync/status) and has
// one button: 按清单补齐 (POST /api/plugin-sync/apply), which installs what is
// missing, switches the rest on or off, and then asks pnpm to rebuild the
// profile. There is no version column and no push: the plugin market owns
// updates, and the list is edited by hand and committed like any other file.

window.__ModuleLoader__.load({
  id: '@local/plugin-sync',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useState } = React
    const h = React.createElement

    const NS = 'pluginSync'
    const STATUS_URL = '/api/plugin-sync/status'
    const APPLY_URL = '/api/plugin-sync/apply'
    const LOG_URL = '/api/plugin-sync/log'

    function trail(event, extra) {
      try {
        void fetch(LOG_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ lines: [{ event, ...(extra ?? {}) }] }),
        }).catch(() => {})
      } catch { /* diagnostics only */ }
    }

    const zh = {
      nav: '插件同步',
      title: '插件同步',
      loading: '读取中…',
      noProfile: '找不到 profile：这台机器的 DSH 可能还没启动过。',
      manifest: '清单',
      badgeOk: '与清单一致',
      badgePending: '有变化',
      apply: '按清单补齐',
      applying: '正在处理…',
      empty: '清单是空的。',
      colPlugin: '插件',
      colSource: '来源',
      colState: '状态',
      srcLocal: '本机仓库',
      srcNpm: 'npm',
      stateOk: '一致',
      stateMissing: '待安装',
      stateOff: '待打开',
      stateOn: '待关闭',
      stateNopull: '仓库里没有',
      counts: '清单 {n} 个 · 一致 {ok} 个 · 待处理 {pending} 个',
    }
    const en = {
      nav: 'Plugin sync',
      title: 'Plugin sync',
      loading: 'Reading…',
      noProfile: 'No profile found: DSH may never have started on this machine.',
      manifest: 'List',
      badgeOk: 'In sync',
      badgePending: 'Changes',
      apply: 'Follow the list',
      applying: 'Working…',
      empty: 'The list is empty.',
      colPlugin: 'Plugin',
      colSource: 'Source',
      colState: 'State',
      srcLocal: 'This repo',
      srcNpm: 'npm',
      stateOk: 'ok',
      stateMissing: 'to install',
      stateOff: 'to switch on',
      stateOn: 'to switch off',
      stateNopull: 'not in this checkout',
      counts: '{n} listed · {ok} in sync · {pending} to do',
    }

    const CSS = `
      .ps_wrap { display: flex; flex-direction: column; gap: 10px; font-size: 13px; }
      .ps_head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
      .ps_title { font-weight: 600; }
      .ps_badge { padding: 1px 8px; border-radius: 999px; font-size: 12px; border: 1px solid currentColor; opacity: .85; }
      .ps_badge.ok { color: #2f9e57; }
      .ps_badge.pending { color: #c9842a; }
      .ps_counts { opacity: .7; font-variant-numeric: tabular-nums; }
      .ps_table { width: 100%; border-collapse: collapse; }
      .ps_table th, .ps_table td { text-align: left; padding: 4px 8px; border-bottom: 1px solid rgba(127,127,127,.18); }
      .ps_table th { font-weight: 500; opacity: .6; font-size: 12px; }
      .ps_st { font-size: 12px; }
      .ps_st.missing, .ps_st.off, .ps_st.on, .ps_st.nopull { color: #c9842a; }
      .ps_st.ok { opacity: .65; }
      .ps_actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
      .ps_btn { padding: 4px 12px; border-radius: 6px; border: 1px solid rgba(127,127,127,.35); background: transparent; color: inherit; cursor: pointer; font-size: 13px; }
      .ps_btn:hover:not(:disabled) { border-color: var(--dsw-alias-link); color: var(--dsw-alias-link); }
      .ps_btn:disabled { opacity: .5; cursor: default; }
      .ps_note { opacity: .75; font-size: 12px; white-space: pre-wrap; }
    `

    function fill(template, values) {
      return String(template).replace(/\{(\w+)\}/g, (whole, key) => (values[key] === undefined ? whole : String(values[key])))
    }

    function translate(t, key) {
      const bound = typeof t === 'function' ? t(key) : undefined
      if (typeof bound === 'string' && bound.length > 0) return bound
      return zh[key] ?? key
    }

    function Panel({ t }) {
      const tr = useCallback((key) => translate(t, key), [t])
      const [report, setReport] = useState(null)
      const [note, setNote] = useState('')
      const [busy, setBusy] = useState(false)

      const load = useCallback(async () => {
        try {
          const response = await fetch(STATUS_URL, { cache: 'no-store' })
          const body = await response.json()
          if (body === null || typeof body !== 'object') throw new Error('unexpected status body')
          setReport(body)
        } catch (error) {
          setReport({ ok: false, error: String(error) })
        }
      }, [])

      useEffect(() => {
        trail('panel-mounted', {})
        void load()
      }, [load])

      const apply = useCallback(async () => {
        setBusy(true)
        setNote(tr('applying'))
        try {
          const response = await fetch(APPLY_URL, { method: 'POST' })
          const body = await response.json()
          trail('apply-done', {
            ok: body?.ok ?? null,
            changed: Array.isArray(body?.changed) ? body.changed.length : 0,
            skipped: Array.isArray(body?.skipped) ? body.skipped.length : 0,
          })
          setNote(typeof body?.output === 'string' ? body.output : '')
          await load()
        } catch (error) {
          trail('apply-failed', { error: String(error).slice(0, 200) })
          setNote(String(error))
        } finally {
          setBusy(false)
        }
      }, [load, tr])

      if (report === null) return h('div', { className: 'ps_wrap' }, h('div', { className: 'ps_note' }, tr('loading')))

      if (report.ok === false) {
        return h('div', { className: 'ps_wrap' },
          h('div', { className: 'ps_title' }, tr('title')),
          h('div', { className: 'ps_note' },
            report.error === 'profile-missing' ? tr('noProfile') : String(report.error ?? '')))
      }

      const rows = Array.isArray(report.rows) ? report.rows : []
      const consistent = report.consistent === true
      const counts = fill(zh.counts, {
        n: report.manifestCount ?? 0,
        ok: report.summary?.ok ?? 0,
        pending: report.pending ?? 0,
      })

      return h('div', { className: 'ps_wrap' },
        h('div', { className: 'ps_head' },
          h('span', { className: 'ps_title' }, tr('title')),
          h('span', { className: `ps_badge ${consistent ? 'ok' : 'pending'}` },
            consistent ? tr('badgeOk') : tr('badgePending')),
          h('span', { className: 'ps_counts' }, counts)),
        rows.length === 0
          ? h('div', { className: 'ps_note' }, tr('empty'))
          : h('table', { className: 'ps_table' },
            h('thead', null, h('tr', null,
              h('th', null, tr('colPlugin')),
              h('th', null, tr('colSource')),
              h('th', null, tr('colState')))),
            h('tbody', null, rows.map((row, index) => h('tr', { key: `${row.kind ?? 'x'}:${row.target ?? index}` },
              h('td', null, String(row.target ?? '')),
              h('td', null, row.kind === 'npm' ? tr('srcNpm') : tr('srcLocal')),
              h('td', null, h('span', { className: `ps_st ${row.state ?? ''}` }, tr(`state${String(row.state ?? '').replace(/^./, (c) => c.toUpperCase())}`))))))),
        h('div', { className: 'ps_actions' },
          h('button', { type: 'button', className: 'ps_btn', disabled: busy || consistent, onClick: () => { void apply() } }, tr('apply'))),
        note.length > 0 ? h('div', { className: 'ps_note' }, note) : null)
    }

    // Error boundary: one broken render must not take the settings page down.
    class Boundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }

      static getDerivedStateFromError(error) {
        return { error }
      }

      render() {
        if (this.state.error) {
          return h('div', { className: 'ps_wrap' },
            h('div', { className: 'ps_note' }, `插件同步出错了：${String(this.state.error?.message ?? this.state.error)}`))
        }
        return this.props.children
      }
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const t = typeof ctx.locale?.bind === 'function' ? ctx.locale.bind(NS) : (key) => zh[key] ?? key
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'plugin-sync: dictionaries')
        trail('client-loaded', {})
        ctx.effect(() => {
          fetch(STATUS_URL, { cache: 'no-store' })
            .then((response) => response.json())
            .then((body) => trail('status-probe', {
              ok: body?.ok !== false,
              rows: body?.rows?.length ?? -1,
              pending: body?.pending ?? null,
            }))
            .catch((error) => trail('status-probe', { ok: false, error: String(error).slice(0, 200) }))
        }, 'plugin-sync: status probe')
        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.plugin = '@local/plugin-sync'
          style.textContent = CSS
          document.head.appendChild(style)
          return () => { style.remove() }
        }, 'plugin-sync: stylesheet')

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'plugin-sync',
          order: 64,
          label: () => t('nav'),
          locale: NS,
        }, (props) => h(Boundary, null, h(Panel, { t: props.t }))))
      },
    }
  },
})