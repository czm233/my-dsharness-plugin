import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

let failures = 0
function check(name, condition, detail) {
  if (condition) {
    console.log(`ok   ${name}`)
    return
  }
  failures += 1
  console.log(`FAIL ${name}${detail === undefined ? '' : `\n     ${detail}`}`)
}

const home = mkdtempSync(join(tmpdir(), 'live-summary-home-'))
process.env.HOME = home

const ticks = []
const realSetInterval = globalThis.setInterval
globalThis.setInterval = (fn) => { ticks.push(fn); return 0 }
const mod = await import(pathToFileURL(join(process.cwd(), 'live-summary/index.js')).href)

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

const eventsById = new Map()
const llmCallsLog = []
let llmCalls = 0
let llmReply = '{"now":"正在跑测试","done":["改完重试逻辑"],"block":""}'
let llmFail = null

const routes = new Map()
const handlers = new Map()

const ctx = {
  inject(services, callback) {
    if (services.includes('connection')) {
      callback({
        effect: (fn) => { fn(); return () => {} },
        connection: { fetch: { register(spec) { routes.set(spec.path, spec); return () => {} } } },
      })
    }
  },
  effect: (fn) => { fn(); return () => {} },
  on: (name, fn) => { handlers.set(name, fn) },
  get(name) {
    if (name === 'sessionQuery') {
      return {
        readSession: async (id) => {
          const events = eventsById.get(id)
          if (events === undefined) throw new Error('missing session')
          return { events }
        },
      }
    }
    if (name === 'sessionTitle') return { get: () => ({ title: '测试会话' }) }
    if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'p-default', model: 'm-default' }) }
    if (name === 'llm') {
      return {
        stream(request) {
          llmCalls += 1
          llmCallsLog.push(JSON.stringify(request?.messages ?? []))
          async function* generate() {
            if (llmFail !== null) throw new Error(llmFail)
            yield { type: 'text-delta', text: '```json\n' }
            yield { type: 'text-delta', text: llmReply }
            yield { type: 'text-delta', text: '\n```' }
            yield { type: 'finish', reason: { kind: 'ok' } }
          }
          return generate()
        },
      }
    }
    return undefined
  },
}

mod.apply(ctx)
globalThis.setInterval = realSetInterval

async function settle(rounds = 40) {
  for (let index = 0; index < rounds; index += 1) {
    for (const tick of ticks) tick()
    await sleep(2)
  }
}

async function advance(waitMs) {
  await sleep(waitMs)
  await settle()
}

const post = (path, body) => new Request(`http://127.0.0.1${path}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

const getState = async (id, extra = '') => {
  const response = await routes.get('/api/live-summary/state').fetch(new Request(`http://127.0.0.1/api/live-summary/state?session=${id}${extra}`))
  return response.json()
}

const userEvent = (text, seq = 1) => ({
  type: 'user/message', seq, surfaceOp: 'append',
  data: { content: [{ type: 'text', text }], source: { kind: 'user' } },
})
const turnStart = (seq, time = Date.now()) => ({ type: 'turn/start', seq, time, data: { turn: 1 } })
const turnEnd = (seq) => ({ type: 'turn/end', seq, time: Date.now(), data: { turn: 1 } })
const assistantEvent = (text, seq) => ({
  type: 'assistant/message', seq, surfaceOp: 'append',
  data: { message: { role: 'assistant', content: [{ type: 'text', text }] } },
})
eventsById.set('s2', [
  userEvent('自动总结测试', 1),
  turnStart(2, Date.now() - 61_000),
  assistantEvent('正在跑一个超过一分钟的任务', 3),
])

check('routes registered', ['state', 'enable', 'disable', 'refresh', 'settings', 'log'].every((name) => routes.has(`/api/live-summary/${name}`)))
check('state is off before enabling', (await getState('s1')).enabled === false)

eventsById.set('s1', [userEvent('修一下登录重试'), turnStart(2), assistantEvent('先看登录代码', 3)])
const enable = await routes.get('/api/live-summary/enable').fetch(post('/api/live-summary/enable', { sessionId: 's1' }))
const enabled = await enable.json()
check('enable returns a live record', enabled.enabled === true && enabled.loading === false)
check('enable already carries the first summary', enabled.now === '正在跑测试', JSON.stringify(enabled))

await settle()
const seeded = await getState('s1')
await advance(1600)
check('seed sees the running turn', seeded.running === true, JSON.stringify(seeded))
check('seed names the task', seeded.task === '修一下登录重试', seeded.task)

check('a summary call happened', llmCalls >= 1, String(llmCalls))
const first = await getState('s1')
check('summary is parsed into three fields', first.now === '正在跑测试' && first.done.length === 1 && first.block === '')
check('next refresh is scheduled', first.nextAt > first.updatedAt)
check('countdown data is exported', first.interval === 30000)

