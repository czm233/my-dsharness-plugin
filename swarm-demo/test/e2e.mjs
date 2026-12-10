// 端到端（static 模式）：静态目录 → 首帧静默铺好 → 改文件刷新一次 →
// 只把新增的那块用光标画出来，旧内容不重演。
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

process.env.SWARM_CONTROL_PORT ||= '10451'
const { startDemo, startControlServer, sessions } = await import('../index.js')

const here = dirname(fileURLToPath(import.meta.url))
const CHROME = process.env.SWARM_CHROME
  || '/Users/czm/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'
const CDP_PORT = 10426
const sleep = ms => new Promise(r => setTimeout(r, ms))

const page = n => `<!doctype html><html><head><meta charset="utf-8"><style>
 body{margin:0;background:#f6f7f9;font:16px/1.5 -apple-system;padding:40px}
 .card{background:#fff;border:1px solid #e6e8ec;border-radius:12px;padding:16px;margin:12px 0;width:420px}
</style></head><body>
<h1>静态页面 ${n}</h1>
<p>用来验证施工动效。</p>
<div class="card"><b>卡片 A</b><span>固定内容</span></div>
<div class="card"><b>卡片 B</b><span>固定内容</span></div>
${n >= 2 ? '<div class="card"><b>卡片 C</b><span>新增的那块</span></div>' : ''}
</body></html>`

const dir = await mkdtemp(join(tmpdir(), 'swarm-e2e-'))
await writeFile(join(dir, 'index.html'), page(1))
await startControlServer()
const demo = await startDemo({ dir, open: false })

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=/tmp/swarm-e2e-profile-${Date.now()}`,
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
await sleep(3400)
const rep1 = await (await fetch(`http://127.0.0.1:${process.env.SWARM_CONTROL_PORT}/swarm/reports?sid=${demo.sid}`)).json()
const settle1 = rep1.reports.filter(r => r.event === 'settle').pop()
const firstBadge = Number(settle1?.detail?.drawn || 0)
const first = JSON.parse(await ev(`JSON.stringify({
  injected: !!window.__SWARM,
  mode: window.__SWARM && window.__SWARM.mode,
  rects: document.querySelectorAll('.sw-rect').length,
  texts: document.querySelectorAll('.sw-text').length,
  cursors: document.querySelectorAll('.sw-cursor').length,
  badges: document.querySelectorAll('.sw-badge').length
})`))
console.log('first', first)

await ev('window.__marker = 1')
await writeFile(join(dir, 'index.html'), page(2))

let reloaded = false
let maxBadges = 0
let sawCaret = false
for (let i = 0; i < 40; i++) {
  const mk = Number(await ev('window.__marker || 0'))
  if (mk === 0) reloaded = true
  await sleep(100)
}
await sleep(1500)
const rep2 = await (await fetch(`http://127.0.0.1:${process.env.SWARM_CONTROL_PORT}/swarm/reports?sid=${demo.sid}`)).json()
const settle2 = rep2.reports.filter(r => r.event === 'settle').pop()
maxBadges = Number(settle2?.detail?.drawn || 0)
sawCaret = maxBadges > 0

const after = JSON.parse(await ev(`JSON.stringify({
  rects: document.querySelectorAll('.sw-rect').length,
  texts: document.querySelectorAll('.sw-text').length
})`))
console.log('after', after, { maxBadges, sawCaret, reloaded })

for (const s of sessions.values()) { s.watcher?.close(); s.server?.close() }
chrome.kill('SIGKILL')
await rm(dir, { recursive: true, force: true })

const ok = !demo.url.includes('?')
  && first.injected === true
  && first.mode === 'static'
  && firstBadge > 0              // 首帧就开始施工
  && first.rects >= 2 && first.texts >= 6 && first.cursors === 5
  && reloaded                    // 静态页面靠刷新换内容
  && after.rects === first.rects + 1
  && after.texts === first.texts + 2
  && maxBadges > 0               // 新增块被光标画过
  && sawCaret
console.log(ok ? 'E2E PASS' : 'E2E FAIL')
process.exit(ok ? 0 : 1)