// vision-bridge: 设置页用的宿主路由。
//
// GET  /api/vision-bridge/state   当前配置 + 可选的视觉模型 + 白名单
// POST /api/vision-bridge/config  保存配置（视觉模型、启用策略、白名单）
// POST /api/vision-bridge/log     客户端诊断日志落盘
//
// 客户端用 document.baseURI 拼绝对地址（GUI 走 dsh-app:// 协议）。

import { appendFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { PROMPT_DEFAULTS, STRATEGIES, normalizePrompts, readConfig, writeConfig } from './config.js'

const BODY_LIMIT = 64 * 1024
const CACHE_TTL = 5 * 60 * 1000
const PER_PROVIDER_MS = 1200

/** 模型清单缓存：冷启动时逐个 provider 查询可能很慢，缓存后页面秒开。 */
let modelCache = { at: 0, list: [] }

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

function clientLogPath() {
  return join(homedir(), '.dsh', 'storages', 'vision-bridge-client.log')
}

function recordClientEvent(body) {
  try {
    appendFileSync(clientLogPath(), JSON.stringify({ at: new Date().toISOString(), ...body }) + '\n')
  } catch {
    /* 诊断失败不影响功能 */
  }
}

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), ms)
      if (typeof timer.unref === 'function') timer.unref()
    }),
  ])
}

/** 逐个 provider 并行查询（单 provider 超时即跳过），只留声明 image 的模型。 */
async function collectImageModels(llm) {
  const providers = llm.listProviders().map((p) => p.id)
  const groups = await Promise.all(providers.map(async (provider) => {
    try {
      const entries = await withTimeout(llm.listModels(provider), PER_PROVIDER_MS)
      if (!Array.isArray(entries)) return []
      return entries
        .filter((entry) => Array.isArray(entry.inputModalities) && entry.inputModalities.includes('image'))
        .map((entry) => ({ provider, model: entry.id, label: entry.name || entry.id }))
    } catch {
      return []
    }
  }))
  return groups.flat()
}

async function listImageModels(llm, force) {
  if (!force && Date.now() - modelCache.at < CACHE_TTL) return modelCache.list
  const list = await collectImageModels(llm)
  // 空结果多半是冷启动还没就绪：不覆盖已有缓存。
  if (list.length > 0 || modelCache.at === 0) modelCache = { at: Date.now(), list }
  return modelCache.list.length > 0 ? modelCache.list : list
}

/**
 * @param {object} deps
 * @param {object} deps.llm 宿主 llm 服务
 * @param {object} deps.base 配置兜底（bundle 里的 provider/model/strategy）
 * @param {(error: unknown) => void} deps.warn 日志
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
        if (req.method !== 'GET') return writeJson(res, 405, { error: 'method not allowed' })
        try {
          writeJson(res, 200, {
            config: readConfig(base),
            models: await listImageModels(llm, false),
            strategies: STRATEGIES,
            promptDefaults: PROMPT_DEFAULTS,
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
        if (req.method !== 'POST') return writeJson(res, 405, { error: 'method not allowed' })
        try {
          const body = await readBody(req)
          if (typeof body !== 'object' || body === null || Array.isArray(body)) {
            return writeJson(res, 400, { error: 'body must be an object' })
          }
          if (body.strategy !== undefined && !STRATEGIES.includes(body.strategy)) {
            return writeJson(res, 400, { error: 'strategy must be one of ' + STRATEGIES.join(', ') })
          }
          if (body.nativeModels !== undefined && !Array.isArray(body.nativeModels)) {
            return writeJson(res, 400, { error: 'nativeModels must be an array of model ids' })
          }
          if (Array.isArray(body.nativeModels) && body.nativeModels.some((x) => typeof x !== 'string')) {
            return writeJson(res, 400, { error: 'nativeModels entries must be strings' })
          }
          let prompts
          if (body.prompts !== undefined) {
            if (body.prompts === null || typeof body.prompts !== 'object' || Array.isArray(body.prompts)) {
              return writeJson(res, 400, { error: 'prompts must be an object of strings' })
            }
            for (const key of Object.keys(PROMPT_DEFAULTS)) {
              const value = body.prompts[key]
              if (value !== undefined && typeof value !== 'string') {
                return writeJson(res, 400, { error: 'prompts.' + key + ' must be a string' })
              }
            }
            prompts = normalizePrompts({ ...readConfig(base).prompts, ...body.prompts })
          }
          const wantsModel = body.provider !== undefined || body.model !== undefined
          if (wantsModel) {
            if (typeof body.provider !== 'string' || body.provider.trim() === '' ||
                typeof body.model !== 'string' || body.model.trim() === '') {
              return writeJson(res, 400, { error: 'provider and model must both be non-empty strings' })
            }
            const known = await listImageModels(llm, true)
            if (!known.some((m) => m.provider === body.provider && m.model === body.model)) {
              return writeJson(res, 400, { error: 'model does not declare image input: ' + body.provider + '/' + body.model })
            }
          }
          const saved = writeConfig({
            provider: body.provider,
            model: body.model,
            strategy: body.strategy,
            nativeModels: body.nativeModels,
            prompts,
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
