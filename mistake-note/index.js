/**
 * Host half of the mistake-note plugin: serves the note text and decides whether the user
 * message that opened a turn was pointing out a wrong or off-target answer. The client shows
 * that note itself, so the protocol no longer depends on the model remembering to.
 */
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const ROUTE = '/api/mistake-note/rpc'
const NOTE_PATH = join(homedir(), '.dsh', 'mistake-note.txt')
const TRIGGER_PATH = join(homedir(), '.dsh', 'mistake-note-trigger.txt')

/** Correction wording used when no local trigger file exists; one regular expression per line. */
export const DEFAULT_TRIGGERS = [
  '(?<!对)不对', '错了', '搞错', '答非所问',
  '我.{0,6}(没懂|没看懂|看不懂)',
  '说错', '答错', '理解错', '不是这个', '不是这样', '胡说', '瞎说',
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

/** Source kinds that carry the user's own words; injected context never triggers the note. */
const USER_KINDS = new Set(['user', 'edit-restart'])

/**
 * User messages that opened the given turn, in log order. User events carry no turn field,
 * so the window is what falls after this turn's `turn/start` and before the next one.
 */
export function userTexts(events, turn) {
  const startSeq = events.find((event) => event?.type === 'turn/start' && event?.data?.turn === turn)?.seq
  if (!Number.isSafeInteger(startSeq)) return []
  let endSeq = Infinity
  for (const event of events) {
    if (event?.type !== 'turn/start') continue
    const at = event?.data?.turn
    if (Number.isSafeInteger(at) && at > turn && event.seq > startSeq) endSeq = Math.min(endSeq, event.seq)
  }
  const texts = []
  for (const event of events) {
    if (event?.type !== 'user/message') continue
    if (typeof event.seq !== 'number' || event.seq <= startSeq || event.seq >= endSeq) continue
    if (!USER_KINDS.has(event?.data?.source?.kind)) continue
    const text = textOf(event.data?.content ?? event.data?.message?.content)
    if (text !== '') texts.push(text)
  }
  return texts
}

/** True when any of the user's messages for the turn reads as a correction. */
export function triggered(texts, patterns) {
  return texts.some((text) => patterns.some((pattern) => pattern.test(text)))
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
  const texts = userTexts(snapshot?.events ?? [], turn)
  const patterns = await loadTriggers()
  const matched = texts.find((text) => patterns.some((pattern) => pattern.test(text))) ?? ''
  return { triggered: matched !== '', note, matched }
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