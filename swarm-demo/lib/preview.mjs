/**
 * 预览 + 注入：把施工客户端塞进页面里，不装扩展、不改项目代码。
 *
 * - serveDir：把一个目录当静态站点跑起来，HTML 响应里注入客户端。
 * - serveProxy：反代一个已在跑的地址（Vite / Next / 远端站点），同样注入客户端，
 *   顺手把 WebSocket 透传过去，HMR 才不会被拦。
 */
import { createServer, request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { createReadStream, readFileSync, existsSync, statSync } from 'node:fs'
import { extname, join, normalize, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer as createTcpServer, connect } from 'node:net'
import { connect as tlsConnect } from 'node:tls'

const here = dirname(fileURLToPath(import.meta.url))
let clientSource = ''
let clientMtime = 0
function clientJs() {
  // 每次都看 mtime：改完客户端立刻生效，不用等宿主进程重载
  const file = join(here, '..', 'client', 'swarm.js')
  const st = statSync(file)
  if (st.mtimeMs !== clientMtime) {
    clientMtime = st.mtimeMs
    clientSource = readFileSync(file, 'utf8')
  }
  return clientSource
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm'
}

export function isPortFree(port) {
  return new Promise(resolvePort => {
    const srv = createTcpServer()
    srv.once('error', () => resolvePort(false))
    srv.once('listening', () => srv.close(() => resolvePort(true)))
    srv.listen(port, '127.0.0.1')
  })
}

export async function pickPort(range = [10431, 10439]) {
  for (let port = range[0]; port <= range[1]; port++) {
    if (await isPortFree(port)) return port
  }
  throw new Error(`[swarm-demo] 没有空闲端口（${range[0]}-${range[1]}）`)
}

export function inject(html, config) {
  const tag = `<script>window.__SWARM=${JSON.stringify(config).replace(/</g, '\\u003c')}</script>`
    + '<script src="/__swarm.js"></script>'
  if (/<\/body\s*>/i.test(html)) return html.replace(/<\/body\s*>/i, `${tag}</body>`)
  return html + tag
}

// 演示页上的 /swarm/* 一律转发给控制服务：同源、无跨域、端口永远对得上
function forwardToCtl(req, res, ctl, url, opts) {
  if (!ctl) {
    res.writeHead(503, { 'content-type': 'application/json' })
    return res.end('{"active":false}')
  }
  const u = new URL(ctl)
  const rq = httpRequest({
    hostname: u.hostname, port: u.port, method: req.method,
    path: url.pathname + url.search,
    headers: { ...req.headers, host: u.host, origin: ctl }
  }, upstream => {
    if (opts?.noCache !== false) res.setHeader('cache-control', 'no-store')
    res.writeHead(upstream.statusCode || 502, {
      'content-type': upstream.headers['content-type'] || 'application/json',
      'access-control-allow-origin': '*',
      'cache-control': 'no-store'
    })
    upstream.pipe(res)
  })
  rq.on('error', () => {
    try {
      res.writeHead(502, { 'content-type': 'application/json', 'access-control-allow-origin': '*' })
      res.end('{"active":false}')
    } catch { /* ignore */ }
  })
  req.pipe(rq)
}

function sendClient(res) {
  res.writeHead(200, {
    'content-type': 'text/javascript; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*'
  })
  res.end(clientJs())
}

export function serveDir(dir, port, opts = {}) {
  const root = resolve(dir)
  const server = createServer((req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1')
      if (url.pathname === '/__swarm.js') return sendClient(res)
      if (url.pathname.startsWith('/swarm/')) return forwardToCtl(req, res, opts.ctl, url)
      let rel = decodeURIComponent(url.pathname)
      if (rel.endsWith('/')) rel += 'index.html'
      const file = normalize(join(root, rel))
      if (!file.startsWith(root)) { res.writeHead(403); res.end('forbidden'); return }
      if (!existsSync(file) || !statSync(file).isFile()) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('not found')
        return
      }
      const type = TYPES[extname(file).toLowerCase()] || 'application/octet-stream'
      if (type.startsWith('text/html') && opts.config) {
        const body = inject(readFileSync(file, 'utf8'), opts.config)
        res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' })
        res.end(body)
        return
      }
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' })
      createReadStream(file).pipe(res)
    } catch (err) {
      res.writeHead(500); res.end(String(err))
    }
  })
  return new Promise((ok, fail) => {
    server.once('error', fail)
    server.listen(port, '127.0.0.1', () => ok(server))
  })
}

