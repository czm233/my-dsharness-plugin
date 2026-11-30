/**
 * Host half of the mistake-note plugin: serves the note text and decides whether this turn's
 * assistant answer admits a mistake. The client shows that note itself, so the protocol no
 * longer depends on the model remembering to.
 */
import { appendFile, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const ROUTE = '/api/mistake-note/rpc'
const NOTE_PATH = join(homedir(), '.dsh', 'mistake-note.txt')
const TRIGGER_PATH = join(homedir(), '.dsh', 'mistake-note-trigger.txt')
const LOG_PATH = join(homedir(), '.dsh', 'mistake-note.log')

/** First-person admission wording scanned in the answer when no local trigger file exists. */
export const DEFAULT_TRIGGERS = [
  '我(之前|刚才|刚刚|上面|又|确实|真的|已经)?(错|搞错|说错|答错|理解错|看错|犯了|漏了|搞砸)',
  '是我的(错|问题)',
]

/** Compile one pattern per non-empty, non-comment line; a bad line is skipped, never fatal. */
export function compileTriggers(lines) {
  const patterns = []
  for (const line of lines) {
    const text = String(line).trim()
    if (text === '' || text.startsWith('#')) continue
    try { patterns.push(new RegExp(text, 'i')) } catch { /* a broken pattern must not disable the rest */ }
  }
  return patterns
}

/** Join the text blocks of one message content without inventing punctuation. */
export function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => (block?.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .filter((text) => text !== '')
    .join('\n')
}

/** Text of this turn's assistant answers, in log order; reasoning blocks are not wording. */
export function assistantTexts(events, turn) {
  const texts = []
  for (const event of events) {
    if (event?.type !== 'assistant/message') continue
    if (event?.data?.turn !== turn) continue
    const text = textOf(event.data?.message?.content)
    if (text !== '') texts.push(text)
  }
  return texts
}

/** True when the answer itself reads as admitting a mistake. */
export function triggered(texts, patterns) {
  return texts.some((text) => patterns.some((pattern) => pattern.test(text)))
}

/** Drop the note itself from the answer, so printing it never re-triggers the next scan. */
export function strip(text, note) {
  if (note === '') return text
  return String(text).split(note).join('')
}

/** One JSONL line per run, so the caller can prove the script actually executed. */
async function appendLog(entry) {
  try {
    await appendFile(LOG_PATH, JSON.stringify(entry) + '\n', 'utf8')
  } catch { /* logging must never break the turn */ }
}

async function readNote() {
  try {
    return (await readFile(NOTE_PATH, 'utf8')).trimEnd()
  } catch {
    return ''
  }
}

async function loadTriggers() {
  try {
    return compileTriggers((await readFile(TRIGGER_PATH, 'utf8')).split(/\r?\n/))
  } catch {
    return compileTriggers(DEFAULT_TRIGGERS)
  }
}

async function rpcTurn(ctx, payload) {
  const sessionId = String(payload.sessionId ?? '')
  const turn = Number(payload.turn)
  if (sessionId === '') throw new Error('sessionId is required')
  if (!Number.isSafeInteger(turn) || turn < 0) throw new Error('turn must be a non-negative integer')
  const query = ctx.get('sessionQuery')
  if (query === undefined || query === null || typeof query.readSession !== 'function') {
    throw new Error('sessionQuery.readSession is unavailable')
  }
  const note = await readNote()
  if (note === '') return { triggered: false, note: '', matched: '' }
  const snapshot = await query.readSession(sessionId)
  const texts = assistantTexts(snapshot?.events ?? [], turn).map((text) => strip(text, note))
  const patterns = await loadTriggers()
  const matched = texts.find((text) => patterns.some((pattern) => pattern.test(text))) ?? ''
  const result = { triggered: matched !== '', note, matched }
  await appendLog({
    time: new Date().toISOString(),
    sessionId,
    turn,
    triggered: result.triggered,
    matched: matched.slice(0, 80),
  })
  return result
}

/** One carrier RPC request; a failed parse or action becomes a readable error, never a 500 dump. */
function serve(ctx) {
  return async (request) => {
    const respond = (value) => new Response(JSON.stringify(value), {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    })
    let body
    try {
      body = await request.json()
    } catch {
      return respond({ ok: false, error: { code: 'bad-request', message: 'body must be JSON', details: {} } })
    }
    try {
      const action = String(body?.action ?? '')
      let value
      if (action === 'turn') value = await rpcTurn(ctx, body)
      else if (action === 'note') value = { note: await readNote() }
      else if (action === 'hello' || action === 'client-error') {
        await appendLog({
          time: new Date().toISOString(),
          kind: action,
          sessionId: String(body?.sessionId ?? ''),
          detail: String(body?.detail ?? '').slice(0, 300),
        })
        value = { ok: true }
      }
      else throw new Error(`unknown action ${JSON.stringify(action)}`)
      return respond({ ok: true, value })
    } catch (error) {
      return respond({
        ok: false,
        error: { code: 'internal', message: String(error?.message ?? error), details: {} },
      })
    }
  }
}

export const name = 'mistake-note'

export function apply(ctx) {
  ctx.inject(['sessionQuery', 'connection'], (child) => {
    child.effect(() => {
      const dispose = child.connection.fetch.register({
        path: ROUTE,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: serve(child),
      })
      return () => { dispose() }
    }, 'mistake-note: rpc route')
  })
}