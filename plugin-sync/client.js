// Browser half of 插件同步 (plugin-sync): one section in Settings.
//
// Git is the source of truth. This page does three things, each behind its own
// button:
//   检查并对比  — read this machine and the committed list, show the difference
//   拉取 Git    — git pull --ff-only, then make this machine match the list
//   推送到 Git  — write this machine into the list, commit that file, push it
//
// Everything is a click: no timers, no background git, no automatic commit.

window.__ModuleLoader__.load({
  id: '@local/plugin-sync',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useState } = React
    const h = React.createElement

    const NS = 'pluginSync'
    const STATUS_URL = '/api/plugin-sync/status'
    const PULL_URL = '/api/plugin-sync/pull'
    const PUSH_URL = '/api/plugin-sync/push'
    const CHECK_URL = '/api/plugin-sync/check'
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
      check: '检查并对比',
      pull: '拉取 Git 配置',
      push: '推送到 Git',
      pulling: '正在拉取…',
      pushing: '正在推送…',
      badgeOk: '本机与 Git 一致',
      badgePending: '与 Git 有差异',
      empty: '两边都是空的。',
      colPlugin: '插件',
      colLocal: '本机',
      colGit: 'Git 清单',
      colDiff: '差异',
      localNone: '未装',
      localOn: '开',
      localOff: '关',
      gitNone: '无',
      stateOk: '一致',
      stateMissing: '待安装',
      stateOff: '待打开',
      stateOn: '待关闭',
      stateExtra: '本机多出',
      counts: '本机 {local} 个 · Git {git} 个 · 一致 {ok} 个',
      repo: '分支 {branch} · 领先 {ahead} · 落后 {behind}',
      repoDirty: ' · 清单有未提交改动',
      repoNoUpstream: ' · 没有上游分支',
      workingCheck: '正在检查…',
      workingPull: '正在拉取并应用…',
      workingPush: '正在写入并推送…',
      doneCheck: '已检查：本机 {local} 个 · Git {git} 个 · 待处理 {pending} 个',
      failed: '失败：{error}',
      askPull: 'Git 与本地有 {n} 处不同（待安装 {missing} · 待打开 {off} · 待关闭 {on}）。拉取会照 Git 清单改本机的插件开关，确定吗？',
      askPush: '本地与 Git 有 {n} 处不同（待安装 {missing} · 待打开 {off} · 待关闭 {on} · 本机多出 {extra}）。推送会覆盖远端清单，确定吗？',
      yesPull: '确定拉取',
      yesPush: '确定推送',
      cancel: '取消',
      samePull: '两边一致，不需要拉取。',
      behindNote: '\n远端比你多 {behind} 个提交。',
      samePush: '两边一致，没有要推送的。',
      hostStale: '这个接口不存在（404）：宿主半还是旧版本，重启 DSH 后再试。',
      badResponse: '服务器返回的不是 JSON（HTTP {status}）：{sample}',
      noUpstream: '这个仓库没有上游分支，无法推送或拉取。',
    }
    const en = {
      nav: 'Plugin sync',
      title: 'Plugin sync',
      loading: 'Reading…',
      noProfile: 'No profile found: DSH may never have started on this machine.',
      check: 'Compare',
      pull: 'Pull from Git',
      push: 'Push to Git',
      pulling: 'Pulling…',
      pushing: 'Pushing…',
      badgeOk: 'Machine matches Git',
      badgePending: 'Differs from Git',
      empty: 'Both sides are empty.',
      colPlugin: 'Plugin',
      colLocal: 'Machine',
      colGit: 'In Git',
      colDiff: 'Difference',
      localNone: 'absent',
      localOn: 'on',
      localOff: 'off',
      gitNone: 'none',
      stateOk: 'in sync',
      stateMissing: 'to install',
      stateOff: 'to switch on',
      stateOn: 'to switch off',
      stateExtra: 'only here',
      counts: '{local} here · {git} in Git · {ok} in sync',
      repo: 'branch {branch} · ahead {ahead} · behind {behind}',
      repoDirty: ' · list has uncommitted changes',
      repoNoUpstream: ' · no upstream branch',
      workingCheck: 'Checking…',
      workingPull: 'Pulling and applying…',
      workingPush: 'Writing and pushing…',
      doneCheck: 'Checked: {local} here · {git} in Git · {pending} to do',
      failed: 'Failed: {error}',
      askPull: 'Git and this machine differ in {n} places (to install {missing} · to switch on {off} · to switch off {on}). Pulling changes this machine to match Git. Continue?',
      askPush: 'This machine and Git differ in {n} places (to install {missing} · to switch on {off} · to switch off {on} · only here {extra}). Pushing overwrites the list in Git. Continue?',
      yesPull: 'Pull',
      yesPush: 'Push',
      cancel: 'Cancel',
      samePull: 'Both sides match; nothing to pull.',
      behindNote: '\nThe remote has {behind} commit(s) you do not have.',
      samePush: 'Both sides match; nothing to push.',
      hostStale: 'This endpoint does not exist (404): the host half is still the old build. Restart DSH and try again.',
      badResponse: 'The server did not answer with JSON (HTTP {status}): {sample}',
      noUpstream: 'This repository has no upstream branch, so there is nothing to push or pull.',
    }

    const CSS = `
      .ps_wrap { display: flex; flex-direction: column; gap: 10px; font-size: 13px; }
      .ps_head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
      .ps_title { font-weight: 600; }
      .ps_badge { padding: 1px 8px; border-radius: 999px; font-size: 12px; border: 1px solid currentColor; opacity: .85; }
      .ps_badge.ok { color: #2f9e57; }
      .ps_badge.pending { color: #c9842a; }
      .ps_counts { opacity: .7; font-variant-numeric: tabular-nums; }
      .ps_repo { opacity: .55; font-size: 12px; }
      .ps_table { width: 100%; border-collapse: collapse; }
      .ps_table th, .ps_table td { text-align: left; padding: 4px 8px; border-bottom: 1px solid rgba(127,127,127,.18); }
      .ps_table th { font-weight: 500; opacity: .6; font-size: 12px; }
      .ps_st { font-size: 12px; }
      .ps_st.missing, .ps_st.off, .ps_st.on, .ps_st.extra { color: #c9842a; }
      .ps_st.ok { opacity: .65; }
      .ps_actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
      .ps_btn { padding: 4px 12px; border-radius: 6px; border: 1px solid rgba(127,127,127,.35); background: transparent; color: inherit; cursor: pointer; font-size: 13px; }
      .ps_btn:hover:not(:disabled) { border-color: var(--dsw-alias-link); color: var(--dsw-alias-link); }
      .ps_btn:disabled { opacity: .5; cursor: default; }
      .ps_note { opacity: .75; font-size: 12px; white-space: pre-wrap; }
      .ps_note.run { opacity: .85; color: var(--dsw-alias-link); }
      .ps_note.ok { opacity: .85; color: #2f9e57; }
      .ps_note.err { opacity: .9; color: #c0563e; }
      .ps_confirm { border: 1px solid rgba(201,132,42,.55); border-radius: 6px; padding: 8px 10px; display: flex; flex-direction: column; gap: 8px; }
      .ps_confirm_text { font-size: 12px; color: #c9842a; line-height: 1.5; }
      .ps_btn.primary { border-color: #c9842a; color: #c9842a; }
    `

    function fill(template, values) {
      return String(template).replace(/\{(\w+)\}/g, (whole, key) => (values[key] === undefined ? whole : String(values[key])))
    }

    function translate(t, key) {
      const bound = typeof t === 'function' ? t(key) : undefined
      if (typeof bound === 'string' && bound.length > 0) return bound
      return zh[key] ?? key
    }

    /** Read JSON without pretending a 404 page is one. */
    async function readJson(response, tr) {
      const text = await response.text()
      if (!response.ok) {
        if (response.status === 404) throw new Error(tr('hostStale'))
        throw new Error(fill(tr('badResponse'), { status: response.status, sample: text.slice(0, 80) }))
      }
      try {
        return JSON.parse(text)
      } catch {
        throw new Error(fill(tr('badResponse'), { status: response.status, sample: text.slice(0, 80) }))
      }
    }

    function Panel({ t }) {
      const tr = useCallback((key) => translate(t, key), [t])
      const [report, setReport] = useState(null)
      const [note, setNote] = useState(null)
      const [busy, setBusy] = useState('')
      const [confirm, setConfirm] = useState(null)

      const load = useCallback(async () => {
        try {
          const response = await fetch(STATUS_URL, { cache: 'no-store' })
          const body = await readJson(response, tr)
          if (body === null || typeof body !== 'object') throw new Error('unexpected status body')
          setReport(body)
          return body
        } catch (error) {
          setReport({ ok: false, error: String(error?.message ?? error) })
          return null
        }
      }, [tr])

      useEffect(() => {
        trail('panel-mounted', {})
        void load()
      }, [load])

      const check = useCallback(async () => {
        setBusy('check')
        setNote({ text: tr('workingCheck'), kind: 'run' })
        const body = await load()
        setBusy('')
        if (body === null || body.ok === false) {
          setNote({ text: fill(tr('failed'), { error: body?.error ?? '' }), kind: 'err' })
          return
        }
        trail('check-done', { local: body.localCount, git: body.gitCount, pending: body.pending })
        setNote({
          text: fill(tr('doneCheck'), { local: body.localCount ?? 0, git: body.gitCount ?? 0, pending: body.pending ?? 0 }),
          kind: 'ok',
        })
      }, [load, tr])

      // Compare first, then ask. Pull and push never happen without this step.
      const ask = useCallback(async (key) => {
        setBusy('check')
        setNote({ text: tr('workingCheck'), kind: 'run' })
        setConfirm(null)
        let body = null
        try {
          const response = await fetch(CHECK_URL, { method: 'POST' })
          body = await readJson(response, tr)
        } catch (error) {
          setBusy('')
          setNote({ text: fill(tr('failed'), { error: String(error?.message ?? error) }), kind: 'err' })
          return
        }
        setBusy('')
        if (body === null || body.ok === false) {
          setNote({ text: fill(tr('failed'), { error: body?.error ?? '' }), kind: 'err' })
          return
        }
        const summary = body.summary ?? {}
        const n = (summary.missing ?? 0) + (summary.off ?? 0) + (summary.on ?? 0) + (key === 'push' ? summary.extra ?? 0 : 0)
        if (n === 0) {
          setNote({ text: tr(key === 'pull' ? 'samePull' : 'samePush'), kind: 'ok' })
          return
        }
        setNote(null)
        const remoteNote = (body.behind ?? 0) > 0 ? fill(tr('behindNote'), { behind: body.behind }) : ''
        setConfirm({
          key,
          text: `${fill(tr(key === 'pull' ? 'askPull' : 'askPush'), {
            n,
            missing: summary.missing ?? 0,
            off: summary.off ?? 0,
            on: summary.on ?? 0,
            extra: summary.extra ?? 0,
          })}${remoteNote}`,
        })
      }, [load, tr])

      const call = useCallback(async (url, key) => {
        setBusy(key)
        setConfirm(null)
        setNote({ text: tr(key === 'pull' ? 'workingPull' : 'workingPush'), kind: 'run' })
        try {
          const response = await fetch(url, { method: 'POST' })
          const body = await readJson(response, tr)
          trail(key, { ok: body?.ok ?? null, changed: Array.isArray(body?.changed) ? body.changed.length : 0 })
          const text = typeof body?.output === 'string' && body.output.length > 0 ? body.output : tr('workingCheck')
          setNote({ text, kind: body?.ok === false ? 'err' : 'ok' })
          await load()
        } catch (error) {
          trail(`${key}-failed`, { error: String(error).slice(0, 200) })
          setNote({ text: fill(tr('failed'), { error: String(error?.message ?? error) }), kind: 'err' })
        } finally {
          setBusy('')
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
      const counts = fill(tr('counts'), {
        local: report.localCount ?? 0,
        git: report.gitCount ?? 0,
        ok: report.summary?.ok ?? 0,
      })
      const repo = report.repo ?? {}
      const repoLine = [
        fill(tr('repo'), { branch: repo.branch ?? '?', ahead: repo.ahead ?? 0, behind: repo.behind ?? 0 }),
        repo.hasUpstream === false ? tr('repoNoUpstream') : '',
        repo.manifestDirty ? tr('repoDirty') : '',
      ].join('')

      const localText = (row) => (row.installed ? (row.running ? tr('localOn') : tr('localOff')) : tr('localNone'))
      const gitText = (row) => (row.inGit ? (row.gitEnabled ? tr('localOn') : tr('localOff')) : tr('gitNone'))

      const button = (key, label, onClick, extraDisabled) => h('button', {
        type: 'button',
        className: 'ps_btn',
        disabled: busy !== '' || extraDisabled === true,
        'aria-busy': busy === key ? 'true' : undefined,
        onClick,
      }, busy === key ? tr(`working${key[0].toUpperCase()}${key.slice(1)}`) : tr(label))

      return h('div', { className: 'ps_wrap' },
        h('div', { className: 'ps_head' },
          h('span', { className: 'ps_title' }, tr('title')),
          h('span', { className: `ps_badge ${consistent ? 'ok' : 'pending'}` },
            consistent ? tr('badgeOk') : tr('badgePending')),
          h('span', { className: 'ps_counts' }, counts)),
        h('div', { className: 'ps_actions' },
          button('check', 'check', () => { void check() }),
          button('pull', 'pull', () => { void ask('pull') }),
          button('push', 'push', () => { void ask('push') }, report.gitSource !== 'git')),
        confirm === null ? null : h('div', { className: 'ps_confirm' },
          h('div', { className: 'ps_confirm_text' }, confirm.text),
          h('div', { className: 'ps_actions' },
            h('button', {
              type: 'button',
              className: 'ps_btn primary',
              onClick: () => { void call(confirm.key === 'pull' ? PULL_URL : PUSH_URL, confirm.key) },
            }, tr(confirm.key === 'pull' ? 'yesPull' : 'yesPush')),
            h('button', { type: 'button', className: 'ps_btn', onClick: () => setConfirm(null) }, tr('cancel')))),
        note === null ? null : h('div', { className: `ps_note ${note.kind}` }, note.text),
        h('div', { className: 'ps_repo' }, repoLine),
        rows.length === 0
          ? h('div', { className: 'ps_note' }, tr('empty'))
          : h('table', { className: 'ps_table' },
            h('thead', null, h('tr', null,
              h('th', null, tr('colPlugin')),
              h('th', null, tr('colLocal')),
              h('th', null, tr('colGit')),
              h('th', null, tr('colDiff')))),
            h('tbody', null, rows.map((row) => h('tr', { key: row.key ?? row.target },
              h('td', null, String(row.target ?? '')),
              h('td', null, localText(row)),
              h('td', null, gitText(row)),
              h('td', null, h('span', { className: `ps_st ${row.state ?? ''}` },
                tr(`state${String(row.state ?? '').replace(/^./, (c) => c.toUpperCase())}`))))))))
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
            .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
            .then((body) => trail('status-probe', {
              ok: body?.ok !== false,
              rows: body?.rows?.length ?? -1,
              pending: body?.pending ?? null,
              git: body?.gitCount ?? null,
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