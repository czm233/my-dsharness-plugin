/**
 * swarm-demo —— 让 agent 边做，页面边建。
 *
 * 用户在对话里说「用插件给我演示」时，模型调用 swarm_demo：
 *   1. 起一个本地预览（静态目录直接服务；已在跑的 dev server 用反代）；
 *   2. 打开 Chrome，插件把施工客户端直接注入页面（不需要装任何扩展）；
 *   3. 监听项目目录，文件一改版本号 +1：live 页面自己更新后只补画新增块，
 *      静态页面刷新一次再把旧内容静默铺好、只演新增的那块。
 *
 * 控制通道固定在 127.0.0.1:10430，页面侧轮询，不需要长连接。
 */
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { watch, existsSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join as joinPath, resolve } from 'node:path'
import { pickPort, serveDir, serveProxy } from './lib/preview.mjs'

export { startDemo, startControlServer, CONTROL_PORT, sessions }
export const name = 'swarm-demo'
export const inject = ['tools']

const LOG = '[swarm-demo]'
const CONTROL_PORT = Number(process.env.SWARM_CONTROL_PORT || 10430)
const IGNORE = /(^|[/\\])(node_modules|\.git|dist|build|\.next|\.nuxt|coverage|\.cache|\.turbo)([/\\]|$)/
const WATCHED = /\.(html?|css|js|mjs|jsx|ts|tsx|vue|svelte|svg|json)$/i

const sessions = new Map()
const REPORT_LOG = joinPath(tmpdir(), 'swarm-demo-report.log')
let seq = 0
let control = { server: null, port: 0 }

function sendJson(res, code, value) {
  const body = JSON.stringify(value)
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'cache-control': 'no-store'
  })
  res.end(body)
}

function startControlServer(port = CONTROL_PORT) {
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'GET,POST,OPTIONS'
      })
      res.end()
      return
    }
    if (url.pathname === '/swarm/report') {
      // 页面侧自检：把「有没有接管、画了多少块、为什么没画」回报过来，落盘可查
      const chunks = []
      req.on('data', c => chunks.push(c))
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8').slice(0, 20000)
        let body = null
        try { body = JSON.parse(raw) } catch { body = { raw } }
        const line = `${new Date().toISOString()} ${JSON.stringify(body)}\n`
        try { appendFileSync(REPORT_LOG, line) } catch { /* ignore */ }
        const s = sessions.get(body?.sid || '')
        if (s) { s.reports = s.reports || []; s.reports.push(body); if (s.reports.length > 40) s.reports.shift() }
        res.writeHead(204, { 'access-control-allow-origin': '*' })
        res.end()
      })
      return
    }
    if (url.pathname === '/swarm/reports') {
      const sid = url.searchParams.get('sid') || ''
      const s = sessions.get(sid)
      sendJson(res, 200, { log: REPORT_LOG, reports: s?.reports || [] })
      return
    }
    if (url.pathname === '/swarm/state') {
      const sid = url.searchParams.get('sid') || ''
      const s = sessions.get(sid)
      sendJson(res, 200, s
        ? { active: true, version: s.version, mode: s.mode, dir: s.dir, url: s.url }
        : { active: false, version: 0 })
      return
    }
    sendJson(res, 404, { error: 'not found' })
  })
  // 端口被上一次装载的实例占着时退回随机端口：注入给页面的 ctl 用实际端口，冲突不影响功能
  return new Promise((ok, fail) => {
    server.once('error', (err) => {
      if (port !== 0 && (err.code === 'EADDRINUSE' || err.code === 'EACCES')) {
        try { server.close() } catch { /* ignore */ }
        startControlServer(0).then(ok, fail)
        return
      }
      fail(err)
    })
    server.listen(port, '127.0.0.1', () => {
      control = { server, port: server.address().port }
      ok(server)
    })
  })
}

