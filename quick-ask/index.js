/**
 * Host half of Quick Ask (临时提问).
 *
 * The floating card is a browser-only surface; this half owns the one thing it
 * cannot do safely itself: call a model without creating a Session. Every ask
 * is a single `llm.stream` round trip with the quote as system context and the
 * card's own thread as messages, so nothing lands in the session log, the
 * sidebar, or the workspace.
 *
 * Routes:
 * - POST /api/quick-ask/ask       NDJSON stream: {type:"delta"|"done"|"error"}
 * - GET/POST /api/quick-ask/settings
 * - POST /api/quick-ask/log       bounded client diagnostics (no DevTools here)
 */

import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const HOME = process.env.HOME ?? '.'
const DIR = join(HOME, 'Library', 'Application Support', 'dsh-quick-ask')
const LOG_FILE = join(DIR, 'client-events.jsonl')
const SETTINGS_FILE = join(DIR, 'settings.json')
const MAX_LOG_BYTES = 2 * 1024 * 1024

const DEFAULTS = { provider: '', model: '', maxTokens: 900 }
const MAX_QUOTE = 8000
const MAX_MESSAGE = 8000
const MAX_CONTEXT = 6000
const MAX_MESSAGES = 20
/** Whole-session transcript budget; older lines drop first so recent work stays readable. */
const MAX_TRANSCRIPT = 60000

const SYSTEM_PROMPT = [
  '你是一个即问即答的助手。用户从正在进行的对话里引用了一段文字，然后向你提问。',
  '系统会给出这段文字所在的上下文（原消息及前文），用来理解用户所指；只回答用户的问题。',
  '回答要短、直接、可读。用户使用什么语言就用什么语言回答。',
  '可以用 Markdown，但不要写开场白、不要复述引用或上下文、不要附加无关建议。',
].join('\n')

const SESSION_PROMPT = [
  '你是一个即问即答的助手。用户正在查看一个会话，并就这个会话的内容向你提问。',
  '系统会给出这个会话的完整记录（用户与助手的对话文字），不要假设记录之外还有别的上下文。',
  '只回答用户的问题，回答要短、直接、可读；用户使用什么语言就用什么语言回答。',
  '可以用 Markdown，但不要写开场白、不要复述记录、不要附加无关建议。',
].join('\n')

/** Append one bounded diagnostics line; never throws into the request path. */
function trace(event, extra = {}) {
  try {
    mkdirSync(DIR, { recursive: true })
    try {
      if (statSync(LOG_FILE).size > MAX_LOG_BYTES) renameSync(LOG_FILE, join(DIR, 'client-events.1.jsonl'))
    } catch { /* missing file is the normal case */ }
    const line = JSON.stringify({ t: new Date().toISOString(), event, ...extra })
    appendFileSync(LOG_FILE, `${line.slice(0, 2000)}\n`)
  } catch { /* diagnostics only */ }
}

function readSettings() {
  try {
    const parsed = JSON.parse(readFileSync(SETTINGS_FILE, 'utf8'))
    return parsed !== null && typeof parsed === 'object' ? { ...DEFAULTS, ...parsed } : { ...DEFAULTS }
  } catch {
    return { ...DEFAULTS }
  }
}

function writeSettings(next) {
  try {
    mkdirSync(DIR, { recursive: true })
    writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2), 'utf8')
    return true
  } catch {
    return false
  }
}

function sanitizeSettings(input) {
  const out = {}
  if (input === null || typeof input !== 'object') return out
  if (typeof input.provider === 'string') out.provider = input.provider.trim().slice(0, 200)
  if (typeof input.model === 'string') out.model = input.model.trim().slice(0, 200)
  if (input.maxTokens !== undefined) {
    const value = Math.round(Number(input.maxTokens))
    if (Number.isFinite(value)) out.maxTokens = Math.min(4000, Math.max(64, value))
  }
  return out
}

function textOf(message) {
  if (message === null || typeof message !== 'object') return null
  if (message.role !== 'user' && message.role !== 'assistant') return null
  if (typeof message.text !== 'string') return null
  const text = message.text.trim()
  if (text.length === 0 || text.length > MAX_MESSAGE) return null
  return { role: message.role, text }
}

/** Visible text of one message's content blocks; reasoning and tool payloads stay out. */
function visibleText(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) parts.push(block.text)
    else if (block.type === 'image') parts.push('[图片]')
    else if (block.type === 'file') parts.push('[文件]')
  }
  return parts.join('\n\n').trim()
}

/**
 * `user` turns are the whole message; `goal` rounds carry the task the user set,
 * so a clipped copy is kept. Every other `source.kind` (instructions, runtime
 * context, skill catalogs, tool notices, schedule reminder batches) is injected
 * machinery that repeats verbatim and would drown the transcript.
 */
const TASK_SOURCE = 'goal'
const TASK_CLIP = 400

