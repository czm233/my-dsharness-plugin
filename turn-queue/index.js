/**
 * Host half of the Turn Queue bundle.
 *
 * Two jobs live here:
 *
 * 1. Trail — the queue itself is a client-side view over session status, and
 *    the desktop client has no console, so the browser half POSTs what its
 *    queue did and this route appends it under dsh-turn-queue/.
 * 2. Inspector — every top-level session that is running a turn is folded into
 *    a short excerpt (goal, recent reasoning, recent tools) and scored by a
 *    cheap model every N minutes. The verdicts are served to the client, which
 *    shows them as one more counter next to 待处理 / 工作中.
 */

import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { createInspector, DEFAULTS } from './inspector.js'

const LOG_DIR = join(process.env.HOME ?? '.', 'Library', 'Application Support', 'dsh-turn-queue')
const LOG_FILE = join(LOG_DIR, 'client-events.jsonl')
const SETTINGS_FILE = join(LOG_DIR, 'inspect-settings.json')
const INSPECT_FILE = join(LOG_DIR, 'inspect.log')
const MAX_BYTES = 2 * 1024 * 1024

/** Append one bounded diagnostics line; never throws into the request path. */
function log(event, extra = {}) {
  try {
    mkdirSync(LOG_DIR, { recursive: true })
    try {
      if (statSync(LOG_FILE).size > MAX_BYTES) renameSync(LOG_FILE, join(LOG_DIR, 'client-events.1.jsonl'))
    } catch { /* missing file is the normal case */ }
    const body = JSON.stringify({ t: new Date().toISOString(), event, ...extra })
    appendFileSync(LOG_FILE, `${body.slice(0, 2000)}\n`)
  } catch { /* diagnostics only */ }
}

/** Inspector diagnostics live in their own file so the client trail stays readable. */
function trace(event, extra = {}) {
  try {
    mkdirSync(LOG_DIR, { recursive: true })
    const body = JSON.stringify({ t: new Date().toISOString(), event, ...extra })
    appendFileSync(INSPECT_FILE, `${body.slice(0, 2000)}\n`)
  } catch { /* diagnostics only */ }
}