function stripHeaders(headers) {
  const out = { ...headers }
  // HTML 绝不能进缓存：里面带着本次会话的 sid，用缓存里那份就会连到已经没了的会话
  delete out['etag']
  delete out['last-modified']
  delete out['content-security-policy']
  delete out['content-security-policy-report-only']
  delete out['content-encoding']
  delete out['content-length']
  delete out['transfer-encoding']
  return out
}

export function serveProxy(targetUrl, port, opts = {}) {
  const target = new URL(targetUrl)
  const isHttps = target.protocol === 'https:'
  const req_ = isHttps ? httpsRequest : httpRequest

  const basePath = target.pathname.replace(/\/$/, '')
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (url.pathname === '/__swarm.js') return sendClient(res)
    if (url.pathname.startsWith('/swarm/')) return forwardToCtl(req, res, opts.ctl, url)

    const headers = { ...req.headers, host: target.host }
    delete headers['accept-encoding']
    delete headers['if-none-match']
    delete headers['if-modified-since']

    const upstream = req_({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (isHttps ? 443 : 80),
      method: req.method,
      path: basePath + req.url,
      headers
    }, up => {
      const type = String(up.headers['content-type'] || '')
      if (type.startsWith('text/html') && opts.config) {
        const chunks = []
        up.on('data', c => chunks.push(c))
        up.on('end', () => {
          const body = inject(Buffer.concat(chunks).toString('utf8'), opts.config)
          res.writeHead(up.statusCode || 200, {
            ...stripHeaders(up.headers),
            'content-type': type,
            'cache-control': 'no-store, no-cache, must-revalidate'
          })
          res.end(body)
        })
        up.on('error', () => { try { res.destroy() } catch { /* ignore */ } })
        return
      }
      const head = { ...up.headers }
      if (head.location) {
        try {
          const loc = new URL(head.location, target)
          if (loc.host === target.host) head.location = loc.pathname + loc.search + loc.hash
        } catch { /* 相对地址原样 */ }
      }
      res.writeHead(up.statusCode || 200, head)
      up.pipe(res)
    })

    upstream.on('error', err => {
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
      }
      res.end(`proxy error: ${err.message}`)
    })
    req.pipe(upstream)
  })

  server.on('upgrade', (req, socket, head) => {
    const headers = { ...req.headers, host: target.host }
    const dial = isHttps ? tlsConnect : connect
    const dialOpts = isHttps
      ? { host: target.hostname, port: Number(target.port || 443), servername: target.hostname }
      : { host: target.hostname, port: Number(target.port || 80) }
    const up = dial(dialOpts, () => {
      const lines = [`${req.method} ${basePath}${req.url} HTTP/1.1`]
      for (const [k, v] of Object.entries(headers)) lines.push(`${k}: ${v}`)
      up.write(lines.join('\r\n') + '\r\n\r\n')
      if (head && head.length) up.write(head)
      up.pipe(socket)
      socket.pipe(up)
    })
    up.on('error', () => { try { socket.destroy() } catch { /* ignore */ } })
    socket.on('error', () => { try { up.destroy() } catch { /* ignore */ } })
  })

  return new Promise((ok, fail) => {
    server.once('error', fail)
    server.listen(port, '127.0.0.1', () => ok(server))
  })
}