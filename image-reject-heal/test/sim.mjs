/**
 * image-reject-heal · 离线模拟测试
 *
 * 用假的 session/ctx 把内核的 agent/request-error 瀑布接进来，验证：
 *   1. 图片类 400 → 从"最近一张图所在的人发消息"切到末尾，返回 retry；
 *   2. 表面上没有图 → 不动手；
 *   3. 纯文字 400 / 5xx → 不动手；
 *   4. 同轮超过上限 → 交回内核；
 *   5. 最新一张图就在最后一条人发消息里 → 就切那一条。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

process.env.DSH_HOME = await mkdtemp(path.join(tmpdir(), 'irh-test-'))

const { apply, isImageRejection, planHeal, MAX_HEALS_PER_TURN, HINT_TEXT } = await import('../index.mjs')

const GATEWAY_400 = '400 data: {"error":{"code":"data_inspection_failed","message":"Input image data may contain inappropriate content."}}'

/** 造一个假会话：events 按 seq 递增，surface 是当前表面节点。 */
function fakeSession(events) {
  const bySeq = new Map(events.map((event) => [event.seq, event]))
  const appends = []
  const session = {
    id: 'session-test',
    surface: { nodes: events.map((event) => event.seq) },
    eventAt: (seq) => bySeq.get(seq),
    deriveEventMessage: (event) => event.data?.message ?? event.data,
    append: (type, data, opts) => {
      appends.push({ type, data, opts })
      return { seq: 999 }
    },
    appends,
  }
  return session
}

/** 造一个假 ctx：捕获 request-error 监听器。 */
function fakeCtx() {
  const listeners = []
  const ctx = {
    on: (event, handler) => {
      if (event === 'agent/request-error') listeners.push(handler)
      return () => {}
    },
  }
  return { ctx, listeners }
}

const human = (seq, content) => ({
  seq,
  type: 'user/message',
  data: { id: `m${seq}`, role: 'user', source: { kind: 'user' }, content },
})
const toolResult = (seq, content) => ({
  seq,
  type: 'tool/result',
  data: { callId: `c${seq}`, message: { role: 'tool', content } },
})
const assistant = (seq) => ({
  seq,
  type: 'assistant/message',
  data: { message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } },
})

const text = (value) => [{ type: 'text', text: value }]
const image = () => [{ type: 'image', attachment: { attachmentId: 'sha256:abc', mediaType: 'image/jpeg' } }]

/** 跑一次 request-error 瀑布。 */
async function fire(listener, session, failure, turn = 1) {
  let downstreamCalled = 0
  const next = () => {
    downstreamCalled += 1
    return { kind: 'fail' }
  }
  const result = await listener({ agent: { session }, turn, failure, signal: { aborted: false } }, next)
  return { result, downstreamCalled }
}

test('图片类 400：从最近一张图所在的人发消息切到末尾并重试', async () => {
  const events = [
    human(1, text('第一轮')),
    assistant(2),
    human(3, [...text('你看这个'), ...image()]), // 本轮起点，带图
    assistant(4),
    toolResult(5, [...text('截图'), ...image()]), // 最近一张图
    assistant(6),
  ]
  const session = fakeSession(events)
  const { ctx, listeners } = fakeCtx()
  apply(ctx)
  assert.equal(listeners.length, 1)

  const { result, downstreamCalled } = await fire(listeners[0], session, {
    code: 'INVALID_REQUEST',
    message: GATEWAY_400,
  })

  assert.deepEqual(result, { kind: 'retry' })
  assert.equal(downstreamCalled, 0)
  assert.equal(session.appends.length, 1)
  const [append] = session.appends
  assert.equal(append.type, 'user/message')
  assert.equal(append.data.content[0].text, HINT_TEXT)
  assert.equal(append.data.source.kind, 'image-reject-heal')
  assert.equal(append.opts.surfaceOp.op, 'replace')
  // 切点 = seq 3 的人发消息（不是 seq 5 的工具结果，避免切断工具调用配对）
  assert.equal(append.opts.surfaceOp.startSeq, 3)
  assert.equal(append.opts.surfaceOp.endSeq, 6)
  assert.deepEqual(append.opts.sourceEventSeqs, [3, 4, 5, 6])
})

test('表面上没有图：不动手', async () => {
  const session = fakeSession([human(1, text('只有文字')), assistant(2)])
  const { ctx, listeners } = fakeCtx()
  apply(ctx)
  const { result, downstreamCalled } = await fire(listeners[0], session, {
    code: 'INVALID_REQUEST',
    message: GATEWAY_400,
  })
  assert.deepEqual(result, { kind: 'fail' })
  assert.equal(downstreamCalled, 1)
  assert.equal(session.appends.length, 0)
})

test('纯文字 400：不动手', async () => {
  const session = fakeSession([human(1, [...text('带图'), ...image()]), assistant(2)])
  const { ctx, listeners } = fakeCtx()
  apply(ctx)
  const { result, downstreamCalled } = await fire(listeners[0], session, {
    code: 'INVALID_REQUEST',
    message: '400 invalid_request_error: unknown field "foo"',
  })
  assert.deepEqual(result, { kind: 'fail' })
  assert.equal(downstreamCalled, 1)
  assert.equal(session.appends.length, 0)
})

