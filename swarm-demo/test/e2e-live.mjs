// 端到端（live 模式）：假 dev server + 反代注入 → 首帧不重放 → 改文件后
// 页面不刷新、只把新增的卡片用光标画出来。
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
process.env.SWARM_CONTROL_PORT ||= '10450'
const { startDemo, startControlServer, sessions } = await import('../index.js')

const here = dirname(fileURLToPath(import.meta.url))
const CHROME = process.env.SWARM_CHROME
  || '/Users/czm/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'
const CDP_PORT = 10425
const APP_PORT = 10441
const sleep = ms => new Promise(r => setTimeout(r, ms))

const page = `<!doctype html><html><head><meta charset="utf-8"><style>
 body{margin:0;background:#f6f7f9;font:16px/1.5 -apple-system;padding:40px}
 .card{background:#fff;border:1px solid #e6e8ec;border-radius:12px;padding:16px;margin:12px 0;width:420px}
</style></head><body>
<h1>live 页面</h1>
<p>模拟正在开发的页面。</p>
<div class="card"><b>卡片 A</b><span>固定内容</span></div>
<div class="card"><b>卡片 B</b><span>固定内容</span></div>
<div id="slot"></div>
<script>
  // 模拟 HMR 的 WebSocket 通道（验证反代把 upgrade 透传了）
  try {
    const ws = new WebSocket('ws://' + location.host + '/hmr');
    ws.onmessage = e => { window.__wsMsg = e.data };
    ws.onopen = () => { window.__wsOpen = 1 };
  } catch (e) { window.__wsErr = String(e) }

  // 模拟 HMR：外部调 window.__addCard() 就像组件热更新加了一块
  window.__addCard = () => {
    const d = document.createElement('div');
    d.className = 'card';
    d.innerHTML = '<b>卡片 C</b><span>刚写出来的那块</span>';
    document.getElementById('slot').appendChild(d);
  };
</script>
</body></html>`

// 假 dev server（带一条 WebSocket 通道）
const app = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end(page)
})
app.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key']
  const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
    + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`)
  const payload = Buffer.from('hello')
  socket.write(Buffer.concat([Buffer.from([0x81, payload.length]), payload]))
})
await new Promise(r => app.listen(APP_PORT, '127.0.0.1', r))

const dir = await mkdtemp(join(tmpdir(), 'swarm-live-'))
await writeFile(join(dir, 'index.html'), '<h1>project root</h1>')

const ctlServer = await startControlServer()
const demo = await startDemo({ url: `http://127.0.0.1:${APP_PORT}/`, dir, open: false })

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=/tmp/swarm-live-profile-${Date.now()}`,
  '--window-size=1280,900', 'about:blank'
], { stdio: 'ignore' })

let targets = null
for (let i = 0; i < 40; i++) {
  try { targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json(); break } catch { await sleep(300) }
}
if (!targets) { console.log('E2E FAIL: CDP 没起来'); process.exit(1) }
const target = targets.find(t => t.type === 'page')
const ws = new WebSocket(target.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
const send = (m, p = {}) => new Promise(res => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method: m, params: p })) })
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id) } }
await new Promise(r => ws.onopen = r)
await send('Page.enable')
await send('Runtime.enable')
const ev = async expr => (await send('Runtime.evaluate', { expression: expr, returnByValue: true })).result.value

await send('Page.navigate', { url: demo.url })
await sleep(2500)
const wsState = JSON.parse(await ev(`JSON.stringify({ msg: window.__wsMsg || '', open: window.__wsOpen || 0 })`))
console.log('ws', wsState)

// 首帧就应该在施工（打开就演一遍）：用注入的观察器统计，避免采样错过
await sleep(3200)
const rep0 = await (await fetch(`http://127.0.0.1:${process.env.SWARM_CONTROL_PORT}/swarm/reports?sid=${demo.sid}`)).json()
const settle0 = rep0.reports.filter(r => r.event === 'settle').pop()
const firstBadge = Number(settle0?.detail?.drawn || 0)
console.log('firstBadge', firstBadge, await ev(`JSON.stringify({hidden:document.hidden, nodes:document.querySelectorAll('.sw-rect,.sw-text').length, cur:document.querySelectorAll('.sw-cursor').length})`))
await send('Runtime.evaluate', { expression: 'window.__swarmStats.badges = 0; window.__swarmStats.carets = 0' })

const first = JSON.parse(await ev(`JSON.stringify({
  injected: !!window.__SWARM,
  mode: window.__SWARM && window.__SWARM.mode,
  rects: document.querySelectorAll('.sw-rect').length,
  texts: document.querySelectorAll('.sw-text').length,
  cursors: document.querySelectorAll('.sw-cursor').length,
  badges: document.querySelectorAll('.sw-badge').length
})`))
console.log('first', first)

const firstPaint = firstBadge > 0 && first.rects >= 2 && first.texts >= 6 && first.cursors === 5

await ev('window.__marker = 1')
// 文件改动 → 版本号 +1；页面自己“热更新”加一块
await ev('window.__addCard()')
await writeFile(join(dir, 'index.html'), '<h1>project root v2</h1>')

// 采样：新增块被光标画过去时会出现 badge / caret
await sleep(3000)
const rep2 = await (await fetch(`http://127.0.0.1:${process.env.SWARM_CONTROL_PORT}/swarm/reports?sid=${demo.sid}`)).json()
// DOM 变动可能由文件版本变化触发（bump），也可能由 DOM 监听触发（dom-bump），两者都算」
const freshMsgs = rep2.reports.filter(r => r.event === 'bump' || r.event === 'dom-bump')
const maxBadges = Math.max(0, ...freshMsgs.map(r => Number(r.detail?.fresh || 0)))
const settle2 = rep2.reports.filter(r => r.event === 'settle').pop()
const sawCaret = Number(settle2?.detail?.drawn || 0) > 0

const after = JSON.parse(await ev(`JSON.stringify({
  marker: window.__marker || 0,
  rects: document.querySelectorAll('.sw-rect').length,
  texts: document.querySelectorAll('.sw-text').length
})`))
console.log('after', after, { maxBadges, sawCaret })

// 演示服务关掉后，页面要自己收工，别留一个死掉的施工层
ctlServer.close()
await sleep(7200)
const teardown = JSON.parse(await ev(`JSON.stringify({
  hud: document.querySelectorAll('.sw-hud').length,
  stage: document.querySelectorAll('[data-swarm-ui]').length,
  hidden: getComputedStyle(document.body).opacity
})`))
console.log('teardown', teardown)

for (const s of sessions.values()) { s.watcher?.close(); s.server?.close() }
app.close()
chrome.kill('SIGKILL')
await rm(dir, { recursive: true, force: true })

const ok = firstPaint
  && first.mode === 'live'
  && after.marker === 1               // 没刷新
  && after.rects === first.rects + 1  // 只多了一张卡片的底
  && after.texts === first.texts + 2  // 标题 + 说明
  && wsState.msg === 'hello'           // WebSocket / HMR 通道透传成功
  && !demo.url.includes('?')          // 打开的地址是干净的 ip:端口
  && teardown.stage === 0             // 演示结束后页面自己还原
  && teardown.hidden === '1'
  && maxBadges > 0                    // 新块真的被光标画过
  && sawCaret                         // 新文字真的被打出来
console.log(ok ? 'E2E-LIVE PASS' : 'E2E-LIVE FAIL')
process.exit(ok ? 0 : 1)