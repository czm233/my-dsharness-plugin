/**
 * 预览服务：把一个目录按静态站点跑起来，端口从 10431 起挑。
 * 只服务当前演示的项目，进程内起、进程内停。
 */
import { createServer } from 'node:http'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { extname, join, normalize, resolve } from 'node:path'
import { createServer as createTcpServer } from 'node:net'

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

export function serveDir(dir, port) {
  const root = resolve(dir)
  const server = createServer((req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1')
      let rel = decodeURIComponent(url.pathname)
      if (rel.endsWith('/')) rel += 'index.html'
      const file = normalize(join(root, rel))
      if (!file.startsWith(root)) { res.writeHead(403); res.end('forbidden'); return }
      if (!existsSync(file) || !statSync(file).isFile()) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('not found')
        return
      }
      res.writeHead(200, {
        'content-type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream',
        'cache-control': 'no-store'
      })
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