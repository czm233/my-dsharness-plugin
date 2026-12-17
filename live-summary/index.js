import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SYSTEM_PROMPT, buildMessages, foldSession, parseSummary } from './fold.js'

const DIR = join(process.env.HOME ?? '.', 'Library', 'Application Support', 'dsh-live-summary')
const LOG_FILE = join(DIR, 'client-events.jsonl')
const SETTINGS_FILE = join(DIR, 'settings.json')
const STATE_FILE = join(DIR, 'enabled.json')
const MAX_LOG_BYTES = 2 * 1024 * 1024

const INTERVAL = 30_000
const RETRY = 30_000
const SILENCE = 10 * 60_000
const FIRST_DELAY = 3_000
const TIMEOUT = 60_000
const AUTO_AFTER = 60_000

const DEFAULTS = { provider: '', model: '', maxTokens: 900, prompt: SYSTEM_PROMPT }
const VIZ_KINDS = new Set(['flow', 'block', 'seq', 'git', 'gantt', 'kanban', 'donut'])
const MAX_PROMPT = 20000

function trace(event, extra = {}) {
  try {
    mkdirSync(DIR, { recursive: true })
    try {
      if (statSync(LOG_FILE).size > MAX_LOG_BYTES) renameSync(LOG_FILE, join(DIR, 'client-events.1.jsonl'))
    } catch {}
    const line = JSON.stringify({ t: new Date().toISOString(), event, ...extra })
    appendFileSync(LOG_FILE, `${line.slice(0, 2000)}\n`)
  } catch {}
}

function readJson(file, fallback) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return parsed !== null && typeof parsed === 'object' ? parsed : fallback
  } catch {
    return fallback
  }
}

function writeJson(file, value) {
  try {
    mkdirSync(DIR, { recursive: true })
    writeFileSync(file, JSON.stringify(value, null, 2), 'utf8')
    return true
  } catch {
    return false
  }
}

function readSettings() {
  const settings = { ...DEFAULTS, ...readJson(SETTINGS_FILE, {}) }
  if (typeof settings.prompt !== 'string' || settings.prompt.trim() === '') settings.prompt = SYSTEM_PROMPT
  return settings
}

function sanitizeSettings(input) {
  const out = {}
  if (input === null || typeof input !== 'object') return out
  if (typeof input.provider === 'string') out.provider = input.provider.trim().slice(0, 200)
  if (typeof input.model === 'string') out.model = input.model.trim().slice(0, 200)
  if (input.maxTokens !== undefined) {
    const value = Math.round(Number(input.maxTokens))
    if (Number.isFinite(value)) out.maxTokens = Math.min(4000, Math.max(200, value))
  }
  if (typeof input.prompt === 'string') out.prompt = input.prompt.trim().slice(0, MAX_PROMPT)
  return out
}

function json(status, value) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function textOfMessage(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  const parts = []
  for (const block of content) if (typeof block?.text === 'string') parts.push(block.text)
  return parts.join('')
}

