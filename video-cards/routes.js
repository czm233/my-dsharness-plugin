// video-cards: 设置页用的宿主路由。
//
// GET  /api/video-cards/transcription/state   当前配置 + 本机依赖状态
// POST /api/video-cards/transcription/config  保存配置（Key 留空 = 保留原值）
// POST /api/video-cards/transcription/test    用 1 秒静音测一个渠道通不通
// POST /api/video-cards/transcription/log     设置页诊断事件落盘（桌面端没有控制台）
//
// 全部只接受回环来源：设置页就在本机 GUI 里。

import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  LANGUAGES, normalizeConfig, publicConfig, readConfig, writeConfig,
} from './config.js'
import { binaries, callProvider } from './transcribe.js'

const BODY_LIMIT = 256 * 1024

function writeJson(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(body))
}

function isLoopback(req) {
  const address = req.socket && req.socket.remoteAddress
  if (typeof address !== 'string') return false
  const normalized = address.toLowerCase()
  if (normalized === '::1') return true
  const v4 = normalized.startsWith('::ffff:') ? normalized.slice(7) : normalized
  const parts = v4.split('.')
  return parts.length === 4 && parts[0] === '127'
    && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > BODY_LIMIT) {
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        resolve(chunks.length === 0 ? {} : JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new Error('body must be JSON'))
      }
    })
    req.on('error', reject)
  })
}

function clientLogPath() {
  return join(homedir(), '.dsh', 'storages', 'video-cards-client.log')
}

function recordClientEvent(body) {
  try {
    const line = JSON.stringify({ at: new Date().toISOString(), ...body })
    appendFileSync(clientLogPath(), line + '\n')
  } catch {
    /* 诊断失败不影响功能 */
  }
}

/**
 * @param {object} deps
 * @param {(error: unknown) => void} deps.warn
 * @returns {Array<{kind:string,path:string,handler:Function}>}
 */
export function makeRoutes(deps = {}) {
  const warn = typeof deps.warn === 'function' ? deps.warn : () => {}
  return [
    {
      kind: 'exact',
      path: '/api/video-cards/transcription/log',
      handler: async (req, res) => {
        if (req.method !== 'POST') return writeJson(res, 405, { error: 'method not allowed' })
        try {
          recordClientEvent(await readBody(req))
        } catch {
          recordClientEvent({ event: 'unparsable' })
        }
        writeJson(res, 200, { ok: true })
      },
    },
    {
      kind: 'exact',
      path: '/api/video-cards/transcription/state',
      handler: async (req, res) => {
        if (!isLoopback(req)) return writeJson(res, 403, { error: 'forbidden: loopback only' })
        if (req.method !== 'GET') return writeJson(res, 405, { error: 'method not allowed' })
        const bins = binaries()
        writeJson(res, 200, {
          config: publicConfig(readConfig()),
          languages: LANGUAGES,
          deps: {
            ytdlp: bins.ytdlp !== '',
            ffmpeg: bins.ffmpeg !== '' && bins.ffprobe !== '',
          },
        })
      },
    },
    {
      kind: 'exact',
      path: '/api/video-cards/transcription/config',
      handler: async (req, res) => {
        if (!isLoopback(req)) return writeJson(res, 403, { error: 'forbidden: loopback only' })
        if (req.method !== 'POST') return writeJson(res, 405, { error: 'method not allowed' })
        try {
          const body = await readBody(req)
          if (typeof body !== 'object' || body === null || Array.isArray(body)) {
            return writeJson(res, 400, { error: 'body must be an object' })
          }
          if (body.language !== undefined && !LANGUAGES.includes(body.language)) {
            return writeJson(res, 400, { error: 'language must be one of ' + LANGUAGES.join(', ') })
          }
          const saved = writeConfig(body)
          writeJson(res, 200, { config: publicConfig(saved) })
        } catch (error) {
          warn(error)
          writeJson(res, 400, { error: error instanceof Error ? error.message : String(error) })
        }
      },
    },
    {
      kind: 'exact',
      path: '/api/video-cards/transcription/test',
      handler: async (req, res) => {
        if (!isLoopback(req)) return writeJson(res, 403, { error: 'forbidden: loopback only' })
        if (req.method !== 'POST') return writeJson(res, 405, { error: 'method not allowed' })
        try {
          const body = await readBody(req)
          const config = normalizeConfig(readConfig())
          const providerId = String(body?.providerId ?? '')
          const stored = config.providers.find((provider) => provider.id === providerId)
          if (stored === undefined) return writeJson(res, 400, { error: 'unknown provider: ' + providerId })
          const provider = {
            ...stored,
            baseUrl: typeof body?.baseUrl === 'string' && body.baseUrl.trim() !== ''
              ? body.baseUrl.trim().replace(/\/+$/, '')
              : stored.baseUrl,
            model: typeof body?.model === 'string' && body.model.trim() !== '' ? body.model.trim() : stored.model,
            apiKey: typeof body?.apiKey === 'string' && body.apiKey.trim() !== ''
              ? body.apiKey.trim()
              : stored.apiKey,
          }
          if (provider.apiKey === '') return writeJson(res, 200, { ok: false, error: '没有填 API Key' })
          if (provider.baseUrl === '' || provider.model === '') {
            return writeJson(res, 200, { ok: false, error: 'Base URL 和模型名都要填' })
          }
          const bins = binaries()
          if (bins.ffmpeg === '') return writeJson(res, 200, { ok: false, error: '找不到 ffmpeg，无法生成测试音频' })
          const dir = mkdtempSync(join(tmpdir(), 'video-cards-test-'))
          const started = Date.now()
          try {
            const { execFile } = await import('node:child_process')
            const output = join(dir, 'silence.mp3')
            await new Promise((resolve, reject) => {
              execFile(bins.ffmpeg, [
                '-y', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '1',
                '-b:a', '32k', output,
              ], { timeout: 30_000 }, (error) => (error ? reject(error) : resolve()))
            })
            const buffer = readFileSync(output)
            const text = await callProvider(provider, buffer, 'auto', {})
            writeJson(res, 200, { ok: true, ms: Date.now() - started, chars: text.length })
          } finally {
            rmSync(dir, { recursive: true, force: true })
          }
        } catch (error) {
          writeJson(res, 200, { ok: false, error: error instanceof Error ? error.message : String(error) })
        }
      },
    },
  ]
}