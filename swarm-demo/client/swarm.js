/* Swarm Build —— 页面内施工动效（由 swarm-demo 插件注入，不依赖浏览器扩展）。
 *
 * 两种模式：
 *   live   页面自己会更新（dev server / HMR）。文件一改，版本号 +1，客户端重新抓一遍 DOM，
 *          只把新增的块用光标画出来；全程不刷新页面。
 *   static 纯静态目录。版本号 +1 后只能刷新页面，但刷新后先把旧快照静默铺好，只演新增的那块。
 *
 * 第一次打开不重放整页（否则要等好几分钟才看到东西）；想整页重演点右下角「重播」。
 */
(() => {
  const cfg = window.__SWARM;
  if (!cfg || !cfg.sid) return;
  const sid = cfg.sid;
  // 空串 = 同源（推荐）：状态走演示页自己的地址，不怕端口变、不受跨域限制
  const CTL = String(cfg.ctl == null ? '' : cfg.ctl).replace(/\/$/, '');
  const MODE = cfg.mode === 'static' ? 'static' : 'live';

  const SNAP_KEY = '__swarm_snap__' + location.pathname;
  const VER_KEY = '__swarm_ver__' + sid;
  const PENDING_KEY = '__swarm_pending__';
  const LIVE_KEY = '__swarm_liveoff__';

  const SKIP = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'TITLE', 'HEAD', 'NOSCRIPT', 'TEMPLATE']);

  document.documentElement.classList.add('__swarm-pending');
  const bootStyle = document.createElement('style');
  bootStyle.textContent = 'html.__swarm-pending body{opacity:0!important}'
    + 'html.__swarm-build body > *:not([data-swarm-ui]){opacity:0!important}';
  (document.head || document.documentElement).appendChild(bootStyle);

  const easeOut = t => 1 - Math.pow(1 - t, 3);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  function raf(dur, step) {
    return new Promise(res => {
      const start = performance.now();
      const tick = now => {
        const p = Math.min(1, (now - start) / dur);
        step(easeOut(p), p);
        if (p < 1) requestAnimationFrame(tick); else res();
      };
      requestAnimationFrame(tick);
    });
  }

  /* ---------------- 快照 ---------------- */
  function textOf(el) {
    let out = '';
    for (const n of el.childNodes) {
      if (n.nodeType === 3) out += n.textContent;
      else if (n.nodeType === 1 && n.tagName === 'BR') out += '\n';
    }
    return out.trim();
  }

  function textBox(el) {
    const range = document.createRange();
    let box = null;
    for (const n of el.childNodes) {
      if (n.nodeType === 3 && n.textContent.trim()) {
        range.selectNodeContents(n);
        const b = range.getBoundingClientRect();
        if (b.width < 1 || b.height < 1) continue;
        box = box
          ? { left: Math.min(box.left, b.left), top: Math.min(box.top, b.top),
              right: Math.max(box.right, b.right), bottom: Math.max(box.bottom, b.bottom) }
          : { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
      }
    }
    return box;
  }

  function sig(it) {
    return `${it.kind}:${Math.round(it.x)}:${Math.round(it.y)}:${Math.round(it.w)}:${Math.round(it.h)}`;
  }

  /* 位置无关的身份：用来认出「只是被挤下去了」的老元素，别把它们当成新块重画 */
  function ident(it) {
    const body = it.kind === 'rect' ? `${it.bg}|${it.border}|${it.radius}` : it.text;
    return `${it.kind}|${Math.round(it.w)}|${Math.round(it.h)}|${body}`;
  }

  function capture() {
    const items = [];
    const walk = (el, parent) => {
      if (SKIP.has(el.tagName)) return;
      if (el.hasAttribute && el.hasAttribute('data-swarm-ui')) return;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return;
      const r = el.getBoundingClientRect();
      if (r.width < 1.5 || r.height < 1.5) return;

      const x = r.left + window.scrollX;
      const y = r.top + window.scrollY;
      const bg = cs.backgroundColor;
      const hasBg = bg !== 'rgba(0, 0, 0, 0)';
      const hasBorder = parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none';
      const hasShadow = cs.boxShadow !== 'none' && cs.boxShadow !== '';
      const hasRadius = parseFloat(cs.borderTopLeftRadius) > 0;
      const img = el.tagName === 'IMG' && el.currentSrc ? el.currentSrc : '';
      const hasImage = cs.backgroundImage !== 'none' || !!img;

      let node = parent;
      if ((hasBg || hasBorder || hasShadow || hasRadius || hasImage) && el !== document.body) {
        const it = {
          kind: 'rect', x, y, w: r.width, h: r.height,
          bg, border: hasBorder ? `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}` : '',
          radius: hasRadius ? `${cs.borderTopLeftRadius} ${cs.borderTopRightRadius} ${cs.borderBottomRightRadius} ${cs.borderBottomLeftRadius}` : '',
          shadow: hasShadow ? cs.boxShadow : '',
          image: img ? `url("${img.replace(/"/g, '\\"')}")` : (hasImage ? cs.backgroundImage : ''),
          opacity: cs.opacity
        };
        it.key = sig(it);
        it.id = ident(it);
        items.push(it); node = it;
      }

      let txt = textOf(el);
      let muted = false;
      if (!txt && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) {
        txt = String(el.value || '').trim();
        if (!txt) { txt = String(el.getAttribute('placeholder') || '').trim(); muted = !!txt; }
      }
      const wsMode = cs.whiteSpace;
      if (wsMode === 'normal' || wsMode === 'nowrap') txt = txt.replace(/\s+/g, ' ').trim();
      if (txt) {
        const tb = textBox(el);
        const px = v => parseFloat(v || 0) || 0;
        const onlyText = el.children.length === 0;
        const clamp = parseInt(cs.webkitLineClamp, 10) || 0;
        // 文字按它自己实际占的位置摆，而且必须被元素盒子裁掉：
        // 列表里那种单行省略的长正文，range 量出来的高度会有几百像素，不裁就会盖住下面整片
        const eb = { left: r.left + window.scrollX, top: r.top + window.scrollY, right: r.right + window.scrollX, bottom: r.bottom + window.scrollY };
        const clipped = !!tb && (tb.right > eb.right - 0.5 || tb.bottom > eb.bottom - 0.5);
        const lineH = parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) || 14) * 1.45;
        // 原来只占一行的文字不能让它二次换行，否则末尾几个字会被裁掉
        const singleLine = el.clientHeight > 0
          ? el.clientHeight <= lineH * 1.6
          : (!!tb && (tb.bottom - tb.top) <= lineH * 1.6);
        let bx, by, bw, bh;
        if (cs.display === 'inline' && tb) {
          // 行内元素没有自己的盒子（clientWidth=0），只能用文字自己的矩形
          bx = tb.left + window.scrollX;
          by = tb.top + window.scrollY;
          bw = Math.max(4, tb.right - tb.left);
          bh = Math.max(4, tb.bottom - tb.top);
        } else if (onlyText || clamp > 1) {
          // 整块都是文字（段落/标题）：直接用元素的排版盒子，换行才和原来一致
          bx = eb.left + px(cs.borderLeftWidth) + px(cs.paddingLeft);
          by = eb.top + px(cs.borderTopWidth) + px(cs.paddingTop);
          bw = Math.max(4, el.clientWidth - px(cs.paddingLeft) - px(cs.paddingRight) + 2);
          bh = Math.max(4, el.clientHeight - px(cs.paddingTop) - px(cs.paddingBottom));
        } else {
          bx = tb ? Math.max(tb.left + window.scrollX, eb.left) : eb.left + px(cs.borderLeftWidth) + px(cs.paddingLeft);
          by = tb ? Math.max(tb.top + window.scrollY, eb.top) : eb.top + px(cs.borderTopWidth) + px(cs.paddingTop);
          bw = tb ? Math.max(4, Math.min(tb.right + window.scrollX, eb.right) - bx) : r.width;
          bh = tb ? Math.max(4, Math.min(tb.bottom + window.scrollY, eb.bottom) - by) : r.height;
        }
        const it = {
          kind: 'text',
          x: bx,
          y: by,
          w: bw,
          h: bh,
          text: txt,
          fontFamily: cs.fontFamily, fontSize: cs.fontSize, fontWeight: cs.fontWeight,
          fontStyle: cs.fontStyle, lineHeight: cs.lineHeight,
          color: cs.color, align: cs.textAlign, spacing: cs.letterSpacing,
          transform: cs.textTransform,
          nowrap: wsMode === 'nowrap' || singleLine,
          ellipsis: cs.textOverflow === 'ellipsis' || clipped,
          underline: (cs.textDecorationLine || cs.textDecoration || '').includes('underline'),
          muted,
          clamp: clamp > 1 ? clamp : 0
        };
        it.key = sig(it);
        it.id = ident(it);
        items.push(it); node = it;
      }

      for (const child of el.children) walk(child, node);
    };
    for (const el of document.body.children) walk(el, null);
    return items;
  }

  function loadSnap() {
    try {
      const raw = localStorage.getItem(SNAP_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch { return null }
  }
  function saveSnap(items) {
    try {
      localStorage.setItem(SNAP_KEY, JSON.stringify(items.map(({ parent, ...rest }) => rest)));
    } catch { /* 配额满了就算了 */ }
  }

  /* ---------------- 舞台 ---------------- */
  const stage = document.createElement('div');
  stage.setAttribute('data-swarm-ui', '1');
  stage.style.cssText = [
    'position:absolute', 'left:0', 'top:0', 'width:100%', 'z-index:2147483000',
    'pointer-events:none'
  ].join(';');
  stage.style.background = getComputedStyle(document.body).backgroundColor || '#fff';

  const itemsLayer = document.createElement('div');
  itemsLayer.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%';
  const cursorLayer = document.createElement('div');
  cursorLayer.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;z-index:5';
  stage.append(itemsLayer, cursorLayer);

  const style = document.createElement('style');
  style.textContent = `
    .sw-rect{position:absolute;box-sizing:border-box;border:1px dashed #b9bfc9;transition:background-color .22s,box-shadow .22s;overflow:hidden;background-size:cover;background-position:center}
    .sw-rect.sw-fill{border-color:transparent}
    .sw-text{position:absolute;white-space:pre-wrap;box-sizing:border-box;overflow:hidden;text-overflow:ellipsis}
    .sw-caret{display:inline-block;width:1px;height:1em;background:currentColor;vertical-align:-.12em;margin-left:1px;animation:sw-blink 1s steps(1) infinite}
    @keyframes sw-blink{50%{opacity:0}}
    .sw-badge{position:absolute;z-index:6;background:#111418;color:#fff;font:600 11px/1 -apple-system,Arial;padding:4px 6px;border-radius:4px;white-space:nowrap;transform:translate(14px,16px)}
    .sw-cursor{position:absolute;left:0;top:0;width:22px;height:22px;transform-origin:2px 2px;will-change:transform;transition:opacity .3s}
    .sw-hud{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);display:flex;gap:2px;background:rgba(16,20,24,.92);padding:6px;border-radius:12px;z-index:2147483001;pointer-events:auto}
    .sw-hud button{appearance:none;border:0;background:transparent;color:#d7dbe3;font:600 13px/1 -apple-system,Arial;padding:9px 13px;border-radius:8px;cursor:pointer}
    .sw-hud button:hover{background:rgba(255,255,255,.1);color:#fff}
  `;

  const hud = document.createElement('div');
  hud.className = 'sw-hud';
  hud.setAttribute('data-swarm-ui', '1');
  const btnReplay = document.createElement('button');
  btnReplay.textContent = '重播';
  const btnLive = document.createElement('button');
  btnLive.textContent = '上线';
  hud.append(btnReplay, btnLive);

  /* ---------------- 光标 ---------------- */
  const COLORS = ['#f97316', '#6366f1', '#22c55e', '#ec4899', '#0ea5e9'];
  const cursors = [];
  function makeCursor(i) {
    const el = document.createElement('div');
    el.className = 'sw-cursor';
    el.innerHTML = `<svg width="22" height="22" viewBox="0 0 22 22"><path d="M2 2 L17.5 9.6 L10.6 11.4 L8.4 18.6 Z" fill="${COLORS[i % COLORS.length]}" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
    el.style.transform = 'translate(-60px,-60px)';
    cursorLayer.appendChild(el);
    return { el, x: -60, y: -60, busy: false };
  }

  function moveTo(c, x, y, dur) {
    const dist = Math.hypot(x - c.x, y - c.y);
    const d = dur != null ? dur : Math.max(110, Math.min(430, dist * 0.45));
    const sx = c.x, sy = c.y;
    const mx = (sx + x) / 2 + (Math.random() - 0.5) * 14;
    const my = (sy + y) / 2 + (Math.random() - 0.5) * 14;
    return raf(d, t => {
      const a = 1 - t;
      c.x = a * a * sx + 2 * a * t * mx + t * t * x;
      c.y = a * a * sy + 2 * a * t * my + t * t * y;
      c.el.style.transform = `translate(${c.x.toFixed(1)}px,${c.y.toFixed(1)}px)`;
    });
  }

  /* ---------------- 绘制 ---------------- */
  const nodes = new Map();
  const doneKeys = new Set();
  let drawnCount = 0;
  let queue = [];
  let settled = true;

  /* 动画结束后按文档顺序重铺一遍：保证父块不会盖住子块的文字 */
  function settle() {
    if (settled || !lastItems || !lastItems.length) return;
    settled = true;
    for (const n of nodes.values()) n.remove();
    nodes.clear(); doneKeys.clear();
    for (const it of lastItems) paintStatic(it);
    report('settle', { painted: nodes.size, drawn: drawnCount });
  }

  function makeNode(it) {
    const n = document.createElement('div');
    if (it.kind === 'rect') {
      n.className = 'sw-rect';
      n.style.left = it.x + 'px';
      n.style.top = it.y + 'px';
      if (it.radius) n.style.borderRadius = it.radius;
    } else {
      n.className = 'sw-text';
      n.style.left = it.x + 'px';
      n.style.top = it.y + 'px';
      n.style.width = it.w + 'px';
      n.style.height = it.h + 'px';
      n.style.overflow = 'hidden';
      if (it.ellipsis) n.style.textOverflow = 'ellipsis';
      if (it.underline) n.style.textDecoration = 'underline';
      if (it.muted) n.style.opacity = '0.5';
      if (it.nowrap) n.style.whiteSpace = 'nowrap';
      if (it.clamp) {
        n.style.display = '-webkit-box';
        n.style.webkitBoxOrient = 'vertical';
        n.style.webkitLineClamp = String(it.clamp);
        n.style.whiteSpace = 'normal';
      }
      n.style.fontFamily = it.fontFamily;
      n.style.fontSize = it.fontSize;
      n.style.fontWeight = it.fontWeight;
      n.style.fontStyle = it.fontStyle;
      n.style.lineHeight = it.lineHeight;
      n.style.color = it.color;
      n.style.textAlign = it.align;
      if (it.spacing && it.spacing !== 'normal') n.style.letterSpacing = it.spacing;
      if (it.transform && it.transform !== 'none') n.style.textTransform = it.transform;
    }
    itemsLayer.appendChild(n);
    nodes.set(it.key, n);
    return n;
  }

  function applyRectStyle(n, it) {
    if (it.bg) n.style.backgroundColor = it.bg;
    if (it.image) n.style.backgroundImage = it.image;
    if (it.shadow) n.style.boxShadow = it.shadow;
    if (it.border) n.style.border = it.border;
    if (it.opacity && it.opacity !== '1') n.style.opacity = it.opacity;
  }

  function paintStatic(it) {
    const n = makeNode(it);
    if (it.kind === 'rect') {
      n.style.width = it.w + 'px';
      n.style.height = it.h + 'px';
      n.classList.add('sw-fill');
      applyRectStyle(n, it);
    } else {
      n.textContent = it.text;
    }
    doneKeys.add(it.key);
    return n;
  }

  async function drawRect(it, c) {
    const n = makeNode(it);
    n.style.width = '0px';
    n.style.height = '0px';
    await moveTo(c, it.x + Math.min(10, it.w * 0.2), it.y + Math.min(10, it.h * 0.2));
    await raf(90 + Math.min(180, it.w * 0.12), t => {
      n.style.width = Math.max(1, it.w * t) + 'px';
      n.style.height = Math.max(1, it.h * t) + 'px';
    });
    const badge = document.createElement('div');
    badge.className = 'sw-badge';
    badge.textContent = `${Math.round(it.w)} × ${Math.round(it.h)}`;
    badge.style.left = (it.x + it.w * 0.5) + 'px';
    badge.style.top = (it.y + it.h * 0.5) + 'px';
    itemsLayer.appendChild(badge);
    setTimeout(() => badge.remove(), 420);
    n.classList.add('sw-fill');
    applyRectStyle(n, it);
    doneKeys.add(it.key);
    await sleep(190);
  }

  async function drawText(it, c) {
    const n = makeNode(it);
    n.textContent = '';
    await moveTo(c, it.x + 12, it.y + Math.min(Math.max(it.h - 4, 8), 14));
    const caret = document.createElement('span');
    caret.className = 'sw-caret';
    n.appendChild(caret);
    const chars = Array.from(it.text);
    const speed = Math.max(22, Math.min(65, 2400 / Math.max(1, chars.length)));
    for (const ch of chars) {
      caret.insertAdjacentText('beforebegin', ch);
      if (ch !== ' ') await sleep(speed);
    }
    await sleep(60);
    caret.remove();
    doneKeys.add(it.key);
  }

  function inViewport(it) {
    return it.y <= window.scrollY + window.innerHeight * 0.98;
  }

  function nextTask() {
    for (let i = 0; i < queue.length; i++) {
      const t = queue[i];
      if (t.parent && !doneKeys.has(t.parent.key)) continue;
      if (!inViewport(t)) continue;
      return i;
    }
    return -1;
  }

  let following = true, followTimer = null;
  function smoothScrollTo(y, dur) {
    const from = window.scrollY;
    return raf(dur, t => window.scrollTo(0, from + (y - from) * t)).then(() => {
      if (following) setTimeout(pump, 60);
    });
  }
  function maybeFollow() {
    if (!following || !queue.length) return;
    const next = queue.find(t => !t.parent || doneKeys.has(t.parent.key));
    if (!next) return;
    const target = Math.max(0, next.y - window.innerHeight * 0.55);
    if (Math.abs(window.scrollY - target) < 6) return;
    smoothScrollTo(target, 480);
  }

  // 光标常驻：用户要的是「一直在干活」的持续信号——空闲也不许消失，
  // 停手时让它们慢慢游走，表示还在这个页面上待命。
  let idleTimer = null;
  let driftIdx = 0;
  function showCursors() {
    for (let i = 0; i < cursors.length; i++) cursors[i].el.style.opacity = (serial && i > 0) ? '0' : '1';
    if (idleTimer) return;
    idleTimer = setInterval(() => {
      if (stopped || queue.length || cursors.some(c => c.busy)) return;
      const c = serial ? cursors[0] : cursors[driftIdx++ % cursors.length];
      const w = window.innerWidth || 1280;
      const h = window.innerHeight || 800;
      moveTo(c, Math.round(w * 0.5 + Math.random() * w * 0.34), Math.round(h * 0.5 + Math.random() * h * 0.3), 1200);
    }, 2400);
  }

  let deadline = 0;
  function drainStatic() {
    const n = queue.length;
    for (const it of queue) if (!nodes.has(it.key)) paintStatic(it);
    queue = [];
    settle();
    if (n) report('drain', { n });
  }


  function pump() {
    if (stopped) return;
    showCursors();
    while (true) {
      if (deadline && queue.length && Date.now() > deadline) { drainStatic(); return }
      const c = serial ? cursors[0] : cursors.find(x => !x.busy);
      if (!c || c.busy) return;
      const i = nextTask();
      if (i < 0) {
        if (!queue.length && !cursors.some(c => c.busy)) settle();
        maybeFollow();
        return;
      }
      const t = queue.splice(i, 1)[0];
      c.busy = true;
      const job = t.kind === 'rect' ? drawRect(t, c) : drawText(t, c);
      job.then(() => { drawnCount += 1; c.busy = false; pump(); }).catch(err => {
        report('draw-error', { msg: String(err && err.stack || err), kind: t.kind });
        c.busy = false;
        pump();
      });
      if (serial) return; // 一个个来：这块画完再画下一块
    }
  }

  function sizeStage() {
    stage.style.height = Math.max(
      document.documentElement.scrollHeight,
      window.innerHeight
    ) + 'px';
  }

  /* ---------------- 差量 ---------------- */
  let lastItems = null;

  function paintAllStatic(items) {
    for (const it of items) paintStatic(it);
  }

  function applyDiff(prev, items) {
    const prevByKey = new Map(prev.map(it => [it.key, it]));
    const prevById = new Map(prev.map(it => [it.id, it]));
    // 先判断到底有没有变化：没变化就绝不动舞台，免得把正在画的动画清掉
    // （DOM 监听和版本轮询会对同一次改动各跑一遍，第二遍 fresh=0 曾把第一遍的动画抹掉）
    let changed = items.length !== prev.length;
    if (!changed) {
      for (const it of items) {
        const p = prevByKey.get(it.key);
        if (!p || (it.kind === 'text' && p.text !== it.text)) { changed = true; break }
      }
    }
    lastItems = items; // settle() 要铺的是「新」这一帧，不能再用旧快照
    if (!changed) {
      if (!settled && !queue.length && !cursors.some(c => c.busy)) settle();
      return 0;
    }
    const used = new Set();
    const fresh = [];

    for (const n of nodes.values()) n.remove();
    nodes.clear(); doneKeys.clear(); queue = []; drawnCount = 0;
    settled = queue.length === 0;

    for (const it of items) {
      const same = prevByKey.get(it.key);
      if (same) {
        used.add(same.key);
        // 同一位置文字变了：当成新块重新打字，而不是直接换字
        if (it.kind === 'text' && same.text !== it.text) { fresh.push(it); continue }
        paintStatic(it);
        continue;
      }
      const moved = prevById.get(it.id);
      if (moved && !used.has(moved.key)) { used.add(moved.key); paintStatic(it); continue }
      fresh.push(it);
    }

    // 不再“整块直出”：给一个时间预算，预算内演，剩下的直接摆上去
    if (!fresh.length) { settle(); return 0 }
    if (document.hidden) {
      paintAllStatic(fresh);
      settle();
      missedInBackground = false;
      deferredFresh = fresh.slice();
      return 0;
    }
    queue = fresh.sort((a, b) => a.y - b.y || a.x - b.x);
    const queued = queue.length;
    serial = true; // 增量改动一个个画，不并发
    deadline = Date.now() + Math.max(8000, queued * 800);
    settled = false;
    pump();
    return queued;
  }

  /* ---------------- 一次施工 ---------------- */
  function reveal() {
    document.documentElement.classList.add('__swarm-build');
    document.documentElement.classList.remove('__swarm-pending');
  }

  function firstOpen(items) {
    const byKey = new Map(items.map(it => [it.key, it]));
    for (const it of items) it.parent = it.parent ? byKey.get(it.parent.key) || null : null;
    lastItems = items;
    saveSnap(items);
    sizeStage();
    reveal();
    // 第一次打开就把当前页面演一遍，别让用户盯着一张静态图
    queue = items.slice().sort((a, b) => a.y - b.y || a.x - b.x);
    const queued = queue.length;
    drawnCount = 0;
    serial = false;
    deadline = Date.now() + 20000;
    settled = false;
    report('first-open', { items: items.length, queued, hidden: document.hidden });
    if (!document.hidden) pump();
    else { const all = queue.slice(); drainStatic(); missedInBackground = false; deferredFresh = all; }
  }

  // 把一批块重新演一遍（只这几块，不动其他内容）
  function animateSubset(list) {
    if (!list || !list.length) return;
    if (document.hidden) { deferredFresh = list.concat(deferredFresh); return; }
    for (const it of list) {
      const n = nodes.get(it.key);
      if (n) { n.remove(); nodes.delete(it.key) }
      doneKeys.delete(it.key);
    }
    queue = list.slice().sort((a, b) => a.y - b.y || a.x - b.x);
    drawnCount = 0;
    serial = true; // 补演的也是增量：一个个画
    deadline = Date.now() + Math.max(8000, list.length * 800);
    settled = false;
    pump();
  }

  // 只补差异：绝不整页重放（整页重放会把用户正在看的过程打断）
  function diffNow(tag) {
    if (!lastItems) return;
    const items = capture();
    const byKey = new Map(items.map(it => [it.key, it]));
    for (const it of items) it.parent = it.parent ? byKey.get(it.parent.key) || null : null;
    for (const n of nodes.values()) n.remove();
    nodes.clear(); doneKeys.clear(); queue = [];
    const n = applyDiff(lastItems, items);
    lastItems = items;
    sizeStage();
    saveSnap(items);
    report('diff', { tag, fresh: n, items: items.length });
  }

  function replay() {
    const items = capture();
    const byKey = new Map(items.map(it => [it.key, it]));
    for (const it of items) it.parent = it.parent ? byKey.get(it.parent.key) || null : null;
    for (const n of nodes.values()) n.remove();
    nodes.clear(); doneKeys.clear(); queue = []; drawnCount = 0;
    saveSnap(items);
    lastItems = items;
    sizeStage();
    reveal();
    queue = items.slice().sort((a, b) => a.y - b.y || a.x - b.x);
    drawnCount = 0;
    serial = false;
    deadline = Date.now() + 20000;
    settled = false;
    pump();
  }

  let attempts = 0;
  function attempt() {
    if (stopped) return;
    const items = capture();
    if (items.length < 4) {
      attempts += 1;
      if (attempts === 1) report('waiting', { items: items.length });
      // 应用可能还没挂载：别一走了之，先让页面正常显示，然后接着等
      document.documentElement.classList.remove('__swarm-pending');
      if (attempts < 240) setTimeout(attempt, 300);
      return;
    }
    report('capture', { items: items.length, attempts, hidden: document.hidden });
    let pendingReload = false;
    try {
      pendingReload = sessionStorage.getItem(PENDING_KEY) === '1';
      sessionStorage.removeItem(PENDING_KEY);
    } catch { /* ignore */ }
    const prev = loadSnap();
    if (prev && prev.length >= 4) {
      const byKey = new Map(items.map(it => [it.key, it]));
      for (const it of items) it.parent = it.parent ? byKey.get(it.parent.key) || null : null;
      applyDiff(prev, items);
      lastItems = items; saveSnap(items); sizeStage(); reveal();
    } else {
      firstOpen(items);
    }
    poll();
  }

  /* ---------------- 控制通道 ---------------- */
  function report(event, detail) {
    try {
      fetch(`${CTL}/swarm/report`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sid, event, detail, mode: MODE, hidden: document.hidden, href: location.href, at: new Date().toISOString() })
      }).catch(() => {})
    } catch { /* ignore */ }
  }

  let version = null;
  let stopped = false;
  let missedInBackground = false;
  let deferredFresh = [];
  let pending = null;
  let serial = false;
  let failures = 0;

  /* 演示收工（插件卸载 / DSH 重启 / 标签换了新会话）：把页面还原，别留一个死掉的施工层 */
  function finish(note) {
    if (idleTimer) { clearInterval(idleTimer); idleTimer = null; }
    if (stopped) return;
    stopped = true;
    try { bootStyle.remove() } catch { /* ignore */ }
    document.documentElement.classList.remove('__swarm-pending', '__swarm-build', '__swarm-live');
    stage.remove();
    hud.remove();
    const tip = document.createElement('div');
    tip.setAttribute('data-swarm-ui', '1');
    tip.textContent = note;
    tip.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483002;'
      + 'background:rgba(16,20,24,.92);color:#fff;font:600 13px/1 -apple-system,Arial;padding:10px 14px;border-radius:10px';
    document.body.appendChild(tip);
    setTimeout(() => tip.remove(), 3200);
  }

  async function liveBump() {
    if (pending) return;
    pending = setTimeout(async () => {
      pending = null;
      // 等 HMR 把 DOM 换完，再只补新增/变化的那几块（不重放整页）
      await sleep(320);
      const prev = lastItems || loadSnap();
      if (!prev) return;
      const items = capture();
      const byKey = new Map(items.map(it => [it.key, it]));
      for (const it of items) it.parent = it.parent ? byKey.get(it.parent.key) || null : null;
      drawnCount = 0;
      const n = applyDiff(prev, items);
      lastItems = items;
      sizeStage();
      saveSnap(items);
      if (n) reveal();
      if (document.hidden) missedInBackground = true;
      report('bump', { version, fresh: n, items: items.length, hidden: document.hidden });
    }, 60);
  }



  async function checkOnce() {
    if (stopped) return;
    try {
      const r = await fetch(`${CTL}/swarm/state?sid=${encodeURIComponent(sid)}`, { cache: 'no-store' });
      const s = await r.json();
      if (s && s.active === false) { finish('演示已结束，这个页面可以关掉了'); return }
      failures = 0;
      if (typeof s.version === 'number') {
        if (version === null) version = s.version;
        else if (s.version > version) {
          version = s.version;
          try { localStorage.setItem(VER_KEY, String(version)); } catch { /* ignore */ }
          if (MODE === 'static') {
            try { sessionStorage.setItem(PENDING_KEY, '1'); } catch { /* ignore */ }
            location.reload();
            return;
          }
          liveBump();
        }
      }
    } catch {
      failures += 1;
      if (failures >= 6) { finish('演示已结束（连不上演示服务），页面已还原'); return }
    }
  }

  async function poll() {
    await checkOnce();
    if (stopped) return;
    setTimeout(poll, MODE === 'static' ? 700 : 500);
  }

  /* ---------------- 启动 ---------------- */
  function ready() {
    const bodyBg = getComputedStyle(document.body).backgroundColor;
    if (bodyBg && bodyBg !== 'rgba(0, 0, 0, 0)') stage.style.background = bodyBg;
    for (let i = 0; i < 5; i++) cursors.push(makeCursor(i));

    document.head.appendChild(style);
    document.body.append(stage, hud);
    document.addEventListener('wheel', () => {
      following = false;
      clearTimeout(followTimer);
      followTimer = setTimeout(() => { following = true; pump(); }, 2500);
    }, { passive: true });
    window.addEventListener('resize', sizeStage);

    btnReplay.onclick = replay;
    btnLive.onclick = () => {
      const live = document.documentElement.classList.toggle('__swarm-live');
      stage.style.display = live ? 'none' : '';
      document.documentElement.classList.toggle('__swarm-build', !live);
      btnLive.textContent = live ? '继续施工' : '上线';
      try { live ? sessionStorage.setItem(LIVE_KEY, '1') : sessionStorage.removeItem(LIVE_KEY) } catch { /* ignore */ }
    };

    // 页面自己的交互（点按钮、开抽屉）也不改文件：盯着 DOM，变了就补画新增的那块
    let domTimer = null;
    let domPending = false;
    function checkDom() {
      if (stopped || !lastItems || pending) return;
      if (document.hidden) { domPending = true; return }
      if (queue.length || cursors.some(c => c.busy)) { domPending = true; clearTimeout(domTimer); domTimer = setTimeout(checkDom, 900); return }
      domPending = false;
      const items = capture();
      const byKey = new Map(items.map(it => [it.key, it]));
      for (const it of items) it.parent = it.parent ? byKey.get(it.parent.key) || null : null;
      const n = applyDiff(lastItems, items);
      lastItems = items;
      sizeStage();
      saveSnap(items);
      if (n) report('dom-bump', { fresh: n, items: items.length });
    }
    const mo = new MutationObserver(list => {
      if (stopped) return;
      let relevant = false;
      for (const m of list) {
        const t = m.target && m.target.nodeType === 1 ? m.target : m.target && m.target.parentElement;
        if (t && t.closest && t.closest('[data-swarm-ui]')) continue;
        relevant = true;
        break;
      }
      if (!relevant) return;
      clearTimeout(domTimer);
      domTimer = setTimeout(checkDom, 420);
    });
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });

    // 路由切换（#/xxx）不会触发文件变更，但页面整块换了：重画一遍，别让施工层停在上一页
    window.addEventListener('hashchange', () => {
      if (stopped) return;
      setTimeout(() => diffNow('route'), 320);
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      if (queue.length) pump();
      // 后台期间发生的改动只在看不见的时候摆上去了：切回来重演一遍，别让人错过施工
      if (deferredFresh.length) { const l = deferredFresh; deferredFresh = []; setTimeout(() => animateSubset(l), 220); }
      else if (missedInBackground) { missedInBackground = false; diffNow('return'); }
      // 后台被浏览器冻结过：切回来立刻查一次版本，把落下的变化补上
      checkOnce();
    });
    attempt();
  }

  if (document.readyState === 'complete') setTimeout(ready, 60);
  else window.addEventListener('load', () => setTimeout(ready, 60), { once: true });
})();