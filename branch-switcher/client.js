window.__ModuleLoader__.load({
  id: '@local/branch-switcher',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const RPC = '/api/branch-switcher/rpc';

    // 官方的灰字分支标签（只弹提示、不能切）在本插件出现时隐藏；
    // 它一旦变成「新建工作树」的基准分支菜单就不再带该属性，照常显示。
    const CSS = [
      '[class*="heroOptions"]:has([data-branch-switcher]) [data-forge-current-branch]{display:none}',
      ':is(div,span):not([data-forge-worktree]):not([class*="heroOptions"]):has(> [data-forge-current-branch]){display:none}',
    ].join('\n');
    const STYLE_ID = 'branch-switcher-hide-dead-label';

    async function rpc(payload) {
      const response = await fetch(RPC, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json();
    }

    function log(event, data) {
      try {
        void rpc({ action: 'log', event, data }).catch(() => {});
      } catch {
        /* 诊断失败不影响功能 */
      }
    }

    // 打开中的菜单各登记一个关闭函数：点空白处 / Esc 时逐个关掉。
    const closers = new Set();
    function describe(node) {
      if (!(node instanceof Element)) return null;
      return { tag: node.tagName.toLowerCase(), attrs: Array.from(node.attributes).map((a) => a.name + (a.value ? '=' + a.value.slice(0, 60) : '')), cls: String(node.className && node.className.baseVal !== undefined ? node.className.baseVal : node.className).slice(0, 120) };
    }
    // 装机后读日志即可知道：本插件有没有被加载、官方灰字标签挂在哪、两者在行内的先后。
    let probed = false;
    function probeDom() {
      if (probed || typeof document === 'undefined') return;
      probed = true;
      const official = document.querySelector('[data-forge-current-branch]');
      const ours = document.querySelector('[data-branch-switcher]');
      const row = ours && ours.parentElement;
      log('probe', {
        ours: !!ours,
        oursHidden: ours ? getComputedStyle(ours).display === 'none' : null,
        oursRect: ours ? ours.getBoundingClientRect().toJSON() : null,
        rowCls: row ? String(row.className).slice(0, 120) : null,
        rowChildren: row ? Array.from(row.children).map((c) => (c.hasAttribute('data-branch-switcher') ? 'OURS' : c.hasAttribute('data-forge-worktree') ? 'FORGE' : c.tagName.toLowerCase()) + ':' + Math.round(c.getBoundingClientRect().left)) : [],
        official: describe(official),
        officialParent: describe(official && official.parentElement),
        officialGrand: describe(official && official.parentElement && official.parentElement.parentElement),
        officialHidden: official ? getComputedStyle(official).display === 'none' : null,
      });
    }

    function BranchIcon() {
      return h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', style: { flex: 'none' } },
        h('circle', { cx: 4.5, cy: 3.5, r: 1.6 }),
        h('circle', { cx: 4.5, cy: 12.5, r: 1.6 }),
        h('circle', { cx: 11.5, cy: 6.5, r: 1.6 }),
        h('path', { d: 'M4.5 5.1v5.8M4.5 9.5c0-2 2.4-3 5.4-3' }));
    }
    function Chevron() {
      return h('svg', { width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', style: { flex: 'none', color: 'var(--dsw-alias-label-tertiary, #999)' } },
        h('path', { d: 'M4 6l4 4 4-4' }));
    }

    const base = {
      appearance: 'none', border: 'none', borderRadius: 'var(--dsw-radius-sm, 6px)', height: 28, padding: '0 8px 0 6px',
      fontSize: 13, fontWeight: 500, lineHeight: '20px', whiteSpace: 'nowrap', cursor: 'pointer', maxWidth: 220,
      display: 'inline-flex', alignItems: 'center', gap: 6, background: 'transparent',
      color: 'var(--dsw-alias-label-primary, inherit)', fontFamily: 'inherit',
    };
    const label = { overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 };

    function errorText(error) {
      const code = typeof error === 'string' ? error : '';
      if (code === 'invalid-branch') return '本地没有这个分支';
      if (code === 'not-git') return '这个目录不是 Git 仓库';
      if (code === 'workspace-unavailable') return '无法打开工作区';
      return typeof error === 'string' && error !== '' ? error : '切换失败';
    }

    function BranchSwitcher({ sessionId, openIn, input }) {
      const [state, setState] = React.useState(null);
      const [open, setOpen] = React.useState(false);
      const [anchor, setAnchor] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState('');

      const load = React.useCallback(() => {
        rpc({ action: 'status', sessionId })
          .then((result) => { setState(result); return result; })
          .catch(() => setState({ ok: false, reason: 'failed' }));
      }, [sessionId]);

      React.useEffect(() => {
        load();
        closers.add(setOpen);
        const timer = setTimeout(probeDom, 2500);
        return () => { clearTimeout(timer); closers.delete(setOpen); };
      }, [load]);

      if (!state || !state.ok) return null;
      const name = state.branch || (state.commit ? state.commit : 'HEAD');

      // 选分支 = 让这个会话在那个分支的检出目录里开：分支已有工作树就用它，
      // 没有就由宿主为它建一条。目录里不做 checkout，本会话的文件不会被动。
      const pick = (branch) => {
        if (branch === state.branch || busy) return;
        setBusy(true);
        setError('');
        rpc({ action: 'switch', sessionId, branch })
          .then((result) => {
            if (!result.ok) throw new Error(errorText(result.error));
            return openIn(result.path, input && typeof input.draft === 'string' ? input.draft : '').catch((cause) => {
              throw new Error(cause && cause.message ? cause.message : String(cause));
            });
          })
          .then(() => { setBusy(false); setOpen(false); })
          .catch((cause) => { setBusy(false); setError(cause && cause.message ? cause.message : String(cause)); });
      };

      const menu = open ? h('div', {
        role: 'menu', 'data-branch-switcher-menu': '',
        style: {
          position: 'fixed', top: anchor ? anchor.bottom + 4 : 0, right: anchor ? Math.max(8, window.innerWidth - anchor.right) : 8, zIndex: 10000, minWidth: 200, maxWidth: 420, maxHeight: 320, overflowY: 'auto',
          background: 'var(--dsw-alias-bg-layer-2, #fff)', color: 'var(--dsw-alias-label-primary, inherit)',
          border: '0.5px solid var(--dsw-alias-border-l2, rgba(0,0,0,.12))', borderRadius: 'var(--dsw-radius-md, 8px)',
          boxShadow: 'var(--dsw-shadow-floating, 0 8px 24px rgba(0,0,0,.18))', padding: 4, fontFamily: 'inherit',
        },
      }, [
        // 失败时菜单不关，把 git 的原话显示在这里；关掉的菜单会把报错一起带走。
        error ? h('div', { key: 'error', 'data-branch-switcher-error': '', style: { color: 'var(--dsw-alias-state-error-primary, #d54941)', fontSize: 12, lineHeight: '18px', padding: '6px 8px', overflowWrap: 'anywhere' } }, error) : null,
        state.branches.length === 0 ? h('div', { key: 'empty', style: { color: 'var(--dsw-alias-label-tertiary, #999)', padding: '6px 8px', fontSize: 12 } }, 'HEAD') : null,
        ...state.branches.map((branch) => h('div', {
          key: branch.name, role: 'menuitem', 'data-branch-switcher-item': branch.name, 'data-current': branch.current ? '' : undefined,
          title: branch.checkout || branch.name,
          style: {
            display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 6, cursor: branch.current || busy ? 'default' : 'pointer',
            fontSize: 13, lineHeight: '18px', background: 'transparent', border: 'none', whiteSpace: 'nowrap', fontFamily: 'inherit',
            color: branch.current ? 'var(--dsw-alias-state-business-primary, #247bbf)' : 'var(--dsw-alias-label-primary, inherit)',
          },
          onMouseEnter: (event) => { if (!branch.current && !busy) event.currentTarget.style.background = 'var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.06))'; },
          onMouseLeave: (event) => { event.currentTarget.style.background = 'transparent'; },
          onClick: () => pick(branch.name),
        }, [
          h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 280 } }, branch.name),
          branch.current ? h('span', { style: { color: 'var(--dsw-alias-label-tertiary, #999)', fontSize: 12 } }, '●') : null,
        ])),
      ]) : null;

      return h('span', { 'data-branch-switcher': '', style: { position: 'relative', display: 'inline-flex', flex: 'none', minWidth: 0 } }, [
        h('button', {
          type: 'button', 'data-branch-switcher-button': '', 'aria-label': name, 'aria-haspopup': 'menu', 'aria-expanded': open, disabled: busy,
          title: name,
          style: { ...base, cursor: busy ? 'progress' : 'pointer' },
          onClick: (event) => {
            event.stopPropagation();
            if (open) { setOpen(false); return; }
            setAnchor(event.currentTarget.getBoundingClientRect());
            load();
            setError('');
            setOpen(true);
          },
        }, [h(BranchIcon), h('span', { style: label }, name), h(Chevron)]),
        menu,
      ]);
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // 装机后读日志即知客户端半有没有进页面（不依赖新会话页是否打开）。
        ctx.effect(() => {
          if (typeof document === 'undefined') return undefined;
          const timer = setTimeout(() => log('client-loaded', { hero: !!document.querySelector('[data-branch-switcher]') }), 1500);
          return () => clearTimeout(timer);
        });
        ctx.effect(() => {
          if (typeof document === 'undefined') return undefined;
          const style = document.createElement('style');
          style.id = STYLE_ID;
          style.textContent = CSS;
          document.head.appendChild(style);
          return () => style.remove();
        });
        ctx.effect(() => {
          if (typeof document === 'undefined') return undefined;
          const outside = (event) => {
            if (closers.size === 0) return;
            if (event.target instanceof Element && event.target.closest('[data-branch-switcher]')) return;
            for (const close of closers) close(false);
          };
          const onEscape = (event) => {
            if (event.key !== 'Escape' || closers.size === 0) return;
            for (const close of closers) close(false);
          };
          document.addEventListener('pointerdown', outside, true);
          document.addEventListener('keydown', onEscape, true);
          return () => {
            document.removeEventListener('pointerdown', outside, true);
            document.removeEventListener('keydown', onEscape, true);
          };
        });
        ctx.slots.inject('conversation.hero.options', () =>
          ctx.slots.register(
            {
              name: 'conversation.hero.options',
              id: 'branch-switcher',
              order: -1,
              inject: (sessionId) => ({ sessionId }),
            },
            (props) => {
              // 草稿是每个会话各自的内存状态：换到另一条分支的目录等于换一个会话，
              // 已经打好的文字要跟着过去，否则选分支会把提示词吃掉。
              // 这个 hook 每次都调用，sessionId 缺失时只是不渲染。
              const readInput = typeof props.useInput === 'function' ? props.useInput : () => undefined;
              const input = readInput((snapshot) => snapshot);
              if (!props.sessionId) return null;
              return h(BranchSwitcher, {
                sessionId: props.sessionId,
                input,
                openIn: async (target, draft) => {
                  const workspaces = typeof ctx.get === 'function' ? ctx.get('workspaces') : undefined;
                  const ui = typeof ctx.get === 'function' ? ctx.get('uiWorkspace') : undefined;
                  if (!workspaces || typeof workspaces.create !== 'function') throw new Error('workspace-unavailable');
                  if (!ui || typeof ui.startSession !== 'function') throw new Error('workspace-unavailable');
                  const workspace = await workspaces.create({ path: target });
                  if (!workspace || !workspace.workspaceId) throw new Error('workspace-unavailable');
                  ui.startSession(workspace.workspaceId, draft === '' ? undefined : { prompt: draft, whenDraftExists: 'replace' });
                },
              });
            },
          ),
        );
      },
    };
  },
});