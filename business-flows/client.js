/**
 * Client half of Business Flows (业务流程) — snapshot × template × schedule.
 *
 * Two registrations:
 *   1. A `conversation.view` tab: left column lists this project's snapshots
 *      plus every template (templates are global, snapshots are per project),
 *      right pane opens one snapshot or one template. A snapshot is rendered
 *      markdown and can be edited in place; a template is an instruction that
 *      can be run now or on a schedule, producing the next version of that
 *      template's snapshot in this project.
 *   2. A `conversation.chat.assistant-actions` seat: the 「收藏」 button. One
 *      click files that turn's question and answer as a new snapshot.
 *
 * images: pasted into the editor they upload next to the note and are
 * referenced relatively, so the vault stays Obsidian-compatible.
 */

window.__ModuleLoader__.load({
  id: '@local/business-flows',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useRef, useEffect, useCallback } = React

    const NS = 'businessFlows'
    const RPC_CHANNEL = '/api'
    const RPC_METHOD = 'business-flows/rpc'
    const POLL_MS = 2000

    const primitives = (() => {
      try { return require('@deepseek-ai/dsh-client-ui-primitives') ?? null } catch (_unavailable) { return null }
    })()
    const defined = (value) => value !== undefined && value !== null
    const MarkdownText = primitives !== null && defined(primitives.MarkdownText) ? primitives.MarkdownText : null

    const zh = {
      'title': '业务流程',
      'collect': '收藏',
      'saved': '已收藏',
      'collectFailed': '收藏失败',
      'loadFailed': '读取失败',
      'newSnapshot': '新建快照',
      'searchPh': '搜索标题与正文',
      'cancel': '取消',
      'save': '保存',
      'edit': '编辑',
      'saveFailed': '保存失败',
      'uploadFailed': '图片上传失败',
      'openFailed': '打开失败',
      'rename': '改名',
      'del': '删除',
      'confirmDelete': '删除？',
      'empty': '还没有快照',
      'templates': '模板',
      'snapshots': '本项目快照',
      'run': '立即执行',
      'running': '执行中…',
      'distill': '变成模板',
      'distilling': '提炼中…',
      'compare': '与上一版对比',
      'compareTitle': '版本对比',
      'back': '返回',
      'schedule': '定时',
      'scheduleOff': '关闭',
      'every10': '每 10 分钟',
      'every30': '每 30 分钟',
      'every60': '每 1 小时',
      'daily': '每天 09:00',
      'weekly': '每周一 09:00',
      'onCommit': '每次提交后',
      'custom': '自定义',
      'customPh': '分 时 日 月 周，例：0 9 * * *',
      'lastOk': '上次成功',
      'lastFail': '上次失败',
      'lastSkip': '上次跳过',
      'retry': '重试',
      'delta': '相对上一版',
      'gone': '（模板已删除）',
      'triggerTimer': '定时',
      'triggerCommit': '提交后',
      'triggerManual': '手动',
      'markdown.copy': '复制',
      'markdown.copied': '已复制',
      'markdown.code': '代码',
      'markdown.wrap': '换行',
      'markdown.unwrap': '不换行',
      'markdown.footnotes': '脚注',
      'ps.run': '运行提示词',
      'ps.distill': '提炼提示词',
      'ps.runVars': '变量：{{templateName}} {{version}} {{prompt}} {{previous}}',
      'ps.distillVars': '变量：{{body}} {{question}}',
      'ps.reset': '恢复默认',
      'ps.save': '保存',
      'ps.saved': '已保存',
      'ps.loading': '读取中…',
    }
    const en = {
      'title': 'Business Flows',
      'collect': 'Save',
      'saved': 'Saved',
      'collectFailed': 'Save failed',
      'loadFailed': 'Load failed',
      'newSnapshot': 'New snapshot',
      'searchPh': 'Search titles and bodies',
      'cancel': 'Cancel',
      'save': 'Save',
      'edit': 'Edit',
      'saveFailed': 'Save failed',
      'uploadFailed': 'Image upload failed',
      'openFailed': 'Open failed',
      'rename': 'Rename',
      'del': 'Delete',
      'confirmDelete': 'Delete?',
      'empty': 'No snapshots yet',
      'templates': 'Templates',
      'snapshots': 'This project',
      'run': 'Run now',
      'running': 'Running…',
      'distill': 'Make template',
      'distilling': 'Distilling…',
      'compare': 'Compare with previous',
      'compareTitle': 'Version compare',
      'back': 'Back',
      'schedule': 'Schedule',
      'scheduleOff': 'Off',
      'every10': 'Every 10 min',
      'every30': 'Every 30 min',
      'every60': 'Every hour',
      'daily': 'Daily 09:00',
      'weekly': 'Mondays 09:00',
      'onCommit': 'After each commit',
      'custom': 'Custom',
      'customPh': 'min hour day month weekday',
      'lastOk': 'Last run OK',
      'lastFail': 'Last run failed',
      'lastSkip': 'Skipped',
      'retry': 'Retry',
      'delta': 'vs previous',
      'gone': '(template deleted)',
      'triggerTimer': 'scheduled',
      'triggerCommit': 'on commit',
      'triggerManual': 'manual',
      'markdown.copy': 'Copy',
      'markdown.copied': 'Copied',
      'markdown.code': 'Code',
      'markdown.wrap': 'Wrap',
      'markdown.unwrap': 'Unwrap',
      'markdown.footnotes': 'Footnotes',
      'ps.run': 'Run prompt',
      'ps.distill': 'Distill prompt',
      'ps.runVars': 'Variables: {{templateName}} {{version}} {{prompt}} {{previous}}',
      'ps.distillVars': 'Variables: {{body}} {{question}}',
      'ps.reset': 'Reset to default',
      'ps.save': 'Save',
      'ps.saved': 'Saved',
      'ps.loading': 'Loading…',
    }

    function markdownLabels(t) {
      return {
        code: {
          copyLabel: t('markdown.copy'),
          copiedLabel: t('markdown.copied'),
          toolbarLabels: {
            codeLabel: t('markdown.code'),
            wrapLabel: t('markdown.wrap'),
            unwrapLabel: t('markdown.unwrap'),
          },
        },
        footnotes: t('markdown.footnotes'),
      }
    }

    const CSS = `
      [data-conversation-content]:has([data-business-flows-view]) [data-conversation-region=composer],[data-conversation-content]:has([data-business-flows-view]) [data-width-handle]{display:none !important}
      .bfc{display:flex;flex-direction:column;height:100%;min-height:0;flex:1 1 0;overflow:hidden;
        color:var(--dsw-alias-label-primary,inherit);font-size:12px;line-height:18px;background:var(--dsw-alias-bg-layer-1,transparent)}
      .bfc-toolbar{display:flex;align-items:center;gap:8px;padding:7px 12px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
      .bfc-brand{flex:0 0 auto;width:22px;height:22px;display:inline-flex;align-items:center;justify-content:center;border-radius:6px;
        background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-layer-1);font-size:12px;font-weight:700}
      .bfc-title{flex:0 1 auto;min-width:60px;font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .bfc-proj{flex:0 0 auto;color:var(--dsw-alias-label-tertiary);font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:220px}
      .bfc-spacer{flex:1 1 auto}
      .bfc-btn{border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-primary);
        font:inherit;font-size:12px;padding:2px 9px;border-radius:6px;cursor:pointer;white-space:nowrap}
      .bfc-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l2)}
      .bfc-btn:disabled{opacity:.4;cursor:not-allowed}
      .bfc-btn.primary{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
      .bfc-btn.danger{border-color:transparent;color:var(--dsw-alias-state-error-primary,#e5484d)}
      .bfc-palette{flex:0 0 auto;width:240px;min-width:0;display:flex;flex-direction:column;min-height:0;
        border-right:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
      .bfc-pal-scroll{flex:1 1 auto;min-height:0;overflow:auto;padding:0 8px 10px;display:flex;flex-direction:column;gap:2px}
      .bfc-group{display:flex;align-items:baseline;gap:6px;padding:10px 6px 4px;font-size:11px;color:var(--dsw-alias-label-tertiary)}
      .bfc-group .cnt{opacity:.7}
      .bfc-card{position:relative;display:flex;align-items:center;gap:6px;padding:6px 8px;border-radius:8px;cursor:pointer;user-select:none}
      .bfc-card:hover{background:var(--dsw-alias-bg-layer-2)}
      .bfc-card.active{background:var(--dsw-alias-bg-layer-2)}
      .bfc-card.active .bfc-card-title{color:var(--dsw-alias-brand-primary)}
      .bfc-card-title{flex:1 1 auto;min-width:0;font-weight:500;font-size:12px;line-height:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .bfc-ver{flex:0 0 auto;font-size:10px;line-height:15px;padding:0 5px;border-radius:4px;
        color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);font-variant-numeric:tabular-nums}
      .bfc-card-actions{display:none;flex:0 0 auto;gap:2px}
      .bfc-card:hover .bfc-card-actions,.bfc-card.active .bfc-card-actions{display:flex}
      .bfc-icon-btn{border:0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;
        padding:1px 4px;border-radius:4px;cursor:pointer;line-height:1}
      .bfc-icon-btn:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2)}
      .bfc-row-form{display:flex;align-items:center;gap:4px;padding:4px 6px;width:100%}
      .bfc-input{flex:1 1 auto;min-width:0;font:inherit;font-size:12px;padding:2px 8px;border-radius:6px;
        border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);outline:none}
      .bfc-input:focus{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2)}
      .bfc-search{position:relative;display:flex;align-items:center;margin:10px 8px 4px}
      .bfc-search .bfc-input{padding-right:24px}
      .bfc-clear{position:absolute;right:4px;border:0;background:none;color:var(--dsw-alias-label-secondary);
        font-size:12px;line-height:1;padding:2px 4px;border-radius:4px;cursor:pointer}
      .bfc-clear:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2)}
      .bfc-pal-foot{padding:8px;border-top:1px solid var(--dsw-alias-border-l1)}
      .bfc-new-btn{width:100%;text-align:left;border:1px dashed var(--dsw-alias-border-l1);background:transparent;
        color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;padding:5px 8px;border-radius:8px;cursor:pointer}
      .bfc-new-btn:hover:not(:disabled){color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l2)}
      .bfc-new-btn:disabled{opacity:.5;cursor:default}
      .bfc-resizer{flex:0 0 8px;cursor:col-resize;background:transparent;position:relative;z-index:5}
      .bfc-resizer:hover,.bfc-resizer.active{background:var(--dsw-alias-border-l1)}
      .bfc-stage{flex:1 1 auto;display:flex;flex-direction:column;min-width:0;min-height:0}
      .bfc-reader{flex:1 1 auto;overflow:auto;padding:16px 20px 28px;min-height:0;font-size:13px;line-height:1.7}
      .bfc-reader-empty{height:100%;display:flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary);font-size:11px}
      .bfc-editor-wrap{flex:1 1 auto;display:flex;min-height:0}
      .bfc-editor{flex:1 1 auto;width:100%;box-sizing:border-box;resize:none;border:0;outline:none;background:transparent;
        color:var(--dsw-alias-label-primary);font:12px/1.7 ui-monospace,SFMono-Regular,Menlo,monospace;padding:14px 20px;min-height:0}
      .bfc-error{padding:8px 20px;color:var(--dsw-alias-state-error-primary,#e5484d);font-size:11px}
      .bfc-head{display:flex;flex-direction:column;gap:6px;padding:14px 20px 0}
      .bfc-head-row{display:flex;align-items:center;gap:8px;min-width:0}
      .bfc-head-row h1{margin:0;font-size:16px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .bfc-badge{flex:0 0 auto;font-size:10px;line-height:16px;padding:0 6px;border-radius:4px;
        border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary)}
      .bfc-meta{font-size:11px;color:var(--dsw-alias-label-tertiary);display:flex;gap:8px;flex-wrap:wrap;align-items:center}
      .bfc-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:10px 20px 0}
      .bfc-last{font-size:11px;color:var(--dsw-alias-label-tertiary);display:flex;gap:6px;align-items:center;padding:6px 20px 0}
      .bfc-last.fail{color:var(--dsw-alias-state-error-primary,#e5484d)}
      .bfc-vbar{display:flex;align-items:center;gap:4px;flex-wrap:wrap;padding:10px 20px 0;font-size:11px;color:var(--dsw-alias-label-tertiary)}
      .bfc-vchip{font:inherit;font-size:11px;padding:1px 7px;border-radius:5px;border:1px solid var(--dsw-alias-border-l1);
        background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
      .bfc-vchip:hover{border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary)}
      .bfc-vchip.on{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}
      .bfc-delta{margin:8px 20px 0;padding:5px 9px;border-radius:6px;font-size:11px;
        background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
      .bfc-sched{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:8px 20px 0}
      .bfc-select{font:inherit;font-size:11.5px;padding:2px 6px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);
        background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}
      .bfc-field-label{font-size:11px;color:var(--dsw-alias-label-tertiary)}
      .bfc-diff{padding:10px 20px 28px;font:12px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace;overflow:auto}
      .bfc-diff-line{white-space:pre-wrap;word-break:break-word;padding:0 4px;border-radius:3px}
      .bfc-diff-line.add{background:rgba(46,164,79,.13)}
      .bfc-diff-line.del{background:rgba(229,72,77,.13);text-decoration:line-through;opacity:.75}
      .bfc-a :first-child{margin-top:0}
      .bfc-tail-btn{border:none;background:none;color:var(--dsw-alias-label-tertiary,inherit);opacity:.9;font-size:12px;line-height:1;
        height:calc(24px + var(--dsh-content-font-delta,0px));padding:0 6px;border-radius:6px;cursor:pointer;
        display:inline-flex;align-items:center;gap:3px;white-space:nowrap}
      .bfc-tail-btn:hover:not(:disabled){opacity:1;background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.14))}
      .bfc-tail-btn[disabled]{opacity:.45;cursor:default}
      .bfc-mini-btn{border:none;background:none;color:inherit;opacity:.75;font-size:12px;padding:4px 8px;border-radius:6px;cursor:pointer;white-space:nowrap}
      .bfc-mini-btn:hover:not(:disabled){opacity:1;background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.16))}
      .bfc-mini-btn:disabled{opacity:.4;cursor:default}
      .bfc-mini-btn.primary{opacity:1;font-weight:600}
      .bfc-pset{display:flex;flex-direction:column;gap:14px;padding:4px 0 24px}
      .bfc-pset-field{display:flex;flex-direction:column;gap:6px}
      .bfc-pset-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
      .bfc-pset-label{font-size:13px;color:var(--dsw-alias-label-primary)}
      .bfc-pset-reset{border:0;background:transparent;padding:0;cursor:pointer;font-size:12px;color:var(--dsw-alias-brand-primary)}
      .bfc-pset-vars{font-size:11px;color:var(--dsw-alias-label-tertiary)}
      .bfc-pset-text{box-sizing:border-box;width:100%;min-height:180px;resize:vertical;border-radius:8px;
        border:1px solid var(--dsw-alias-border-l2);padding:8px 10px;font-family:inherit;font-size:12.5px;line-height:1.6;
        background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);outline:none}
      .bfc-pset-actions{display:flex;align-items:center;gap:10px}
      .bfc-pset-note{font-size:12px;color:var(--dsw-alias-label-tertiary)}
    `

    const ctxRef = { service: null }

    /** One shaped RPC call through the client connection carrier. */
    async function callRpc(action, args) {
      const service = ctxRef.service
      if (service === null || typeof service.rpc?.call !== 'function') {
        throw new Error('connection service is unavailable')
      }
      const result = await service.rpc.call(RPC_CHANNEL, RPC_METHOD, { action, ...args })
      if (result === null || typeof result !== 'object' || result.ok !== true) {
        throw new Error(String(result?.error?.message ?? 'rpc returned no payload'))
      }
      return result.value
    }

    /**
     * Split a note body into markdown / image segments at image-only lines.
     */
    function bodySegments(body) {
      const segments = []
      let text = ''
      for (const line of String(body ?? '').split('\n')) {
        const md = /^\s*(?:>\s*)*!\[[^\]]*\]\([^\s)]*\.assets\/([^\s)]+)[^)]*\)\s*$/.exec(line)
        const wiki = md === null ? /^\s*(?:>\s*)*!\[\[([^\]|]+?)(?:\|[^\]]*)?\]\]\s*$/.exec(line) : null
        if (md !== null || wiki !== null) {
          if (text.trim() !== '') segments.push({ type: 'md', text })
          text = ''
          segments.push({ type: 'img', name: (md !== null ? md[1] : wiki[1]).trim() })
        } else {
          text += `${line}\n`
        }
      }
      if (text.trim() !== '') segments.push({ type: 'md', text })
      return segments
    }

    /**
     * Wrap bare absolute local paths in markdown links with a custom
     * `bfc-path:` scheme so they become clickable.
     */
    function linkifyPaths(text) {
      if (typeof text !== 'string' || text === '') return text ?? ''
      let inFence = false
      return text.split('\n').map((line) => {
        if (/^\s*(```|~~~)/.test(line)) {
          inFence = !inFence
          return line
        }
        if (inFence) return line
        return line.replace(/(^|[\s(（【「"'<])(\/(?:Users|Volumes|private|home|opt|tmp)[^\s()<>）】」"',；。！？]+)/g, (all, lead, target) => `${lead}[${target}](bfc-path:${encodeURIComponent(target)})`)
      }).join('\n')
    }

    /** The version marker line is bookkeeping — never rendered. */
    function stripMarker(body) {
      const lines = String(body ?? '').split('\n')
      if (lines.length > 0 && /^<!--bfc tpl=/.test(lines[0].trim())) {
        return lines.slice(1).join('\n').replace(/^\s*\n/, '')
      }
      return String(body ?? '')
    }

    function AnswerBody(props) {
      const { segments, labels, images } = props
      if (segments.length === 0) return null
      const renderMd = (text, key) => (MarkdownText !== null
        ? h(MarkdownText, { key, text: linkifyPaths(text), labels })
        : h('div', { key, style: { whiteSpace: 'pre-wrap' } }, linkifyPaths(text)))
      if (segments.length === 1 && segments[0].type === 'md') return renderMd(segments[0].text, 'm0')
      return h('div', { className: 'bfc-a' },
        segments.map((segment, index) => segment.type === 'img'
          ? (typeof images?.[segment.name] === 'string'
            ? h('img', {
              key: `i${index}`,
              src: images[segment.name],
              alt: segment.name,
              style: { maxWidth: '100%', borderRadius: 8, margin: '8px 0' },
            })
            : null)
          : renderMd(segment.text, `m${index}`)),
      )
    }

    /** The 「收藏」 action: one click files this turn into a fresh snapshot. */
    function CollectTail(props) {
      const { t, callRpc } = props
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
      const messageId = typeof props.messageId === 'string' ? props.messageId : ''

      const [busy, setBusy] = useState(false)
      const [done, setDone] = useState(false)
      const [error, setError] = useState('')
      const disabled = done || busy || sessionId === '' || messageId === ''

      const collect = useCallback(async () => {
        if (disabled) return
        setBusy(true)
        setError('')
        try {
          await callRpc('collect', { sessionId, messageId })
          setDone(true)
        } catch (failure) {
          setError(String(failure?.message ?? failure))
        } finally {
          setBusy(false)
        }
      }, [callRpc, disabled, messageId, sessionId])

      useEffect(() => {
        if (error === '') return undefined
        const timer = setTimeout(() => setError(''), 4000)
        return () => clearTimeout(timer)
      }, [error])

      return h('button', {
        type: 'button',
        className: 'bfc-tail-btn',
        disabled,
        title: error !== '' ? error : t('collect'),
        onClick: collect,
      }, done ? t('saved') : error !== '' ? t('collectFailed') : `＋ ${t('collect')}`)
    }

    // ---- small formatting helpers -----------------------------------------

    function shortTime(ms) {
      const n = Number(ms)
      if (!Number.isFinite(n) || n <= 0) return ''
      const d = new Date(n)
      const pad = (v) => String(v).padStart(2, '0')
      return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    }

    function clockTime(ms) {
      const n = Number(ms)
      if (!Number.isFinite(n) || n <= 0) return ''
      const d = new Date(n)
      const pad = (v) => String(v).padStart(2, '0')
      return `${pad(d.getHours())}:${pad(d.getMinutes())}`
    }

    function secondsOf(ms) {
      const n = Number(ms)
      if (!Number.isFinite(n) || n < 0) return ''
      if (n < 1000) return '<1 秒'
      return `${Math.round(n / 1000)} 秒`
    }

    const SCHEDULE_PRESETS = [
      { value: 'off', labelKey: 'scheduleOff' },
      { value: 'every:600', labelKey: 'every10' },
      { value: 'every:1800', labelKey: 'every30' },
      { value: 'every:3600', labelKey: 'every60' },
      { value: 'cron:0 9 * * *', labelKey: 'daily' },
      { value: 'cron:0 9 * * 1', labelKey: 'weekly' },
      { value: 'commit', labelKey: 'onCommit' },
      { value: 'custom', labelKey: 'custom' },
    ]

    /** Current select value for one schedule entry. */
    function presetOf(schedule) {
      if (schedule === null || schedule === undefined || schedule.enabled === false || schedule.mode === 'off') return 'off'
      if (schedule.mode === 'commit') return 'commit'
      if (schedule.mode === 'every') {
        const known = ['600', '1800', '3600'].find(value => Number(value) === Number(schedule.everySeconds))
        return known === undefined ? 'custom' : `every:${known}`
      }
      if (schedule.mode === 'cron') {
        const known = ['0 9 * * *', '0 9 * * 1'].find(value => value === String(schedule.cron ?? '').trim())
        return known === undefined ? 'custom' : `cron:${known}`
      }
      return 'off'
    }

    /** Note pane: open one snapshot or one template. */
    function FlowsPage(props) {
      const safeProps = props && typeof props === 'object' ? props : {}
      const t = typeof safeProps.t === 'function' ? safeProps.t : (key) => zh[key] || key
      const sessionId = typeof safeProps.sessionId === 'string' ? safeProps.sessionId : ''
      const rpc = typeof safeProps.callRpc === 'function' ? safeProps.callRpc : callRpc

      const [data, setData] = useState(null)
      const [error, setError] = useState('')
      const [selected, setSelected] = useState(null) // { kind: 'snapshot'|'template', id }
      const [detail, setDetail] = useState(null)     // snapshot detail
      const [tpl, setTpl] = useState(null)           // template detail
      const [editing, setEditing] = useState(false)
      const [draft, setDraft] = useState('')
      const [noteError, setNoteError] = useState('')
      const [images, setImages] = useState({})
      const [query, setQuery] = useState('')
      const [busy, setBusy] = useState('')           // '' | 'distill' | 'run' | 'save'
      const [compare, setCompare] = useState(null)   // { lines, delta, a, b }
      const [confirmId, setConfirmId] = useState('')
      const [renameId, setRenameId] = useState('')
      const [renameTitle, setRenameTitle] = useState('')
      const [scheduleMenu, setScheduleMenu] = useState(false)
      const [cronDraft, setCronDraft] = useState('')
      const [presetDraft, setPresetDraft] = useState('')
      const taRef = useRef(null)
      const labels = markdownLabels(t)

      const selectedSnapshot = selected !== null && selected.kind === 'snapshot' ? selected.id : ''
      const selectedTemplate = selected !== null && selected.kind === 'template' ? selected.id : ''

      const reload = useCallback(async () => {
        if (sessionId === '') { setData({ snapshots: [], templates: [], project: {} }); return }
        try {
          const value = await rpc('list', { sessionId })
          setData(value)
          setError('')
        } catch (failure) {
          setData({ snapshots: [], templates: [], project: {} })
          setError(String(failure?.message ?? failure))
        }
      }, [rpc, sessionId])

      // Reset the panes when the session (hence the project) changes.
      useEffect(() => {
        setSelected(null)
        setDetail(null)
        setTpl(null)
        setEditing(false)
        setCompare(null)
        reload()
      }, [sessionId])

      const openSnapshot = useCallback(async (id) => {
        setSelected({ kind: 'snapshot', id })
        setCompare(null)
        setEditing(false)
        setTpl(null)
        setDetail(null)
        try {
          const value = await rpc('snapshot', { sessionId, id })
          setDetail(value)
        } catch (failure) {
          setError(String(failure?.message ?? failure))
        }
      }, [rpc, sessionId])

      const openTemplate = useCallback(async (id) => {
        setSelected({ kind: 'template', id })
        setCompare(null)
        setEditing(false)
        setDetail(null)
        setTpl(null)
        try {
          const value = await rpc('template', { sessionId, id })
          setTpl(value)
          setCronDraft(String(value?.schedule?.cron ?? ''))
        } catch (failure) {
          setError(String(failure?.message ?? failure))
        }
      }, [rpc, sessionId])

      // Snapshot images as data URLs over the authorized channel.
      const detailBody = detail?.snapshot?.body ?? ''
      const segmentList = detail === null ? [] : bodySegments(stripMarker(detailBody))
      useEffect(() => {
        if (detail === null || sessionId === '') {
          setImages({})
          return undefined
        }
        const names = [...new Set(segmentList.filter(segment => segment.type === 'img').map(segment => segment.name))]
        if (names.length === 0) {
          setImages({})
          return undefined
        }
        let cancelled = false
        rpc('assets', { sessionId, id: detail.snapshot.id, names }).then(
          (value) => { if (!cancelled) setImages(value?.images ?? {}) },
          () => { if (!cancelled) setImages({}) },
        )
        return () => { cancelled = true }
      }, [detail?.snapshot?.id, detailBody, rpc, sessionId])

      // A template opened while its timer is mid-run keeps refreshing itself.
      const runningNow = tpl?.running === true
      useEffect(() => {
        if (!runningNow || sessionId === '') return undefined
        let cancelled = false
        const timer = setInterval(() => {
          if (cancelled) return
          reload().catch(() => {})
          if (selectedTemplate !== '') {
            rpc('template', { sessionId, id: selectedTemplate }).then((value) => {
              if (!cancelled) setTpl(value)
            }, () => {})
          }
        }, POLL_MS)
        return () => { cancelled = true; clearInterval(timer) }
      }, [runningNow, reload, rpc, selectedTemplate, sessionId])

      const submitCreate = async () => {
        if (sessionId === '') return
        try {
          const value = await rpc('create', { sessionId })
          await reload()
          if (value?.snapshot?.id) openSnapshot(value.snapshot.id)
        } catch (failure) {
          setError(String(failure?.message ?? failure))
        }
      }

      const startEdit = () => {
        setDraft(typeof detail?.snapshot?.body === 'string' ? detail.snapshot.body : (typeof tpl?.template?.prompt === 'string' ? tpl.template.prompt : ''))
        setNoteError('')
        setEditing(true)
      }

      const submitSave = async () => {
        if (selectedSnapshot !== '') {
          if (detail === null) return
          setBusy('save')
          try {
            await rpc('save', { sessionId, id: detail.snapshot.id, body: draft })
            setDetail(prev => prev === null ? prev : { ...prev, snapshot: { ...prev.snapshot, body: draft } })
            setEditing(false)
            setNoteError('')
            reload()
          } catch (failure) {
            setNoteError(`${t('saveFailed')}：${String(failure?.message ?? failure)}`)
          } finally {
            setBusy('')
          }
          return
        }
        if (selectedTemplate !== '') {
          setBusy('save')
          try {
            const value = await rpc('saveTemplate', { sessionId, id: selectedTemplate, prompt: draft })
            setTpl(prev => prev === null ? prev : { ...prev, template: value.template })
            setEditing(false)
            setNoteError('')
            reload()
          } catch (failure) {
            setNoteError(`${t('saveFailed')}：${String(failure?.message ?? failure)}`)
          } finally {
            setBusy('')
          }
        }
      }

      const submitRemove = async (id) => {
        try {
          await rpc('remove', { sessionId, id })
          setConfirmId('')
          await reload()
          if (id === selectedSnapshot) { setSelected(null); setDetail(null); setEditing(false) }
        } catch (failure) {
          setError(String(failure?.message ?? failure))
        }
      }

      const submitRename = async () => {
        const trimmed = renameTitle.trim()
        if (trimmed === '' || renameId === '') return
        try {
          await rpc('rename', { sessionId, id: renameId, title: trimmed })
          setRenameId('')
          setRenameTitle('')
          await reload()
          if (renameId === selectedSnapshot && detail !== null) openSnapshot(renameId)
        } catch (failure) {
          setError(String(failure?.message ?? failure))
        }
      }

      const submitDistill = async () => {
        if (selectedSnapshot === '') return
        setBusy('distill')
        setNoteError('')
        try {
          const value = await rpc('distill', { sessionId, id: selectedSnapshot })
          await reload()
          setBusy('')
          if (value?.template?.id) openTemplate(value.template.id)
        } catch (failure) {
          setBusy('')
          setNoteError(`${t('distill')}：${String(failure?.message ?? failure)}`)
        }
      }

      /**
       * Wait for a run that this click started: the host answers the RPC
       * immediately and finishes in the background, so poll its record until
       * the run is no longer in flight (a fast run can finish before the first
       * poll, which is why the page also refreshes once at the end).
       */
      const awaitRun = async (templateId) => {
        for (let i = 0; i < 300; i += 1) {
          await new Promise(resolve => setTimeout(resolve, 2000))
          const value = await rpc('template', { sessionId, id: templateId }).catch(() => null)
          if (value === null) break
          setTpl(value)
          if (value.running !== true) break
        }
        await reload().catch(() => {})
      }

      const submitRun = async (templateId) => {
        setBusy('run')
        setNoteError('')
        try {
          await rpc('run', { sessionId, templateId })
        } catch (failure) {
          setBusy('')
          setNoteError(`${t('run')}：${String(failure?.message ?? failure)}`)
          return
        }
        await awaitRun(templateId)
        setBusy('')
      }

      const submitRemoveTemplate = async (templateId) => {
        try {
          await rpc('removeTemplate', { sessionId, id: templateId })
          setConfirmId('')
          setTpl(null)
          setSelected(null)
          await reload()
        } catch (failure) {
          setError(String(failure?.message ?? failure))
        }
      }

      const applySchedule = async (value) => {
        if (selectedTemplate === '') return
        try {
          let mode = 'off'
          let everySeconds = 0
          let cron = ''
          if (value === 'commit') mode = 'commit'
          else if (value.startsWith('every:')) { mode = 'every'; everySeconds = Number(value.slice(6)) }
          else if (value.startsWith('cron:')) { mode = 'cron'; cron = value.slice(5) }
          else if (value === 'custom') { mode = 'cron'; cron = cronDraft.trim() }
          const result = await rpc('schedule', { sessionId, templateId: selectedTemplate, mode, everySeconds, cron })
          setTpl(prev => prev === null ? prev : { ...prev, schedule: result.schedule })
          reload()
        } catch (failure) {
          setNoteError(`${t('schedule')}：${String(failure?.message ?? failure)}`)
        }
      }

      const submitCompare = async () => {
        if (detail === null) return
        const versions = Array.isArray(detail.versions) ? detail.versions : []
        const currentVersion = Number(detail?.marker?.version) || 0
        const previous = versions.filter(item => Number(item.version) < currentVersion)
          .reduce((best, item) => (best === null || Number(item.version) > Number(best.version) ? item : best), null)
        if (previous === null || typeof previous.id !== 'string' || previous.id === '') {
          setNoteError('这个版本没有上一版可比')
          return
        }
        try {
          const value = await rpc('diff', { sessionId, a: previous.id, b: detail.snapshot.id })
          setCompare({ ...value, aTitle: previous.label ?? '', bTitle: '' })
        } catch (failure) {
          setNoteError(String(failure?.message ?? failure))
        }
      }

      /** Switch the open snapshot to another version of the same template. */
      const openVersion = async (versionEntry) => {
        if (versionEntry === null || typeof versionEntry.id !== 'string' || versionEntry.id === '') {
          setNoteError('这一版没有对应的文件')
          return
        }
        await openSnapshot(versionEntry.id)
      }

      // ---- image paste -----------------------------------------------------

      const insertAtCursor = useCallback((text) => {
        const ta = taRef.current
        setDraft(prev => {
          const start = ta !== null && typeof ta.selectionStart === 'number' ? ta.selectionStart : prev.length
          const end = ta !== null && typeof ta.selectionEnd === 'number' ? ta.selectionEnd : start
          const next = prev.slice(0, start) + text + prev.slice(end)
          requestAnimationFrame(() => {
            if (taRef.current !== null) taRef.current.setSelectionRange(start + text.length, start + text.length)
          })
          return next
        })
      }, [])

      const uploadImage = useCallback(async (file) => {
        if (selectedSnapshot === '' || detail === null) return
        const type = String(file.type ?? '')
        const match = /^image\/(png|jpeg|jpg|gif|webp)$/.exec(type)
        if (match === null) {
          setNoteError(`${t('uploadFailed')}：${type || 'unknown'}`)
          return
        }
        setNoteError('')
        try {
          const dataUrl = await new Promise((resolve, reject) => {
            const reader = new FileReader()
            reader.onload = () => resolve(String(reader.result ?? ''))
            reader.onerror = () => reject(new Error('read failed'))
            reader.readAsDataURL(file)
          })
          const ext = match[1] === 'jpeg' ? 'jpg' : match[1]
          const d = new Date()
          const pad = (n) => String(n).padStart(2, '0')
          const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
          const value = await rpc('upload', { sessionId, id: detail.snapshot.id, name: `截图-${stamp}.${ext}`, dataBase64: dataUrl })
          if (typeof value?.name !== 'string' || value.name === '') throw new Error('no asset name returned')
          const ref = `![${value.name}](${detail.snapshot.id}.assets/${value.name})`
          if (editing) {
            insertAtCursor(`\n${ref}\n`)
          } else {
            const body = `${typeof detail.snapshot.body === 'string' ? detail.snapshot.body : ''}${detail.snapshot.body !== '' && !detail.snapshot.body.endsWith('\n') ? '\n' : ''}\n${ref}\n`
            await rpc('save', { sessionId, id: detail.snapshot.id, body })
            setDetail(prev => prev === null ? prev : { ...prev, snapshot: { ...prev.snapshot, body } })
          }
        } catch (failure) {
          setNoteError(`${t('uploadFailed')}：${String(failure?.message ?? failure)}`)
        }
      }, [detail, editing, insertAtCursor, rpc, selectedSnapshot, sessionId, t])

      const imageFromEvent = useCallback((transfer) => {
        if (!transfer) return null
        const items = transfer.items
        if (items) {
          for (const item of items) {
            if (item !== null && typeof item === 'object' && item.kind === 'file' && String(item.type ?? '').startsWith('image/')) {
              const file = item.getAsFile()
              if (file !== null) return file
            }
          }
        }
        const files = transfer.files
        if (files && files.length > 0) {
          return Array.from(files).find(candidate => String(candidate.type ?? '').startsWith('image/')) ?? null
        }
        return null
      }, [])

      const onEditorPaste = (event) => {
        const file = imageFromEvent(event.clipboardData)
        if (file === null) return
        event.preventDefault()
        uploadImage(file)
      }

      const onEditorDrop = (event) => {
        const file = imageFromEvent(event.dataTransfer)
        if (file === null) return
        event.preventDefault()
        uploadImage(file)
      }

      const onReaderClick = (event) => {
        const target = event.target
        const anchor = target !== null && typeof target === 'object' && typeof target.closest === 'function'
          ? target.closest('a')
          : null
        if (anchor === null) return
        const href = typeof anchor.getAttribute === 'function' ? (anchor.getAttribute('href') ?? '') : ''
        if (href === '') return
        let target2 = null
        if (href.startsWith('bfc-path:')) {
          try { target2 = decodeURIComponent(href.slice('bfc-path:'.length)) } catch { target2 = null }
        } else if (/^https?:\/\//i.test(href)) {
          target2 = href
        }
        if (target2 === null) return
        event.preventDefault()
        event.stopPropagation()
        rpc('openPath', { sessionId, path: target2 }).then(
          () => setNoteError(''),
          (failure) => setNoteError(`${t('openFailed')}：${String(failure?.message ?? failure)}`),
        )
      }

      const [paletteW, setPaletteW] = useState(240)
      const startResize = (event) => {
        event.preventDefault()
        const startX = event.clientX
        const startW = paletteW
        const onMove = (moveEvent) => setPaletteW(Math.min(420, Math.max(170, startW + moveEvent.clientX - startX)))
        const onUp = () => {
          document.removeEventListener('mousemove', onMove)
          document.removeEventListener('mouseup', onUp)
        }
        document.addEventListener('mousemove', onMove)
        document.addEventListener('mouseup', onUp)
      }

      // ---- left column ------------------------------------------------------

      const templates = Array.isArray(data?.templates) ? data.templates : []
      const snapshots = Array.isArray(data?.snapshots) ? data.snapshots : []
      const q = query.trim().toLowerCase()
      const shownTemplates = q === '' ? templates : templates.filter(item => item.name.toLowerCase().includes(q))
      const shownSnapshots = q === '' ? snapshots : snapshots.filter(item => item.title.toLowerCase().includes(q) || item.templateName.toLowerCase().includes(q))

      const projectName = (() => {
        const cwd = data?.project?.cwd
        if (typeof cwd !== 'string' || cwd === '') return ''
        const parts = cwd.split('/').filter(Boolean)
        return parts.length === 0 ? '' : parts[parts.length - 1]
      })()

      const headerTitle = compare !== null
        ? t('compareTitle')
        : tpl !== null
          ? tpl.template.name
          : detail !== null
            ? detail.snapshot.title
            : t('title')


      const leftPanel = h('div', { className: 'bfc-palette', style: { width: paletteW } },
        h('div', { className: 'bfc-search' },
          h('input', {
            className: 'bfc-input',
            value: query,
            placeholder: t('searchPh'),
            onChange: (event) => setQuery(event.target.value),
          }),
          query !== '' ? h('button', {
            type: 'button',
            className: 'bfc-clear',
            title: t('cancel'),
            onClick: () => setQuery(''),
          }, '✕') : null,
        ),
        h('div', { className: 'bfc-pal-scroll' },
          h('div', { className: 'bfc-group' }, t('templates'), h('span', { className: 'cnt' }, String(shownTemplates.length))),
          shownTemplates.length === 0
            ? null
            : shownTemplates.map(item => h('div', {
              key: item.id,
              className: `bfc-card${selectedTemplate === item.id ? ' active' : ''}`,
              onClick: () => openTemplate(item.id),
              title: item.name,
            },
              h('span', { className: 'bfc-card-title' }, item.name),
              item.latestVersion > 0 ? h('span', { className: 'bfc-ver' }, `v${item.latestVersion}`) : null,
            )),
          h('div', { className: 'bfc-group' }, t('snapshots'), h('span', { className: 'cnt' }, String(shownSnapshots.length))),
          shownSnapshots.length === 0
            ? null
            : shownSnapshots.map(item => {
              if (renameId === item.id) {
                return h('div', { key: item.id, className: 'bfc-row-form' },
                  h('input', {
                    className: 'bfc-input',
                    value: renameTitle,
                    maxLength: 60,
                    autoFocus: true,
                    onChange: (event) => setRenameTitle(event.target.value),
                    onKeyDown: (event) => {
                      if (event.key === 'Enter') submitRename()
                      if (event.key === 'Escape') setRenameId('')
                    },
                  }),
                  h('button', { type: 'button', className: 'bfc-mini-btn primary', onClick: submitRename }, t('save')),
                  h('button', { type: 'button', className: 'bfc-mini-btn', onClick: () => setRenameId('') }, t('cancel')),
                )
              }
              if (confirmId === item.id) {
                return h('div', { key: item.id, className: 'bfc-row-form' },
                  h('span', { style: { flex: 1, fontSize: 12 } }, t('confirmDelete')),
                  h('button', { type: 'button', className: 'bfc-mini-btn primary', style: { color: 'var(--dsw-alias-state-error-primary,#e5484d)' }, onClick: () => submitRemove(item.id) }, t('del')),
                  h('button', { type: 'button', className: 'bfc-mini-btn', onClick: () => setConfirmId('') }, t('cancel')),
                )
              }
              return h('div', {
                key: item.id,
                className: `bfc-card${selectedSnapshot === item.id ? ' active' : ''}`,
                onClick: () => openSnapshot(item.id),
                title: item.title,
              },
                h('span', { className: 'bfc-card-title' }, item.title),
                item.version > 1 ? h('span', { className: 'bfc-ver' }, `v${item.version}`) : null,
                h('span', { className: 'bfc-card-actions', onClick: (event) => event.stopPropagation() },
                  h('button', {
                    type: 'button',
                    className: 'bfc-icon-btn',
                    title: t('rename'),
                    onClick: () => { setConfirmId(''); setRenameId(item.id); setRenameTitle(item.title) },
                  }, '✎'),
                  h('button', {
                    type: 'button',
                    className: 'bfc-icon-btn',
                    title: t('del'),
                    onClick: () => { setRenameId(''); setConfirmId(item.id) },
                  }, '✕'),
                ),
              )
            }),
        ),
        h('div', { className: 'bfc-pal-foot' },
          h('button', { type: 'button', className: 'bfc-new-btn', onClick: submitCreate }, `＋ ${t('newSnapshot')}`),
        ),
      )

      // ---- right column -----------------------------------------------------

      const renderEmpty = () => h('div', { className: 'bfc-reader' },
        h('div', { className: 'bfc-reader-empty' }, t('empty')))

      const renderCompare = () => h('div', { className: 'bfc-stage' },
        h('div', { className: 'bfc-head' },
          h('div', { className: 'bfc-head-row' },
            h('h1', null, t('compareTitle')),
            h('span', { className: 'bfc-spacer' }),
            h('button', { type: 'button', className: 'bfc-btn', onClick: () => setCompare(null) }, t('back')),
          ),
          compare.delta !== '' ? h('div', { className: 'bfc-meta' }, compare.delta) : null,
        ),
        h('div', { className: 'bfc-diff' }, (compare.lines ?? []).map((line, index) => h('div', {
          key: `l${index}`,
          className: `bfc-diff-line ${line.kind}`,
        }, line.kind === 'add' ? `+ ${line.text}` : line.kind === 'del' ? `- ${line.text}` : `  ${line.text}`))),
      )

      const renderTemplate = () => {
        const template = tpl.template
        const versions = Array.isArray(tpl.versions) ? tpl.versions : []
        const last = tpl.last
        const runningNow = tpl.running === true || busy === 'run'
        const currentPreset = presetOf(tpl.schedule)
        const lastLine = (() => {
          if (last === null || last === undefined || typeof last !== 'object') return null
          const status = String(last.status ?? '')
          const when = shortTime(last.at)
          if (status === 'ok') return { text: `${t('lastOk')} · ${when} · ${secondsOf(last.durationMs)}`, fail: false }
          if (status === 'skip') return { text: `${t('lastSkip')} · ${when} · ${String(last.delta ?? '')}`, fail: false }
          if (status === 'fail') return { text: `${t('lastFail')} · ${when} · ${String(last.error ?? '')}`, fail: true }
          return null
        })()
        return h('div', { className: 'bfc-stage' },
          h('div', { className: 'bfc-head' },
            h('div', { className: 'bfc-head-row' },
              h('h1', null, template.name),
            ),
          ),
          h('div', { className: 'bfc-actions' },
            editing
              ? h(React.Fragment, null,
                h('button', { type: 'button', className: 'bfc-btn primary', disabled: busy === 'save', onClick: submitSave }, t('save')),
                h('button', { type: 'button', className: 'bfc-btn', onClick: () => { setEditing(false); setNoteError('') } }, t('cancel')))
              : h(React.Fragment, null,
                h('button', { type: 'button', className: 'bfc-btn primary', disabled: runningNow, onClick: () => submitRun(template.id) },
                  runningNow ? t('running') : t('run')),
                h('button', {
                  type: 'button',
                  className: 'bfc-btn',
                  disabled: runningNow,
                  onClick: () => {
                    if (!scheduleMenu) setPresetDraft('')
                    setScheduleMenu(!scheduleMenu)
                  },
                }, t('schedule')),
                h('button', { type: 'button', className: 'bfc-btn', onClick: startEdit }, t('edit'))),
            h('span', { className: 'bfc-spacer' }),
            confirmId === template.id
              ? h(React.Fragment, null,
                h('span', { className: 'bfc-field-label' }, t('confirmDelete')),
                h('button', { type: 'button', className: 'bfc-btn danger', onClick: () => submitRemoveTemplate(template.id) }, t('del')),
                h('button', { type: 'button', className: 'bfc-btn', onClick: () => setConfirmId('') }, t('cancel')))
              : h('button', { type: 'button', className: 'bfc-btn danger', onClick: () => setConfirmId(template.id) }, t('del')),
          ),
          scheduleMenu
            ? h('div', { className: 'bfc-sched' },
              h('span', { className: 'bfc-field-label' }, t('schedule')),
              h('select', {
                className: 'bfc-select',
                value: presetDraft !== '' ? presetDraft : currentPreset,
                onChange: (event) => {
                  const value = event.target.value
                  if (value === 'custom') {
                    // Stay on 自定义 so the expression field appears; save is explicit.
                    setPresetDraft('custom')
                    return
                  }
                  setPresetDraft('')
                  setScheduleMenu(false)
                  applySchedule(value)
                },
              }, SCHEDULE_PRESETS.map(preset => h('option', { key: preset.value, value: preset.value }, t(preset.labelKey)))),
              (presetDraft !== '' ? presetDraft : currentPreset) === 'custom'
                ? h(React.Fragment, null,
                  h('input', {
                    className: 'bfc-input',
                    style: { maxWidth: 190 },
                    value: cronDraft,
                    autoFocus: true,
                    placeholder: t('customPh'),
                    onChange: (event) => setCronDraft(event.target.value),
                    onKeyDown: (event) => {
                      if (event.key === 'Enter') { setScheduleMenu(false); setPresetDraft(''); applySchedule('custom') }
                    },
                  }),
                  h('button', {
                    type: 'button',
                    className: 'bfc-btn',
                    disabled: cronDraft.trim() === '',
                    onClick: () => { setScheduleMenu(false); setPresetDraft(''); applySchedule('custom') },
                  }, t('save')))
                : null,
            )
            : null,
          lastLine === null ? null : h('div', { className: `bfc-last${lastLine.fail ? ' fail' : ''}` },
            h('span', null, lastLine.text),
            lastLine.fail ? h('button', {
              type: 'button',
              className: 'bfc-btn',
              style: { marginLeft: 6 },
              disabled: runningNow,
              onClick: () => submitRun(template.id),
            }, t('retry')) : null),
          noteError !== '' ? h('div', { className: 'bfc-error' }, noteError) : null,
          editing
            ? h('div', { className: 'bfc-editor-wrap' },
              h('textarea', {
                ref: taRef,
                className: 'bfc-editor',
                value: draft,
                autoFocus: true,
                spellCheck: false,
                onChange: (event) => setDraft(event.target.value),
                onKeyDown: (event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key === 's') {
                    event.preventDefault()
                    submitSave()
                  }
                },
              }))
            : h('div', { className: 'bfc-reader', onClickCapture: onReaderClick },
              String(template.prompt ?? '').trim() === ''
                ? h('div', { className: 'bfc-reader-empty', style: { minHeight: 120 } }, '—')
                : h(AnswerBody, { segments: bodySegments(template.prompt), labels, images: {} })),
        )
      }

      const renderSnapshot = () => {
        const note = detail.snapshot
        const marker = detail.marker
        const versions = Array.isArray(detail.versions) ? detail.versions : []
        const currentVersion = Number(marker?.version) || 0
        const sortedVersions = [...versions].sort((a, b) => Number(b.version) - Number(a.version))
        const hasPrevious = sortedVersions.some(item => Number(item.version) < currentVersion)
        const templateName = typeof detail.templateName === 'string' ? detail.templateName : ''
        const triggerText = (() => {
          const trigger = String(marker?.trigger ?? '')
          if (trigger === 'timer') return t('triggerTimer')
          if (trigger === 'commit') return t('triggerCommit')
          if (trigger === 'manual') return t('triggerManual')
          return ''
        })()
        return h('div', { className: 'bfc-stage' },
          h('div', { className: 'bfc-head' },
            h('div', { className: 'bfc-head-row' },
              h('h1', null, note.title),
            ),
          ),
          h('div', { className: 'bfc-actions' },
            editing
              ? h(React.Fragment, null,
                h('button', { type: 'button', className: 'bfc-btn primary', disabled: busy === 'save', onClick: submitSave }, t('save')),
                h('button', { type: 'button', className: 'bfc-btn', onClick: () => { setEditing(false); setNoteError('') } }, t('cancel')))
              : h(React.Fragment, null,
                hasPrevious ? h('button', { type: 'button', className: 'bfc-btn', onClick: submitCompare }, t('compare')) : null,
                marker === null || marker === undefined
                  ? h('button', {
                    type: 'button',
                    className: 'bfc-btn primary',
                    disabled: busy === 'distill',
                    onClick: submitDistill,
                  }, busy === 'distill' ? t('distilling') : t('distill'))
                  : null,
                h('button', { type: 'button', className: 'bfc-btn', onClick: startEdit }, t('edit'))),
            h('span', { className: 'bfc-spacer' }),
            confirmId === note.id
              ? h(React.Fragment, null,
                h('span', { className: 'bfc-field-label' }, t('confirmDelete')),
                h('button', { type: 'button', className: 'bfc-btn danger', onClick: () => submitRemove(note.id) }, t('del')),
                h('button', { type: 'button', className: 'bfc-btn', onClick: () => setConfirmId('') }, t('cancel')))
              : h('button', { type: 'button', className: 'bfc-btn danger', onClick: () => setConfirmId(note.id) }, t('del')),
          ),
          h('div', { className: 'bfc-meta' },
            marker !== null && marker !== undefined
              ? h('span', null, `${templateName === '' ? t('gone') : templateName}${currentVersion > 0 ? ` · v${currentVersion}` : ''}${triggerText === '' ? '' : ` · ${triggerText}`}`)
              : h('span', null, shortTime(note.createdAt)),
          ),
          sortedVersions.length > 1
            ? h('div', { className: 'bfc-vbar' },
              sortedVersions.map(item => h('button', {
                key: `v${item.version}`,
                type: 'button',
                className: `bfc-vchip${Number(item.version) === currentVersion ? ' on' : ''}`,
                title: typeof item.delta === 'string' ? item.delta : '',
                onClick: () => {
                  if (Number(item.version) === currentVersion) return
                  openVersion(item)
                },
              }, `v${item.version} · ${shortTime(item.at)}`)))
            : null,
          (() => {
            const current = sortedVersions.find(item => Number(item.version) === currentVersion)
            const delta = typeof current?.delta === 'string' ? current.delta : ''
            if (delta === '') return null
            return h('div', { className: 'bfc-delta' }, `${t('delta')}：${delta}`)
          })(),
          noteError !== '' ? h('div', { className: 'bfc-error' }, noteError) : null,
          editing
            ? h('div', { className: 'bfc-editor-wrap' },
              h('textarea', {
                ref: taRef,
                className: 'bfc-editor',
                value: draft,
                autoFocus: true,
                spellCheck: false,
                onChange: (event) => setDraft(event.target.value),
                onKeyDown: (event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key === 's') {
                    event.preventDefault()
                    submitSave()
                  }
                },
                onPaste: onEditorPaste,
                onDrop: onEditorDrop,
              }))
            : h('div', { className: 'bfc-reader', onDrop: onEditorDrop, onClickCapture: onReaderClick },
              h(AnswerBody, { segments: segmentList, labels, images })),
        )
      }

      const rightColumn = compare !== null
        ? renderCompare()
        : tpl !== null
          ? renderTemplate()
          : detail !== null
            ? renderSnapshot()
            : renderEmpty()

      return h('div', { className: 'bfc', 'data-business-flows-view': '' },
        h('div', { className: 'bfc-toolbar' },
          h('span', { className: 'bfc-brand' }, '流'),
          h('span', { className: 'bfc-title' }, headerTitle),
          projectName === '' ? null : h('span', { className: 'bfc-proj' }, projectName),
        ),
        h('div', { style: { flex: '1 1 auto', display: 'flex', minHeight: 0 } },
          leftPanel,
          h('div', { className: 'bfc-resizer', onMouseDown: startResize }),
          error !== ''
            ? h('div', { className: 'bfc-stage' }, h('div', { className: 'bfc-error' }, `${t('loadFailed')}：${error}`))
            : rightColumn,
        ),
      )
    }

    function PromptSettings(props) {
      const t = typeof props?.t === 'function' ? props.t : (key) => zh[key] ?? key
      const [form, setForm] = useState(null)
      const [defaults, setDefaults] = useState({})
      const [note, setNote] = useState('')
      const [busy, setBusy] = useState(false)

      useEffect(() => {
        let alive = true
        fetch('/api/business-flows/prompts', { headers: { accept: 'application/json' } })
          .then((response) => (response.ok ? response.json() : Promise.reject(new Error('HTTP ' + response.status))))
          .then((data) => {
            if (!alive) return
            setForm({ run: data?.prompts?.run ?? '', distill: data?.prompts?.distill ?? '' })
            setDefaults(data?.defaults ?? {})
          })
          .catch((error) => { if (alive) setNote(String(error?.message ?? error)) })
        return () => { alive = false }
      }, [])

      const save = async () => {
        if (form === null || busy) return
        setBusy(true)
        setNote('')
        try {
          const response = await fetch('/api/business-flows/prompts', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ prompts: form }),
          })
          if (!response.ok) throw new Error('HTTP ' + response.status)
          setNote(t('ps.saved'))
        } catch (error) {
          setNote(String(error?.message ?? error))
        } finally {
          setBusy(false)
        }
      }

      if (form === null) {
        return h('div', { className: 'bfc-pset' },
          h('span', { className: 'bfc-pset-note' }, note.length > 0 ? note : t('ps.loading')))
      }

      const field = (key, labelKey, varsKey) => h('div', { key, className: 'bfc-pset-field' },
        h('div', { className: 'bfc-pset-head' },
          h('span', { className: 'bfc-pset-label' }, t(labelKey)),
          h('button', {
            type: 'button',
            className: 'bfc-pset-reset',
            onClick: () => setForm({ ...form, [key]: defaults[key] ?? '' }),
          }, t('ps.reset'))),
        h('div', { className: 'bfc-pset-vars' }, t(varsKey)),
        h('textarea', {
          className: 'bfc-pset-text',
          value: form[key] ?? '',
          onChange: (event) => setForm({ ...form, [key]: event.target.value }),
        }))

      return h('div', { className: 'bfc-pset' },
        field('run', 'ps.run', 'ps.runVars'),
        field('distill', 'ps.distill', 'ps.distillVars'),
        h('div', { className: 'bfc-pset-actions' },
          h('button', {
            type: 'button',
            className: 'bfc-btn primary',
            disabled: busy,
            onClick: () => { void save() },
          }, t('ps.save')),
          note.length > 0 ? h('span', { className: 'bfc-pset-note' }, note) : null))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctxRef.service = null
        ctx.effect(() => {
          try { ctxRef.service = ctx.get('connection') ?? null } catch { ctxRef.service = null }
          return () => { ctxRef.service = null }
        }, 'business-flows: connection')

        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'business-flows: dictionaries')

        ctx.effect(() => {
          const styleElement = document.createElement('style')
          styleElement.dataset.plugin = '@local/business-flows'
          styleElement.textContent = CSS
          document.head.appendChild(styleElement)
          return () => { styleElement.remove() }
        }, 'business-flows: stylesheet')

        const tabLabel = () => (ctx.locale.getLocale().active.startsWith('zh') ? zh['title'] : en['title'])

        ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view',
          id: '@local/business-flows/tab',
          order: 16,
          label: tabLabel,
          locale: NS,
          inject: (sessionId) => ({ sessionId: sessionId === undefined ? undefined : String(sessionId), callRpc }),
        }, FlowsPage))

        ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
          name: 'conversation.chat.assistant-actions',
          id: '@local/business-flows/collect',
          order: 20,
          locale: NS,
          inject: () => ({ callRpc }),
        }, CollectTail))

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'business-flows',
          order: 65,
          label: tabLabel,
          locale: NS,
        }, (props) => h(PromptSettings, { ...props, t: props?.t ?? ((key) => zh[key] ?? key) })))
      },
    }
  },
})
