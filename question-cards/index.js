/**
 * Host half of the question-cards plugin.
 *
 * 只有一件事：`/api/question-cards/rpc` 落盘探针。客户端没有控制台可看，所以把
 * 「加载了没有、抢到输入区没有、素材贴上没有、提交成没成」写成本机 JSONL，
 * 便于事后核对。牌框与图标素材不走路由——`<img>` 带不上鉴权，会被 401 拒掉，
 * 素材由 scripts/inline-assets.py 压成 WebP 内联进 client.js。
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

    connectionCtx.effect(
      () =>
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
      'question-cards: probe',
    )
  })
}