function openChrome(url) {
  // 开标签页这件事在不同启动方式下表现不同（open -a 可能完全不接 URL 打开事件；
  // 直接从宿主进程发 AppleEvent 可能缺少自动化授权）。这里走 /bin/sh 起 osascript，
  // 与终端里手动执行等价，并把失败原因落到日志里，便于自查。
  const script = [
    'tell application "Google Chrome"',
    '  if (count of windows) = 0 then make new window',
    '  tell window 1',
    `    make new tab at end of tabs with properties {URL:${JSON.stringify(url)}}`,
    '    set active tab index to (count of tabs)',
    '  end tell',
    '  activate',
    'end tell'
  ].join('\n')
  const logFile = joinPath(tmpdir(), 'swarm-demo-open.log')
  const cmd = `osascript -e ${shellQuote(script)} 2>>${shellQuote(logFile)} || open -a "Google Chrome" ${shellQuote(url)} 2>>${shellQuote(logFile)}`
  try {
    const child = spawn('/bin/sh', ['-c', cmd], { detached: true, stdio: 'ignore' })
    child.unref()
  } catch { /* ignore */ }
}

function shellQuote(v) {
  return `'${String(v).replace(/'/g, `'\\''`)}'`
}

/* 演示收工时关掉自己开的那个标签。只匹配完整 URL、只往前扫着关，不碰别的标签。 */
function closeTabs(urls) {
  // 演示页被 SPA 路由改成 #/xxx 后，精确 URL 匹配就关不掉了——按前缀匹配这个端口。
  const list = urls.filter(Boolean).map(u => u.replace(/'/g, ''))
  if (!list.length) return
  const prefixes = list.map(u => JSON.stringify(u)).join(', ')
  const script = `
tell application "Google Chrome"
  set targets to {${prefixes}}
  repeat with w in windows
    repeat with n from (count of tabs of w) to 1 by -1
      set u to URL of tab n of w
      repeat with t in targets
        if u starts with (t as text) then
          close tab n of w
          exit repeat
        end if
      end repeat
    end repeat
  end repeat
end tell`
  const child = spawn('/bin/sh', ['-c', `osascript -e ${shellQuote(script)} 2>>${shellQuote(joinPath(tmpdir(), 'swarm-demo-open.log'))}`], { detached: true, stdio: 'ignore' })
  child.unref()
}

function watchDir(session) {
  let timer = null
  let lastBump = 0
  const bump = () => {
    const wait = Math.max(0, 600 - (Date.now() - lastBump))
    clearTimeout(timer)
    timer = setTimeout(() => {
      lastBump = Date.now()
      session.version += 1
      session.hits += 1
    }, wait)
  }
  const watcher = watch(session.dir, { recursive: true }, (_event, file) => {
    if (!file || IGNORE.test(file) || !WATCHED.test(file)) return
    bump()
  })
  watcher.on('error', () => { /* 目录被删等，静默 */ })
  return watcher
}

function findSession(watchRoot, url, mode) {
  for (const s of sessions.values()) {
    if (s.mode !== mode) continue
    if (s.dir !== watchRoot) continue
    if (mode === 'live' && s.url !== url) continue
    return s
  }
  return null
}

async function startDemo({ dir, url, open = true }, logger) {
  const watchRoot = dir ? resolve(dir) : ''
  if (watchRoot && !existsSync(watchRoot)) {
    throw new Error(`${LOG} 找不到目录: ${watchRoot}`)
  }
  const mode = url && url.length > 0 ? 'live' : 'static'
  // 同一个项目重复调用就复用同一个演示页，不再新开端口和标签
  const existing = findSession(watchRoot, url, mode)
  if (existing) {
    if (open && !existing.opened) { openChrome(existing.demoUrl); existing.opened = true }
    logger?.info?.(`${LOG} 复用演示页: ${existing.demoUrl}`)
    return { sid: existing.sid, url: existing.demoUrl, mode, reused: true }
  }
  if (mode === 'static' && !(watchRoot && existsSync(resolve(watchRoot, 'index.html')))) {
    throw new Error(`${LOG} 目录里没有 index.html: ${watchRoot}（不是静态页面，请直接给 dev server 的 url）`)
  }

  const sid = `s${Date.now().toString(36)}${++seq}`
  const port = await pickPort()
  const config = { sid, ctl: `http://127.0.0.1:${control.port}`, mode }
  const server = mode === 'live'
    ? await serveProxy(url, port, { config })
    : await serveDir(watchRoot, port, { config })

  const demoUrl = `http://127.0.0.1:${port}/`
  const session = {
    sid, dir: watchRoot, url: mode === 'live' ? url : '', mode,
    server, port, demoUrl, opened: !!open, version: 1, hits: 0, watcher: null, reports: []
  }
  sessions.set(sid, session)
  if (watchRoot) session.watcher = watchDir(session)

  if (open) openChrome(demoUrl)
  logger?.info?.(`${LOG} 演示已开: ${demoUrl}（${mode}）`)
  return { sid, url: demoUrl, mode, reused: false }
}

