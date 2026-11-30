/**
 * Host half of the mistake-note plugin. Detection lives here: on every `turn/end` session event
 * the host scans that turn's assistant answers for admission wording and remembers the verdict.
 * The client only displays the stored verdict, so a broken or unloaded client can never disable
 * detection itself.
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

/** One JSONL line per run, so the caller can prove the hook actually executed. */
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

/** Scan one closed turn straight from the live session log; no query-service round trip. */
export async function scanTurn(session, turn) {
  const note = await readNote()
  if (note === '') return { triggered: false, note: '', matched: '' }
  const texts = assistantTexts(session.snapshotEvents(), turn).map((text) => strip(text, note))
  const patterns = await loadTriggers()
  const matched = texts.find((text) => patterns.some((pattern) => pattern.test(text))) ?? ''
  return { triggered: matched !== '', note, matched }
}

export const name = 'mistake-note'

export function apply(ctx) {
  // Verdicts of closed turns, keyed `${sessionId}:${turn}`. Bounded so long sessions cannot grow it forever.
  const results = new Map()
  const MAX_RESULTS = 500
  const remember = (key, value) => {
    if (results.size >= MAX_RESULTS) results.delete(results.keys().next().value)
    results.set(key, value)
  }

  ctx.inject(['connection'], (child) => {
    // The hook itself: every turn/end published by any session triggers a scan on the host.
    child.on('session/event', async (session, event) => {
      if (event?.type !== 'turn/end') return
      const turn = event.data?.turn
      if (!Number.isSafeInteger(turn)) return
      const sessionId = String(session.id)
      try {
        const result = await scanTurn(session, turn)
        remember(`${sessionId}:${turn}`, result)
        await appendLog({
          time: new Date().toISOString(),
          kind: 'turn-end',
          sessionId,
          turn,
          triggered: result.triggered,
          matched: result.matched.slice(0, 80),
        })
      } catch (error) {
        await appendLog({
          time: new Date().toISOString(),
          kind: 'scan-error',
          sessionId,
          turn,
          detail: String(error?.message ?? error).slice(0, 300),
        })
      }
    })

    child.effect(() => {
      const dispose = child.connection.fetch.register({
        path: ROUTE,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: serve(child, results),
      })
      return () => { dispose() }
    }, 'mistake-note: rpc route')
  })
}

/** Display-only RPC: the client reads the verdict the host already computed. */
function serve(ctx, results) {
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
      if (action === 'result') {
        const key = `${String(body?.sessionId ?? '')}:${Number(body?.turn)}`
        value = results.get(key) ?? null
      } else if (action === 'hello' || action === 'client-error') {
        await appendLog({
          time: new Date().toISOString(),
          kind: action,
          sessionId: String(body?.sessionId ?? ''),
          detail: String(body?.detail ?? '').slice(0, 300),
        })
        value = { ok: true }
      } else throw new Error(`unknown action ${JSON.stringify(action)}`)
      return respond({ ok: true, value })
    } catch (error) {
      return respond({
        ok: false,
        error: { code: 'internal', message: String(error?.message ?? error), details: {} },
      })
    }
  }
}