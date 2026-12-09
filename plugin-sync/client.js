// Browser half of 插件同步 (plugin-sync): one section in Settings.
//
// It only displays what the host reports (GET /api/plugin-sync/status) and
// offers two actions:
// - 推上去: POST /api/plugin-sync/push — the host writes this machine's state
//   into plugins.manifest.json and commits it locally (never pushes).
// - 跟随清单: copies the host's action sheet to the clipboard, so it can be
//   pasted into a session and executed there — installing or removing plugins
//   always goes through plugin_manager, never through this panel.

window.__ModuleLoader__.load({
  id: '@local/plugin-sync',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useState } = React
    const h = React.createElement

    const NS = 'pluginSync'
    const STATUS_URL = '/api/plugin-sync/status'
    const PUSH_URL = '/api/plugin-sync/push'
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
      allConsistent: '本机与清单一致',
      hasDiff: '有差异',
      push: '推上去',
      follow: '跟随清单',
      copied: '执行清单已复制，粘到会话里即可。',
      copyFailed: '复制失败，请手动从下面的清单复制。',
      pushing: '正在写入…',
      empty: '清单和本机都是空的。',
      colPlugin: '插件',
      colLocal: '本机',
      colRepo: '清单',
      stateOk: '一致',
      stateMissing: '缺',
      stateOutdated: '旧',
      stateAhead: '超',
      stateExtra: '多',
      stateUnknown: '未知',
    }
    const en = {
      nav: 'Plugin sync',
      title: 'Plugin sync',
      loading: 'Reading…',
      noProfile: 'No profile found: DSH may never have started on this machine.',
      manifest: 'Manifest',
      allConsistent: 'In sync with the manifest',
      hasDiff: 'Differences found',
      push: 'Push up',
      follow: 'Follow the list',
      copied: 'Action sheet copied — paste it into a session.',
      copyFailed: 'Copy failed; select the sheet below and copy it manually.',
      pushing: 'Writing…',
      empty: 'Both the manifest and this machine are empty.',
      colPlugin: 'Plugin',
      colLocal: 'Local',
      colRepo: 'Manifest',
      stateOk: 'ok',
      stateMissing: 'missing',
      stateOutdated: 'old',
      stateAhead: 'ahead',
      stateExtra: 'extra',
      stateUnknown: 'unknown',
    }

    const CSS = `
      .ps_wrap { display: flex; flex-direction: column; gap: 10px; font-size: 13px; }
      .ps_head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
      .ps_title { font-weight: 600; }
      .ps_badge { padding: 1px 8px; border-radius: 999px; font-size: 12px; border: 1px solid currentColor; opacity: .85; }
      .ps_badge.ok { color: #2f9e57; }
      .ps_badge.diff { color: #c9842a; }
      .ps_counts { opacity: .7; font-variant-numeric: tabular-nums; }
      .ps_table { width: 100%; border-collapse: collapse; }
      .ps_table th, .ps_table td { text-align: left; padding: 4px 8px; border-bottom: 1px solid rgba(127,127,127,.18); }
      .ps_table th { font-weight: 500; opacity: .6; font-size: 12px; }
      .ps_table td.num { font-variant-numeric: tabular-nums; opacity: .75; }
      .ps_st { font-size: 12px; }
      .ps_st.missing, .ps_st.outdated, .ps_st.unknown { color: #c9842a; }
      .ps_st.extra { color: #c0563e; }
      .ps_st.ahead { color: #4176e6; }
      .ps_actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
      .ps_btn { padding: 4px 12px; border-radius: 6px; border: 1px solid rgba(127,127,127,.35); background: transparent; color: inherit; cursor: pointer; font-size: 13px; }
      .ps_btn:hover:not(:disabled) { border-color: var(--dsw-alias-link); color: var(--dsw-alias-link); }
      .ps_btn:disabled { opacity: .5; cursor: default; }
      .ps_note { opacity: .75; font-size: 12px; white-space: pre-wrap; }
      .ps_sheet { margin: 0; padding: 8px 10px; max-height: 220px; overflow: auto; background: rgba(127,127,127,.08); border-radius: 6px; white-space: pre-wrap; font-size: 12px; font-family: ui-monospace, Menlo, monospace; }
    `

    const STATE_KEY = { ok: 'stateOk', missing: 'stateMissing', outdated: 'stateOutdated', ahead: 'stateAhead', extra: 'stateExtra', unknown: 'stateUnknown' }

    function stateLabel(t, state) {
      const key = STATE_KEY[state]
      return key ? t(key) : state
    }

    function Panel({ t }) {
      const [report, setReport] = useState(null)
      const [note, setNote] = useState('')
      const [busy, setBusy] = useState(false)
      const [failed, setFailed] = useState(false)

      const load = useCallback(async () => {
        try {
          const response = await fetch(STATUS_URL, { cache: 'no-store' })
          const body = await response.json()
          setReport(body)
          setFailed(false)
        } catch (error) {
          setFailed(true)
          setReport({ ok: false, error: String(error) })
        }
      }, [])

      useEffect(() => {
        trail('panel-mounted', {})
        void load()
      }, [load])

      const push = useCallback(async () => {
        setBusy(true)
        setNote(t.pushing)
        try {
          const response = await fetch(PUSH_URL, { method: 'POST' })
          const body = await response.json()
          setNote(body.output ?? '')
          await load()
        } catch (error) {
          setNote(String(error))
        } finally {
          setBusy(false)
        }
      }, [load, t])

      const follow = useCallback(async () => {
        const sheet = report?.actions ?? ''
        try {
          await navigator.clipboard.writeText(sheet)
          setNote(t.copied)
        } catch {
          setNote(t.copyFailed)
        }
      }, [report, t])

      if (report === null) return h('div', { className: 'ps_wrap' }, h('div', { className: 'ps_note' }, t.loading))

      if (report.ok === false) {
        return h('div', { className: 'ps_wrap' },
          h('div', { className: 'ps_title' }, t.title),
          h('div', { className: 'ps_note' }, report.error === 'profile-missing' ? t.noProfile : String(report.error ?? '')))
      }

      const s = report.summary
      const rows = report.rows ?? []
      const consistent = report.consistent

      return h('div', { className: 'ps_wrap' },
        h('div', { className: 'ps_head' },
          h('span', { className: 'ps_title' }, t.title),
          h('span', { className: `ps_badge ${consistent ? 'ok' : 'diff'}` }, consistent ? t.allConsistent : t.hasDiff),
          h('span', { className: 'ps_counts' },
            `${t.manifest} ${report.manifestCount} · ${stateLabel(t, 'ok')} ${s.ok} / ${stateLabel(t, 'missing')} ${s.missing} / ${stateLabel(t, 'outdated')} ${s.outdated} / ${stateLabel(t, 'extra')} ${s.extra}`),
          h('span', { className: 'ps_counts', title: report.profileDir }, report.profileDir)),
        rows.length === 0
          ? h('div', { className: 'ps_note' }, t.empty)
          : h('table', { className: 'ps_table' },
            h('thead', null, h('tr', null,
              h('th', null, t.colPlugin),
              h('th', null, t.colLocal),
              h('th', null, t.colRepo),
              h('th', null, ''))),
            h('tbody', null, rows.map((r) => h('tr', { key: `${r.kind}:${r.target}` },
              h('td', null, r.target),
              h('td', { className: 'num' }, r.localVersion ?? '—'),
              h('td', { className: 'num' }, r.repoVersion ?? '—'),
              h('td', null, h('span', { className: `ps_st ${r.state}` }, stateLabel(t, r.state))))))),
        h('div', { className: 'ps_actions' },
          h('button', { type: 'button', className: 'ps_btn', disabled: busy, onClick: () => { void push() } }, t.push),
          h('button', { type: 'button', className: 'ps_btn', disabled: busy, onClick: () => { void follow() } }, t.follow)),
        note.length > 0 ? h('div', { className: 'ps_note' }, note) : null,
        consistent ? null : h('pre', { className: 'ps_sheet' }, report.actions ?? ''),
        failed ? h('div', { className: 'ps_note' }, 'status endpoint unreachable') : null)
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
            .then((body) => trail('status-probe', { ok: body?.ok !== false, rows: body?.rows?.length ?? -1, consistent: body?.consistent ?? null }))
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
        }, (props) => h(Panel, { t: props.t })))
      },
    }
  },
})