function readSettings() {
  try {
    const parsed = JSON.parse(readFileSync(SETTINGS_FILE, 'utf8'))
    return parsed !== null && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeSettings(values) {
  try {
    mkdirSync(LOG_DIR, { recursive: true })
    const known = {}
    for (const key of Object.keys(DEFAULTS)) if (key in values) known[key] = values[key]
    writeFileSync(SETTINGS_FILE, JSON.stringify(known, null, 2), 'utf8')
    return true
  } catch {
    return false
  }
}

/** Keep only the settings a client may change, with the right primitive type. */
function sanitizeSettings(input) {
  const out = {}
  if (input === null || typeof input !== 'object') return out
  for (const [key, fallback] of Object.entries(DEFAULTS)) {
    if (!(key in input)) continue
    const value = input[key]
    if (typeof fallback === 'boolean') { if (typeof value === 'boolean') out[key] = value; continue }
    if (typeof fallback === 'number') {
      const number = Number(value)
      if (Number.isFinite(number) && number >= 0) out[key] = number
      continue
    }
    if (typeof fallback === 'string') { if (typeof value === 'string' && value.length > 0) out[key] = value; continue }
  }
  return out
}


/** Ask the provider for its model list; bounded and cached, never fatal. */
const modelCache = new Map()
const MODEL_CACHE_MS = 5 * 60_000

async function discoverModels(llm, provider) {
  const cached = modelCache.get(provider)
  if (cached !== undefined && Date.now() - cached.at < MODEL_CACHE_MS) return cached.models
  let settingsNs
  try {
    const configured = typeof llm.listConfigurableProviders === 'function' ? llm.listConfigurableProviders() : []
    const entry = configured.find((item) => (item?.provider ?? item?.id) === provider)
    settingsNs = entry?.settingsNs
  } catch { /* fall through to the empty list */ }
  if (typeof settingsNs !== 'string' || typeof llm.discoverModels !== 'function') return []
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8_000)
  try {
    const found = await llm.discoverModels(settingsNs, { provider }, controller.signal)
    const models = (Array.isArray(found) ? found : [])
      .filter((model) => typeof model?.id === 'string' && model.id.length > 0)
      .map((model) => ({ id: model.id, name: typeof model.name === 'string' ? model.name : model.id }))
    modelCache.set(provider, { at: Date.now(), models })
    return models
  } catch {
    return []
  } finally {
    clearTimeout(timer)
  }
}

/** One model call: stream the reply and keep only its text. */
function makeCompleter(ctx, configOf) {
  return async ({ system, user }, { signal }) => {
    const llm = typeof ctx.get === 'function' ? ctx.get('llm') : undefined
    if (llm === undefined || typeof llm.stream !== 'function') throw new Error('llm service unavailable')
    const config = configOf()
    const stream = llm.stream({
      provider: config.provider,
      model: config.model,
      maxTokens: config.maxTokens,
      messages: [
        { id: randomUUID(), role: 'system', content: [{ type: 'text', text: system }] },
        { id: randomUUID(), role: 'user', content: [{ type: 'text', text: user }] },
      ],
      signal,
    })
    let text = ''
    for await (const chunk of stream) {
      if (chunk?.type === 'text-delta') text += chunk.text
      else if (chunk?.type === 'finish' && chunk.reason?.kind === 'error') {
        throw new Error(chunk.reason?.failure?.message ?? 'model error')
      }
    }
    return text
  }
}

/**
 * @param ctx - plugin context.
 */
export function apply(ctx) {
  if (typeof ctx.inject !== 'function') return

  let titleService
  let lastBeat = 0
  let seenEvents = 0
  let inspector
  try {
    inspector = createInspector({
      complete: makeCompleter(ctx, () => inspector.config),
      settings: readSettings(),
      trace,
    })
  } catch (error) {
    trace('boot-failed', { error: String(error?.stack ?? error) })
    return
  }

  const titleOf = (session) => {
    try {
      titleService ??= typeof ctx.get === 'function' ? ctx.get('sessionTitle') : undefined
      const title = titleService?.get?.(session)?.title
      return typeof title === 'string' && title.length > 0 ? title : ''
    } catch {
      return ''
    }
  }

  if (typeof ctx.on === 'function') {
    ctx.on('session/event', (session, event) => {
      try {
        if (seenEvents < 5) {
          seenEvents += 1
          trace('event', { type: event?.type, id: session?.header?.id ?? session?.id, seq: seenEvents })
        }
        const title = titleOf(session)
        if (title.length > 0) inspector.setTitle(session, title)
        inspector.onEvent(session, event, Date.now())
      } catch (error) {
        trace('event-failed', { error: String(error?.stack ?? error) })
      }
    })
  }

  const timer = setInterval(() => {
    try {
      const now = Date.now()
      inspector.tick(now)
      // A beat proves the sweep is alive without drowning the log.
      if (now - lastBeat > 60_000) {
        lastBeat = now
        let running = 0
        for (const record of inspector.sessions.values()) if (record.running) running += 1
        trace('beat', { total: inspector.sessions.size, running })
      }
    } catch (error) {
      trace('tick-failed', { error: String(error?.stack ?? error) })
    }
  }, 1000)
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => clearInterval(timer), 'turn-queue: inspector tick')
  }

  trace('boot', { settings: inspector.config })

  ctx.inject(['connection'], (child) => {
    child.effect(() => {
      const dispose = child.connection.fetch.register({
        path: '/api/turn-queue/log',
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: async (request) => {
          try {
            const body = await request.json()
            const lines = Array.isArray(body?.lines) ? body.lines.slice(0, 200) : []
            if (lines.length === 0) return new Response(null, { status: 204 })
            mkdirSync(LOG_DIR, { recursive: true })
            const text = lines.map((line) => JSON.stringify(line).slice(0, 2000)).join('\n')
            appendFileSync(LOG_FILE, `${text}\n`)
          } catch (error) {
            log('client trail write failed', { error: String(error) })
          }
          return new Response(null, { status: 204 })
        },
      })
      return () => { if (typeof dispose === 'function') dispose() }
    }, 'turn-queue: trail route')

    child.effect(() => {
      const dispose = child.connection.fetch.register({
        path: '/api/turn-queue/inspect',
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: () => Response.json(inspector.snapshot(Date.now())),
      })
      return () => { if (typeof dispose === 'function') dispose() }
    }, 'turn-queue: inspect route')

    child.effect(() => {
      const dispose = child.connection.fetch.register({
        path: '/api/turn-queue/inspect-settings',
        methods: ['GET', 'POST'],
        requestBody: 'buffered',
        fetch: async (request) => {
          try {
            if (request.method === 'POST') {
              const body = await request.json()
              const next = sanitizeSettings(body?.settings ?? body)
              writeSettings({ ...inspector.config, ...next })
              inspector.setSettings(next)
              trace('settings-changed', next)
            }
          } catch (error) {
            trace('settings-failed', { error: String(error) })
          }
          const config = inspector.config
          const values = {}
          for (const key of Object.keys(DEFAULTS)) values[key] = config[key]
          return Response.json(values)
        },
      })
      return () => { if (typeof dispose === 'function') dispose() }
    }, 'turn-queue: inspect settings route')

    child.effect(() => {
      const dispose = child.connection.fetch.register({
        path: '/api/turn-queue/inspect-models',
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: async (request) => {
          let provider = ''
          try {
            const url = new URL(request.url, 'http://localhost')
            provider = url.searchParams.get('provider') ?? ''
          } catch { /* an unparsable url yields the provider list */ }
          try {
            const llm = typeof ctx.get === 'function' ? ctx.get('llm') : undefined
            if (llm === undefined) throw new Error('llm service unavailable')
            if (provider.length === 0) {
              const list = typeof llm.listProviders === 'function' ? llm.listProviders() : []
              const providers = (Array.isArray(list) ? list : [])
                .filter((item) => typeof item?.id === 'string' && item.id.length > 0)
                .map((item) => ({ id: item.id, name: typeof item.name === 'string' ? item.name : item.id }))
              return Response.json({ providers })
            }
            const models = await discoverModels(llm, provider)
            return Response.json({ provider, models })
          } catch (error) {
            trace('models-failed', { provider, error: String(error?.message ?? error) })
            return Response.json(provider.length === 0 ? { providers: [] } : { provider, models: [] })
          }
        },
      })
      return () => { if (typeof dispose === 'function') dispose() }
    }, 'turn-queue: inspect models route')
  })
}
