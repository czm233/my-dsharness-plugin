#!/usr/bin/env node
/**
 * Host-half gate for Quick Ask.
 *
 * Imports the real index.js, captures the three routes it registers, and drives
 * them with a fake `llm`/`agentDefaultModel` context:
 * - NDJSON delta + done lines, and the quote reaching the system prompt;
 * - model resolution order (settings > session > default);
 * - validation failures (empty quote / no model);
 * - settings round trip.
 *
 * Exits non-zero on the first failed assertion group.
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'quick-ask-host-'))
process.env.HOME = TMP

let failures = 0
function check(name, condition, detail) {
  if (condition) {
    console.log(`ok   ${name}`)
    return
  }
  failures += 1
  console.log(`FAIL ${name}${detail === undefined ? '' : `\n     ${detail}`}`)
}

function makeContext({ defaultModel = { provider: 'default-p', model: 'default-m' } } = {}) {
  const routes = new Map()
  const streamed = []
  const ctx = {
    effect(fn) { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
    inject(services, callback) {
      if (!services.includes('connection')) return
      callback({
        effect(fn) { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
        connection: {
          fetch: {
            register(route) {
              routes.set(route.path, route)
              return () => { routes.delete(route.path) }
            },
          },
        },
      })
    },
    get(name) {
      if (name === 'llm') {
        return {
          stream(options) {
            streamed.push(options)
            const chunks = [
              { type: 'text-delta', text: '先' },
              { type: 'text-delta', text: '答这个' },
              { type: 'finish', reason: { kind: 'stop' } },
            ]
            return (async function* generate() { for (const chunk of chunks) yield chunk })()
          },
        }
      }
      if (name === 'agentDefaultModel') return defaultModel === null ? undefined : { currentSelection: () => defaultModel }
      return undefined
    },
  }
  return { ctx, routes, streamed }
}

async function callRoute(routes, path, method, body) {
  const route = routes.get(path)
  if (!route) throw new Error(`route not registered: ${path}`)
  const request = new Request(`http://local${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return route.fetch(request)
}

async function main() {
  const moduleUrl = pathToFileURL(path.join(__dirname, '..', 'index.js')).href
  const mod = await import(moduleUrl)
  check('exports apply', typeof mod.apply === 'function')

  const { ctx, routes, streamed } = makeContext()
  mod.apply(ctx)
  check('ask route registered', routes.has('/api/quick-ask/ask'))
  check('settings route registered', routes.has('/api/quick-ask/settings'))
  check('log route registered', routes.has('/api/quick-ask/log'))

  const ok = await callRoute(routes, '/api/quick-ask/ask', 'POST', {
    sessionId: 's1',
    session: { provider: 'session-p', model: 'session-m' },
    quote: '这是被引用的文字',
    context: '[被引用的原消息]\n门禁是项目里的审批关卡。',
    messages: [
      { role: 'user', text: '这是什么意思？' },
    ],
  })
  check('ask status 200', ok.status === 200, String(ok.status))
  const ndjson = await ok.text()
  const lines = ndjson.trim().split('\n').map((line) => JSON.parse(line))
  check('streams deltas', lines.filter((line) => line.type === 'delta').map((line) => line.text).join('') === '先答这个')
  check('streams done', lines.some((line) => line.type === 'done'))
  const upstream = streamed.at(-1)
  check('session model wins over default', upstream.provider === 'session-p' && upstream.model === 'session-m')
  check('quote reaches system prompt', upstream.messages[0].content[0].text.includes('这是被引用的文字'))
  check('conversation context reaches system prompt', upstream.messages[0].content[0].text.includes('门禁是项目里的审批关卡'))
  check('question reaches messages', upstream.messages[1].role === 'user' && upstream.messages[1].content[0].text === '这是什么意思？')

  const multi = await callRoute(routes, '/api/quick-ask/ask', 'POST', {
    session: { provider: 'session-p', model: 'session-m' },
    quote: '会话',
    messages: [
      { role: 'user', text: '这是什么' },
      { role: 'assistant', text: '这是会话。' },
      { role: 'user', text: '那 × 呢' },
    ],
  })
  check('multi-turn ask succeeds', multi.status === 200, String(multi.status))
  const multiUpstream = streamed.at(-1)
  check('assistant history carries a source', multiUpstream.messages[2].role === 'assistant'
    && multiUpstream.messages[2].source?.kind === 'model'
    && multiUpstream.messages[2].source?.provider === 'session-p')
  check('user history stays bare', multiUpstream.messages[1].source === undefined)

  const longContext = await callRoute(routes, '/api/quick-ask/ask', 'POST', {
    session: { provider: 'session-p', model: 'session-m' },
    quote: 'q',
    context: 'x'.repeat(20000),
    messages: [{ role: 'user', text: 'q' }],
  })
  const longBody = await longContext.text()
  const longUpstream = streamed.at(-1)
  check('oversized context is clipped', longContext.status === 200
    && longUpstream.messages[0].content[0].text.length < 12000
    && longBody.includes('"done"'))

  const empty = await callRoute(routes, '/api/quick-ask/ask', 'POST', { quote: '   ', messages: [{ role: 'user', text: 'x' }] })
  check('empty quote rejected', empty.status === 400, String(empty.status))

  const saved = await callRoute(routes, '/api/quick-ask/settings', 'POST', { provider: 'fixed-p', model: 'fixed-m' })
  check('settings saved', saved.status === 200)
  const read = await (await callRoute(routes, '/api/quick-ask/settings', 'GET')).json()
  check('settings round trip', read.provider === 'fixed-p' && read.model === 'fixed-m')

  const fixed = await callRoute(routes, '/api/quick-ask/ask', 'POST', {
    session: { provider: 'session-p', model: 'session-m' },
    quote: 'q',
    messages: [{ role: 'user', text: 'q' }],
  })
  await fixed.text()
  check('settings model wins over session', streamed.at(-1).provider === 'fixed-p' && streamed.at(-1).model === 'fixed-m')

  fs.rmSync(path.join(TMP, 'Library', 'Application Support', 'dsh-quick-ask', 'settings.json'), { force: true })

  const noModel = makeContext({ defaultModel: null })
  mod.apply(noModel.ctx)
  const missing = await callRoute(noModel.routes, '/api/quick-ask/ask', 'POST', {
    quote: 'q',
    messages: [{ role: 'user', text: 'q' }],
  })
  check('missing model reported', missing.status === 409, String(missing.status))

  console.log(failures === 0 ? '\nall host checks passed' : `\n${failures} host check(s) failed`)
  process.exit(failures === 0 ? 0 : 1)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})