const TOOL_DESCRIPTION = [
  '把前端项目的施工过程实时演示出来：打开 Chrome，页面由插件自己接管（不用装扩展），',
  '之后每次改代码/存文件，只把新增的那一块用光标画出来，全程不打断你正在做的事。',
  '用户在对话里说「用插件给我演示 / 演示一下 / 边做边演示」时调用。',
  '静态 HTML 项目只传 dir；框架项目（Vite/Next）传正在跑的 url，再传 dir 指向项目根目录，这样改文件才会触发补画。'
].join('')

let controlReady = null
function ensureControl() {
  if (!controlReady) {
    controlReady = startControlServer().then(() => true).catch(err => {
      controlReady = null
      throw err
    })
  }
  return controlReady
}

export function apply(ctx, config = {}) {
  ensureControl().catch(err => ctx.logger?.warn?.(`${LOG} 控制端口 ${CONTROL_PORT} 启动失败: ${err.message}`))

  ctx.inject(['tools'], (host) => {
    const tools = host?.tools ?? ctx.tools
    if (typeof tools?.register !== 'function') return
    const dispose = tools.register({
      name: 'swarm_demo',
      description: TOOL_DESCRIPTION,
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          dir: {
            type: 'string',
            description: '项目目录（绝对路径），改这里的文件就会触发补画。默认当前工作目录；静态项目里需要有 index.html。'
          },
          url: {
            type: 'string',
            description: '已经跑着的页面地址（Vite/Next 等）。给了就反代它并注入施工客户端，HMR 变化会被捕捉；不刷新页面。'
          }
        }
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            url: { type: 'string' },
            sid: { type: 'string' },
            mode: { type: 'string' },
            note: { type: 'string' }
          }
        },
        render: (_args, value) => [{ type: 'text', text: `施工演示已打开：${value.url}` }]
      },
      async execute(args) {
        try { await ensureControl() } catch (err) { throw new Error(`${LOG} 控制端口 ${CONTROL_PORT} 没起来，演示无法连上：${err.message}`) }
        const dir = String(args?.dir ?? '').trim()
        const url = String(args?.url ?? '').trim()
        const r = await startDemo({
          dir: dir || config.workspaceRoot || process.cwd(),
          url
        }, ctx.logger)
        return {
          url: r.url,
          sid: r.sid,
          mode: r.mode,
          note: r.mode === 'live'
            ? '页面已接管：之后改文件，新增的部分会用光标补画出来，不刷新页面。'
            : '页面已接管：之后改文件会刷新一次，刷新后只重演新增的那一块。'
        }
      }
    })
    if (typeof ctx.effect === 'function' && typeof dispose === 'function') {
      ctx.effect(() => () => {
        try { dispose() } catch { /* ignore */ }
        const opened = []
        for (const s of sessions.values()) {
          try { s.watcher?.close() } catch { /* ignore */ }
          try { s.server?.close() } catch { /* ignore */ }
          if (s.opened && s.demoUrl) opened.push(s.demoUrl)
        }
        sessions.clear()
        closeTabs(opened)
        try { control.server?.close() } catch { /* ignore */ }
        control = { server: null, port: 0 }
        controlReady = null
      }, 'swarm-demo: swarm_demo tool')
    }
  })
}