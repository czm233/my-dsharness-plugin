/**
 * Host half of Live Summary (实时总结).
 *
 * The card itself is a browser-only surface. For now this half only owns the
 * diagnostics route: the desktop client has no console, so the card posts what
 * it did and this writes it under dsh-live-summary/. The summariser route will
 * land here next.
 */

import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'

const DIR = join(process.env.HOME ?? '.', 'Library', 'Application Support', 'dsh-live-summary')
const LOG_FILE = join(DIR, 'client-events.jsonl')
const MAX_LOG_BYTES = 2 * 1024 * 1024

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

export function apply(ctx) {
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['connection'], (child) => {
    child.effect(() => {
      const dispose = child.connection.fetch.register({
        path: '/api/live-summary/log',
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: (request) => request.json().then((body) => {
          trace(typeof body?.event === 'string' ? body.event : 'client', body)
          return new Response(null, { status: 204 })
        }).catch(() => new Response(null, { status: 204 })),
      })
      return () => { if (typeof dispose === 'function') dispose() }
    }, 'live-summary: log route')
  })
  trace('boot', {})
}