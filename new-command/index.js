/**
 * Host half of New Command (沿用标题新会话).
 *
 * All behavior lives in the Client half. The desktop client has no console, so
 * the browser half POSTs what it observed to the route registered here; each
 * event appends one JSON line under
 * ~/Library/Application Support/dsh-new-command/client-events.jsonl.
 */

import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const LOG_DIR = join(process.env.HOME ?? '.', 'Library', 'Application Support', 'dsh-new-command')

/** @param ctx - plugin context. */
export function apply(ctx) {
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['connection'], (child) => {
    child.effect(() => {
      const dispose = child.connection.fetch.register({
        path: '/api/new-command/log',
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: async (request) => {
          try {
            const body = await request.json()
            mkdirSync(LOG_DIR, { recursive: true })
            const line = JSON.stringify({
              t: new Date().toISOString(),
              event: String(body?.event ?? ''),
              detail: typeof body?.detail === 'string' ? body.detail.slice(0, 800) : '',
            })
            appendFileSync(join(LOG_DIR, 'client-events.jsonl'), `${line}\n`)
          } catch { /* diagnostics only */ }
          return new Response(null, { status: 204 })
        },
      })
      return () => { dispose() }
    }, 'new-command: diag route')
  })
}
