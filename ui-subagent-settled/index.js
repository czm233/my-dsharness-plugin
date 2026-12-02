/**
 * Host half of the ui-subagent-settled bundle.
 *
 * Carries a temporary diagnostics route: the desktop client has no console, so
 * the browser half POSTs what it sees (panel counts / selector hits) and this
 * side appends one JSON line to a file outside the workspace. Remove this
 * together with report() in client.js once the selectors are confirmed.
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const LOG_DIR = join(process.env.HOME ?? '.', 'Library', 'Application Support', 'dsh-client-plugin-ui-subagent-settled')
const LOG_FILE = join(LOG_DIR, 'diag.jsonl')

function record(body) {
  try {
    mkdirSync(LOG_DIR, { recursive: true })
    appendFileSync(LOG_FILE, `${JSON.stringify({ receivedAt: new Date().toISOString(), ...body })}\n`)
  } catch {
    // diagnostics only
  }
}

function registerDiagnostics(ctx) {
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['connection'], (child) => {
    child.effect(() => {
      const dispose = child.connection.fetch.register({
        path: '/api/ui-subagent-settled/log',
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: async (request) => {
          try {
            record(await request.json())
          } catch {
            record({ event: 'unparsable' })
          }
          return Response.json({ ok: true })
        },
      })
      return () => { dispose() }
    }, 'ui-subagent-settled: diagnostics route')
  })
}

export function apply(ctx) {
  registerDiagnostics(ctx)
}
