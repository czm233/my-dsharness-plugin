// Browser half: settled subagent rows in the agent run panels get dimmed with
// a small Settled badge, so a panel full of finished runs no longer reads as
// if everything were still working.
//
// DOM contract, verified against the shipped app.asar:
//
// - workflow-run cards (dsh-client-ui-workflow-run) render a root
//   `section[data-workflow-run]` whose member rows are
//   `button[data-member-status="running|completed|failed|cancelled|interrupted"]`.
//   The data attributes are stable across builds, so the selectors key off them
//   and never touch the per-build hashed `pKyWRG_*` class names.
// - team popover (dsh-experimental-client-ui-agent-team) renders
//   `[data-team-panel]` containing member rows / task cards whose class
//   suffixes are semantic (`*_member`, `*_task`) behind a per-build hash
//   prefix; `[class$=...]` matches the suffix only, so a hash change does not
//   break it and nested `*_taskTitle` / `*_memberDot` are not caught.
// - everything else stays untouched; when neither panel is on screen the
//   stylesheet simply matches nothing. No observers, no DOM of its own: a
//   single stylesheet tag, removed on teardown.
//
// The badge text follows the interface language (html lang); zh is the default.

const WR_SEL =
  '[data-workflow-run] [data-member-status="completed"], ' +
  '[data-workflow-run] [data-member-status="failed"], ' +
  '[data-workflow-run] [data-member-status="cancelled"], ' +
  '[data-workflow-run] [data-member-status="interrupted"]'
const TEAM_SEL = '[data-team-panel] [class$="_member"], [data-team-panel] [class$="_task"]'
const BADGE_ZH = '已结束'
const BADGE_EN = 'Settled'

window.__ModuleLoader__.load({
  id: '@local/ui-subagent-settled',
  factory() {
    const lang = (document.documentElement.lang || '').toLowerCase()
    const badge = lang.startsWith('en') ? BADGE_EN : BADGE_ZH
    const CSS = `
      ${WR_SEL}, ${TEAM_SEL} {
        opacity: 0.45;
      }
      ${WR_SEL}::after, ${TEAM_SEL}::after {
        content: '${badge}';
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
        report()
        setTimeout(report, 8000)
      },
    }

    // 临时诊断：把页面实况 POST 给 host 半落盘，选择器确认后随 index.js 一起移除
    function report() {
      const counts = {
        workflowRunRoots: document.querySelectorAll('[data-workflow-run]').length,
        teamPanels: document.querySelectorAll('[data-team-panel]').length,
        settledRows: document.querySelectorAll(WR_SEL).length,
        teamMatches: document.querySelectorAll(TEAM_SEL).length,
      }
      const body = JSON.stringify({ event: 'client-loaded', href: location.href, lang: document.documentElement.lang || '', counts })
      try {
        fetch('/api/ui-subagent-settled/log', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
        }).catch(() => {})
      } catch {}
      try {
        // 双通道：借已验证可用的 full-access 落盘路由，防本插件路由未注册
        fetch('/api/full-access-default/log', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ event: 'ui-subagent-settled/client-loaded', detail: { counts, href: location.href }, at: new Date().toISOString() }),
        }).catch(() => {})
      } catch {}
    }
  },
})