/**
 * Fold one committed session log into plain dialogue text.
 *
 * Append-origin surface events are the human transcript: replacement copies are
 * model-only (`/compact`, shadowed resends), so they are skipped. Only human
 * user messages count — synthetic context notices and system reminders are not
 * part of what the user saw.
 */
export function foldTranscript(events) {
  const lines = []
  const tasks = new Set()
  let title = ''
  for (const event of events) {
    if (event?.type === 'session/title' && typeof event.data?.title === 'string') {
      title = event.data.title.trim()
      continue
    }
    if (event?.surfaceOp !== 'append') continue
    if (event.type === 'user/message') {
      const kind = event.data?.source?.kind
      const text = visibleText(event.data.content)
      if (text.length === 0) continue
      if (kind === 'user') {
        lines.push(`用户：\n${text}`)
      } else if (kind === TASK_SOURCE) {
        const task = text.length <= TASK_CLIP ? text : `${text.slice(0, TASK_CLIP)}…`
        if (tasks.has(task)) continue
        tasks.add(task)
        lines.push(`任务：\n${task}`)
      }
    } else if (event.type === 'assistant/message') {
      const text = visibleText(event.data?.message?.content)
      if (text.length > 0) lines.push(`助手：\n${text}`)
    }
  }
  let body = lines.join('\n\n')
  let clipped = false
  if (body.length > MAX_TRANSCRIPT) {
    body = body.slice(body.length - MAX_TRANSCRIPT)
    const cut = body.indexOf('\n\n')
    if (cut > 0) body = body.slice(cut + 2)
    clipped = true
  }
  const head = title.length === 0 ? '' : `会话标题：${title.slice(0, 200)}\n\n`
  return `${clipped ? '（会话过长，已省略较早的记录）\n\n' : ''}${head}${body}`.trim()
}

/** Read one session's whole transcript without making it live. */
async function readTranscript(ctx, sessionId) {
  const query = typeof ctx.get === 'function' ? ctx.get('sessionQuery') : undefined
  if (query === undefined || typeof query.readSession !== 'function') return { error: '会话读取服务不可用', status: 503 }
  let snapshot
  try {
    snapshot = await query.readSession(sessionId)
  } catch {
    return { error: '读不到这个会话的记录', status: 404 }
  }
  const events = Array.isArray(snapshot?.events) ? snapshot.events : []
  return { text: foldTranscript(events) }
}

/** Resolve the model: plugin settings first, then the calling session, then the default. */
function resolveModel(ctx, body) {
  const settings = readSettings()
  if (settings.provider.length > 0 && settings.model.length > 0) {
    return { provider: settings.provider, model: settings.model, source: 'settings' }
  }
  const session = body?.session
  if (session !== null && typeof session === 'object'
    && typeof session.provider === 'string' && session.provider.length > 0
    && typeof session.model === 'string' && session.model.length > 0) {
    return { provider: session.provider, model: session.model, source: 'session' }
  }
  try {
    const fallback = ctx.get('agentDefaultModel')?.currentSelection?.()
    if (typeof fallback?.provider === 'string' && fallback.provider.length > 0
      && typeof fallback?.model === 'string' && fallback.model.length > 0) {
      return { provider: fallback.provider, model: fallback.model, source: 'default' }
    }
  } catch { /* service unavailable — reported as an error below */ }
  return null
}

function jsonResponse(status, value) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

/**
 * Stream one answer as NDJSON lines so the card can paint before the model finishes.
 * @param ctx - Host context.
 * @param request - buffered POST request.
 * @returns streaming response.
 */