eventsById.set('s1', [userEvent('修一下登录重试'), turnStart(2), assistantEvent('先看登录代码', 3), turnEnd(4)])
handlers.get('session/event')({ header: { id: 's1' } }, { type: 'turn/end', seq: 4 })
await settle()
const finished = await getState('s1')
check('turn end flips the card to idle', finished.running === false)
check('a finished turn makes one last refresh', finished.nextAt === 0 && finished.updatedAt > 0)

const before = llmCalls
await settle()
check('idle sessions cost nothing', llmCalls === before, `${before} -> ${llmCalls}`)

const refresh = await routes.get('/api/live-summary/refresh').fetch(post('/api/live-summary/refresh', { sessionId: 's1' }))
check('manual refresh answers with state', (await refresh.json()).enabled === true)
await settle()
check('manual refresh calls the model', llmCalls === before + 1, `${before} -> ${llmCalls}`)

llmReply = '不是 JSON'
const broken = await routes.get('/api/live-summary/refresh').fetch(post('/api/live-summary/refresh', { sessionId: 's1' }))
check('refresh answers while busy', (await broken.json()).enabled === true)
await settle()
const brokenState = await getState('s1')
check('a bad reply surfaces as an error', String(brokenState.error).includes('格式'), String(brokenState.error))
check('the last good summary is kept', brokenState.now === '正在跑测试')

llmFail = '模型超时'
await routes.get('/api/live-summary/refresh').fetch(post('/api/live-summary/refresh', { sessionId: 's1' }))
await settle()
check('model failures surface as an error', String((await getState('s1')).error).includes('模型超时'))

llmFail = null
llmReply = '{"now":"回到正常","done":[],"block":"等确认"}'
await routes.get('/api/live-summary/refresh').fetch(post('/api/live-summary/refresh', { sessionId: 's1' }))
await settle()
const recovered = await getState('s1')
check('a later success clears the error', recovered.error === null && recovered.now === '回到正常')
check('the block field is carried through', recovered.block === '等确认')

const settingsPost = await routes.get('/api/live-summary/settings').fetch(new Request('http://127.0.0.1/api/live-summary/settings', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ provider: 'p-fixed', model: 'm-fixed' }),
}))
const settings = await settingsPost.json()
check('settings round-trip', settings.provider === 'p-fixed' && settings.model === 'm-fixed')

const promptRead = await (await routes.get('/api/live-summary/settings').fetch(new Request('http://127.0.0.1/api/live-summary/settings'))).json()
check('settings expose the summary prompt', typeof promptRead.prompt === 'string' && promptRead.prompt.includes('用三句话汇报'))
check('settings expose the prompt default', promptRead.promptDefault === promptRead.prompt)

await (await routes.get('/api/live-summary/settings').fetch(new Request('http://127.0.0.1/api/live-summary/settings', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ provider: 'p-fixed', model: 'm-fixed', prompt: 'CUSTOM_LIVE_SUMMARY_PROMPT' }),
}))).json()
const promptSaved = await (await routes.get('/api/live-summary/settings').fetch(new Request('http://127.0.0.1/api/live-summary/settings'))).json()
check('prompt setting round-trips', promptSaved.prompt === 'CUSTOM_LIVE_SUMMARY_PROMPT')
await routes.get('/api/live-summary/refresh').fetch(post('/api/live-summary/refresh', { sessionId: 's1' }))
await settle()
check('custom summary prompt reaches the model', llmCallsLog.at(-1).includes('CUSTOM_LIVE_SUMMARY_PROMPT'))

await (await routes.get('/api/live-summary/settings').fetch(new Request('http://127.0.0.1/api/live-summary/settings', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ provider: 'p-fixed', model: 'm-fixed', prompt: '' }),
}))).json()
const promptReset = await (await routes.get('/api/live-summary/settings').fetch(new Request('http://127.0.0.1/api/live-summary/settings'))).json()
check('blank prompt falls back to the default', promptReset.prompt === promptReset.promptDefault)

const disabled = await routes.get('/api/live-summary/disable').fetch(post('/api/live-summary/disable', { sessionId: 's1' }))
check('disable answers off', (await disabled.json()).enabled === false)
check('state is off after disable', (await getState('s1')).enabled === false)

const callsAfter = llmCalls
await settle()
check('disabled sessions stop refreshing', llmCalls === callsAfter)

const autoCalls = llmCalls
handlers.get('session/event')({ header: { id: 's2' } }, turnStart(4))
await settle()
check('a fresh turn does not auto-enable', (await getState('s2')).enabled === false)

handlers.get('session/event')({ header: { id: 's2' } }, turnStart(5, Date.now() - 61_000))
await settle()
check('a turn over a minute auto-enables the summary', (await getState('s2')).enabled === true)
check('auto-enable starts a summary', llmCalls > autoCalls)

