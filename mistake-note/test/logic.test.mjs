import test from 'node:test'
import assert from 'node:assert/strict'
import { assistantTexts, compileTriggers, strip, textOf, triggered, scanTurn, DEFAULT_TRIGGERS } from '../index.js'

const patterns = compileTriggers(DEFAULT_TRIGGERS)

test('an answer that admits a mistake triggers; a plain answer does not', () => {
  assert.equal(triggered(['这块我之前搞错了，已改成按 turn 边界取'], patterns), true)
  assert.equal(triggered(['插件已装好，宿主路由存活'], patterns), false)
  assert.equal(triggered(['我理解错了你的意思'], patterns), true)
  assert.equal(triggered(['这条路径没有权限'], patterns), false)
})

test('printing the note does not re-trigger the next scan', () => {
  const note = '对不起用户我刚刚犯错了'
  assert.equal(triggered([strip(`我是agent，${note}，下面正常回答`, note)], patterns), false)
  assert.equal(triggered([strip('我是agent，我答错了', note)], patterns), true)
})

test('one bad pattern does not disable the rest', () => {
  const list = compileTriggers(['([', '我错'])
  assert.equal(list.length, 1)
  assert.equal(triggered(['是我错了'], list), true)
})

test('only this turn’s answers are read, and reasoning is not wording', () => {
  const events = [
    { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: '上一轮我错了' }] } } },
    { type: 'assistant/message', data: { turn: 2, message: { content: [{ type: 'reasoning', text: '这里我错了' }, { type: 'text', text: '这轮正常' }] } } },
    { type: 'user/message', data: { turn: 2, content: [{ type: 'text', text: '我错了' }] } },
  ]
  assert.deepEqual(assistantTexts(events, 2), ['这轮正常'])
  assert.deepEqual(assistantTexts(events, 1), ['上一轮我错了'])
  assert.deepEqual(assistantTexts(events, 3), [])
  assert.equal(triggered(assistantTexts(events, 2), patterns), false)
})

test('content joins text blocks only', () => {
  assert.equal(textOf([{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }]), 'a\nb')
  assert.equal(textOf('raw'), 'raw')
  assert.equal(textOf(undefined), '')
})

test('scanTurn reads the live session snapshot for the closed turn', async () => {
  const events = [
    { type: 'assistant/message', data: { turn: 7, message: { content: [{ type: 'text', text: '是我搞错了，抱歉' }] } } },
    { type: 'turn/end', data: { turn: 7, reason: { kind: 'done' } } },
  ]
  const session = { id: 'session-test', snapshotEvents: () => events }
  const result = await scanTurn(session, 7)
  // The user-maintained note file exists on this machine; verdict must be true either way it reads.
  assert.equal(result.triggered, true)
  assert.ok(result.matched.includes('搞错'))
  const clean = await scanTurn({ id: 's', snapshotEvents: () => [
    { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: '一切正常' }] } } },
  ] }, 1)
  assert.equal(clean.triggered, false)
})