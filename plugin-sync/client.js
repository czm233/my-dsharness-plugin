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
      allConsistent: '本机与清单一致',
      hasDiff: '有差异',
      push: '推上去',
      follow: '跟随清单',
      copied: '执行清单已复制，粘到会话里即可。',
      copyFailed: '复制失败，请手动从下面的清单复制。',
      pushing: '正在写入…',
      following: '正在跟随…',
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
      stateDisabled: '已禁用',
      stateMuted: '该禁用',
      inList: '不比较',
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
      following: 'Following…',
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
      stateDisabled: 'disabled',
      stateMuted: 'should be off',
      inList: 'not compared',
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
      .ps_st.disabled, .ps_st.muted { color: #8a6fd1; }
      .ps_actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
      .ps_btn { padding: 4px 12px; border-radius: 6px; border: 1px solid rgba(127,127,127,.35); background: transparent; color: inherit; cursor: pointer; font-size: 13px; }
      .ps_btn:hover:not(:disabled) { border-color: var(--dsw-alias-link); color: var(--dsw-alias-link); }
      .ps_btn:disabled { opacity: .5; cursor: default; }
      .ps_note { opacity: .75; font-size: 12px; white-space: pre-wrap; }
      .ps_sheet { margin: 0; padding: 8px 10px; max-height: 220px; overflow: auto; background: rgba(127,127,127,.08); border-radius: 6px; white-space: pre-wrap; font-size: 12px; font-family: ui-monospace, Menlo, monospace; }
    `

    const STATE_KEY = { ok: 'stateOk', missing: 'stateMissing', outdated: 'stateOutdated', ahead: 'stateAhead', extra: 'stateExtra', unknown: 'stateUnknown', disabled: 'stateDisabled', muted: 'stateMuted' }

    function stateLabel(tr, state) {
      const key = STATE_KEY[state]
      return key ? tr(key) : String(state ?? '')
    }

    // Local fallback: the slot's `t` is a bound lookup, but a missing key can
    // come back undefined — which used to blank the whole settings page once a
    // button set it as a note. Everything user-visible goes through tr().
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
      const [failed, setFailed] = useState(false)

      const say = useCallback((value) => setNote(typeof value === 'string' ? value : String(value ?? '')), [])

      const load = useCallback(async () => {
        try {
          const response = await fetch(STATUS_URL, { cache: 'no-store' })
          const body = await response.json()
          if (body === null || typeof body !== 'object') throw new Error('unexpected status body')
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
        say(tr('pushing'))
        try {
          const response = await fetch(PUSH_URL, { method: 'POST' })
          const body = await response.json()
          trail('push-done', { ok: body?.ok ?? null, output: String(body?.output ?? '').slice(0, 300) })
          say(body?.output)
          await load()
        } catch (error) {
          trail('push-failed', { error: String(error).slice(0, 200) })
          say(error)
        } finally {
          setBusy(false)
        }
      }, [load, say, tr])

      const follow = useCallback(async () => {
        setBusy(true)
        say(tr('following'))
        try {
          const response = await fetch(APPLY_URL, { method: 'POST' })
          const body = await response.json()
          trail('apply-done', { ok: body?.ok ?? null, changed: body?.changed?.length ?? 0, output: String(body?.output ?? '').slice(0, 300) })
          say(body?.output)
          await load()
        } catch (error) {
          trail('apply-failed', { error: String(error).slice(0, 200) })
          say(error)
        } finally {
          setBusy(false)
        }
      }, [load, say, tr])

      if (report === null) return h('div', { className: 'ps_wrap' }, h('div', { className: 'ps_note' }, tr('loading')))

      if (report.ok === false) {
        return h('div', { className: 'ps_wrap' },
          h('div', { className: 'ps_title' }, tr('title')),
          h('div', { className: 'ps_note' },
            report.error === 'profile-missing' ? tr('noProfile') : String(report.error ?? '')))
      }

      const s = report.summary !== null && typeof report.summary === 'object' ? report.summary : {}
      const rows = Array.isArray(report.rows) ? report.rows : []
      const consistent = report.consistent === true

      return h('div', { className: 'ps_wrap' },
        h('div', { className: 'ps_head' },
          h('span', { className: 'ps_title' }, tr('title')),
          h('span', { className: `ps_badge ${consistent ? 'ok' : 'diff'}` }, consistent ? tr('allConsistent') : tr('hasDiff')),
          h('span', { className: 'ps_counts' },
            `${tr('manifest')} ${report.manifestCount ?? 0} · ${tr('stateOk')} ${s.ok ?? 0} / ${tr('stateMissing')} ${s.missing ?? 0} / ${tr('stateOutdated')} ${s.outdated ?? 0} / ${tr('stateExtra')} ${s.extra ?? 0}${(s.disabled ?? 0) + (s.muted ?? 0) > 0 ? ` / ${tr('stateDisabled')} ${(s.disabled ?? 0) + (s.muted ?? 0)}` : ''}`),
          h('span', { className: 'ps_counts', title: String(report.profileDir ?? '') }, String(report.profileDir ?? ''))),
        h('div', { className: 'ps_actions' },
          h('button', { type: 'button', className: 'ps_btn', disabled: busy, onClick: () => { void push() } }, tr('push')),
          h('button', { type: 'button', className: 'ps_btn', disabled: busy, onClick: () => { void follow() } }, tr('follow'))),
        note.length > 0 ? h('div', { className: 'ps_note' }, note) : null,
        rows.length === 0
          ? h('div', { className: 'ps_note' }, tr('empty'))
          : h('table', { className: 'ps_table' },
            h('thead', null, h('tr', null,
              h('th', null, tr('colPlugin')),
              h('th', null, tr('colLocal')),
              h('th', null, tr('colRepo')),
              h('th', null, ''))),
            h('tbody', null, rows.map((r, index) => h('tr', { key: `${r?.kind ?? 'x'}:${r?.target ?? index}` },
              h('td', null, String(r?.target ?? '')),
              h('td', { className: 'num' }, String(r?.localVersion ?? '—')),
              h('td', { className: 'num' }, r?.kind === 'npm' ? (r?.state === 'unknown' ? '—' : tr('inList')) : String(r?.repoVersion ?? '—')),
              h('td', null, h('span', { className: `ps_st ${r?.state ?? ''}` }, stateLabel(tr, r?.state))))))),
        consistent ? null : h('pre', { className: 'ps_sheet' }, String(report.actions ?? '')),
        failed ? h('div', { className: 'ps_note' }, 'status endpoint unreachable') : null)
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
        }, (props) => h(Boundary, null, h(Panel, { t: props.t }))))
      },
    }
  },
})