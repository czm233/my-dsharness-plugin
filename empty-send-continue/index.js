/**
 * Host half of empty-send-continue: only the client diagnostic probe.
 *
 * The patch lives entirely in the client composer. This host half exists so
 * the client can leave a local trace that proves the module actually loaded
 * and what state it saw — the same pattern branch-switcher uses. It never
 * touches sessions or the conversation; the one route only appends a JSONL
 * line under ~/Library/Application Support/dsh-empty-send-continue/.
 */
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const PROBE_PATH = '/api/empty-send-continue/probe'
const MAX_LOG_BYTES = 512 * 1024

export function logFile() {
  return path.join(os.homedir(), 'Library', 'Application Support', 'dsh-empty-send-continue', 'client-events.jsonl')
}

/** Append one client diagnostic line; logging never throws. */
export function logEvent(payload) {
  try {
    const file = logFile()
    mkdirSync(path.dirname(file), { recursive: true })
    try {
      if (statSync(file).size > MAX_LOG_BYTES) renameSync(file, file.replace(/\.jsonl$/, '.1.jsonl'))
    } catch {
      /* first write: the file does not exist yet */
    }
    appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...payload }) + '\n', 'utf8')
  } catch {
    /* diagnostics must never affect the composer */
  }
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

export function apply(ctx) {
  ctx.inject(['connection'], (scope) => {
    const connection = scope.connection
    if (!connection || !connection.fetch) return
    scope.effect(() => connection.fetch.register({
      path: PROBE_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        let body = null
        try {
          body = await request.json()
        } catch {
          return json({ error: 'bad-body' }, 400)
        }
        if (!body || typeof body !== 'object' || typeof body.event !== 'string') return json({ error: 'bad-body' }, 400)
        logEvent({
          event: body.event.slice(0, 64),
          ...(body.data && typeof body.data === 'object' ? { data: body.data } : {}),
        })
        return json({ ok: true })
      },
    }))
  })
}
