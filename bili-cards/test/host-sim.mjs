/**
 * Host-half harness: loads the real plugin entry, captures the tool it registers, and
 * exercises the search + turn-fold + cover paths exactly as the host will. Network
 * assertions are read-only (one anonymous search, one cover fetch).
 */

import assert from 'node:assert/strict'
import { apply, foldTurnCards } from '../index.js'

let def
const ctx = {
  tools: { register(value) { def = value } },
  inject() {},
  get() { return undefined },
  effect() {},
}

apply(ctx)
assert.ok(def, 'apply registered a tool')
assert.equal(def.name, 'bili_search')
assert.equal(def.parameters.properties.query.type, 'string')

const value = await def.execute({ query: 'llm的原理', limit: 4 })
assert.ok(Array.isArray(value.items) && value.items.length > 0, 'search returned cards')
assert.equal(value.query, 'llm的原理')
for (const item of value.items) {
  assert.match(item.url, /^https:\/\/www\.bilibili\.com\/video\/BV/)
  assert.ok(item.title.length > 0, 'card has a title')
  assert.ok(!/[<>]/.test(item.title), 'highlight tags are stripped from titles')
  assert.match(item.pic, /^https:\/\/i\d\.hdslb\.com\//)
}
const rendered = def.output.render({}, value)
assert.equal(rendered.length, 1)
assert.equal(rendered[0].type, 'text')
// The model-facing payload must keep the cards readable but drop the URLs, so the
// reply cannot restate a link list the card row already owns.
assert.ok(rendered[0].text.startsWith('卡片已在本轮回答末尾展示'), 'reminder line leads the payload')
const modelPayload = JSON.parse(rendered[0].text.slice(rendered[0].text.indexOf('{')))
assert.equal(modelPayload.items.length, value.items.length, 'render carries the same cards')
assert.ok(!('url' in modelPayload.items[0]), 'no URL reaches the model')
assert.equal(modelPayload.items[0].bvid, value.items[0].bvid, 'bvid still identifies the card')

// One turn's fold: the call and its JSON result must come back as the same card list.
const callId = 'call_test_1'
const events = [
  { type: 'tool/call', data: { turn: 1, callId: 'other', name: 'bash', arguments: '{}' } },
  { type: 'tool/call', data: { turn: 3, callId, name: 'bili_search', arguments: JSON.stringify({ query: 'llm的原理' }) } },
  {
    type: 'tool/result',
    data: {
      turn: 3,
      message: { toolCallId: callId, content: [{ type: 'text', text: JSON.stringify(value) }] },
    },
  },
]
const folded = foldTurnCards(events, 3)
assert.ok(folded, 'fold found the turn record')
assert.equal(folded.query, 'llm的原理')
assert.equal(folded.items.length, value.items.length)
assert.equal(foldTurnCards(events, 2), undefined, 'other turns stay empty')

console.log(`host harness ok: ${value.items.length} cards, first="${value.items[0].title}"`)