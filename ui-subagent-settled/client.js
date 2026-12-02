// Browser half: settled subagent rows in the agent run panels get dimmed with
// a small Settled badge, so a panel full of finished runs no longer reads as
// if everything were still working.
//
// DOM contract, verified against the shipped app.asar:
// - workflow-run cards (dsh-client-ui-workflow-run): root
//   `section[data-workflow-run]`, member rows
//   `button[data-member-status="running|completed|failed|cancelled|interrupted"]`
//   — stable data attributes, per-build hashed class names never used.
// - team popover (dsh-experimental-client-ui-agent-team): `[data-team-panel]`
//   with member/task rows whose class suffixes are semantic (`*_member`,
//   `*_task`) behind a per-build hash prefix; `[class$=...]` matches the
//   suffix only, so hash changes do not break it and nested `*_taskTitle` /
//   `*_memberDot` are not caught.
// - badge text follows the interface language via CSS :lang() — robust even
//   when the app sets html[lang] late. zh is the default.
// - when neither panel is mounted the stylesheet simply matches nothing.
//   A single stylesheet tag, removed on teardown.

const WR_SEL =
  '[data-workflow-run] [data-member-status="completed"], ' +
  '[data-workflow-run] [data-member-status="failed"], ' +
  '[data-workflow-run] [data-member-status="cancelled"], ' +
  '[data-workflow-run] [data-member-status="interrupted"]'
const TEAM_SEL = '[data-team-panel] [class$="_member"], [data-team-panel] [class$="_task"]'

window.__ModuleLoader__.load({
  id: '@local/ui-subagent-settled',
  factory() {
    const CSS = `
      ${WR_SEL}, ${TEAM_SEL} {
        opacity: 0.45;
      }
      ${WR_SEL}::after, ${TEAM_SEL}::after {
        content: '已结束';
        flex: none;
        font-size: 10px;
        line-height: 1;
        padding: 2px 6px;
        border-radius: 999px;
        background: rgba(148, 163, 184, 0.22);
        border: 1px solid rgba(148, 163, 184, 0.35);
        color: rgba(203, 213, 225, 0.95);
        margin-left: 6px;
      }
      :lang(en) ${WR_SEL}::after, :lang(en) ${TEAM_SEL}::after {
        content: 'Settled';
      }
    `

    return {
      inject: [],
      apply(ctx) {
        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.plugin = '@local/ui-subagent-settled'
          style.textContent = CSS
          document.head.appendChild(style)
          return () => { style.remove() }
        }, 'ui-subagent-settled: stylesheet')
        observePanels()
      },
    }

    // ── 临时诊断（选择器确认后随 index.js 一起移除）：
    //    面板是按需挂载的，启动时采样全为 0——改成 MutationObserver 常盯，
    //    面板出现即采样，并泛化记录元素的真实 data-* 属性。
    function observePanels() {
      let lastKey = ''
      let lastAt = 0
      let ticks = 0
      const tick = () => {
        ticks += 1
        const counts = {
          workflowRunRoots: document.querySelectorAll('[data-workflow-run]').length,
          teamPanels: document.querySelectorAll('[data-team-panel]').length,
          settledRows: document.querySelectorAll(WR_SEL).length,
          teamMatches: document.querySelectorAll(TEAM_SEL).length,
        }
        const sample = panelSample()
        const key = JSON.stringify([counts, sample])
        const now = Date.now()
        if (ticks === 1 || (key !== lastKey && now - lastAt > 2000)) {
          lastKey = key
          lastAt = now
          report({ phase: 'tick-' + ticks, counts, sample })
        }
        if (ticks < 200) setTimeout(tick, 3000)
      }
      const mo = new MutationObserver(tick)
      mo.observe(document.body, { childList: true, subtree: true })
      tick()
    }

    function panelSample() {
      const sel = '[data-workflow-run],[data-run-status],[data-member-status],[data-team-panel],[data-tool="subagent"],[class*="member"],[class*="team"]'
      const out = []
      for (const el of document.querySelectorAll(sel)) {
        const attrs = {}
        for (const a of el.attributes) {
          if (a.name.startsWith('data-')) attrs[a.name] = a.value.slice(0, 40)
        }
        const cls = typeof el.className === 'string' ? el.className : ''
        out.push({ tag: el.tagName, cls: cls.slice(0, 70), attrs })
        if (out.length >= 8) break
      }
      return out
    }

    function report(payload) {
      const body = JSON.stringify(Object.assign({ href: location.href, lang: document.documentElement.lang || '' }, payload))
      for (const path of ['/api/ui-subagent-settled/log', '/api/full-access-default/log']) {
        try {
          fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body }).catch(() => {})
        } catch {}
      }
    }
  },
})
