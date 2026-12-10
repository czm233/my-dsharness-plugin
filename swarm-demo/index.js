/**
 * swarm-demo —— 让 agent 把“施工过程”演示出来。
 *
 * 用户在对话里说「用插件给我演示」时，模型调用 swarm_demo：
 *   1. 把项目目录按静态站点跑起来（10431 起挑端口）；
 *   2. 打开 Chrome 到 ?__swarm=<sid>，扩展的 content script 接管页面，光标蜂群重建 DOM；
 *   3. 监听目录里的文件改动，版本号 +1，页面轮询到就重载并只补画改动。
 *
 * 控制通道固定 127.0.0.1:10430，页面侧靠 fetch 轮询，不需要长连接。
 */
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { watch } from 'node:fs'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pickPort, serveDir } from './lib/preview.mjs'

export { startDemo, startControlServer, CONTROL_PORT, sessions }
export const name = 'swarm-demo'
export const inject = ['tools']

const LOG = '[swarm-demo]'
const CONTROL_PORT = Number(process.env.SWARM_CONTROL_PORT || 10430)
const IGNORE = /(^|[/\\])(node_modules|\.git|dist|build|\.next)([/\\]|$)/
const WATCHED = /\.(html?|css|js|mjs|jsx|ts|tsx|vue|svelte|svg|json)$/i

const sessions = new Map()
let seq = 0

function sendJson(res, code, value) {
  const body = JSON.stringify(value)
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'cache-control': 'no-store'
  })
  res.end(body)
}

function startControlServer() {
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': '*',
        'access-control-allow-methods': 'GET,OPTIONS'
      })
      res.end()
      return
    }
    if (url.pathname === '/swarm/state') {
      const sid = url.searchParams.get('sid') || ''
      const s = sessions.get(sid)
      sendJson(res, 200, s
        ? { active: true, version: s.version, dir: s.dir, url: s.url }
        : { active: false, version: 0 })
      return
    }
    sendJson(res, 404, { error: 'not found' })
  })
  return new Promise((ok, fail) => {
    server.once('error', fail)
    server.listen(CONTROL_PORT, '127.0.0.1', () => ok(server))
  })
}

function withSwarmParams(url, sid) {
  const u = new URL(url)
  u.searchParams.set('__swarm', sid)
  u.searchParams.set('ctl', `http://127.0.0.1:${CONTROL_PORT}`)
  return u.toString()
}

function openChrome(url) {
  const child = spawn('open', ['-a', 'Google Chrome', url], { detached: true, stdio: 'ignore' })
  child.unref()
}

function watchDir(session) {
  let timer = null
  let lastBump = 0
  const bump = () => {
    const wait = Math.max(0, 700 - (Date.now() - lastBump))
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

async function startDemo({ dir, url, open = true }, logger) {
  const target = url && url.length > 0 ? null : resolve(dir || process.cwd())
  if (!url && !(target && existsSync(target))) {
    throw new Error(`${LOG} 找不到目录: ${target}`)
  }
  if (!url && !existsSync(resolve(target, 'index.html'))) {
    throw new Error(`${LOG} 目录里没有 index.html: ${target}（不是静态页面，请直接给 url）`)
  }

  const sid = `s${Date.now().toString(36)}${++seq}`
  let previewUrl = url
  let server = null
  let port = 0

  if (!previewUrl) {
    port = await pickPort()
    server = await serveDir(target, port)
    previewUrl = `http://127.0.0.1:${port}/`
  }

  const session = { sid, dir: target || '', url: previewUrl, server, port, version: 1, hits: 0, watcher: null }
  sessions.set(sid, session)
  if (target && !url) session.watcher = watchDir(session)

  const demoUrl = withSwarmParams(previewUrl, sid)
  if (open) openChrome(demoUrl)
  logger?.info?.(`${LOG} 演示已开: ${demoUrl}`)
  return { sid, url: previewUrl, demoUrl }
}

const TOOL_DESCRIPTION = [
  '把前端项目的“施工过程”演示出来：打开 Chrome，光标蜂群把页面一块块重建，',
  '之后监听文件改动，只补画变化的部分。用户在对话里说「用插件给我演示 / 演示一下 / 用插件给我演示你的施工过程」时调用。',
  '默认演示当前项目根目录（静态 HTML）；框架项目请传已运行的 url。'
].join('')

export function apply(ctx, config = {}) {
  let controlReady = false
  startControlServer()
    .then(() => { controlReady = true })
    .catch(err => ctx.logger?.warn?.(`${LOG} 控制端口 ${CONTROL_PORT} 启动失败: ${err.message}`))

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
            description: '要演示的项目目录（绝对路径）。默认当前工作目录。目录里需要有 index.html。'
          },
          url: {
            type: 'string',
            description: '已经跑着的页面地址；给了就不再起静态服务（适合 Vite/Next 等框架项目）。'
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
            note: { type: 'string' }
          }
        },
        render: (_args, value) => [{ type: 'text', text: `已在浏览器打开施工演示：${value.url}` }]
      },
      async execute(args) {
        if (!controlReady) throw new Error(`${LOG} 控制端口 ${CONTROL_PORT} 没起来，演示无法连上`)
        const dir = String(args?.dir ?? '').trim()
        const url = String(args?.url ?? '').trim()
        const r = await startDemo({ dir: dir || config.workspaceRoot || process.cwd(), url }, ctx.logger)
        return {
          url: r.url,
          sid: r.sid,
          note: '页面打开后光标会先从零建一遍到当前状态，之后每次改文件只补画改动。关掉标签页即停止。'
        }
      }
    })
    if (typeof ctx.effect === 'function' && typeof dispose === 'function') {
      ctx.effect(() => () => {
        try { dispose() } catch { /* ignore */ }
        for (const s of sessions.values()) {
          try { s.watcher?.close() } catch { /* ignore */ }
          try { s.server?.close() } catch { /* ignore */ }
        }
        sessions.clear()
      }, 'swarm-demo: swarm_demo tool')
    }
  })
}