await routes.get('/api/live-summary/disable').fetch(post('/api/live-summary/disable', { sessionId: 's2' }))
await settle()
check('a manual off is not undone in the same turn', (await getState('s2')).enabled === false)

handlers.get('session/event')({ header: { id: 's2' } }, turnEnd(6))
handlers.get('session/event')({ header: { id: 's2' } }, turnStart(7, Date.now() - 61_000))
await settle()
check('the next long turn auto-enables again', (await getState('s2')).enabled === true)

handlers.get('session/event')({ header: { id: 's3' } }, turnStart(8, Date.now() - 30_000))
handlers.get('session/event')({ header: { id: 's3' } }, turnEnd(9))
await settle()
check('a turn that ends before the minute stays off', (await getState('s3')).enabled === false)

handlers.get('session/event')({ header: { id: 'sub', origin: 'subagent' } }, turnStart(10, Date.now() - 61_000))
await settle()
check('subagent turns do not auto-enable', (await getState('sub')).enabled === false)

/* --- diagrams --- */
eventsById.set('sv', [userEvent('把图接进实时总结', 1), turnStart(2), assistantEvent('正在接图', 3)])
llmReply = '{"now":"在接图","done":["定好图型"],"block":"","viz":{"kind":"flow","steps":[{"label":"定图型","state":"done"},{"label":"接渲染","state":"active"}],"branch":{"after":1,"label":"失败","node":{"label":"回修","state":"pending"}}}}'
await routes.get('/api/live-summary/enable').fetch(post('/api/live-summary/enable', { sessionId: 'sv' }))
await settle()
const drawn = await getState('sv')
check('a diagram reaches the client', drawn.viz !== null && drawn.viz.kind === 'flow', JSON.stringify(drawn.viz))
check('diagram rows carry their state', drawn.viz.steps.length === 2 && drawn.viz.steps[1].state === 'active')
check('diagram branch is kept', drawn.viz.branch !== undefined && drawn.viz.branch.after === 1)

await routes.get('/api/live-summary/refresh').fetch(post('/api/live-summary/refresh', { sessionId: 'sv' }))
await settle()
const hintPrompt = llmCallsLog[llmCallsLog.length - 1] ?? ''
check('the next round asks for the same kind', hintPrompt.includes('上一轮的图类型是 flow'), hintPrompt.slice(0, 120))

llmReply = '{"now":"在接图","done":[],"block":""}'
await routes.get('/api/live-summary/refresh').fetch(post('/api/live-summary/refresh', { sessionId: 'sv' }))
await settle()
check('a reply without a diagram clears it', (await getState('sv')).viz === null)

eventsById.set('sv', [userEvent('换成另一个任务', 9), turnStart(10), assistantEvent('开始', 11)])
llmReply = '{"now":"新任务","done":[],"block":""}'
await routes.get('/api/live-summary/refresh').fetch(post('/api/live-summary/refresh', { sessionId: 'sv' }))
await settle()
const freshPrompt = llmCallsLog[llmCallsLog.length - 1] ?? ''
check('a new task is not pinned to the old kind', !freshPrompt.includes('上一轮的图类型'), freshPrompt.slice(0, 120))

/* --- the chosen kind survives a host restart --- */
eventsById.set('sk', [userEvent('把分叉画出来', 1), turnStart(2), assistantEvent('领先 44 / 落后 10', 3)])
llmReply = '{"now":"分叉中","done":[],"block":"","viz":{"kind":"git","branches":[{"name":"main","commits":[{},{}],"ahead":44},{"name":"origin/main","commits":[{}],"ahead":10}]}}'
await routes.get('/api/live-summary/enable').fetch(post('/api/live-summary/enable', { sessionId: 'sk' }))
await settle()
const divergedState = await getState('sk')
check('git ahead reaches the state', divergedState.viz?.branches?.[0]?.ahead === 44 && divergedState.viz?.branches?.[1]?.ahead === 10)

let persisted = null
try { persisted = JSON.parse(readFileSync(join(home, 'Library', 'Application Support', 'dsh-live-summary', 'enabled.json'), 'utf8')) } catch {}
check('the chosen kind is written to disk', persisted?.locks?.sk?.kind === 'git' && persisted?.locks?.sk?.task === '把分叉画出来', JSON.stringify(persisted?.locks))

ticks.length = 0
globalThis.setInterval = (fn) => { ticks.push(fn); return 0 }
mod.apply(ctx)
globalThis.setInterval = realSetInterval
await routes.get('/api/live-summary/refresh').fetch(post('/api/live-summary/refresh', { sessionId: 'sk' }))
await settle()
const afterRestart = llmCallsLog[llmCallsLog.length - 1] ?? ''
check('after a restart the same kind is still requested', afterRestart.includes('上一轮的图类型是 git'), afterRestart.slice(0, 160))

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
process.exit(0)
