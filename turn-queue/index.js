/**
 * Host half of the Turn Queue bundle.
 *
 * The queue itself is a client-side view over session status, so this half
 * exists for one reason: a trail. The desktop client has no console, so the
 * browser half POSTs what its queue did (enqueued / dropped / interrupted) and
 * this route appends it, one JSON line per event, under
 * ~/Library/Application Support/dsh-turn-queue/ — readable after the fact,
 * including after a forced close.
 */

import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'

const LOG_DIR = join(process.env.HOME ?? '.', 'Library', 'Application Support', 'dsh-turn-queue')
const LOG_FILE = join(LOG_DIR, 'client-events.jsonl')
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

/**
 * @param ctx - plugin context.
 */
export function apply(ctx) {
  if (typeof ctx.inject !== 'function') return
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
  })
}