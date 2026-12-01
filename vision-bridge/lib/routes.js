// vision-bridge: 设置页用的宿主路由。
//
// GET  /api/vision-bridge/state   当前配置 + 可选的视觉模型
// POST /api/vision-bridge/config  保存配置（视觉模型、启用策略）
//
// 客户端用相对路径调用（GUI 的 <base href="./"> 决定前缀），与官方客户端一致。

import { appendFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { STRATEGIES, readConfig, writeConfig } from './config.js'

const BODY_LIMIT = 64 * 1024

/** 客户端诊断日志：桌面端没有控制台，页面把观测事件 POST 到这里落盘。 */
function clientLogPath() {
  return join(homedir(), '.dsh', 'storages', 'vision-bridge-client.log')
}

function recordClientEvent(body) {
  try {
    const line = JSON.stringify({ at: new Date().toISOString(), ...body })
    appendFileSync(clientLogPath(), line + '\n')
  } catch {
    /* 诊断失败不影响功能 */
  }
}

function writeJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(text)
}

/** 只接受回环来源：设置页就在本机 GUI 里，不需要对局域网开放。 */
function isLoopback(req) {
  const address = req.socket && req.socket.remoteAddress
  if (typeof address !== 'string') return false
  const normalized = address.toLowerCase()
  if (normalized === '::1') return true
  const v4 = normalized.startsWith('::ffff:') ? normalized.slice(7) : normalized
  const parts = v4.split('.')
  return parts.length === 4 && parts[0] === '127' && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)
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

/** 已注册 provider 里声明了 image 模态的模型。 */
async function listImageModels(llm) {
  const providers = llm.listProviders().map((p) => p.id)
  const models = []
  for (const provider of providers) {
    let entries
    try {
      entries = await llm.listModels(provider)
    } catch {
      continue
    }
    for (const entry of entries || []) {
      if (Array.isArray(entry.inputModalities) && entry.inputModalities.includes('image')) {
        models.push({ provider: provider, model: entry.id, label: entry.name || entry.id })
      }
    }
  }
  return models
}

/**
 * @param {object} deps
 * @param {object} deps.llm 宿主 llm 服务
 * @param {object} deps.base 配置兜底（bundle 里的 provider/model/strategy）
 * @param {(error: unknown) => void} deps.warn 日志
 * @returns {Array<{kind:string,path:string,handler:Function}>}
 */
export function makeRoutes(deps) {
  const { llm, base, warn } = deps
  return [
    {
      kind: 'exact',
      path: '/api/vision-bridge/log',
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
      path: '/api/vision-bridge/state',
      handler: async (req, res) => {
        if (!isLoopback(req)) return writeJson(res, 403, { error: 'forbidden: loopback only' })
        if (req.method !== 'GET') return writeJson(res, 405, { error: 'method not allowed' })
        try {
          writeJson(res, 200, {
            config: readConfig(base),
            models: await listImageModels(llm),
            strategies: STRATEGIES,
          })
        } catch (error) {
          warn(error)
          writeJson(res, 500, { error: error instanceof Error ? error.message : String(error) })
        }
      },
    },
    {
      kind: 'exact',
      path: '/api/vision-bridge/config',
      handler: async (req, res) => {
        if (!isLoopback(req)) return writeJson(res, 403, { error: 'forbidden: loopback only' })
        if (req.method !== 'POST') return writeJson(res, 405, { error: 'method not allowed' })
        try {
          const body = await readBody(req)
          if (typeof body !== 'object' || body === null || Array.isArray(body)) {
            return writeJson(res, 400, { error: 'body must be an object' })
          }
          if (body.strategy !== undefined && !STRATEGIES.includes(body.strategy)) {
            return writeJson(res, 400, { error: 'strategy must be one of ' + STRATEGIES.join(', ') })
          }
          const wantsModel = body.provider !== undefined || body.model !== undefined
          if (wantsModel) {
            if (typeof body.provider !== 'string' || body.provider.trim() === '' ||
                typeof body.model !== 'string' || body.model.trim() === '') {
              return writeJson(res, 400, { error: 'provider and model must both be non-empty strings' })
            }
            const known = await listImageModels(llm)
            if (!known.some((m) => m.provider === body.provider && m.model === body.model)) {
              return writeJson(res, 400, { error: 'model does not declare image input: ' + body.provider + '/' + body.model })
            }
          }
          const saved = writeConfig({
            provider: body.provider,
            model: body.model,
            strategy: body.strategy,
          }, base)
          writeJson(res, 200, { config: saved })
        } catch (error) {
          warn(error)
          writeJson(res, 400, { error: error instanceof Error ? error.message : String(error) })
        }
      },
    },
  ]
}