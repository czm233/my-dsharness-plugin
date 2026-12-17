window.__ModuleLoader__.load({
  id: '@local/last-instruction',
  factory(require) {
    const React = require('react');
    const ReactDOM = require('react-dom');
    const h = React.createElement;

    const NS = 'lastInstruction';
    const ROUTE = '/api/last-instruction/get';
    const STYLE_ID = '@local/last-instruction/dock.css';

    const zh = {
      label: '你说',
      expand: '展开我最后一条消息',
      collapse: '收起原文',
      image: '[图片]',
      attachment: '[附件]',
    };
    const en = {
      label: 'You said',
      expand: 'Show my last message',
      collapse: 'Hide the full text',
      image: '[image]',
      attachment: '[attachment]',
    };

    // Same geometry and surface as the goal bar and the queue strip: the dock
    // column is the card width minus the composer clearances and dock insets.
    const CSS = `
      .li-dock {
        box-sizing: border-box;
        flex: none;
        width: calc(
          100% -
          var(--dsh-composer-side-clearance) -
          var(--dsh-composer-side-clearance) -
          var(--dsh-composer-dock-inset) -
          var(--dsh-composer-dock-inset) -
          var(--dsh-composer-dock-inset) -
          var(--dsh-composer-dock-inset)
        );
        margin: 0 auto;
      }
      .li-bar {
        position: relative;
        isolation: isolate;
        box-sizing: border-box;
        display: flex;
        align-items: center;
        gap: 10px;
        width: 100%;
        max-width: calc(var(--dsh-composer-card-max-width) - 4 * var(--dsh-composer-dock-inset));
        height: 36px;
        margin: 0 auto;
        padding: 4px 5px 4px 12px;
        border: 0;
        border-radius: var(--dsw-radius-md);
        --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
        box-shadow: var(--dsw-elevation-panel);
        background: transparent;
        color: inherit;
        font: inherit;
        text-align: left;
        cursor: pointer;
      }
      .li-bar::before {
        position: absolute;
        z-index: -1;
        inset: 0;
        border-radius: inherit;
        background: var(--dsw-specific-menu);
        backdrop-filter: var(--dsw-menu-backdrop-filter);
        content: '';
        pointer-events: none;
      }
      @media (hover: hover) {
        .li-bar:hover::before {
          background: var(--dsw-specific-menu);
          background: color-mix(in srgb, var(--dsw-alias-interactive-bg-hover) 55%, var(--dsw-specific-menu));
        }
      }
      .li-bar:focus-visible {
        outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
        outline-offset: -2px;
      }
      .li-glyph {
        display: inline-flex;
        flex: none;
        color: var(--dsw-alias-label-tertiary);
      }
      .li-label {
        flex: none;
        font-size: 13px;
        line-height: 24px;
        font-weight: 500;
        color: var(--dsw-alias-label-primary);
      }
      .li-text {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        font-size: 13px;
        line-height: 20px;
        color: var(--dsw-alias-label-primary-dimmed);
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .li-chevron {
        display: grid;
        flex: none;
        place-items: center;
        width: 14px;
        height: 14px;
        color: var(--dsw-alias-label-tertiary);
      }
      .li-pop {
        position: fixed;
        z-index: 1100;
        box-sizing: border-box;
        overflow: auto;
        padding: 10px 12px;
        border: 0.5px solid var(--dsw-alias-border-l1);
        border-radius: var(--dsw-radius-lg);
        background: var(--dsw-specific-menu);
        backdrop-filter: var(--dsw-menu-backdrop-filter);
        box-shadow: var(--dsw-elevation-panel);
        color: var(--dsw-alias-label-primary);
        font-size: 13px;
        line-height: 20px;
      }
      .li-pop-text {
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
    `;

    const GLYPH = h(
      'svg',
      {
        width: 14,
        height: 14,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      },
      h('path', { d: 'M21 11.5a8.4 8.4 0 0 1-8.5 8.3 9.6 9.6 0 0 1-3.2-.6L4 21l1.6-4.1A8 8 0 0 1 4 11.5 8.4 8.4 0 0 1 12.5 3 8.4 8.4 0 0 1 21 11.5Z' }),
      h('path', { d: 'M8.5 10.5h7M8.5 13.5h4.5' }),
    );
    const CHEVRON_UP = h(
      'svg',
      {
        width: 14,
        height: 14,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      },
      h('path', { d: 'm6 15 6-6 6 6' }),
    );
    const CHEVRON_DOWN = h(
      'svg',
      {
        width: 14,
        height: 14,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      },
      h('path', { d: 'm6 9 6 6 6-6' }),
    );

    function LastInstructionDock(props) {
      const ctx = props.ctx;
      const sessionId = props.sessionId;
      const t = typeof props.t === 'function'
        ? props.t
        : (typeof ctx.locale?.bind === 'function' ? ctx.locale.bind(NS) : (key) => zh[key] ?? key);
      const useSession = typeof props.useSession === 'function' ? props.useSession : null;

      const [data, setData] = React.useState(null);
      const [dataSession, setDataSession] = React.useState(null);
      const [open, setOpen] = React.useState(false);
      const [place, setPlace] = React.useState(null);
      const [tick, setTick] = React.useState(0);
      const [queueAbove, setQueueAbove] = React.useState(false);
      const dockRef = React.useRef(null);
      const barRef = React.useRef(null);
      const popRef = React.useRef(null);

      const running = useSession !== null ? useSession((snapshot) => snapshot.running) : false;
      const pendingCount = useSession !== null ? useSession((snapshot) => snapshot.pendingSubmissions.length) : 0;

      // The queue strip cancels its own bottom gap so it can tuck under the
      // input card. When it sits above us, become its square continuation
      // instead of showing a rounded top under its square bottom.
      React.useLayoutEffect(() => {
        const root = dockRef.current;
        const parent = root?.parentElement;
        if (!root || !parent) return undefined;
        const update = () => {
          setQueueAbove(root.previousElementSibling?.hasAttribute('data-queue-dock') === true);
        };
        update();
        if (typeof MutationObserver !== 'function') return undefined;
        const observer = new MutationObserver(update);
        observer.observe(parent, { childList: true });
        return () => observer.disconnect();
      }, [sessionId, data]);

      React.useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId.length === 0) return undefined;
        let alive = true;
        const controller = new AbortController();
        const load = () => {
          fetch(`${ROUTE}?session=${encodeURIComponent(sessionId)}`, {
            headers: { accept: 'application/json' },
            signal: controller.signal,
          })
            .then((response) => (response.ok ? response.json() : null))
            .then((value) => {
              if (alive && value && typeof value === 'object') {
                setData(value);
                setDataSession(sessionId);
              }
            })
            .catch(() => {});
        };
        load();
        const onWake = () => load();
        window.addEventListener('focus', onWake);
        document.addEventListener('visibilitychange', onWake);
        return () => {
          alive = false;
          controller.abort();
          window.removeEventListener('focus', onWake);
          document.removeEventListener('visibilitychange', onWake);
        };
      }, [sessionId, running, pendingCount, tick]);

      // A steering message can land while the turn is already running, where
      // neither `running` nor the queue changes. Watch the loaded event tail
      // for a newly appended user-author message and refresh once.
      React.useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId.length === 0) return undefined;
        const source = ctx.sessions?.binding?.(sessionId)?.eventSource;
        if (!source || typeof source.subscribe !== 'function') return undefined;
        let lastSeq = -1;
        const check = () => {
          const snapshot = typeof source.getSnapshot === 'function' ? source.getSnapshot() : null;
          const entries = Array.isArray(snapshot?.entries) ? snapshot.entries : [];
          const from = Math.max(0, entries.length - 40);
          for (let index = entries.length - 1; index >= from; index -= 1) {
            const event = entries[index]?.event;
            if (!event || event.type !== 'user/message') continue;
            if (event.data?.source?.kind !== 'user') continue;
            if (event.seq !== lastSeq) {
              lastSeq = event.seq;
              setTick((value) => value + 1);
            }
            break;
          }
        };
        check();
        return source.subscribe(check);
      }, [ctx, sessionId]);

      React.useEffect(() => {
        setOpen(false);
      }, [sessionId]);

      const measure = React.useCallback(() => {
        const element = barRef.current;
        if (!element) return;
        const rect = element.getBoundingClientRect();
        const margin = 8;
        const width = Math.min(rect.width, window.innerWidth - margin * 2);
        const left = Math.min(Math.max(margin, rect.left), window.innerWidth - margin - width);
        setPlace({
          left,
          width,
          bottom: window.innerHeight - rect.top + 6,
          maxHeight: Math.max(120, rect.top - 16),
        });
      }, []);

      React.useLayoutEffect(() => {
        if (!open) return undefined;
        measure();
        const onResize = () => measure();
        window.addEventListener('resize', onResize);
        window.addEventListener('scroll', onResize, true);
        return () => {
          window.removeEventListener('resize', onResize);
          window.removeEventListener('scroll', onResize, true);
        };
      }, [open, measure]);

      React.useEffect(() => {
        if (!open) return undefined;
        const onPointerDown = (event) => {
          const target = event.target;
          if (barRef.current?.contains(target) || popRef.current?.contains(target)) return;
          setOpen(false);
        };
        const onKeyDown = (event) => {
          if (event.key === 'Escape') setOpen(false);
        };
        document.addEventListener('pointerdown', onPointerDown, true);
        document.addEventListener('keydown', onKeyDown, true);
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true);
          document.removeEventListener('keydown', onKeyDown, true);
        };
      }, [open]);

      const current = dataSession === sessionId ? data : null;
      if (current === null || current.empty === true) return null;
      const text = typeof current.text === 'string' && current.text.length > 0
        ? current.text
        : current.hasImage === true ? t('image') : current.hasFile === true ? t('attachment') : '';
      if (text.length === 0) return null;

      const bar = h(
        'div',
        {
          className: 'li-dock',
          'data-last-instruction-dock': '',
          ref: dockRef,
          style: queueAbove ? { marginTop: '3px' } : undefined,
        },
        h(
          'button',
          {
            ref: barRef,
            type: 'button',
            className: 'li-bar',
            'aria-expanded': open,
            'aria-controls': 'last-instruction-popover',
            'aria-label': open ? t('collapse') : t('expand'),
            onClick: () => setOpen((value) => !value),
            style: queueAbove
              ? {
                borderTopLeftRadius: 0,
                borderTopRightRadius: 0,
                boxShadow: 'none',
                borderWidth: '0.5px',
                borderStyle: 'solid',
                borderColor: 'var(--dsw-alias-border-l1)',
                borderTopWidth: 0,
              }
              : undefined,
          },
          h('span', { className: 'li-glyph' }, GLYPH),
          h('span', { className: 'li-label' }, t('label')),
          h('span', { className: 'li-text' }, text),
          h('span', { className: 'li-chevron' }, open ? CHEVRON_DOWN : CHEVRON_UP),
        ),
      );

      if (!open || place === null) return bar;
      const popover = ReactDOM.createPortal(
        h(
          'div',
          {
            ref: popRef,
            id: 'last-instruction-popover',
            className: 'li-pop',
            style: {
              left: `${place.left}px`,
              width: `${place.width}px`,
              bottom: `${place.bottom}px`,
              maxHeight: `${place.maxHeight}px`,
            },
          },
          h('div', { className: 'li-pop-text' }, text),
        ),
        document.body,
      );
      return h(React.Fragment, null, bar, popover);
    }

    return {
      inject: ['slots', 'locale', 'sessions'],
      apply(ctx) {
        ctx.effect(() => {
          const style = document.createElement('style');
          style.id = STYLE_ID;
          style.dataset.plugin = '@local/last-instruction';
          style.textContent = CSS;
          document.head.appendChild(style);
          return () => style.remove();
        }, 'last-instruction: stylesheet');

        ctx.effect(
          () => ctx.locale.register(NS, { zh, en }),
          'last-instruction: dictionaries',
        );

        ctx.slots.inject('conversation.input.dock', () =>
          ctx.slots.register(
            {
              name: 'conversation.input.dock',
              id: 'last-instruction',
              order: 30,
              locale: NS,
            },
            (props) => h(LastInstructionDock, { ...props, ctx }),
          ),
        );
      },
    };
  },
});
