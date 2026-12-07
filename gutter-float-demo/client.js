// Browser half of the gutter float demo.
//
// Two shipped hooks are used, both documented in the DSH client contract:
//
// - `[data-slot="conversation.chat.flow"]` marks the Chat reading column's
//   flow anchor; its nearest ancestor with a `max-width` is the centred
//   reading column. The band between that column and the conversation's
//   scrollport edge is the side gutter.
// - `shell.overlay` is the frame-wide, click-through floating layer
//   (`.overlayLayer`). An entry becomes a direct child of that layer, so an
//   absolutely positioned card can sit in the gutter without joining the
//   transcript's layout or blocking anything outside its own box.
//
// The card re-measures its anchor on a slow interval; the gutter geometry
// changes when the sidebars collapse, the right panel opens, or the window
// resizes, and none of those events has one stable DOM signal.

window.__ModuleLoader__.load({
  id: '@local/gutter-float-demo',
  factory(require) {
    const React = require('react')
    const { useEffect, useState } = React
    const h = React.createElement

    const NS = 'gutterFloatDemo'
    const LOG = '[gutter-float-demo]'

    const FLOW_SELECTOR = '[data-slot="conversation.chat.flow"]'
    const SCROLL_SELECTOR = '[data-conversation-scroll]'
    const LAYER_SELECTOR = '[data-shell-overlay]'

    const CARD_MAX = 220
    const CARD_MIN = 132
    const CARD_EDGE = 12
    const CARD_TOP = 92
    const CARD_INSET = 32

    const zh = {
      'card.title': '沟槽悬浮卡',
      'card.note': '插件绘制 · 右侧 gutter',
      'card.close': '关闭',
    }
    const en = {
      'card.title': 'Gutter float card',
      'card.note': 'Plugin paint · right gutter',
      'card.close': 'Close',
    }

    const CSS = `
.gfd_card{position:absolute;z-index:1;display:flex;align-items:flex-start;gap:8px;
  box-sizing:border-box;padding:10px 8px 10px 12px;border-radius:12px;
  border:1px solid var(--dsw-alias-border-l3,rgba(0,0,0,.12));
  background:var(--dsw-alias-bg-layer-2,#fff);
  color:var(--dsw-alias-label-primary,#111);font-size:12px;line-height:1.45;
  box-shadow:0 10px 28px rgba(0,0,0,.14);pointer-events:auto}
.gfd_dot{flex:none;width:6px;height:6px;margin-top:5px;border-radius:50%;
  background:var(--dsw-alias-state-business-primary,#4d6bfe)}
.gfd_body{display:flex;flex-direction:column;gap:1px;min-width:0}
.gfd_title{font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.gfd_note{font-size:11px;line-height:1.4;color:var(--dsw-alias-label-tertiary,#888);
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.gfd_close{flex:none;width:18px;height:18px;margin:-3px -2px 0 0;padding:0;border:0;
  border-radius:6px;background:transparent;color:var(--dsw-alias-label-tertiary,#888);
  font:500 14px/18px -apple-system,BlinkMacSystemFont,sans-serif;cursor:pointer}
.gfd_close:hover{background:var(--dsw-alias-fill-tsp-secondary,rgba(0,0,0,.06));
  color:var(--dsw-alias-label-primary,#111)}
`

    /** Nearest ancestor of the flow anchor that carries a resolved max-width — the reading column. */
    function columnRect(anchor, bandWidth) {
      let el = anchor.parentElement
      while (el !== null && el !== document.documentElement) {
        const cs = window.getComputedStyle(el)
        if (cs.maxWidth !== 'none') {
          const rect = el.getBoundingClientRect()
          return rect.width > 0 && rect.width <= bandWidth + 1 ? rect : null
        }
        el = el.parentElement
      }
      return null
    }

    /** Fallback reading width: the column publishes `--dsh-chat-content-width` as a resolved px value. */
    function contentWidthFromVar(anchor) {
      const raw = window.getComputedStyle(anchor).getPropertyValue('--dsh-chat-content-width').trim()
      const match = /^([\d.]+)px$/.exec(raw)
      if (match === null) return null
      const value = Number.parseFloat(match[1])
      return Number.isFinite(value) && value > 0 ? value : null
    }

    /** The widest mounted Chat scrollport — the main occurrence, not an embedded one. */
    function findBand() {
      let best = null
      for (const anchor of document.querySelectorAll(FLOW_SELECTOR)) {
        const rect = (anchor.closest(SCROLL_SELECTOR) ?? anchor).getBoundingClientRect()
        if (rect.width < 480 || rect.height < 200) continue
        if (best === null || rect.width > best.rect.width) best = { anchor, rect }
      }
      return best
    }

    /** Card box in the overlay layer's coordinates, or null when there is no usable gutter. */
    function measure() {
      const layer = document.querySelector(LAYER_SELECTOR)
      const band = findBand()
      if (layer === null || band === null) return null
      const { anchor, rect } = band
      const column = columnRect(anchor, rect.width)
      let columnRight
      if (column !== null) {
        columnRight = column.right
      } else {
        const contentWidth = contentWidthFromVar(anchor)
        if (contentWidth === null) return null
        columnRight = rect.left + (rect.width + contentWidth) / 2
      }
      // Sit just outside the reading column, like a margin note, but never
      // closer to the panel edge than one edge gap.
      const left = columnRight + CARD_INSET
      const width = Math.min(CARD_MAX, Math.floor(rect.right - CARD_EDGE - left))
      if (width < CARD_MIN) return null
      const frame = layer.getBoundingClientRect()
      return {
        left: Math.round(left - frame.left),
        top: Math.round(rect.top + CARD_TOP - frame.top),
        width,
      }
    }

    function sameBox(a, b) {
      if (a === null || b === null) return a === b
      return a.left === b.left && a.top === b.top && a.width === b.width
    }

    function FloatCard(props) {
      const { t } = props
      const [box, setBox] = useState(null)
      const [open, setOpen] = useState(true)

      useEffect(() => {
        let alive = true
        const tick = () => {
          if (!alive) return
          const next = measure()
          setBox((prev) => (sameBox(prev, next) ? prev : next))
        }
        tick()
        const timer = window.setInterval(tick, 250)
        window.addEventListener('resize', tick)
        return () => {
          alive = false
          window.clearInterval(timer)
          window.removeEventListener('resize', tick)
        }
      }, [])

      if (!open || box === null) return null
      return h('div', {
        className: 'gfd_card',
        style: { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px` },
        role: 'complementary',
        'aria-label': t('card.title'),
        'data-gutter-float-demo': '',
      },
      h('span', { className: 'gfd_dot', 'aria-hidden': 'true' }),
      h('div', { className: 'gfd_body' },
        h('span', { className: 'gfd_title' }, t('card.title')),
        h('span', { className: 'gfd_note' }, t('card.note')),
      ),
      h('button', {
        type: 'button',
        className: 'gfd_close',
        'aria-label': t('card.close'),
        title: t('card.close'),
        onClick: () => setOpen(false),
      }, '×'))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'gutter-float-demo: dictionaries')

        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.plugin = '@local/gutter-float-demo'
          style.textContent = CSS
          document.head.appendChild(style)
          return () => { style.remove() }
        }, 'gutter-float-demo: stylesheet')

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: '@local/gutter-float-demo',
          order: 900,
          locale: NS,
          inject: () => ({}),
        }, FloatCard))
        console.log(LOG, 'gutter float card registered')
      },
    }
  },
})