async function handleAsk(ctx, request) {
  let body
  try {
    body = await request.json()
  } catch {
    return jsonResponse(400, { error: 'invalid json' })
  }

  const scope = body?.scope === 'session' ? 'session' : 'quote'
  const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : ''
  let quote = typeof body?.quote === 'string' ? body.quote.trim() : ''
  let context = typeof body?.context === 'string' ? body.context.trim().slice(0, MAX_CONTEXT) : ''
  let transcript = ''
  if (scope === 'session') {
    if (sessionId.length === 0) return jsonResponse(400, { error: 'missing sessionId' })
    const read = await readTranscript(ctx, sessionId)
    if (read.error !== undefined) return jsonResponse(read.status, { error: read.error })
    if (read.text.length === 0) return jsonResponse(409, { error: '这个会话还没有可以读取的内容' })
    transcript = read.text
    quote = ''
    context = ''
  } else {
    if (quote.length === 0) return jsonResponse(400, { error: 'quote is empty' })
    if (quote.length > MAX_QUOTE) return jsonResponse(400, { error: 'quote is too long' })
  }
  const messages = Array.isArray(body?.messages) ? body.messages.map(textOf).filter(Boolean).slice(-MAX_MESSAGES) : []
  if (messages.length === 0) return jsonResponse(400, { error: 'no question' })

  const llm = typeof ctx.get === 'function' ? ctx.get('llm') : undefined
  if (llm === undefined || typeof llm.stream !== 'function') return jsonResponse(503, { error: '模型服务不可用' })

  const selection = resolveModel(ctx, body)
  if (selection === null) return jsonResponse(409, { error: '没有可用的模型，请先在设置里选一个' })

  const settings = readSettings()
  const maxTokens = Math.min(4000, Math.max(64, Number(settings.maxTokens) || DEFAULTS.maxTokens))
  const abort = new AbortController()
  const onAbort = () => abort.abort()
  if (request.signal.aborted) abort.abort()
  else request.signal.addEventListener('abort', onAbort, { once: true })

  trace('ask-start', {
    source: selection.source,
    provider: selection.provider,
    model: selection.model,
    scope,
    quoteChars: quote.length,
    contextChars: context.length,
    transcriptChars: transcript.length,
    messages: messages.length,
  })

  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    async start(controller) {
      const send = (value) => controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`))
      let text = ''
      try {
        const upstream = llm.stream({
          provider: selection.provider,
          model: selection.model,
          maxTokens,
          messages: [
            {
              id: randomUUID(),
              role: 'system',
              content: [{
                type: 'text',
                text: scope === 'session'
                  ? `${SESSION_PROMPT}\n\n会话记录：\n<<<\n${transcript}\n>>>`
                  : (context.length === 0
                    ? `${SYSTEM_PROMPT}\n\n引用原文：\n<<<\n${quote}\n>>>`
                    : `${SYSTEM_PROMPT}\n\n引用原文：\n<<<\n${quote}\n>>>\n\n引用在会话中的上下文（仅用于理解所指）：\n<<<\n${context}\n>>>`),
              }],
            },
            ...messages.map((message) => ({
              id: randomUUID(),
              role: message.role,
              content: [{ type: 'text', text: message.text }],
              // Adapters read `source` on assistant history (pi-ai: source.replayState,
              // deepseek: source.kind); a bare assistant message breaks turn two.
              ...(message.role === 'assistant'
                ? { source: { kind: 'model', provider: selection.provider, model: selection.model } }
                : {}),
            })),
          ],
          signal: abort.signal,
        })
        for await (const chunk of upstream) {
          if (chunk?.type === 'text-delta') {
            text += chunk.text
            send({ type: 'delta', text: chunk.text })
          } else if (chunk?.type === 'finish' && chunk.reason?.kind === 'error') {
            throw new Error(chunk.reason?.failure?.message ?? 'model error')
          }
        }
        send({ type: 'done' })
        trace('ask-done', { chars: text.length })
      } catch (error) {
        const message = String(error?.message ?? error)
        try { send({ type: 'error', message }) } catch { /* the peer is gone */ }
        trace('ask-error', { message })
      } finally {
        try { controller.close() } catch { /* already closed */ }
        request.signal.removeEventListener('abort', onAbort)
      }
    },
    cancel() {
      abort.abort()
      trace('ask-cancel', {})
    },
  })

  return new Response(stream, {
    headers: {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store',
      'x-accel-buffering': 'no',
    },
  })
}

function handleSettings(request) {
  if (request.method === 'GET') {
    const settings = readSettings()
    return jsonResponse(200, {
      provider: settings.provider,
      model: settings.model,
      maxTokens: settings.maxTokens,
    })
  }
  return request.json().then((body) => {
    const next = { ...readSettings(), ...sanitizeSettings(body?.settings ?? body) }
    if (next.provider.length === 0) next.model = ''
    writeSettings(next)
    trace('settings-saved', { provider: next.provider, model: next.model })
    return jsonResponse(200, next)
  }).catch(() => jsonResponse(400, { error: 'invalid json' }))
}

function handleLog(request) {
  return request.json().then((body) => {
    const lines = Array.isArray(body?.lines) ? body.lines.slice(0, 200) : []
    for (const line of lines) trace('client', line !== null && typeof line === 'object' ? line : { value: String(line) })
    return new Response(null, { status: 204 })
  }).catch(() => new Response(null, { status: 204 }))
}

export function apply(ctx) {
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['connection'], (child) => {
    const routes = [
      { path: '/api/quick-ask/ask', methods: ['POST'], fetch: (request) => handleAsk(ctx, request), name: 'quick-ask: ask route' },
      { path: '/api/quick-ask/settings', methods: ['GET', 'POST'], fetch: (request) => handleSettings(request), name: 'quick-ask: settings route' },
      { path: '/api/quick-ask/log', methods: ['POST'], fetch: (request) => handleLog(request), name: 'quick-ask: log route' },
    ]
    for (const route of routes) {
      child.effect(() => {
        const dispose = child.connection.fetch.register({
          path: route.path,
          methods: route.methods,
          requestBody: 'buffered',
          fetch: route.fetch,
        })
        return () => { if (typeof dispose === 'function') dispose() }
      }, route.name)
    }
  })
  trace('boot', {})
}