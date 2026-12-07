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
// The card can be dragged inside the conversation band. Its position is kept
// as an offset from the reading column's right edge and the band's top, so a
// resize or a sidebar toggle moves it with the text instead of leaving it
// stranded; the offset is persisted in localStorage.

window.__ModuleLoader__.load({
  id: '@local/gutter-float-demo',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useRef, useState } = React
    const h = React.createElement

    const NS = 'gutterFloatDemo'
    const LOG = '[gutter-float-demo]'

    const FLOW_SELECTOR = '[data-slot="conversation.chat.flow"]'
    const SCROLL_SELECTOR = '[data-conversation-scroll]'
    const LAYER_SELECTOR = '[data-shell-overlay]'
    const POS_KEY = 'gfd.pos.v1'

    const CARD_MAX = 220
    const CARD_MIN = 132
    const CARD_EDGE = 12
    const CARD_TOP = 92
    const CARD_INSET = 32
    const EDGE = 8
    const CARD_FALLBACK_HEIGHT = 56

    const DEFAULT_OFFSET = { dx: CARD_INSET, dy: CARD_TOP }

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
  box-shadow:0 10px 28px rgba(0,0,0,.14);pointer-events:auto;
  cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none}
.gfd_card[data-dragging]{cursor:grabbing}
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

    function readOffset() {
      try {
        const raw = window.localStorage.getItem(POS_KEY)
        if (raw === null) return DEFAULT_OFFSET
        const parsed = JSON.parse(raw)
        if (typeof parsed?.dx !== 'number' || typeof parsed?.dy !== 'number') return DEFAULT_OFFSET
        if (!Number.isFinite(parsed.dx) || !Number.isFinite(parsed.dy)) return DEFAULT_OFFSET
        return { dx: parsed.dx, dy: parsed.dy }
      } catch {
        return DEFAULT_OFFSET
      }
    }

    function writeOffset(offset) {
      try {
        window.localStorage.setItem(POS_KEY, JSON.stringify(offset))
      } catch {
        /* storage unavailable — position simply resets next launch */
      }
    }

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

    /** Band geometry and card width in the overlay layer's coordinates, or null outside a usable gutter. */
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
      const width = Math.min(CARD_MAX, Math.floor(rect.right - CARD_EDGE - (columnRight + CARD_INSET)))
      if (width < CARD_MIN) return null
      const frame = layer.getBoundingClientRect()
      return {
        columnRight: columnRight - frame.left,
        bandLeft: rect.left - frame.left,
        bandRight: rect.right - frame.left,
        bandTop: rect.top - frame.top,
        bandBottom: rect.bottom - frame.top,
        width,
      }
    }

    function clamp(value, low, high) {
      if (high < low) return low
      return Math.min(Math.max(value, low), high)
    }

    /** Offset that keeps the card inside the band; also the drag base after a resize clamped it. */
    function displayedOffset(box, offset, height) {
      return {
        dx: clamp(
          box.columnRight + offset.dx,
          box.bandLeft + EDGE,
          box.bandRight - EDGE - box.width,
        ) - box.columnRight,
        dy: clamp(
          box.bandTop + offset.dy,
          box.bandTop + EDGE,
          box.bandBottom - EDGE - height,
        ) - box.bandTop,
      }
    }

    function FloatCard(props) {
      const { t } = props
      const [layout, setLayout] = useState(null)
      const [offset, setOffset] = useState(readOffset)
      const [open, setOpen] = useState(true)
      const [dragging, setDragging] = useState(false)
      const layoutRef = useRef(null)
      const offsetRef = useRef(offset)
      const dragRef = useRef(null)
      const cardRef = useRef(null)

      offsetRef.current = offset

      useEffect(() => {
        let alive = true
        const tick = () => {
          if (!alive) return
          const next = measure()
          const prev = layoutRef.current
          const same = prev === null || next === null
            ? prev === next
            : prev.columnRight === next.columnRight
              && prev.bandLeft === next.bandLeft
              && prev.bandRight === next.bandRight
              && prev.bandTop === next.bandTop
              && prev.bandBottom === next.bandBottom
              && prev.width === next.width
          if (same) return
          layoutRef.current = next
          setLayout(next)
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

      const onPointerDown = useCallback((event) => {
        if (event.button !== 0) return
        if (event.target.closest?.('.gfd_close') !== null) return
        if (layoutRef.current === null) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        const height = cardRef.current?.offsetHeight ?? CARD_FALLBACK_HEIGHT
        const base = displayedOffset(layoutRef.current, offsetRef.current, height)
        dragRef.current = {
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          dx: base.dx,
          dy: base.dy,
        }
        setOffset(base)
        setDragging(true)
      }, [])

      const onPointerMove = useCallback((event) => {
        const drag = dragRef.current
        if (drag === null || drag.pointerId !== event.pointerId) return
        const box = layoutRef.current
        if (box === null) return
        const height = cardRef.current?.offsetHeight ?? CARD_FALLBACK_HEIGHT
        const dx = clamp(
          drag.dx + event.clientX - drag.x,
          box.bandLeft + EDGE - box.columnRight,
          box.bandRight - EDGE - box.width - box.columnRight,
        )
        const dy = clamp(
          drag.dy + event.clientY - drag.y,
          EDGE,
          box.bandBottom - box.bandTop - height - EDGE,
        )
        setOffset({ dx, dy })
      }, [])

      const endDrag = useCallback((event) => {
        const drag = dragRef.current
        if (drag === null || drag.pointerId !== event.pointerId) return
        dragRef.current = null
        setDragging(false)
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId)
        }
        setOffset((prev) => {
          writeOffset(prev)
          return prev
        })
      }, [])

      if (!open || layout === null) return null
      const height = cardRef.current?.offsetHeight ?? CARD_FALLBACK_HEIGHT
      const shown = displayedOffset(layout, offset, height)
      const left = layout.columnRight + shown.dx
      const top = layout.bandTop + shown.dy
      return h('div', {
        ref: cardRef,
        className: 'gfd_card',
        style: { left: `${Math.round(left)}px`, top: `${Math.round(top)}px`, width: `${layout.width}px` },
        role: 'complementary',
        'aria-label': t('card.title'),
        'data-gutter-float-demo': '',
        'data-dragging': dragging ? '' : undefined,
        onPointerDown,
        onPointerMove,
        onPointerUp: endDrag,
        onPointerCancel: endDrag,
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