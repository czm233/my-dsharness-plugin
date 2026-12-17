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

function makeContext({ defaultModel = { provider: 'default-p', model: 'default-m' }, sessionQuery = undefined, llmText = '先答这个' } = {}) {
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
              { type: 'text-delta', text: llmText },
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

  // ---- 追问建议 ------------------------------------------------------------
  check('exports extractTurn', typeof mod.extractTurn === 'function')
  check('exports parseQuestions', typeof mod.parseQuestions === 'function')
  check('exports PROMPT_DEFAULTS for prompt backups', typeof mod.PROMPT_DEFAULTS?.suggest === 'string' && typeof mod.PROMPT_DEFAULTS?.quiz === 'string')
  check('exports lastTurnOf', typeof mod.lastTurnOf === 'function')

  const beforeTurn = [
    { type: 'user/message', surfaceOp: 'append', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '前一问' }] } },
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: '前一答' }] } } },
  ]
  const afterTurn = [
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'user/message', surfaceOp: 'append', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '后一问' }] } },
    { type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: '后一答' }] } } },
    { type: 'user/message', surfaceOp: 'append', data: { source: { kind: 'goal' }, content: [{ type: 'text', text: '目标续轮' }] } },
    { type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: '后二答' }] } } },
  ]
  const firstTurn = mod.extractTurn(beforeTurn, 1)
  check('extractTurn: user before turn/start', firstTurn.question === '前一问' && firstTurn.answer === '前一答', JSON.stringify(firstTurn))
  const secondTurn = mod.extractTurn(afterTurn, 2)
  check('extractTurn: user after turn/start', secondTurn.question === '后一问', JSON.stringify(secondTurn))
  check('extractTurn: goal injection is not the question', !secondTurn.answer.includes('目标续轮'))
  check('lastTurnOf', mod.lastTurnOf([...beforeTurn, ...afterTurn]) === 2)

  const parsed = mod.parseQuestions('说明如下：\n```json\n{"questions":[{"kind":"check","text":"那 X 为什么不是 Y？"},{"kind":"extend","text":"如果换成 Z 会怎样？"},{"kind":"extend","text":"那 X 为什么不是 Y？"},{"kind":"extend","text":"短"},{"kind":"extend","text":"这里到底要不要先做 A 再做 B 再回来做 C？"}],"quizzes":["用自己的话说清它为什么这么设计？","它依赖哪个前提？","什么情况下就不成立？"],"wonders":["我想知道 X 是什么？","X 的流程是什么给我介绍一下","X 是怎么做到的？"]}\n```')
  check('parseQuestions: fence and chatter tolerated', parsed.items.length === 3, JSON.stringify(parsed))
  check('parseQuestions: check kept first', parsed.items[0].kind === 'check' && parsed.items[0].text === '那 X 为什么不是 Y？', JSON.stringify(parsed))
  check('parseQuestions: duplicates dropped', parsed.items.filter((entry) => entry.text === '那 X 为什么不是 Y？').length === 1)
  check('parseQuestions: three quizzes kept', parsed.quizzes.length === 3 && parsed.quizzes[0] === '用自己的话说清它为什么这么设计？', JSON.stringify(parsed.quizzes))
  check('parseQuestions: three wonders kept', parsed.wonders.length === 3 && parsed.wonders[0] === '我想知道 X 是什么？', JSON.stringify(parsed.wonders))
  const loneQuiz = mod.parseQuestions('{"quiz":"旧格式的一道题？"}')
  check('parseQuestions: a lone quiz string still accepted', loneQuiz.quizzes.length === 1 && loneQuiz.quizzes[0] === '旧格式的一道题？', JSON.stringify(loneQuiz.quizzes))
  check('parseQuestions: missing wonders default to empty', Array.isArray(loneQuiz.wonders) && loneQuiz.wonders.length === 0)
  check('parseQuestions: garbage yields empty', mod.parseQuestions('no json here').items.length === 0 && mod.parseQuestions('no json here').wonders.length === 0)

  const longAnswer = '这是一段足够长的回答，用来触发追问建议。'.repeat(12)
  check('fixture answer is long enough', longAnswer.length >= 200)
  const oneTurn = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'user/message', surfaceOp: 'append', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第一问' }] } },
    { type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: longAnswer }] } } },
    { type: 'turn/end', data: { turn: 1 } },
  ]
  const suggestJson = '{"questions":[{"kind":"check","text":"那 A 为什么不是 B？"},{"kind":"extend","text":"如果 C 不成立会怎样？"},{"kind":"extend","text":"这个怎么落地？"}],"quizzes":["用自己的话说清它为什么这么设计？","它依赖哪个前提？","什么情况下就不成立？"],"wonders":["我想知道状态隔离是什么","状态隔离的流程是什么给我介绍一下","它是怎么做到的"]}'
  const suggestCtx = makeContext({ sessionQuery: { async readSession() { return { events: oneTurn } } }, llmText: suggestJson })
  mod.apply(suggestCtx.ctx)
  check('suggest route registered', suggestCtx.routes.has('/api/quick-ask/suggest'))

  const asked = await callRoute(suggestCtx.routes, '/api/quick-ask/suggest', 'POST', {
    sessionId: 'sug-1', turn: 1, session: { provider: 'session-p', model: 'session-m' },
  })
  const askedBody = await asked.json()
  check('suggest returns three questions', askedBody.items?.length === 3, JSON.stringify(askedBody))
  check('suggest keeps the kinds', askedBody.items[0].kind === 'check' && askedBody.items[1].kind === 'extend', JSON.stringify(askedBody))
  check('suggest returns the answer for quoting', typeof askedBody.answer === 'string' && askedBody.answer.includes('足够长'), String(askedBody.answer?.length))
  check('suggest returns three quizzes', askedBody.quizzes?.length === 3 && askedBody.quizzes[0] === '用自己的话说清它为什么这么设计？', JSON.stringify(askedBody.quizzes))
  check('suggest returns three wonders', askedBody.wonders?.length === 3 && askedBody.wonders[0] === '我想知道状态隔离是什么', JSON.stringify(askedBody.wonders))
  const suggestUpstream = suggestCtx.streamed.at(-1)
  check('suggest prompt carries the question', suggestUpstream.messages[0].content[0].text.includes('第一问'))
  check('suggest prompt carries the answer', suggestUpstream.messages[0].content[0].text.includes('足够长'))
  check('suggest uses the lowest explicit thinking level', suggestUpstream.reasoningEffort === 'low', String(suggestUpstream.reasoningEffort))
  check('suggest budget leaves room for thinking', suggestUpstream.maxTokens === 12000, String(suggestUpstream.maxTokens))
  check('suggest bans essay questions', suggestUpstream.messages[0].content[0].text.includes('禁止评价题和论文题'))
  check('suggest questions push the task forward', suggestUpstream.messages[0].content[0].text.includes('让用户手头的任务继续推进下去'))
  check('suggest asks for exactly three quizzes', suggestUpstream.messages[0].content[0].text.includes('3 道检验用户是否真看懂这条回答的小题'))
  check('suggest asks for exactly three wonders', suggestUpstream.messages[0].content[0].text.includes('3 条用户口吻的术语追问'))
  check('suggest wonders use the 我想知道 patterns', suggestUpstream.messages[0].content[0].text.includes('我想知道 xxxx 是什么') && suggestUpstream.messages[0].content[0].text.includes('xxxx 的流程是什么，给我介绍一下') && suggestUpstream.messages[0].content[0].text.includes('xxx 是怎么做到的'))
  check('suggest no longer demands quiz openers', !suggestUpstream.messages[0].content[0].text.includes('之一开头'))
  check('suggest separates the two next-step questions', suggestUpstream.messages[0].content[0].text.includes('1 条问马上能做什么') && suggestUpstream.messages[0].content[0].text.includes('另 1 条问怎么验证做成了'))
  check('suggest states the kind values explicitly', suggestUpstream.messages[0].content[0].text.includes('kind 填 check') && suggestUpstream.messages[0].content[0].text.includes('kind 填 extend'))
  check('suggest wonders may pick fitting sentence patterns', suggestUpstream.messages[0].content[0].text.includes('三条句式不要一样') && suggestUpstream.messages[0].content[0].text.includes('可参考'))

  const callsAfterFirst = suggestCtx.streamed.length
  const again = await callRoute(suggestCtx.routes, '/api/quick-ask/suggest', 'POST', {
    sessionId: 'sug-1', turn: 1, session: { provider: 'session-p', model: 'session-m' },
  })
  const againBody = await again.json()
  check('suggest cache hits the same turn', againBody.items?.length === 3)
  check('suggest cache still returns the answer', typeof againBody.answer === 'string' && againBody.answer.includes('足够长'))
  check('suggest cache still returns the quizzes', againBody.quizzes?.length === 3, JSON.stringify(againBody.quizzes))
  check('suggest cache still returns the wonders', againBody.wonders?.length === 3, JSON.stringify(againBody.wonders))
  check('suggest cache avoids a second model call', suggestCtx.streamed.length === callsAfterFirst)

  // 不声明 low 档的模型：自动退回默认档重试一次。
  const fallbackCtx = makeContext({ sessionQuery: { async readSession() { return { events: oneTurn } } }, llmText: suggestJson })
  const fallbackBase = fallbackCtx.ctx.get('llm')
  const fallbackSeen = []
  const originalGet = fallbackCtx.ctx.get
  fallbackCtx.ctx.get = (name) => {
    if (name !== 'llm') return originalGet(name)
    return {
      stream(options) {
        fallbackSeen.push(options)
        if (options.reasoningEffort === 'low') {
          throw new Error('pi-ai provider "p" model "m" does not support reasoning effort "low"')
        }
        return fallbackBase.stream(options)
      },
    }
  }
  mod.apply(fallbackCtx.ctx)
  const fallbackResp = await callRoute(fallbackCtx.routes, '/api/quick-ask/suggest', 'POST', {
    sessionId: 'sug-fallback', turn: 1, session: { provider: 'p', model: 'm' },
  })
  const fallbackBody = await fallbackResp.json()
  check('an effort-less model falls back to the default effort',
    fallbackSeen.length === 2
      && fallbackSeen[0].reasoningEffort === 'low'
      && fallbackSeen[1].reasoningEffort === undefined,
    JSON.stringify(fallbackSeen.map((o) => o.reasoningEffort)))
  check('the fallback still yields the questions', fallbackBody.items?.length === 3, JSON.stringify(fallbackBody))
  check('the fallback also yields the wonders', fallbackBody.wonders?.length === 3, JSON.stringify(fallbackBody.wonders))

  const shortCtx = makeContext({
    sessionQuery: {
      async readSession() {
        return {
          events: [
            { type: 'turn/start', data: { turn: 1 } },
            { type: 'user/message', surfaceOp: 'append', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '改一下' }] } },
            { type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: '好的，改好了。' }] } } },
            { type: 'turn/end', data: { turn: 1 } },
          ],
        }
      },
    },
  })
  mod.apply(shortCtx.ctx)
  const shortResp = await callRoute(shortCtx.routes, '/api/quick-ask/suggest', 'POST', {
    sessionId: 'sug-2', turn: 1, session: { provider: 'p', model: 'm' },
  })
  check('a terse answer gets no suggestions', (await shortResp.json()).items.length === 0)
  check('a terse answer never calls the model', shortCtx.streamed.length === 0)

  const twoTurns = [
    ...oneTurn,
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'user/message', surfaceOp: 'append', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第二问' }] } },
    { type: 'assistant/message', surfaceOp: 'append', data: { message: { role: 'assistant', content: [{ type: 'text', text: longAnswer }] } } },
    { type: 'turn/end', data: { turn: 2 } },
  ]
  const olderCtx = makeContext({ sessionQuery: { async readSession() { return { events: twoTurns } } }, llmText: suggestJson })
  mod.apply(olderCtx.ctx)
  const olderResp = await callRoute(olderCtx.routes, '/api/quick-ask/suggest', 'POST', {
    sessionId: 'sug-3', turn: 1, session: { provider: 'p', model: 'm' },
  })
  check('an older turn gets no fresh suggestions', (await olderResp.json()).items.length === 0)
  check('an older turn never calls the model', olderCtx.streamed.length === 0)

  const badSuggest = await callRoute(suggestCtx.routes, '/api/quick-ask/suggest', 'POST', { sessionId: '', turn: 1 })
  check('suggest needs a sessionId', badSuggest.status === 400, String(badSuggest.status))

  const offSaved = await callRoute(routes, '/api/quick-ask/settings', 'POST', { provider: '', model: '', suggestions: false })
  check('settings carry the suggestions switch', (await offSaved.json()).suggestions === false)
  const offResp = await callRoute(suggestCtx.routes, '/api/quick-ask/suggest', 'POST', {
    sessionId: 'sug-4', turn: 1, session: { provider: 'p', model: 'm' },
  })
  check('switching suggestions off yields nothing', (await offResp.json()).items.length === 0)
  await callRoute(routes, '/api/quick-ask/settings', 'POST', { provider: '', model: '', suggestions: true })

  // ---- 判卷 ----
  const quizAsk = await callRoute(routes, '/api/quick-ask/ask', 'POST', {
    scope: 'quiz',
    quote: '这是那段回答：状态隔离靠的是每次请求重建上下文。',
    question: '它为什么这么设计？',
    messages: [{ role: 'user', text: '因为要隔离状态，避免串味。' }],
  })
  check('quiz ask succeeds', quizAsk.status === 200, String(quizAsk.status))
  await quizAsk.text()
  const quizUpstream = streamed.at(-1)
  const quizSystem = quizUpstream.messages[0].content[0].text
  check('quiz prompt is a grader', quizSystem.includes('判卷人'))
  check('quiz grades the answer, not the person', quizSystem.includes('对 / 半对 / 不对') && !quizSystem.includes('半懂'))
  check('quiz never scolds a blank answer', quizSystem.includes('你放弃了'))
  check('quiz prompt carries the answer', quizSystem.includes('状态隔离靠的是每次请求重建上下文'))
  check('quiz prompt carries the question', quizSystem.includes('它为什么这么设计？'))
  check('quiz answer reaches messages', quizUpstream.messages[1].content[0].text === '因为要隔离状态，避免串味。')

  const quizNoQuestion = await callRoute(routes, '/api/quick-ask/ask', 'POST', {
    scope: 'quiz', quote: 'q', messages: [{ role: 'user', text: 'a' }],
  })
  check('quiz needs a question', quizNoQuestion.status === 400, String(quizNoQuestion.status))
  const quizNoQuote = await callRoute(routes, '/api/quick-ask/ask', 'POST', {
    scope: 'quiz', question: 'q', messages: [{ role: 'user', text: 'a' }],
  })
  check('quiz needs the answer as quote', quizNoQuote.status === 400, String(quizNoQuote.status))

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

  // ---- prompt 设置：可查看、可修改、可恢复默认 ----
  const beforePrompts = await (await callRoute(routes, '/api/quick-ask/settings', 'GET')).json()
  check('settings expose four prompts', ['answer', 'session', 'suggest', 'quiz'].every((key) => typeof beforePrompts.prompts?.[key] === 'string'))
  check('settings expose prompt defaults', beforePrompts.promptDefaults?.answer === beforePrompts.prompts.answer)
  check('prompt defaults are the shipped instruction', beforePrompts.prompts.answer.includes('即问即答的助手'))

  const customPrompts = {
    answer: 'CUSTOM_ANSWER_PROMPT',
    session: 'CUSTOM_SESSION_PROMPT',
    suggest: 'CUSTOM_SUGGEST_PROMPT',
    quiz: 'CUSTOM_QUIZ_PROMPT',
  }
  const promptSaved = await callRoute(routes, '/api/quick-ask/settings', 'POST', {
    provider: 'fixed-p', model: 'fixed-m', prompts: customPrompts,
  })
  check('prompt settings saved', promptSaved.status === 200)
  const afterPrompts = await (await callRoute(routes, '/api/quick-ask/settings', 'GET')).json()
  check('prompt overrides round trip', Object.keys(customPrompts).every((key) => afterPrompts.prompts[key] === customPrompts[key]))

  const promptAsk = await callRoute(routes, '/api/quick-ask/ask', 'POST', {
    quote: 'q', messages: [{ role: 'user', text: 'q' }],
  })
  await promptAsk.text()
  check('custom answer prompt reaches the model', streamed.at(-1).messages[0].content[0].text.startsWith('CUSTOM_ANSWER_PROMPT'))

  const promptQuiz = await callRoute(routes, '/api/quick-ask/ask', 'POST', {
    scope: 'quiz', quote: 'q', question: '题目', messages: [{ role: 'user', text: 'a' }],
  })
  await promptQuiz.text()
  check('custom quiz prompt reaches the model', streamed.at(-1).messages[0].content[0].text.startsWith('CUSTOM_QUIZ_PROMPT'))

  const promptSuggest = await callRoute(suggestCtx.routes, '/api/quick-ask/suggest', 'POST', {
    sessionId: 'sug-prompt', turn: 1, session: { provider: 'p', model: 'm' },
  })
  await promptSuggest.json()
  check('custom suggestion prompt reaches the model', suggestCtx.streamed.at(-1)?.messages[0].content[0].text.startsWith('CUSTOM_SUGGEST_PROMPT'))

  const blankPrompts = await callRoute(routes, '/api/quick-ask/settings', 'POST', {
    provider: 'fixed-p', model: 'fixed-m', prompts: { answer: '   ' },
  })
  const blankRead = await (await callRoute(routes, '/api/quick-ask/settings', 'GET')).json()
  check('blank prompt falls back to default', blankRead.prompts.answer === blankRead.promptDefaults.answer)
  check('reset settings accepted', blankPrompts.status === 200)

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