test('5xx / 限流：不动手', async () => {
  const session = fakeSession([human(1, [...text('带图'), ...image()]), assistant(2)])
  const { ctx, listeners } = fakeCtx()
  apply(ctx)
  for (const failure of [{ code: 'SERVER', message: GATEWAY_400 }, { code: 'RATE_LIMIT', message: GATEWAY_400 }]) {
    const { result, downstreamCalled } = await fire(listeners[0], session, failure)
    assert.deepEqual(result, { kind: 'fail' })
    assert.equal(downstreamCalled, 1)
  }
  assert.equal(session.appends.length, 0)
})

test('同一轮超过上限：交回内核，不连环删', async () => {
  const session = fakeSession([human(1, [...text('a'), ...image()]), assistant(2)])
  const { ctx, listeners } = fakeCtx()
  apply(ctx)
  const failure = { code: 'INVALID_REQUEST', message: GATEWAY_400 }
  for (let i = 0; i < MAX_HEALS_PER_TURN; i += 1) {
    const { result } = await fire(listeners[0], session, failure, 7)
    assert.deepEqual(result, { kind: 'retry' })
  }
  const { result, downstreamCalled } = await fire(listeners[0], session, failure, 7)
  assert.deepEqual(result, { kind: 'fail' })
  assert.equal(downstreamCalled, 1)
  assert.equal(session.appends.length, MAX_HEALS_PER_TURN)
})

test('最新一张图就在最后一条人发消息里：切那一条到末尾', async () => {
  const session = fakeSession([
    human(1, text('第一轮')),
    assistant(2),
    human(3, [...text('看这张'), ...image()]),
  ])
  const { ctx, listeners } = fakeCtx()
  apply(ctx)
  const { result } = await fire(listeners[0], session, { code: 'INVALID_REQUEST', message: GATEWAY_400 })
  assert.deepEqual(result, { kind: 'retry' })
  const [append] = session.appends
  assert.equal(append.opts.surfaceOp.startSeq, 3)
  assert.equal(append.opts.surfaceOp.endSeq, 3)
})

test('已被省略的图不算：不动手', async () => {
  const offloaded = [{ type: 'image', offloaded: true, attachment: { attachmentId: 'sha256:abc' } }]
  const session = fakeSession([human(1, [...text('带图'), ...offloaded]), assistant(2)])
  const { ctx, listeners } = fakeCtx()
  apply(ctx)
  const { result } = await fire(listeners[0], session, { code: 'INVALID_REQUEST', message: GATEWAY_400 })
  assert.deepEqual(result, { kind: 'fail' })
  assert.equal(session.appends.length, 0)
})

test('判定函数：只认 400 + 明确提到图片', () => {
  assert.equal(isImageRejection({ code: 'INVALID_REQUEST', message: GATEWAY_400 }), true)
  assert.equal(isImageRejection({ code: 'INVALID_REQUEST', message: '400 输入图片含不当内容' }), true)
  assert.equal(isImageRejection({ code: 'INVALID_REQUEST', message: '400 bad request' }), false)
  assert.equal(isImageRejection({ code: 'SERVER', message: GATEWAY_400 }), false)
  assert.equal(isImageRejection(undefined), false)
})

test('planHeal：没有图返回 null', () => {
  const events = [human(1, text('a')), assistant(2)]
  const bySeq = new Map(events.map((event) => [event.seq, event]))
  const plan = planHeal(
    events.map((event) => event.seq),
    (seq) => bySeq.get(seq),
    (event) => event.data?.message ?? event.data,
  )
  assert.equal(plan, null)
})
test('图在旧轮、本轮又有新消息：留下本轮那句，只切到它之前', async () => {
  const events = [
    human(1, text('更早的对话')),
    assistant(2),
    human(3, [...text('看这张'), ...image()]), // 带毒图的那一轮
    assistant(4),
    toolResult(5, [...text('截图'), ...image()]), // 最近一张图（旧轮）
    assistant(6),
    human(7, text('继续问个别的')), // 本轮刚发的那句，不带图
  ]
  const session = fakeSession(events)
  const { ctx, listeners } = fakeCtx()
  apply(ctx)
  const { result } = await fire(listeners[0], session, { code: 'INVALID_REQUEST', message: GATEWAY_400 }, 9)
  assert.deepEqual(result, { kind: 'retry' })
  const [append] = session.appends
  assert.equal(append.opts.surfaceOp.startSeq, 3)
  assert.equal(append.opts.surfaceOp.endSeq, 6, '切到本轮消息之前，留下的那句还在表面上')
  assert.deepEqual(append.opts.sourceEventSeqs, [3, 4, 5, 6])
})

test('本轮那句话本身就是毒图：连它一起切掉', async () => {
  const events = [
    human(1, text('更早的对话')),
    assistant(2),
    human(3, [...text('看这张'), ...image()]),
  ]
  const session = fakeSession(events)
  const { ctx, listeners } = fakeCtx()
  apply(ctx)
  const { result } = await fire(listeners[0], session, { code: 'INVALID_REQUEST', message: GATEWAY_400 })
  assert.deepEqual(result, { kind: 'retry' })
  const [append] = session.appends
  assert.equal(append.opts.surfaceOp.startSeq, 3)
  assert.equal(append.opts.surfaceOp.endSeq, 3)
})
