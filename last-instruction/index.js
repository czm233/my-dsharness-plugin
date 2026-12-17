/**
 * Host half: read the session log and return the last user-authored message.
 *
 * The Client dock only sees the loaded event window, which a long running turn
 * can scroll far past; the complete log is the only reliable source.
 *
 * Route: GET /api/last-instruction/get?session=<id>
 */

import { lastUserInstruction } from './extract.js'

const ROUTE = '/api/last-instruction/get'
/** Deduplicates the burst of requests one mount can make without hiding a fresh send. */
const CACHE_TTL_MS = 250
const CACHE_LIMIT = 64
const cache = new Map()

function json(status, value) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function remember(sessionId, value) {
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value)
  cache.set(sessionId, { at: Date.now(), value })
}

async function handle(ctx, request) {
  const url = new URL(request.url, 'http://localhost')
  const sessionId = url.searchParams.get('session') ?? ''
  if (sessionId.length === 0 || sessionId.length > 200) return json(400, { error: 'missing session' })

  const hit = cache.get(sessionId)
  if (hit !== undefined && Date.now() - hit.at < CACHE_TTL_MS) return json(200, hit.value)

  const query = typeof ctx.get === 'function' ? ctx.get('sessionQuery') : undefined
  if (query === undefined || typeof query.readSession !== 'function') {
    return json(503, { error: 'session query unavailable' })
  }
  let snapshot
  try {
    snapshot = await query.readSession(sessionId)
  } catch {
    return json(404, { error: 'session not readable' })
  }
  const value = lastUserInstruction(snapshot?.events)
  remember(sessionId, value)
  return json(200, value)
}

export function apply(ctx) {
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['connection'], (child) => {
    child.effect(() => {
      const dispose = child.connection.fetch.register({
        path: ROUTE,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: (request) => handle(ctx, request),
      })
      return () => { if (typeof dispose === 'function') dispose() }
    }, 'last-instruction: route')
  })
}