export function apply(ctx) {
  if (typeof ctx.inject !== 'function') return

  const records = new Map()
  const autoTurns = new Map()
  let titleService

  const titleOf = (session) => {
    try {
      titleService ??= ctx.get('sessionTitle')
      const title = titleService?.get?.(session)?.title
      return typeof title === 'string' ? title : ''
    } catch {
      return ''
    }
  }

  const saveEnabled = () => {
    const locks = {}
    for (const [id, record] of records) {
      if (record.vizKind !== null && record.vizTask.length > 0) locks[id] = { kind: record.vizKind, task: record.vizTask }
    }
    writeJson(STATE_FILE, { sessions: Array.from(records.keys()), locks })
  }

  const loadEnabled = () => {
    const saved = readJson(STATE_FILE, { sessions: [] })
    const ids = Array.isArray(saved.sessions) ? saved.sessions.filter((id) => typeof id === 'string') : []
    const locks = saved.locks !== null && typeof saved.locks === 'object' ? saved.locks : {}
    for (const id of ids) {
      const record = makeRecord(id)
      const lock = locks[id]
      if (lock !== null && typeof lock === 'object' && VIZ_KINDS.has(lock.kind) && typeof lock.task === 'string') {
        record.vizKind = lock.kind
        record.vizTask = lock.task
      }
      records.set(id, record)
    }
    trace('restore', { count: ids.length })
  }

  const autoEligible = (session) => {
    const header = session?.header
    if (header?.origin === 'subagent') return false
    if (Number(header?.delegationDepth) > 0) return false
    return true
  }

  const modelHintFromEvents = (events) => {
    let hint = null
    for (const event of events) {
      if (event?.type !== 'request/header') continue
      const config = event.data?.header?.config
      if (typeof config?.provider === 'string' && config.provider.length > 0
        && typeof config?.model === 'string' && config.model.length > 0) {
        hint = { provider: config.provider, model: config.model }
      }
    }
    return hint
  }

  function makeRecord(id) {
    return {
      id,
      title: '',
      running: false,
      loading: false,
      seeded: false,
      seeding: false,
      seedRetryAt: 0,
      error: null,
      data: null,
      task: '',
      updatedAt: 0,
      nextAt: 0,
      lastEventAt: 0,
      modelHint: null,
      turns: 0,
      vizKind: null,
      vizTask: '',
    }
  }

  function stateOf(record) {
    return {
      enabled: true,
      id: record.id,
      title: record.title,
      running: record.running,
      loading: record.loading,
      error: record.error,
      task: record.task.length > 0 ? record.task : (record.data?.task ?? ''),
      now: record.data?.now ?? '',
      done: record.data?.done ?? [],
      block: record.data?.block ?? '',
      viz: record.data?.viz ?? null,
      updatedAt: record.updatedAt,
      nextAt: record.nextAt,
      interval: INTERVAL,
    }
  }

  async function readEvents(id) {
    const query = typeof ctx.get === 'function' ? ctx.get('sessionQuery') : undefined
    if (query === undefined || typeof query.readSession !== 'function') throw new Error('会话读取服务不可用')
    const snapshot = await query.readSession(id)
    const events = Array.isArray(snapshot?.events) ? snapshot.events : []
    if (events.length === 0) throw new Error('读不到这个会话的记录')
    return events
  }

  function resolveModel(record) {
    const settings = readSettings()
    if (settings.provider.length > 0 && settings.model.length > 0) {
      return { provider: settings.provider, model: settings.model, source: 'settings', maxTokens: settings.maxTokens }
    }
    const hint = record.modelHint
    if (hint !== null && typeof hint.provider === 'string' && hint.provider.length > 0
      && typeof hint.model === 'string' && hint.model.length > 0) {
      return { provider: hint.provider, model: hint.model, source: 'session', maxTokens: settings.maxTokens }
    }
    try {
      const fallback = ctx.get('agentDefaultModel')?.currentSelection?.()
      if (typeof fallback?.provider === 'string' && fallback.provider.length > 0
        && typeof fallback?.model === 'string' && fallback.model.length > 0) {
        return { provider: fallback.provider, model: fallback.model, source: 'default', maxTokens: settings.maxTokens }
      }
    } catch {}
    return null
  }

  async function complete(selection, system, user) {
    const llm = typeof ctx.get === 'function' ? ctx.get('llm') : undefined
    if (llm === undefined || typeof llm.stream !== 'function') throw new Error('模型服务不可用')
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), TIMEOUT)
    try {
      const stream = llm.stream({
        provider: selection.provider,
        model: selection.model,
        maxTokens: selection.maxTokens,
        messages: [
          { id: randomUUID(), role: 'system', content: [{ type: 'text', text: system }] },
          { id: randomUUID(), role: 'user', content: [{ type: 'text', text: user }] },
        ],
        signal: abort.signal,
      })
      let text = ''
      for await (const chunk of stream) {
        if (chunk?.type === 'text-delta') text += chunk.text
        else if (chunk?.type === 'finish' && chunk.reason?.kind === 'error') {
          throw new Error(chunk.reason?.failure?.message ?? 'model error')
        }
      }
      return text
    } finally {
      clearTimeout(timer)
    }
  }

  async function seed(record) {
    if (record.seeding) return
    record.seeding = true
    try {
      const events = await readEvents(record.id)
      const hint = modelHintFromEvents(events)
      if (record.modelHint === null && hint !== null) record.modelHint = hint
      const folded = foldSession(events)
      record.seeded = true
      record.running = folded.running
      record.task = folded.task
      record.lastEventAt = Date.now()
      record.nextAt = 0
      trace('seed', { id: record.id, running: folded.running, lines: folded.lines.length })
      await refresh(record, folded)
    } catch (error) {
      record.seedRetryAt = Date.now() + RETRY
      trace('seed-failed', { id: record.id, error: String(error?.message ?? error) })
    } finally {
      record.seeding = false
    }
  }

  async function refresh(record, preloaded = null) {
    if (record.loading) return
    record.loading = true
    try {
      const folded = preloaded === null ? foldSession(await readEvents(record.id)) : preloaded
      record.running = folded.running
      record.task = folded.task
      if (folded.lines.length === 0) {
        record.data = { now: '刚起步，还没有具体动作', done: [], block: '' }
      } else {
        const selection = resolveModel(record)
        if (selection === null) throw new Error('没有可用的模型')
        const sameTask = record.vizTask.length > 0 && record.vizTask === folded.task
        const { system, user } = buildMessages(folded.task, folded.lines, sameTask ? record.vizKind : null, readSettings().prompt)
        const text = await complete(selection, system, user)
        const parsed = parseSummary(text)
        if (parsed === null) throw new Error('摘要返回格式不对')
        if (parsed.viz !== null) {
          record.vizKind = parsed.viz.kind
          record.vizTask = folded.task
          saveEnabled()
        } else if (!sameTask) {
          record.vizKind = null
          record.vizTask = folded.task
          saveEnabled()
        }
        record.data = parsed
        trace('summary', {
          id: record.id,
          source: selection.source,
          model: selection.model,
          lines: folded.lines.length,
          chars: text.length,
          viz: parsed.viz === null ? 'none' : parsed.viz.kind,
          lock: record.vizKind,
        })
      }
      record.updatedAt = Date.now()
      record.error = null
      record.nextAt = record.running ? record.updatedAt + INTERVAL : 0
    } catch (error) {
      record.error = String(error?.message ?? error).slice(0, 200)
      record.nextAt = Date.now() + RETRY
      trace('summary-failed', { id: record.id, error: record.error })
    } finally {
      record.loading = false
    }
  }

  ctx.on('session/event', (session, event) => {
    try {
      const id = session?.header?.id
      if (typeof id !== 'string' || id.length === 0) return
      const now = Date.now()
      const type = event?.type
      const record = records.get(id)
      if (record !== undefined) {
        const title = titleOf(session)
        if (title.length > 0) record.title = title
        record.lastEventAt = now
        if (type === 'turn/start') {
          record.running = true
          record.seeded = true
          record.turns += 1
          if (record.nextAt === 0) record.nextAt = now + FIRST_DELAY
        } else if (type === 'turn/end') {
          record.running = false
          record.nextAt = now
        }
      }
      if (type === 'turn/start') {
        if (record === undefined && autoEligible(session)) {
          autoTurns.set(id, { startedAt: Number.isFinite(event?.time) ? event.time : now })
        } else {
          autoTurns.delete(id)
        }
      } else if (type === 'turn/end') {
        autoTurns.delete(id)
      }
    } catch (error) {
      trace('event-failed', { error: String(error?.stack ?? error) })
    }
  })

  ctx.on('session/disposed', (session) => {
    const id = session?.header?.id
    if (typeof id === 'string' && id.length > 0) autoTurns.delete(id)
  })

  const timer = setInterval(() => {
    const now = Date.now()
    for (const record of records.values()) {
      if (!record.seeded) {
        if (now >= record.seedRetryAt) void seed(record)
        continue
      }
      if (record.running && record.lastEventAt > 0 && now - record.lastEventAt > SILENCE) {
        record.running = false
        record.nextAt = 0
        trace('silence', { id: record.id })
      }
      if (!record.loading && record.nextAt > 0 && now >= record.nextAt) void refresh(record)
    }
    for (const [id, turn] of autoTurns) {
      if (records.has(id)) {
        autoTurns.delete(id)
        continue
      }
      if (now - turn.startedAt < AUTO_AFTER) continue
      autoTurns.delete(id)
      const record = makeRecord(id)
      records.set(id, record)
      saveEnabled()
      trace('auto-enable', { id, waited: now - turn.startedAt })
      void seed(record)
    }
  }, 1000)
  if (typeof ctx.effect === 'function') ctx.effect(() => () => clearInterval(timer), 'live-summary: tick')

  loadEnabled()
  trace('boot', { restored: records.size })

  ctx.inject(['connection'], (child) => {
    const route = (path, methods, fetch, name) => child.effect(() => {
      const dispose = child.connection.fetch.register({ path, methods, requestBody: 'buffered', fetch })
      return () => { if (typeof dispose === 'function') dispose() }
    }, name)

    route('/api/live-summary/state', ['GET'], async (request) => {
      const url = new URL(request.url)
      const id = url.searchParams.get('session') ?? ''
      const provider = url.searchParams.get('provider') ?? ''
      const model = url.searchParams.get('model') ?? ''
      const record = records.get(id)
      if (record === undefined) return json(200, { enabled: false })
      if (provider.length > 0 && model.length > 0) record.modelHint = { provider, model }
      return json(200, stateOf(record))
    }, 'live-summary: state route')

    route('/api/live-summary/enable', ['POST'], async (request) => {
      let body
      try { body = await request.json() } catch { return json(400, { error: 'invalid json' }) }
      const id = typeof body?.sessionId === 'string' ? body.sessionId : ''
      if (id.length === 0) return json(400, { error: 'missing sessionId' })
      let record = records.get(id)
      if (record === undefined) {
        autoTurns.delete(id)
        record = makeRecord(id)
        if (typeof body?.provider === 'string' && typeof body?.model === 'string'
          && body.provider.length > 0 && body.model.length > 0) {
          record.modelHint = { provider: body.provider, model: body.model }
        }
        records.set(id, record)
        saveEnabled()
        await seed(record)
        trace('enable', { id })
      }
      return json(200, stateOf(record))
    }, 'live-summary: enable route')

    route('/api/live-summary/disable', ['POST'], async (request) => {
      let body
      try { body = await request.json() } catch { body = {} }
      const id = typeof body?.sessionId === 'string' ? body.sessionId : ''
      if (id.length === 0) return json(400, { error: 'missing sessionId' })
      autoTurns.delete(id)
      records.delete(id)
      saveEnabled()
      trace('disable', { id })
      return json(200, { enabled: false })
    }, 'live-summary: disable route')

    route('/api/live-summary/refresh', ['POST'], async (request) => {
      let body
      try { body = await request.json() } catch { body = {} }
      const id = typeof body?.sessionId === 'string' ? body.sessionId : ''
      const record = records.get(id)
      if (record === undefined) return json(404, { error: '这个会话没有开实时总结' })
      if (!record.loading) {
        record.nextAt = 0
        await refresh(record)
      }
      return json(200, stateOf(record))
    }, 'live-summary: refresh route')

    route('/api/live-summary/settings', ['GET', 'POST'], async (request) => {
      if (request.method === 'POST') {
        let body
        try { body = await request.json() } catch { return json(400, { error: 'invalid json' }) }
        const next = { ...readSettings(), ...sanitizeSettings(body?.settings ?? body) }
        if (next.provider.length === 0) next.model = ''
        writeJson(SETTINGS_FILE, next)
        trace('settings', { provider: next.provider, model: next.model })
      }
      return json(200, { ...readSettings(), promptDefault: SYSTEM_PROMPT })
    }, 'live-summary: settings route')

    route('/api/live-summary/log', ['POST'], async (request) => {
      try {
        const body = await request.json()
        trace(typeof body?.event === 'string' ? body.event : 'client', body)
      } catch {}
      return new Response(null, { status: 204 })
    }, 'live-summary: log route')
  })
}
