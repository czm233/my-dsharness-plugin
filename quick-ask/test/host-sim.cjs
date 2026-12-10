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

function makeContext({ defaultModel = { provider: 'default-p', model: 'default-m' }, sessionQuery = undefined } = {}) {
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
      if (name === 'sessionQuery') return sessionQuery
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

  // ---- whole-session scope -------------------------------------------------
  const transcriptEvents = [
    { type: 'session/title', data: { title: '门禁排查' } },
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'user/message', surfaceOp: 'append', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第一段提问' }] } },
    { type: 'user/message', surfaceOp: 'append', data: { source: { kind: 'time-context' }, content: [{ type: 'text', text: '现在是上午' }] } },
    { type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'reasoning', text: '上一轮的内心戏' }, { type: 'text', text: '第一段回答' }] } } },
    { type: 'tool/call', data: { callId: 'old', name: 'bash', arguments: '{"command":"ls"}' } },
    { type: 'turn/end', data: { turn: 1 } },
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'user/message', surfaceOp: 'append', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第二段提问' }] } },
    { type: 'user/message', surfaceOp: 'append', data: { source: { kind: 'goal' }, content: [{ type: 'text', text: '目标：查清门禁' }] } },
    { type: 'user/message', surfaceOp: 'append', data: { source: { kind: 'goal' }, content: [{ type: 'text', text: '目标：查清门禁' }] } },
    { type: 'user/message', surfaceOp: 'append', data: { source: { kind: 'schedule' }, content: [{ type: 'text', text: '提醒批次' }] } },
    { type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'reasoning', text: '本轮的内心戏' }, { type: 'text', text: '第二段回答' }] } } },
    { type: 'tool/call', data: { callId: 'c1', name: 'bash', arguments: '{"command":"npm test"}' } },
    { type: 'tool/result', surfaceOp: 'append', data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: '测试失败' }], isError: true } } },
    { type: 'assistant/message', surfaceOp: { op: 'replace', startSeq: 1, endSeq: 2 }, data: { message: { role: 'assistant', content: [{ type: 'text', text: '被遮蔽的副本' }] } } },
    { type: 'goal/change', data: { operation: 'create', goal: { objective: '查清门禁有没有被绕过', phase: 'active' } } },
  ]
  const withQuery = makeContext({ sessionQuery: { async readSession(id) { return { events: id === 's1' ? transcriptEvents : [] } } } })
  mod.apply(withQuery.ctx)
  const scoped = await callRoute(withQuery.routes, '/api/quick-ask/ask', 'POST', {
    sessionId: 's1',
    scope: 'session',
    session: { provider: 'session-p', model: 'session-m' },
    messages: [{ role: 'user', text: '我们刚才在查什么？' }],
  })
  check('session ask succeeds without a quote', scoped.status === 200, String(scoped.status))
  await scoped.text()
  const scopedSystem = withQuery.streamed.at(-1).messages[0].content[0].text
  check('transcript carries the title', scopedSystem.includes('会话标题：门禁排查'))
  check('transcript keeps every user message', scopedSystem.includes('第一段提问') && scopedSystem.includes('第二段提问'))
  check('transcript drops earlier turns for the agent',
    !scopedSystem.includes('第一段回答') && !scopedSystem.includes('上一轮的内心戏') && !scopedSystem.includes('bash ls'))
  check('transcript keeps the current turn', scopedSystem.includes('第二段回答'))
  check('transcript keeps the current reasoning', scopedSystem.includes('思考：本轮的内心戏'))
  check('transcript keeps the tool call and its result',
    scopedSystem.includes('工具：bash npm test') && scopedSystem.includes('结果：测试失败（失败）'))
  check('transcript keeps the live goal as the task header', scopedSystem.includes('任务：\n查清门禁有没有被绕过'))
  check('transcript does not repeat the goal prompt', !scopedSystem.includes('目标：查清门禁'))
  check('transcript skips synthetic context',
    !scopedSystem.includes('现在是上午') && !scopedSystem.includes('提醒批次') && !scopedSystem.includes('被遮蔽的副本'))

  const earlyUser = Array.from({ length: 40 }, (_, index) => ({ type: 'user/message', surfaceOp: 'append', data: { source: { kind: 'user' }, content: [{ type: 'text', text: `叮嘱${index}：不要动数据库` }] } }))
  const crowded = [...earlyUser, ...Array.from({ length: 40 }, (_, index) => ({ type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: `第${index}步：${'乙'.repeat(2000)}` }] } } }))]
  const crowdedQuery = makeContext({ sessionQuery: { async readSession() { return { events: crowded } } } })
  mod.apply(crowdedQuery.ctx)
  const crowdedAsk = await callRoute(crowdedQuery.routes, '/api/quick-ask/ask', 'POST', {
    sessionId: 's1', scope: 'session', messages: [{ role: 'user', text: '我刚才叮嘱过什么' }],
  })
  check('crowded session still answers', crowdedAsk.status === 200, String(crowdedAsk.status))
  await crowdedAsk.text()
  const crowdedSystem = crowdedQuery.streamed.at(-1).messages[0].content[0].text
  check('crowded session is clipped', crowdedSystem.length <= 60500 && crowdedSystem.includes('较早的内容已省略'))
  check('crowded session keeps the user instructions', crowdedSystem.includes('叮嘱0：不要动数据库'))
  check('crowded session keeps the newest steps', crowdedSystem.includes('第39步：'))

  const finishedGoal = [...transcriptEvents, { type: 'goal/change', data: { operation: 'complete', goal: { objective: '查清门禁有没有被绕过', phase: 'complete' } } }]
  const doneQuery = makeContext({ sessionQuery: { async readSession() { return { events: finishedGoal } } } })
  mod.apply(doneQuery.ctx)
  const doneAsk = await callRoute(doneQuery.routes, '/api/quick-ask/ask', 'POST', {
    sessionId: 's1', scope: 'session', messages: [{ role: 'user', text: '还在跑吗' }],
  })
  await doneAsk.text()
  check('a finished goal is not shown as the live task', !doneQuery.streamed.at(-1).messages[0].content[0].text.includes('查清门禁有没有被绕过'))

  const longEvents = []
  for (let index = 0; index < 80; index += 1) {
    longEvents.push({ type: 'user/message', surfaceOp: 'append', data: { source: { kind: 'user' }, content: [{ type: 'text', text: `${index}:${'甲'.repeat(1000)}` }] } })
  }
  const longQuery = makeContext({ sessionQuery: { async readSession() { return { events: longEvents } } } })
  mod.apply(longQuery.ctx)
  const longScoped = await callRoute(longQuery.routes, '/api/quick-ask/ask', 'POST', {
    sessionId: 's1', scope: 'session', messages: [{ role: 'user', text: '总结一下' }],
  })
  check('long transcript still answers', longScoped.status === 200, String(longScoped.status))
  await longScoped.text()
  const longSystem = longQuery.streamed.at(-1).messages[0].content[0].text
  check('long transcript is clipped', longSystem.length < 60500 && longSystem.includes('较早的内容已省略'))
  check('clipped transcript keeps the newest turn', longSystem.includes('79:'))

  const missingId = await callRoute(withQuery.routes, '/api/quick-ask/ask', 'POST', {
    scope: 'session', messages: [{ role: 'user', text: 'q' }],
  })
  check('session ask needs a sessionId', missingId.status === 400, String(missingId.status))
  const emptySession = await callRoute(withQuery.routes, '/api/quick-ask/ask', 'POST', {
    sessionId: 'empty', scope: 'session', messages: [{ role: 'user', text: 'q' }],
  })
  check('empty session reported', emptySession.status === 409, String(emptySession.status))
  const brokenQuery = makeContext({ sessionQuery: { async readSession() { throw new Error('gone') } } })
  mod.apply(brokenQuery.ctx)
  const unreadable = await callRoute(brokenQuery.routes, '/api/quick-ask/ask', 'POST', {
    sessionId: 's1', scope: 'session', messages: [{ role: 'user', text: 'q' }],
  })
  check('unreadable session reported', unreadable.status === 404, String(unreadable.status))
  const noQuery = makeContext()
  mod.apply(noQuery.ctx)
  const noService = await callRoute(noQuery.routes, '/api/quick-ask/ask', 'POST', {
    sessionId: 's1', scope: 'session', messages: [{ role: 'user', text: 'q' }],
  })
  check('missing session service reported', noService.status === 503, String(noService.status))

  // Restore the original context so the settings checks keep using its routes.
  mod.apply(ctx)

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