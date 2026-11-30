import test from 'node:test'
import assert from 'node:assert/strict'
import { compileTriggers, textOf, userTexts, triggered, DEFAULT_TRIGGERS } from '../index.js'

const patterns = compileTriggers(DEFAULT_TRIGGERS)

test('correction wording triggers, ordinary questions do not', () => {
  assert.equal(triggered(['你为什么没有触发这个钩子'], patterns), false)
  assert.equal(triggered(['我还是没懂'], patterns), true)
  assert.equal(triggered(['是我敲的？'], patterns), false)
  assert.equal(triggered(['这个数据不对'], patterns), true)
  // “对不对” is a question tag, not a correction; “懂还是没懂” asks whether I understood.
  assert.equal(triggered(['我准备推送到云端并部署，对不对？'], patterns), false)
  assert.equal(triggered(['懂还是没懂？'], patterns), false)
  assert.equal(triggered(['错了，你应该说什么？'], patterns), true)
})

test('one bad pattern does not disable the rest', () => {
  const list = compileTriggers(['([', '错了'])
  assert.equal(list.length, 1)
  assert.equal(triggered(['你错了'], list), true)
})

test('only the user messages inside a turn are read, never injected context', () => {
  const events = [
    { type: 'turn/start', seq: 4, data: { turn: 1 } },
    { type: 'user/message', seq: 5, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '上一轮的错' }] } },
    { type: 'assistant/message', seq: 6, data: { turn: 1 } },
    { type: 'turn/start', seq: 7, data: { turn: 2 } },
    { type: 'user/message', seq: 8, data: { source: { kind: 'agent-instructions' }, content: [{ type: 'text', text: '系统指令' }] } },
    { type: 'user/message', seq: 9, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '这轮的问题' }] } },
    { type: 'assistant/message', seq: 10, data: { turn: 2 } },
  ]
  assert.deepEqual(userTexts(events, 2), ['这轮的问题'])
  assert.deepEqual(userTexts(events, 1), ['上一轮的错'])
  assert.deepEqual(userTexts(events, 3), [])
})

test('content joins text blocks only', () => {
  assert.equal(textOf([{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }]), 'a\nb')
  assert.equal(textOf('raw'), 'raw')
  assert.equal(textOf(undefined), '')
})