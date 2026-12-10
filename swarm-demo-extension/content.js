/* Swarm Build —— 页面内施工动效。
 * 只在 URL 带 __swarm 参数时启用；由 DSH 的 swarm-demo 插件打开页面时附带。
 */
(() => {
  const params = new URLSearchParams(location.search);
  const sid = params.get('__swarm');
  if (!sid) return;

  const CTL = (params.get('ctl') || 'http://127.0.0.1:10430').replace(/\/$/, '');
  const SNAP_KEY = '__swarm_snap__' + location.pathname;
  const VER_KEY = '__swarm_ver__';

  const SKIP = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'TITLE', 'HEAD', 'NOSCRIPT', 'TEMPLATE']);

  /* 先藏住页面，避免真实内容闪一帧 */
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

  function capture() {
    const items = [];
    const walk = (el, parent) => {
      if (SKIP.has(el.tagName)) return;
      if (el.hasAttribute && el.hasAttribute('data-swarm-ui')) return;
      const cs = getComputedStyle(el);
      if (cs.display === 'none') return;
      const r = el.getBoundingClientRect();
      if (r.width < 1.5 || r.height < 1.5) return;

      const x = r.left + window.scrollX;
      const y = r.top + window.scrollY;
      const bg = cs.backgroundColor;
      const hasBg = bg !== 'rgba(0, 0, 0, 0)';
      const hasBorder = parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none';
      const hasShadow = cs.boxShadow !== 'none' && cs.boxShadow !== '';
      const hasRadius = parseFloat(cs.borderTopLeftRadius) > 0;
      const hasImage = cs.backgroundImage !== 'none';

      let node = parent;
      if ((hasBg || hasBorder || hasShadow || hasRadius || hasImage) && el !== document.body) {
        const it = {
          kind: 'rect', x, y, w: r.width, h: r.height,
          bg, border: hasBorder ? `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}` : '',
          radius: hasRadius ? `${cs.borderTopLeftRadius} ${cs.borderTopRightRadius} ${cs.borderBottomRightRadius} ${cs.borderBottomLeftRadius}` : '',
          shadow: hasShadow ? cs.boxShadow : '',
          image: hasImage ? cs.backgroundImage : '',
          opacity: cs.opacity
        };
        it.key = sig(it);
        items.push(it); node = it;
      }

      const txt = textOf(el);
      if (txt) {
        const tb = textBox(el);
        const it = {
          kind: 'text',
          x: tb ? tb.left + window.scrollX : x,
          y: y + parseFloat(cs.paddingTop || 0),
          w: tb ? (tb.right - tb.left) + 8 : r.width,
          h: r.height - parseFloat(cs.paddingTop || 0),
          text: txt,
          fontFamily: cs.fontFamily, fontSize: cs.fontSize, fontWeight: cs.fontWeight,
          fontStyle: cs.fontStyle, lineHeight: cs.lineHeight,
          color: cs.color, align: cs.textAlign, spacing: cs.letterSpacing,
          transform: cs.textTransform
        };
        it.key = sig(it);
        items.push(it); node = it;
      }

      for (const child of el.children) walk(child, node);
    };
    for (const el of document.body.children) walk(el, null);
    return items;
  }

  /* ---------------- 舞台 ---------------- */
  const stage = document.createElement('div');
  stage.setAttribute('data-swarm-ui', '1');
  stage.style.cssText = [
    'position:absolute', 'left:0', 'top:0', 'width:100%', 'z-index:2147483000',
    'pointer-events:none', 'opacity:0', 'transition:opacity .25s ease'
  ].join(';');
  stage.style.background = getComputedStyle(document.body).backgroundColor || '#fff';

  const itemsLayer = document.createElement('div');
  itemsLayer.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%';
  const cursorLayer = document.createElement('div');
  cursorLayer.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;z-index:5';
  stage.append(itemsLayer, cursorLayer);

  const style = document.createElement('style');
  style.textContent = `
    .sw-rect{position:absolute;box-sizing:border-box;border:1px dashed #b9bfc9;transition:background-color .22s,box-shadow .22s;overflow:hidden}
    .sw-rect.sw-fill{border-color:transparent}
    .sw-text{position:absolute;white-space:pre-wrap;box-sizing:border-box}
    .sw-caret{display:inline-block;width:1px;height:1em;background:currentColor;vertical-align:-.12em;margin-left:1px;animation:sw-blink 1s steps(1) infinite}
    @keyframes sw-blink{50%{opacity:0}}
    .sw-badge{position:absolute;z-index:6;background:#111418;color:#fff;font:600 11px/1 -apple-system,Arial;padding:4px 6px;border-radius:4px;white-space:nowrap;transform:translate(14px,16px)}
    .sw-cursor{position:absolute;left:0;top:0;width:22px;height:22px;transform-origin:2px 2px;will-change:transform}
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
  let queue = [];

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
    await sleep(40);
  }

  async function drawText(it, c) {
    const n = makeNode(it);
    n.textContent = '';
    await moveTo(c, it.x + 12, it.y + Math.min(Math.max(it.h - 4, 8), 14));
    const caret = document.createElement('span');
    caret.className = 'sw-caret';
    n.appendChild(caret);
    const chars = Array.from(it.text);
    const speed = Math.max(5, Math.min(18, 1200 / chars.length));
    for (const ch of chars) {
      caret.insertAdjacentText('beforebegin', ch);
      if (ch !== ' ') await sleep(speed);
    }
    await sleep(60);
    caret.remove();
    doneKeys.add(it.key);
  }

  function nextTask() {
    for (let i = 0; i < queue.length; i++) {
      const t = queue[i];
      if (t.parent && !doneKeys.has(t.parent.key)) continue;
      if (t.y > window.scrollY + window.innerHeight * 0.98) continue;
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

  function pump() {
    while (true) {
      const c = cursors.find(x => !x.busy);
      if (!c) return;
      const i = nextTask();
      if (i < 0) { maybeFollow(); return; }
      const t = queue.splice(i, 1)[0];
      c.busy = true;
      const job = t.kind === 'rect' ? drawRect(t, c) : drawText(t, c);
      job.then(() => { c.busy = false; pump(); }).catch(() => { c.busy = false; pump(); });
    }
  }

  /* ---------------- 一次施工 ---------------- */
  function loadSnap() {
    try {
      const raw = localStorage.getItem(SNAP_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  }
  function saveSnap(items) {
    try { localStorage.setItem(SNAP_KEY, JSON.stringify(items)); } catch { /* quota */ }
  }

  function bail(reason) {
    // 没东西可画：把页面原样还回去，只留一句提示
    document.documentElement.classList.remove('__swarm-pending', '__swarm-build');
    stage.remove();
    hud.remove();
    const tip = document.createElement('div');
    tip.setAttribute('data-swarm-ui', '1');
    tip.textContent = reason;
    tip.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483002;'
      + 'background:rgba(16,20,24,.92);color:#fff;font:600 13px/1 -apple-system,Arial;padding:10px 14px;border-radius:10px';
    document.body.appendChild(tip);
    setTimeout(() => tip.remove(), 2600);
  }

  function run() {
    const prev = loadSnap();
    const items = capture();
    if (items.length < 4) { bail('这页没有可施工的 DOM 结构（画布渲染），已跳过'); return }
    const prevByKey = new Map((prev || []).map(it => [it.key, it]));

    // 父级引用按 key 重建
    const byKey = new Map(items.map(it => [it.key, it]));
    for (const it of items) it.parent = it.parent ? byKey.get(it.parent.key) || null : null;

    // 上一次已有的元素：先静默画好，不占用光标
    if (prev) {
      for (const it of items) {
        if (prevByKey.has(it.key)) paintStatic(it);
      }
    }

    const tasks = items.filter(it => {
      const old = prevByKey.get(it.key);
      if (!prev) return true;
      if (!old) return true;
      if (it.kind === 'text' && old.text !== it.text) return true;
      return false;
    }).sort((a, b) => a.y - b.y || a.x - b.x);

    // 重画的文字：清掉静态版本
    for (const t of tasks) {
      if (t.kind === 'text' && prevByKey.has(t.key)) {
        const n = nodes.get(t.key);
        if (n) n.textContent = '';
      }
    }

    saveSnap(items.map(({ parent, ...rest }) => rest));

    // 页面内容让位给施工层
    document.documentElement.classList.add('__swarm-build');
    document.documentElement.classList.remove('__swarm-pending');
    stage.style.opacity = '1';

    queue = tasks;
    if (!queue.length) return;
    pump();
  }

  /* ---------------- 控制通道 ---------------- */
  let version = Number(localStorage.getItem(VER_KEY) || 0);
  let stopped = false;
  async function poll() {
    if (stopped) return;
    try {
      const r = await fetch(`${CTL}/swarm/state?sid=${encodeURIComponent(sid)}`, { cache: 'no-store' });
      const s = await r.json();
      if (typeof s.version === 'number' && s.version > version) {
        version = s.version;
        localStorage.setItem(VER_KEY, String(version));
        location.reload();
        return;
      }
      if (s.active === false) { stopped = true; return; }
    } catch { /* 插件没起来时静默重试 */ }
    setTimeout(poll, 800);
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

    btnReplay.onclick = () => { localStorage.removeItem(SNAP_KEY); location.reload(); };
    btnLive.onclick = () => {
      const live = document.documentElement.classList.toggle('__swarm-live');
      stage.style.display = live ? 'none' : '';
      document.documentElement.classList.toggle('__swarm-build', !live);
      btnLive.textContent = live ? '继续施工' : '上线';
    };

    run();
    poll();
  }

  if (document.readyState === 'complete') setTimeout(ready, 60);
  else window.addEventListener('load', () => setTimeout(ready, 60), { once: true });
})();