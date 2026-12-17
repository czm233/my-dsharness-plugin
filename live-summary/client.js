window.__ModuleLoader__.load({
  id: '@local/live-summary',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useState, useSyncExternalStore } = React
    const h = React.createElement

    const NS = 'liveSummary'
    const STATE_URL = '/api/live-summary/state'
    const ENABLE_URL = '/api/live-summary/enable'
    const DISABLE_URL = '/api/live-summary/disable'
    const REFRESH_URL = '/api/live-summary/refresh'
    const SETTINGS_URL = '/api/live-summary/settings'
    const LOG_URL = '/api/live-summary/log'

    const POLL_MS = 1500
    const IDLE_POLL_MS = 4000
    const TOGGLE_EVENT = 'dsh-live-summary:toggle'

    const zh = {
      'menu.open': '实时总结',
      'menu.close': '关闭实时总结',
      'card.title': '实时总结',
      'section.now': '现在在做什么',
      'section.done': '已完成',
      'section.block': '卡点',
      'state.running': '运行中',
      'state.loading': '更新中…',
      'state.starting': '正在生成第一份总结…',
      'state.idle': '已空闲 {n} 分钟',
      'state.failed': '总结失败：{msg}',
      'none': '暂无',
      'foot.next': '{n} 秒后更新',
      'refresh': '立刻更新',
      'openFailed': '这个会话打不开（已归档的会话不能总结）',
      'settings.nav': '实时总结',
      'settings.provider': '渠道',
      'settings.model': '模型',
      'settings.follow': '跟随当前会话',
      'settings.save': '保存',
      'settings.saved': '已保存',
      'settings.loading': '读取中…',
      'settings.prompt': '总结提示词',
      'settings.reset': '恢复默认',
    }
    const en = {
      'menu.open': 'Live summary',
      'menu.close': 'Turn off live summary',
      'card.title': 'Live summary',
      'section.now': 'Doing now',
      'section.done': 'Done',
      'section.block': 'Stuck',
      'state.running': 'Running',
      'state.loading': 'Updating…',
      'state.starting': 'Writing the first summary…',
      'state.idle': 'Idle {n} min',
      'state.failed': 'Summary failed: {msg}',
      'none': 'None',
      'foot.next': '{n}s to update',
      'refresh': 'Update now',
      'openFailed': 'This session cannot be opened (archived sessions cannot be summarised)',
      'settings.nav': 'Live summary',
      'settings.provider': 'Provider',
      'settings.model': 'Model',
      'settings.follow': 'Follow the session',
      'settings.save': 'Save',
      'settings.saved': 'Saved',
      'settings.loading': 'Loading…',
      'settings.prompt': 'Summary prompt',
      'settings.reset': 'Reset to default',
    }

    const CSS = `
 .ls_body{display:flex;flex-direction:column;gap:12px;padding:2px 6px 5px;
   color:var(--dsw-alias-label-primary);
   font:var(--dsw-font-xxs-12,12px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif)}
 .ls_now{display:flex;flex-direction:column;gap:5px;padding:10px 11px 11px;border-radius:10px;
   background:color-mix(in srgb, var(--dsw-alias-state-business-primary,#4d6bfe) 8%, transparent);
   box-shadow:inset 0 0 0 1px color-mix(in srgb, var(--dsw-alias-state-business-primary,#4d6bfe) 10%, transparent)}
 .ls_sec{display:flex;flex-direction:column;gap:5px}
 .ls_sec.ls_row{flex-direction:row;align-items:center;gap:8px;min-height:18px}
 .ls_label{font-size:10.5px;font-weight:600;line-height:1.4;letter-spacing:.05em;
   color:var(--dsw-alias-label-tertiary)}
 .ls_text{font-size:12.5px;line-height:1.66;color:var(--dsw-alias-label-primary);white-space:pre-wrap;word-break:break-word}
 .ls_list{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:5px}
 .ls_item{position:relative;padding-left:16px;font-size:12px;line-height:1.6;word-break:break-word;
   color:var(--dsw-alias-label-secondary)}
 .ls_item::before{content:'';position:absolute;left:1px;top:.5em;width:7px;height:4px;
   border-left:1.6px solid var(--dsw-alias-label-tertiary,#81858c);
   border-bottom:1.6px solid var(--dsw-alias-label-tertiary,#81858c);
   transform:rotate(-45deg)}
 .ls_none,.ls_placeholder{font-size:12px;line-height:1.6;color:var(--dsw-alias-label-tertiary)}
 .ls_placeholder{padding:2px 2px 6px}
 .ls_err{font-size:11.5px;line-height:1.5;color:#d24b4b;word-break:break-word}
 .ls_foot{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:22px}
 .ls_state{display:flex;align-items:center;gap:6px;min-width:0;font-size:11px;line-height:1.4;
   color:var(--dsw-alias-label-tertiary)}
 .ls_stateText{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
 .ls_dot{position:relative;flex:none;width:6px;height:6px;border-radius:50%;background:#22c55e}
 .ls_dot[data-running]{background:var(--dsw-alias-state-business-primary,#4d6bfe)}
 .ls_dot[data-running]::after{content:'';position:absolute;inset:-3px;border-radius:50%;
   border:1.5px solid var(--dsw-alias-state-business-primary,#4d6bfe);opacity:.35;
   animation:ls_pulse 1.8s ease-out infinite}
 @keyframes ls_pulse{0%{transform:scale(.55);opacity:.45}70%{transform:scale(1.25);opacity:0}100%{opacity:0}}
 .ls_tail{display:flex;align-items:center;gap:4px;min-width:0}
 .ls_time{flex:none;font-size:11px;line-height:1.4;font-variant-numeric:tabular-nums;
   color:var(--dsw-alias-label-tertiary)}
 .ls_btn{flex:none;width:22px;height:22px;border:0;border-radius:7px;background:transparent;padding:0;margin:0;
   display:flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary);cursor:pointer;
   transition:background .12s ease,color .12s ease}
 .ls_btn:hover{background:var(--dsw-alias-fill-tsp-secondary,rgba(0,0,0,.06));color:var(--dsw-alias-label-primary)}
 .ls_btn[data-spin] svg{animation:ls_spin .9s linear infinite}
 @keyframes ls_spin{to{transform:rotate(360deg)}}
 .ls_set{display:flex;flex-direction:column;gap:10px;padding:2px 0}
 .ls_setRow{display:flex;align-items:center;gap:10px}
 .ls_setLabel{flex:none;width:64px;font-size:12px;color:var(--dsw-alias-label-secondary)}
 .ls_setSelect{flex:1;min-width:0;height:28px;font-size:12px;border-radius:6px;padding:0 6px;
   border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-2,#fff);color:inherit}
 .ls_setActions{display:flex;align-items:center;gap:10px}
 .ls_setSave{height:28px;padding:0 14px;border-radius:6px;border:0;cursor:pointer;
   background:var(--dsw-alias-state-business-primary,#4d6bfe);color:#fff;font-size:12px}
 .ls_setSave[disabled]{opacity:.5;cursor:default}
 .ls_setNote{font-size:11px;color:var(--dsw-alias-label-tertiary)}
 .ls_setPromptHead{display:flex;align-items:center;justify-content:space-between;gap:10px}
 .ls_setPromptLabel{font-size:12px;color:var(--dsw-alias-label-secondary)}
 .ls_setReset{border:0;background:transparent;padding:0;font-size:11px;cursor:pointer;
  color:var(--dsw-alias-state-business-primary,#4d6bfe)}
 .ls_setPrompt{box-sizing:border-box;width:100%;min-height:180px;resize:vertical;border-radius:6px;
  border:1px solid var(--dsw-alias-border-l2,#0000001a);padding:8px 10px;font:12px/1.6 inherit;
  background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary);outline:none}
 .ls_setPrompt:focus{border-color:var(--dsw-alias-state-business-primary,#4d6bfe)}
 .lv_viz{padding:3px 2px 0;overflow:hidden}
 .lv_viz svg{display:block;width:100%;height:auto;overflow:visible}
 .lv_box{fill:var(--dsw-alias-bg-layer-1,#fff);stroke:var(--dsw-alias-border-l3,rgba(0,0,0,.14));stroke-width:1.1}
 .lv_box.done{fill:var(--dsw-alias-fill-tsp-secondary,rgba(0,0,0,.05))}
 .lv_box.active{fill:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d6bfe) 10%,transparent);
   stroke:var(--dsw-alias-state-business-primary,#4d6bfe);stroke-width:1.4}
 .lv_box.pending{fill:none;stroke:var(--dsw-alias-border-l3,rgba(0,0,0,.14));stroke-dasharray:3 2.5}
 .lv_box.blocked{fill:color-mix(in srgb,#d24b4b 9%,transparent);stroke:#d24b4b;stroke-width:1.3}
 .lv_nt{font-size:10.5px;fill:var(--dsw-alias-label-secondary,#4b4f55);text-anchor:middle;dominant-baseline:middle}
 .lv_nt.active{fill:var(--dsw-alias-state-business-primary,#4d6bfe);font-weight:600}
 .lv_nt.pending{fill:var(--dsw-alias-label-tertiary,#81858c)}
 .lv_nt.blocked{fill:#d24b4b;font-weight:500}
 .lv_edge{stroke:var(--dsw-alias-border-l3,rgba(0,0,0,.14));stroke-width:1.15;fill:none}
 .lv_arrow{fill:var(--dsw-alias-label-tertiary,#81858c)}
 .lv_arrow.brand{fill:var(--dsw-alias-state-business-primary,#4d6bfe)}
 .lv_et{font-size:9.5px;fill:var(--dsw-alias-label-tertiary,#81858c);text-anchor:middle}
 .lv_lane{stroke:var(--dsw-alias-border-l3,rgba(0,0,0,.14));stroke-width:1;stroke-dasharray:2.5 3;fill:none}
 .lv_msg{stroke:var(--dsw-alias-label-tertiary,#81858c);stroke-width:1.1;fill:none}
 .lv_msg.active{stroke:var(--dsw-alias-state-business-primary,#4d6bfe);stroke-width:1.5}
 .lv_mt{font-size:9.5px;fill:var(--dsw-alias-label-tertiary,#81858c);text-anchor:middle}
 .lv_mt.active{fill:var(--dsw-alias-state-business-primary,#4d6bfe)}
 .lv_gl{font-size:9.5px;fill:var(--dsw-alias-label-tertiary,#81858c)}
 .lv_ga{font-size:9.5px;font-weight:500;fill:var(--dsw-alias-state-business-primary,#4d6bfe)}
 .lv_track{fill:var(--dsw-alias-fill-tsp-secondary,rgba(0,0,0,.05))}
 .lv_bar{fill:var(--dsw-alias-state-business-primary,#4d6bfe);opacity:.85}
 .lv_plan{fill:var(--dsw-alias-state-business-primary,#4d6bfe);opacity:.22}
 .lv_nowline{stroke:var(--dsw-alias-state-business-primary,#4d6bfe);stroke-width:1;stroke-dasharray:2.5 2.5;opacity:.75}
 .lv_col{fill:var(--dsw-alias-fill-tsp-secondary,rgba(0,0,0,.05));stroke:var(--dsw-alias-border-l1,rgba(0,0,0,.06))}
 .lv_kh{font-size:9.5px;fill:var(--dsw-alias-label-tertiary,#81858c)}
 .lv_card{fill:var(--dsw-alias-bg-layer-1,#fff);stroke:var(--dsw-alias-border-l3,rgba(0,0,0,.14))}
 .lv_card.active{stroke:var(--dsw-alias-state-business-primary,#4d6bfe);
   fill:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4d6bfe) 9%,transparent)}
 .lv_kt{font-size:9.5px;fill:var(--dsw-alias-label-secondary,#4b4f55)}
 .lv_kt.active{fill:var(--dsw-alias-state-business-primary,#4d6bfe)}
 .lv_dv{font-size:14px;font-weight:600;fill:var(--dsw-alias-label-primary,#0f1115)}
 .lv_ds{font-size:9px;fill:var(--dsw-alias-label-tertiary,#81858c)}
 .lv_dl{font-size:9.5px;fill:var(--dsw-alias-label-secondary,#4b4f55)}
 `

    const listeners = new Set()
    let state = { cards: new Map(), version: 0 }
    const enabling = new Set()
    const disabling = new Set()

    function emit() {
      state = { ...state, version: state.version + 1 }
      for (const listener of listeners) listener()
    }

    function subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }

    function snapshot() {
      return state
    }

    function cardOf(sessionId) {
      return state.cards.get(sessionId) ?? null
    }

    function putCard(sessionId, card) {
      state.cards.set(sessionId, card)
      emit()
      try {
        window.dispatchEvent(new CustomEvent(TOGGLE_EVENT, { detail: { sessionId, on: true } }))
      } catch {}
    }

    function dropCard(sessionId) {
      if (!state.cards.has(sessionId)) return
      state.cards.delete(sessionId)
      emit()
      try {
        window.dispatchEvent(new CustomEvent(TOGGLE_EVENT, { detail: { sessionId, on: false } }))
      } catch {}
    }

    function patchCard(sessionId, patch) {
      const card = state.cards.get(sessionId)
      if (card === undefined) return
      state.cards.set(sessionId, { ...card, ...patch })
      emit()
    }

    function trail(event, extra = {}) {
      try {
        void fetch(LOG_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ event, ...extra }),
          keepalive: true,
        }).catch(() => {})
      } catch {}
    }

    function resolveSessionModel(ctx, sessionId) {
      try {
        const binding = ctx.sessions?.binding?.(sessionId)
        const selection = binding?.session?.projections?.faceOf?.('modelSelection')?.getSnapshot?.()
        const chosen = selection?.next ?? selection?.lastUsed
        if (typeof chosen?.provider === 'string' && typeof chosen.model === 'string') {
          return { provider: chosen.provider, model: chosen.model }
        }
      } catch {}
      return null
    }

    async function readState(ctx, sessionId) {
      const model = resolveSessionModel(ctx, sessionId)
      const query = new URLSearchParams({ session: sessionId })
      if (model !== null) {
        query.set('provider', model.provider)
        query.set('model', model.model)
      }
      const response = await fetch(`${STATE_URL}?${query.toString()}`, { headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return await response.json()
    }

    function conversationOnScreen(sessionId) {
      for (const element of document.querySelectorAll('[data-conversation-session]')) {
        if (element.getAttribute('data-conversation-session') !== sessionId) continue
        const rect = element.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) return true
      }
      return false
    }

    function openSessionPanel(ctx, sessionId, notify, tr) {
      const show = () => {
        let tries = 0
        const step = () => {
          if (conversationOnScreen(sessionId)) {
            const toggle = document.getElementById(`dsh-session-panel-toggle-${sessionId}`)
            if (toggle !== null) {
              if (toggle.getAttribute('aria-expanded') !== 'true') toggle.click()
              return
            }
          }
          tries += 1
          if (tries > 20) {
            if (typeof notify === 'function') notify(tr('openFailed'))
            trail('panel-open-failed', { sessionId })
            return
          }
          window.setTimeout(step, 100)
        }
        step()
      }
      if (conversationOnScreen(sessionId)) { show(); return }
      try { ctx.get?.('uiWorkspace')?.openSession?.(sessionId) } catch {}
      window.setTimeout(show, 100)
    }

    function disableSession(sessionId) {
      dropCard(sessionId)
      disabling.add(sessionId)
      void fetch(DISABLE_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId }),
      }).catch(() => {}).finally(() => { disabling.delete(sessionId) })
      trail('card-close', { sessionId })
    }

    function enableSession(ctx, sessionId, notify, tr) {
      if (cardOf(sessionId) !== null) return
      const model = resolveSessionModel(ctx, sessionId)
      enabling.add(sessionId)
      putCard(sessionId, { state: null, pollError: null })
      void fetch(ENABLE_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, ...(model === null ? {} : model) }),
      }).then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return response.json()
      }).then((data) => {
        if (data?.enabled === true) {
          if (cardOf(sessionId) !== null) patchCard(sessionId, { state: data, pollError: null })
        } else {
          dropCard(sessionId)
        }
      }).catch((error) => {
        const message = String(error?.message ?? error)
        trail('enable-failed', { sessionId, error: message })
        dropCard(sessionId)
        if (typeof notify === 'function') notify(tr('state.failed').replace('{msg}', message.slice(0, 80)))
      }).finally(() => {
        enabling.delete(sessionId)
      })
      trail('card-open', { sessionId })
      openSessionPanel(ctx, sessionId, notify, tr)
    }

    async function toggleSession(ctx, sessionId, notify, tr) {
      let current = null
      try { current = await readState(ctx, sessionId) } catch {}
      if (current?.enabled === true) disableSession(sessionId)
      else enableSession(ctx, sessionId, notify, tr)
    }

    function RefreshIcon() {
      return h('svg', {
        width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round',
      },
      h('path', { d: 'M13.5 8a5.5 5.5 0 1 1-1.7-3.97' }),
      h('path', { d: 'M13.6 2.6v3.5h-3.5' }))
    }


    const VIZ_W = 300
    const BRAND = 'var(--dsw-alias-state-business-primary,#4d6bfe)'

    function vizDefs(kind) {
      const marker = (id, cls) => h('marker', {
        id, viewBox: '0 0 8 8', refX: 6.5, refY: 4, markerWidth: 6, markerHeight: 6, orient: 'auto-start-reverse',
      }, h('path', { d: 'M0 0 L8 4 L0 8 z', className: cls }))
      return h('defs', { key: 'defs' },
        marker(`lv-${kind}-ar`, 'lv_arrow'),
        marker(`lv-${kind}-arb`, 'lv_arrow brand'))
    }

    function vizSvg(kind, height, children) {
      return h('svg', {
        key: kind, viewBox: `0 0 ${VIZ_W} ${height}`, width: '100%', role: 'img', 'data-viz': kind,
      }, children)
    }

    function VizFlow({ viz }) {
      const steps = viz.steps.slice(0, 5)
      const BW = 104, BH = 26, GAP = 15
      const height = steps.length * (BH + GAP) - GAP + 6
      const out = [vizDefs('flow')]
      steps.forEach((step, i) => {
        const y = i * (BH + GAP) + 3
        out.push(h('rect', { key: `b${i}`, className: `lv_box ${step.state}`, x: 0, y, width: BW, height: BH, rx: 7 }))
        out.push(h('text', { key: `t${i}`, className: `lv_nt ${step.state}`, x: BW / 2, y: y + BH / 2 + 0.5 }, step.label))
        if (i < steps.length - 1) {
          out.push(h('line', {
            key: `l${i}`, className: 'lv_edge', x1: BW / 2, y1: y + BH, x2: BW / 2, y2: y + BH + GAP - 1, markerEnd: 'url(#lv-flow-ar)',
          }))
        }
      })
      if (viz.branch !== undefined && steps[viz.branch.after] !== undefined) {
        const y = viz.branch.after * (BH + GAP) + 3
        const bx = BW + 30
        out.push(h('line', {
          key: 'bl', className: 'lv_edge', x1: BW, y1: y + BH / 2, x2: bx - 1, y2: y + BH / 2, markerEnd: 'url(#lv-flow-ar)',
        }))
        out.push(h('text', { key: 'bt', className: 'lv_et', x: BW + 15, y: y + BH / 2 - 5 }, viz.branch.label))
        out.push(h('rect', {
          key: 'bb', className: `lv_box ${viz.branch.node.state}`, x: bx, y, width: BW, height: BH, rx: 7,
        }))
        out.push(h('text', {
          key: 'bn', className: `lv_nt ${viz.branch.node.state}`, x: bx + BW / 2, y: y + BH / 2 + 0.5,
        }, viz.branch.node.label))
      }
      return vizSvg('flow', height, out)
    }

    function VizBlock({ viz }) {
      const nodes = viz.nodes.slice(0, 5)
      const CX = 150, BW = 96, BH = 24, DW = 54, DH = 32, GAP = 16
      const top = []
      let y = 3
      nodes.forEach((node) => {
        top.push(y)
        y += (node.state === 'decision' ? DH : BH) + GAP
      })
      const height = y - GAP + 6
      const out = [vizDefs('block')]
      nodes.forEach((node, i) => {
        const start = top[i]
        const decision = node.state === 'decision'
        if (decision) {
          const cy = start + DH / 2
          out.push(h('polygon', {
            key: `d${i}`, className: `lv_box ${node.state}`,
            points: `${CX - DW / 2},${cy} ${CX},${cy - DH / 2} ${CX + DW / 2},${cy} ${CX},${cy + DH / 2}`,
          }))
          out.push(h('text', { key: `dt${i}`, className: 'lv_nt', x: CX, y: cy + 0.5 }, node.label))
        } else {
          out.push(h('rect', {
            key: `b${i}`, className: `lv_box ${node.state}`, x: CX - BW / 2, y: start, width: BW, height: BH, rx: i === 0 ? 12 : 6,
          }))
          out.push(h('text', { key: `bt${i}`, className: `lv_nt ${node.state}`, x: CX, y: start + BH / 2 + 0.5 }, node.label))
        }
        if (i < nodes.length - 1) {
          const from = start + (decision ? DH : BH)
          out.push(h('line', {
            key: `l${i}`, className: 'lv_edge', x1: CX, y1: from, x2: CX, y2: from + GAP - 1, markerEnd: 'url(#lv-block-ar)',
          }))
          if (decision) out.push(h('text', { key: `y${i}`, className: 'lv_et', x: CX + 12, y: from + GAP / 2 + 3 }, '是'))
        }
      })
      if (viz.loop !== undefined && top[viz.loop.from] !== undefined && top[viz.loop.to] !== undefined) {
        const yFrom = top[viz.loop.from] + DH / 2
        const yTo = top[viz.loop.to] + BH / 2
        const x = 34
        out.push(h('path', {
          key: 'loop', className: 'lv_edge',
          d: `M${CX - DW / 2} ${yFrom} H${x} V${yTo} H${CX - BW / 2 - 1}`, markerEnd: 'url(#lv-block-ar)',
        }))
        out.push(h('text', { key: 'loopt', className: 'lv_et', x: x + 7, y: yFrom + 12 }, viz.loop.label))
      }
      return vizSvg('block', height, out)
    }

    function VizSeq({ viz }) {
      const actors = viz.actors.slice(0, 3)
      const messages = viz.messages.slice(0, 6)
      const laneX = actors.map((_, i) => 40 + (i * (VIZ_W - 80)) / Math.max(1, actors.length - 1))
      const HEAD = 22, STEP = 26
      const height = HEAD + messages.length * STEP + 6
      const out = [vizDefs('seq')]
      actors.forEach((actor, i) => {
        out.push(h('rect', { key: `h${i}`, className: 'lv_box', x: laneX[i] - 34, y: 0, width: 68, height: 20, rx: 6 }))
        out.push(h('text', { key: `ht${i}`, className: 'lv_nt', x: laneX[i], y: 11 }, actor))
        out.push(h('line', { key: `lane${i}`, className: 'lv_lane', x1: laneX[i], y1: 21, x2: laneX[i], y2: height - 2 }))
      })
      messages.forEach((message, i) => {
        const y = HEAD + 12 + i * STEP
        const x1 = laneX[message.from]
        const x2 = laneX[message.to]
        const active = message.state === 'active'
        out.push(h('line', {
          key: `m${i}`, className: active ? 'lv_msg active' : 'lv_msg',
          x1: x1 + (x2 > x1 ? 4 : -4), y1: y, x2: x2 - (x2 > x1 ? 4 : -4), y2: y,
          markerEnd: `url(#lv-seq-${active ? 'arb' : 'ar'})`,
        }))
        out.push(h('text', {
          key: `mt${i}`, className: active ? 'lv_mt active' : 'lv_mt', x: (x1 + x2) / 2, y: y - 5,
        }, message.label))
      })
      return vizSvg('seq', height, out)
    }

    function VizGit({ viz }) {
      const branches = viz.branches.slice(0, 3)
      const LANE = 26, TOP = 12, DX = 25, X0 = branches.length > 1 ? 88 : 70
      const height = TOP + branches.length * LANE
      const out = [vizDefs('git')]
      if (branches.length > 1) {
        out.push(h('line', {
          key: 'fork', className: 'lv_edge',
          x1: X0, y1: TOP, x2: X0, y2: TOP + (branches.length - 1) * LANE,
        }))
      }
      branches.forEach((branch, li) => {
        const y = TOP + li * LANE
        const count = branch.commits.length
        let end = X0 + Math.max(0, count - 1) * DX
        if (viz.merge !== undefined && viz.merge.to === li && branches[viz.merge.from] !== undefined) {
          end = Math.max(end, X0 + branches[viz.merge.from].commits.length * DX)
        }
        out.push(h('text', { key: `n${li}`, className: 'lv_gl', x: 0, y: y + 3.5 }, branch.name))
        out.push(h('line', { key: `ln${li}`, className: 'lv_edge', x1: X0, y1: y, x2: end, y2: y }))
        branch.commits.forEach((commit, ci) => {
          const cx = X0 + ci * DX
          out.push(h('circle', {
            key: `c${li}-${ci}`, cx, cy: y, r: 4,
            fill: BRAND,
            opacity: commit.state === 'done' ? 0.45 : 1,
          }))
        })
        if (branch.ahead !== undefined) {
          out.push(h('text', { key: `a${li}`, className: 'lv_ga', x: end + 7, y: y + 3.5 }, `领先 ${branch.ahead}`))
        }
      })
      if (viz.merge !== undefined && branches[viz.merge.from] !== undefined && branches[viz.merge.to] !== undefined) {
        const yf = TOP + viz.merge.from * LANE
        const yt = TOP + viz.merge.to * LANE
        const xf = X0 + (branches[viz.merge.from].commits.length - 1) * DX
        const xt = xf + DX
        out.push(h('path', {
          key: 'merge', className: 'lv_edge',
          d: `M${xf} ${yf} C${xf + 12} ${yf} ${xt - 12} ${yt} ${xt} ${yt}`,
          strokeDasharray: viz.merge.state === 'pending' ? '3 2.5' : undefined,
          markerEnd: 'url(#lv-git-ar)',
        }))
      }
      return vizSvg('git', height, out)
    }

    function VizGantt({ viz }) {
      const tasks = viz.tasks.slice(0, 4)
      const X0 = 56, TW = VIZ_W - X0 - 2, ROW = 24
      const height = tasks.length * ROW + 4
      const out = []
      tasks.forEach((task, i) => {
        const y = i * ROW + 8
        const x = X0 + TW * Math.min(1, Math.max(0, task.start))
        const width = Math.max(6, TW * (Math.min(1, task.end) - Math.min(1, Math.max(0, task.start))))
        out.push(h('text', { key: `t${i}`, className: 'lv_gl', x: 0, y: y + 6 }, task.label))
        out.push(h('rect', { key: `tr${i}`, className: 'lv_track', x: X0, y, width: TW, height: 8, rx: 4 }))
        out.push(h('rect', {
          key: `b${i}`, className: task.state === 'done' ? 'lv_bar' : 'lv_plan', x, y, width, height: 8, rx: 4,
        }))
        if (task.state === 'active' || task.state === 'blocked') {
          out.push(h('rect', {
            key: `p${i}`, className: 'lv_bar', x, y, width: width * 0.45, height: 8, rx: 4,
            style: task.state === 'blocked' ? { fill: '#d24b4b' } : undefined,
          }))
        }
      })
      const nowX = X0 + TW * Math.min(1, Math.max(0, viz.now))
      out.push(h('line', { key: 'now', className: 'lv_nowline', x1: nowX, y1: 2, x2: nowX, y2: height - 2 }))
      return vizSvg('gantt', height, out)
    }

    function VizKanban({ viz }) {
      const names = ['待做', '在做', '完成']
      const CW = 96, GAP = 6, TOP = 16, CARD = 21, CGAP = 5
      const columns = names.map((_, ci) => viz.cards.filter((card) => card.col === ci).slice(0, 3))
      const rows = Math.max(1, ...columns.map((list) => list.length))
      const height = TOP + rows * (CARD + CGAP) + 2
      const out = []
      names.forEach((name, ci) => {
        const x = ci * (CW + GAP)
        out.push(h('rect', { key: `col${ci}`, className: 'lv_col', x, y: 0, width: CW, height, rx: 7 }))
        out.push(h('text', { key: `h${ci}`, className: 'lv_kh', x: x + 8, y: 11 }, name))
        columns[ci].forEach((card, ri) => {
          const y = TOP + ri * (CARD + CGAP)
          out.push(h('rect', {
            key: `c${ci}-${ri}`, className: `lv_card ${card.state}`, x: x + 4, y, width: CW - 8, height: CARD, rx: 5,
          }))
          out.push(h('text', {
            key: `ct${ci}-${ri}`, className: `lv_kt ${card.state}`, x: x + 10, y: y + 14,
          }, card.label))
        })
      })
      return vizSvg('kanban', height, out)
    }

    function VizDonut({ viz }) {
      const segments = viz.segments.slice(0, 3)
      const total = Math.max(1, segments.reduce((sum, item) => sum + (Number(item.value) || 0), 0))
      const R = 30, SW = 10, C = 2 * Math.PI * R, cx = 44, cy = 44
      const stroke = {
        brand: 'var(--dsw-alias-state-business-primary,#4d6bfe)',
        red: '#d24b4b',
        mute: 'var(--dsw-alias-border-l3,rgba(0,0,0,.14))',
      }
      let offset = 0
      const out = [h('circle', { key: 'bg', cx, cy, r: R, fill: 'none', stroke: 'var(--dsw-alias-fill-tsp-secondary,rgba(0,0,0,.05))', strokeWidth: SW })]
      segments.forEach((segment, i) => {
        const length = C * ((Number(segment.value) || 0) / total)
        out.push(h('circle', {
          key: `s${i}`, cx, cy, r: R, fill: 'none',
          stroke: stroke[segment.tone] ?? stroke.brand, strokeWidth: SW,
          strokeDasharray: `${Math.max(0, length - 2)} ${C - Math.max(0, length - 2)}`,
          strokeDashoffset: -offset,
          transform: `rotate(-90 ${cx} ${cy})`,
        }))
        offset += length
      })
      out.push(h('text', { key: 'val', className: 'lv_dv', x: cx, y: cy + 2, textAnchor: 'middle' }, `${Math.round(((segments[0]?.value ?? 0) / total) * 100)}%`))
      out.push(h('text', { key: 'sub', className: 'lv_ds', x: cx, y: cy + 14, textAnchor: 'middle' }, segments[0]?.label ?? ''))
      segments.forEach((segment, i) => {
        const y = 22 + i * 18
        out.push(h('rect', { key: `lg${i}`, x: 96, y: y - 7, width: 7, height: 7, rx: 2, fill: stroke[segment.tone] ?? stroke.brand }))
        out.push(h('text', { key: `lt${i}`, className: 'lv_dl', x: 110, y }, segment.label))
        out.push(h('text', { key: `lv${i}`, className: 'lv_dl', x: VIZ_W, y, textAnchor: 'end' }, String(segment.value)))
      })
      return vizSvg('donut', 88, out)
    }

    const VIZ_RENDER = {
      flow: VizFlow, block: VizBlock, seq: VizSeq, git: VizGit,
      gantt: VizGantt, kanban: VizKanban, donut: VizDonut,
    }

    function vizElement(viz) {
      if (viz === null || typeof viz !== 'object') return null
      const Render = VIZ_RENDER[viz.kind]
      if (Render === undefined) return null
      return h('div', { className: 'lv_viz', 'data-viz': viz.kind }, Render({ viz }))
    }

    function LiveSummarySection({ ctx, sessionId, t }) {
      const snap = useSyncExternalStore(subscribe, snapshot, snapshot)
      const card = snap.cards.get(sessionId) ?? null
      const [tick, setTick] = useState(0)
      const active = card !== null

      useEffect(() => {
        const timer = window.setInterval(() => setTick((value) => value + 1), 300)
        return () => { window.clearInterval(timer) }
      }, [])

      useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId.length === 0) return undefined
        if (active) return undefined
        let alive = true
        let timer = 0
        const check = async () => {
          try {
            const data = await readState(ctx, sessionId)
            if (!alive) return
            if (data?.enabled === true && !disabling.has(sessionId)) {
              if (cardOf(sessionId) === null) putCard(sessionId, { state: data, pollError: null })
              return
            }
          } catch {}
          if (alive) timer = window.setTimeout(() => { void check() }, IDLE_POLL_MS)
        }
        void check()
        return () => { alive = false; window.clearTimeout(timer) }
      }, [sessionId, active])

      useEffect(() => {
        if (!active) return undefined
        if (typeof sessionId !== 'string' || sessionId.length === 0) return undefined
        let alive = true
        let timer = 0
        const poll = async () => {
          try {
            const data = await readState(ctx, sessionId)
            if (!alive) return
            if (data?.enabled === true) {
              patchCard(sessionId, { state: data, pollError: null })
            } else if (!enabling.has(sessionId)) {
              dropCard(sessionId)
              return
            }
          } catch (error) {
            if (!alive) return
            patchCard(sessionId, { pollError: String(error?.message ?? error) })
          }
          if (alive) timer = window.setTimeout(() => { void poll() }, POLL_MS)
        }
        void poll()
        return () => { alive = false; window.clearTimeout(timer) }
      }, [sessionId, active])

      if (card === null) return null

      const view = card.state
      const running = view?.running === true
      const loading = view?.loading === true
      const error = card.pollError ?? view?.error ?? null
      const updatedAt = Number(view?.updatedAt) || 0
      const nextAt = Number(view?.nextAt) || 0
      const idleMinutes = updatedAt > 0 ? Math.max(0, Math.floor((Date.now() - updatedAt) / 60000)) : 0
      const nextIn = nextAt > 0 ? Math.max(0, Math.ceil((nextAt - Date.now()) / 1000)) : 0
      const status = loading
        ? t('state.loading')
        : (running ? t('state.running') : t('state.idle').replace('{n}', String(idleMinutes)))
      const countdown = running && !loading && nextAt > 0
        ? t('foot.next').replace('{n}', String(nextIn))
        : null
      const done = Array.isArray(view?.done) ? view.done : []
      const block = typeof view?.block === 'string' ? view.block : ''

      const body = view === null
        ? h('div', { className: 'ls_placeholder' }, t('state.starting'))
        : h(React.Fragment, null,
          h('div', { className: 'ls_now', 'data-sec': 'now' },
            h('span', { className: 'ls_label' }, t('section.now')),
            view.now.length > 0
              ? h('div', { className: 'ls_text' }, view.now)
              : h('div', { className: 'ls_none' }, t('none'))),
          vizElement(view.viz),
          done.length === 0
            ? h('div', { className: 'ls_sec ls_row', 'data-sec': 'done' },
              h('span', { className: 'ls_label' }, t('section.done')),
              h('span', { className: 'ls_none' }, t('none')))
            : h('div', { className: 'ls_sec', 'data-sec': 'done' },
              h('span', { className: 'ls_label' }, t('section.done')),
              h('ul', { className: 'ls_list' },
                done.map((item, index) => h('li', { key: `d${index}`, className: 'ls_item' }, item)))),
          block.length === 0
            ? h('div', { className: 'ls_sec ls_row', 'data-sec': 'block' },
              h('span', { className: 'ls_label' }, t('section.block')),
              h('span', { className: 'ls_none' }, t('none')))
            : h('div', { className: 'ls_sec', 'data-sec': 'block' },
              h('span', { className: 'ls_label' }, t('section.block')),
              h('div', { className: 'ls_text' }, block)),
          error !== null
            ? h('div', { className: 'ls_err', title: String(error) }, t('state.failed').replace('{msg}', String(error).slice(0, 80)))
            : null)

      return h('div', { className: 'ls_body', 'data-live-summary': '' },
        body,
        view === null
          ? null
          : h('div', { className: 'ls_foot' },
            h('span', { className: 'ls_state' },
              h('span', { className: 'ls_dot', 'data-running': running ? '' : undefined }),
              h('span', { className: 'ls_stateText' }, status)),
            h('span', { className: 'ls_tail' },
              countdown === null ? null : h('span', { className: 'ls_time' }, countdown),
              h('button', {
                type: 'button',
                className: 'ls_btn',
                'aria-label': t('refresh'),
                title: t('refresh'),
                'data-spin': loading ? '' : undefined,
                onClick: () => {
                  patchCard(sessionId, { state: { ...view, loading: true } })
                  void fetch(REFRESH_URL, {
                    method: 'POST',
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify({ sessionId }),
                  }).then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
                    .then((data) => {
                      if (data?.enabled === true) patchCard(sessionId, { state: data, pollError: null })
                    })
                    .catch(() => {})
                },
              }, h(RefreshIcon)))))
    }

    function LiveSummarySettings({ ctx, t, catalog }) {
      const [form, setForm] = useState(null)
      const [promptDefault, setPromptDefault] = useState('')
      const [note, setNote] = useState('')
      const [busy, setBusy] = useState(false)

      const store = catalog?.store ?? null
      const subscribeCatalog = useCallback((listener) => (store === null ? () => {} : store.subscribe(listener)), [store])
      const readCatalog = useCallback(() => (store === null ? { status: 'idle', value: null } : store.getSnapshot()), [store])
      const catalogState = useSyncExternalStore(subscribeCatalog, readCatalog, readCatalog)

      useEffect(() => {
        let alive = true
        fetch(SETTINGS_URL, { headers: { accept: 'application/json' } })
          .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
          .then((data) => {
            if (!alive) return
            setForm({ provider: data.provider ?? '', model: data.model ?? '', prompt: data.prompt ?? '' })
            setPromptDefault(data.promptDefault ?? '')
          })
          .catch(() => { if (alive) setForm({ provider: '', model: '', prompt: '' }) })
        try { void catalog?.load?.() } catch {}
        return () => { alive = false }
      }, [catalog])

      const groups = Array.isArray(catalogState?.value?.groups) ? catalogState.value.groups : []
      const provider = form?.provider ?? ''
      const models = groups.find((group) => group.id === provider)?.models ?? []

      const save = async () => {
        if (form === null || busy) return
        setBusy(true)
        setNote('')
        try {
          const response = await fetch(SETTINGS_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ provider: form.provider, model: form.model, prompt: form.prompt ?? '' }),
          })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          setNote(t('settings.saved'))
          trail('settings-save', { provider: form.provider })
        } catch (error) {
          setNote(String(error?.message ?? error))
        } finally {
          setBusy(false)
        }
      }

      if (form === null) return h('div', { className: 'ls_set' }, h('span', { className: 'ls_setNote' }, t('settings.loading')))
      const option = (value, label) => h('option', { key: value, value }, label)
      return h('div', { className: 'ls_set' },
        h('div', { className: 'ls_setRow' },
          h('span', { className: 'ls_setLabel' }, t('settings.provider')),
          h('select', {
            className: 'ls_setSelect',
            value: form.provider,
            onChange: (event) => setForm({ provider: event.target.value, model: '' }),
          },
          option('', t('settings.follow')),
          groups.map((group) => option(group.id, group.name ?? group.id)))),
        h('div', { className: 'ls_setRow' },
          h('span', { className: 'ls_setLabel' }, t('settings.model')),
          h('select', {
            className: 'ls_setSelect',
            value: form.model,
            disabled: form.provider.length === 0,
            onChange: (event) => setForm({ ...form, model: event.target.value }),
          },
          option('', ''),
          models.map((model) => option(model.id, model.name ?? model.id)))),
        h('div', { className: 'ls_setPromptHead' },
          h('span', { className: 'ls_setPromptLabel' }, t('settings.prompt')),
          h('button', {
            type: 'button',
            className: 'ls_setReset',
            onClick: () => setForm({ ...form, prompt: promptDefault }),
          }, t('settings.reset'))),
        h('textarea', {
          className: 'ls_setPrompt',
          value: form.prompt ?? '',
          onChange: (event) => setForm({ ...form, prompt: event.target.value }),
        }),
        h('div', { className: 'ls_setActions' },
          h('button', { type: 'button', className: 'ls_setSave', disabled: busy, onClick: () => { void save() } }, t('settings.save')),
          note.length > 0 ? h('span', { className: 'ls_setNote' }, note) : null))
    }

    const api = {
      inject: ['slots', 'locale', 'sessions'],
      apply(ctx) {
        const tr = typeof ctx.locale?.bind === 'function'
          ? ctx.locale.bind(NS)
          : (key) => zh[key] ?? key

        ctx.effect(() => ctx.locale?.register?.(NS, { zh, en }), 'live-summary: dictionaries')

        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.plugin = '@local/live-summary'
          style.textContent = CSS
          document.head.appendChild(style)
          return () => { style.remove() }
        }, 'live-summary: stylesheet')

        ctx.slots.inject('conversation.session.panel.section', () => ctx.slots.register({
          name: 'conversation.session.panel.section',
          id: 'live-summary',
          order: 60,
          label: () => tr('card.title'),
          locale: NS,
          inject: () => ({}),
        }, (props) => h(LiveSummarySection, { ctx, sessionId: props.sessionId, t: props.t ?? tr })))

        try {
          ctx.inject(['contextMenus'], (scope) => {
            const menus = scope.contextMenus
            if (menus === undefined || typeof menus.register !== 'function') {
              trail('menu-unavailable', {})
              return
            }
            const effect = typeof scope.effect === 'function' ? scope.effect : ctx.effect
            effect(() => menus.register({
              id: 'live-summary.summary',
              target: 'session',
              order: 351,
              resolve: async (target) => {
                const sessionId = target?.sessionId
                if (typeof sessionId !== 'string' || sessionId.length === 0) return []
                let enabled = false
                try {
                  const current = await readState(ctx, sessionId)
                  enabled = current?.enabled === true
                } catch {}
                return [{
                  id: 'summary',
                  label: enabled ? tr('menu.close') : tr('menu.open'),
                  run: () => { void toggleSession(ctx, sessionId, menus.notify, tr) },
                }]
              },
            }), 'live-summary: session menu')
            trail('menu-registered', {})
          })
        } catch (error) {
          console.error('[live-summary] session menu failed', error)
        }

        try {
          ctx.inject(['modelDirectories'], (scope) => {
            const catalog = scope.modelDirectories?.catalog ?? null
            scope.slots.inject('settings.section', () => scope.slots.register({
              name: 'settings.section',
              id: 'live-summary',
              order: 64,
              label: () => tr('settings.nav'),
              locale: NS,
            }, (props) => h(LiveSummarySettings, { ctx: scope, t: props.t ?? tr, catalog })))
          })
        } catch (error) {
          console.error('[live-summary] settings section failed', error)
        }

        trail('client-loaded', {})
      },
    }

    api.__test = { cardOf, putCard, dropCard, patchCard, snapshot, toggleSession, readState }
    return api
  },
})
