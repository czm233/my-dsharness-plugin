/**
 * Host half of the question-cards plugin.
 *
 * 客户端没有控制台可看，所以这里只做一件事：给客户端一个落盘探针
 * （`/api/question-cards/rpc`，action=log），把「加载了没有、有没有抢到
 * 输入区、提交成没成」写进本机 JSONL。功能本身全在 client.js。
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const RPC_PATH = '/api/question-cards/rpc'

export function logFile() {
  return path.join(os.homedir(), 'Library', 'Application Support', 'dsh-question-cards', 'client-events.jsonl')
}

/** Append one client diagnostic line; logging never throws. */
export function logEvent(event) {
  try {
    const file = logFile()
    mkdirSync(path.dirname(file), { recursive: true })
    appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...event }) + '\n', 'utf8')
  } catch {
    /* 诊断写不进去不影响功能 */
  }
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

export function apply(ctx) {
  ctx.inject(['connection'], (connectionCtx) => {
    const connection = connectionCtx.connection
    if (!connection || !connection.fetch) return
    connectionCtx.effect(() =>
      connection.fetch.register({
        path: RPC_PATH,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: async (request) => {
          let body = null
          try {
            body = await request.json()
          } catch {
            return json({ error: 'bad-body' }, 400)
          }
          if (!body || typeof body !== 'object' || body.action !== 'log') return json({ error: 'bad-body' }, 400)
          logEvent({
            event: String(body.event || 'event').slice(0, 64),
            ...(body.data && typeof body.data === 'object' ? { data: body.data } : {}),
          })
          return json({ ok: true })
        },
      }),
    )
  })
}