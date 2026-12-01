// Browser half: make the open session stand out in the left sidebar roster.
//
// DOM contract this module reads from @deepseek-ai/dsh-client-ui-workspace:
//
// - every sidebar row renders `div[data-row-key=...]`; a session row is
//   `data-row-key="session:<id>"`, a workspace header is `"workspace:<key>"`,
//   the overflow row is `"overflow:<key>"`. The key is stable across versions;
//   the `JoiKIa_*` class prefixes in that package are per-build hashes, so the
//   selectors below key off the data row key and the semantic `aria-selected`
//   flag instead.
// - the row of the session currently on screen carries `role="treeitem"` and
//   `aria-selected="true"` (Rows.tsx: `"aria-selected": selected`).
// - the shipped stylesheet paints that selected state with
//   `--dsw-alias-interactive-bg-hover` — the very colour a hovered row gets —
//   so "selected" and "mouse is over it" look identical and the open session is
//   hard to find. That is the only thing this module changes: a tinted plate,
//   an accent bar on the left edge and an accent-coloured title.
// - `--dsw-alias-link` is the brand blue of the active theme (deepseek-500 in
//   light, deepseek-400 in dark), so the tint follows light/dark without the
//   module watching for theme changes.
//
// No text, no DOM of its own: a single stylesheet tag, removed on teardown.

window.__ModuleLoader__.load({
  id: '@local/session-highlight',
  factory() {
    const ROW = '[role="treeitem"][data-row-key^="session:"][aria-selected="true"]'
    const CSS = `
      ${ROW} {
        background-color: rgba(65, 118, 230, 0.18) !important;
        background-color: color-mix(in srgb, var(--dsw-alias-link) 18%, transparent) !important;
        box-shadow: inset 3px 0 0 0 var(--dsw-alias-link) !important;
      }
      @media (hover: hover) {
        ${ROW}:hover {
          background-color: rgba(65, 118, 230, 0.26) !important;
          background-color: color-mix(in srgb, var(--dsw-alias-link) 26%, transparent) !important;
        }
      }
      ${ROW} > span:nth-child(2) {
        color: var(--dsw-alias-link);
        font-weight: 600;
      }
    `

    return {
      inject: [],
      apply(ctx) {
        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.plugin = '@local/session-highlight'
          style.textContent = CSS
          document.head.appendChild(style)
          return () => { style.remove() }
        }, 'session-highlight: stylesheet')
      },
    }
  },
})