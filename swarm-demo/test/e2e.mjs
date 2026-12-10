// 端到端：无头 Chrome 加载扩展 → 打开演示页 → 光标施工 → 改文件 → 重载只补画。
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { startDemo, startControlServer, sessions } from '../index.js'

const here = dirname(fileURLToPath(import.meta.url))
const ext = join(here, '..', '..', 'swarm-demo-extension')
const CHROME = process.env.SWARM_CHROME || '/Users/czm/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'
const CDP_PORT = 10426

const page = (n) => `<!doctype html><html><head><meta charset="utf-8"><style>
 body{margin:0;background:#f6f7f9;font:16px/1.5 -apple-system;padding:40px}
 .card{background:#fff;border:1px solid #e6e8ec;border-radius:12px;padding:16px;margin:12px 0;width:420px}
</style></head><body>
<h1>e2e 页面 ${n}</h1>
<p>用来验证施工动效。</p>
<div class="card"><b>卡片 A</b><span>固定内容</span></div>
<div class="card"><b>卡片 B</b><span>固定内容</span></div>
${n >= 2 ? '<div class="card" id="new"><b>卡片 C</b><span>新增的那块</span></div>' : ''}
</body></html>`

const dir = await mkdtemp(join(tmpdir(), 'swarm-e2e-'))
await writeFile(join(dir, 'index.html'), page(1))
await startControlServer()
const demo = await startDemo({ dir, open: false })

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=/tmp/swarm-e2e-profile-${Date.now()}`,
  `--disable-extensions-except=${ext}`, `--load-extension=${ext}`,
  '--window-size=1280,900', 'about:blank'
], { stdio: 'ignore' })

const sleep = ms => new Promise(r => setTimeout(r, ms))
let targets = null
for (let i = 0; i < 30; i++) {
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

await send('Page.navigate', { url: demo.demoUrl })
await sleep(3500)
const first = await ev("JSON.stringify({rects:document.querySelectorAll('.sw-rect').length,texts:document.querySelectorAll('.sw-text').length,cursors:document.querySelectorAll('.sw-cursor').length})")
console.log('first', first)

await ev("window.__marker=1")
await writeFile(join(dir, 'index.html'), page(2))
await sleep(4200)
const second = await ev("JSON.stringify({marker:window.__marker||0,rects:document.querySelectorAll('.sw-rect').length,texts:document.querySelectorAll('.sw-text').length,newCard:!!document.querySelector('.sw-rect')})")
console.log('second', second)

const a = JSON.parse(first), b = JSON.parse(second)
const ok = a.rects >= 2 && a.texts >= 6 && a.cursors === 5 && b.marker === 0 && b.rects === a.rects + 1 && b.texts === a.texts + 2
for (const s of sessions.values()) { s.watcher?.close(); s.server?.close() }
chrome.kill('SIGKILL')
await rm(dir, { recursive: true, force: true })
console.log(ok ? 'E2E PASS' : 'E2E FAIL')
process.exit(ok ? 0 : 1)
