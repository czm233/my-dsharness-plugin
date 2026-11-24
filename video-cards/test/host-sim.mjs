/**
 * Host-half harness: loads the real plugin entry, captures the tool it registers, and
 * exercises the search + turn-fold + cover paths exactly as the host will. One live
 * anonymous search proves the network adapter; everything else is offline and deterministic.
 */

import assert from 'node:assert/strict'
import { apply, capPerPlatform, classifyUrl, collectTurnSeeds, coverAsDataUrl, foldTurnCards, parseYouTubePage } from '../index.js'

let def
const ctx = {
  tools: { register(value) { def = value } },
  inject() {},
  get() { return undefined },
  effect() {},
}

apply(ctx)
assert.ok(def, 'apply registered a tool')
assert.equal(def.name, 'video_search')
assert.equal(def.parameters.properties.query.type, 'string')
assert.deepEqual(def.parameters.properties.platform.enum, ['all', 'bilibili', 'youtube', 'dailymotion', 'peertube', 'archive'])
assert.ok(!('limit' in def.parameters.properties), 'the tool has no display quota: the source decides')

/* ---------- live anonymous search (Bilibili only) ---------- */
const value = await def.execute({ query: 'llm的原理', platform: 'bilibili' })
assert.ok(Array.isArray(value.items) && value.items.length > 0, 'search returned cards')
assert.equal(value.query, 'llm的原理')
for (const item of value.items) {
  assert.equal(item.platform, 'bilibili')
  assert.match(item.id, /^BV/)
  assert.match(item.url, /^https:\/\/www\.bilibili\.com\/video\/BV/)
  assert.ok(item.title.length > 0, 'card has a title')
  assert.ok(item.title.length <= 120, 'card title stays readable')
  assert.ok(!/<\/?em>/.test(item.title), 'highlight tags are stripped from titles')
  assert.match(item.pic, /^https:\/\/i\d\.hdslb\.com\//)
}

/* ---------- live anonymous search: dailymotion / peertube / archive ---------- */
for (const platform of ['dailymotion', 'peertube', 'archive']) {
  const hit = await def.execute({ query: 'rag tutorial', platform })
  assert.ok(hit.items.length > 0, `${platform} returned cards`)
  for (const item of hit.items) {
    assert.equal(item.platform, platform, `${platform} cards stay on their own platform`)
    assert.ok(item.title.length > 0, `${platform} card has a title`)
    assert.match(item.url, /^https:\/\//, `${platform} card carries a page url`)
  }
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
assert.equal(modelPayload.items[0].id, value.items[0].id, 'id still identifies the card')

/* ---------- URL classification ---------- */
const cases = [
  ['https://www.bilibili.com/video/BV1xx411c7mD?p=2', 'bilibili', 'BV1xx411c7mD'],
  ['https://m.bilibili.com/video/av170001', 'bilibili', '170001'],
  ['https://youtu.be/dQw4w9WgXcQ', 'youtube', 'dQw4w9WgXcQ'],
  ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s', 'youtube', 'dQw4w9WgXcQ'],
  ['https://youtube.com/shorts/abcdefghijk', 'youtube', 'abcdefghijk'],
  ['https://vimeo.com/76979871', 'vimeo', '76979871'],
  ['https://dai.ly/x5gbrd', 'dailymotion', 'x5gbrd'],
  ['https://www.dailymotion.com/video/x5gbrd', 'dailymotion', 'x5gbrd'],
]
for (const [url, platform, id] of cases) {
  assert.deepEqual(classifyUrl(url), { platform, id }, `classify ${url}`)
}
assert.equal(classifyUrl('https://example.com/watch?v=123456789'), undefined, 'unknown hosts stay out')
assert.equal(classifyUrl('not a url'), undefined)
assert.deepEqual(classifyUrl('https://b23.tv/abc123'), { platform: 'bilibili', short: 'https://b23.tv/abc123' })
assert.deepEqual(classifyUrl('https://youtu.be/dQw4w9WgXcQ，讲得很清楚'), { platform: 'youtube', id: 'dQw4w9WgXcQ' }, 'CJK punctuation is not part of the id')
assert.deepEqual(classifyUrl('https://vimeo.com/76979871。'), { platform: 'vimeo', id: '76979871' })

/* ---------- YouTube page parse (fixture, no network) ---------- */
const fixture = '<html><script>var ytInitialData = {"contents":{"sectionListRenderer":{"contents":[{"itemSectionRenderer":{"contents":['
  + '{"videoRenderer":{"videoId":"abc12345678","title":{"runs":[{"text":"RAG 入门"}]},"ownerText":{"runs":[{"text":"某UP"}]},'
  + '"lengthText":{"simpleText":"12:34"},"viewCountText":{"simpleText":"1,234 views"},'
  + '"thumbnail":{"thumbnails":[{"url":"//i.ytimg.com/vi/abc12345678/hq720.jpg"}]}}},'
  + '{"videoRenderer":{"videoId":"def98765432","title":{"simpleText":"Second"},"ownerText":{"runs":[{"text":"Two"}]},'
  + '"thumbnail":{"thumbnails":[{"url":"https://i.ytimg.com/vi/def98765432/hq720.jpg"}]}}}'
  + ']}}]}}}};</script></html>'
const parsed = parseYouTubePage(fixture, 5)
assert.equal(parsed.length, 2)
assert.deepEqual(parsed.map((item) => item.id), ['abc12345678', 'def98765432'])
assert.equal(parsed[0].platform, 'youtube')
assert.equal(parsed[0].duration, '12:34')
assert.equal(parsed[0].play, 1234)
assert.equal(parsed[0].pic, 'https://i.ytimg.com/vi/abc12345678/hq720.jpg')
assert.equal(parsed[0].url, 'https://www.youtube.com/watch?v=abc12345678')

/* ---------- one turn: tool results + quoted links fold into one card list ---------- */
const callId = 'call_test_1'
const events = [
  { type: 'tool/call', data: { turn: 1, callId: 'other', name: 'bash', arguments: '{}' } },
  { type: 'tool/call', data: { turn: 3, callId, name: 'video_search', arguments: JSON.stringify({ query: 'llm的原理' }) } },
  {
    type: 'tool/result',
    data: { turn: 3, message: { toolCallId: callId, content: [{ type: 'text', text: rendered[0].text }] } },
  },
  {
    type: 'assistant/message',
    data: {
      turn: 3,
      message: {
        content: [{ type: 'text', text: `另外这两条也值得看：${value.items[0].url} 和 https://youtu.be/dQw4w9WgXcQ，讲得很清楚` }],
      },
    },
  },
  { type: 'assistant/message', data: { turn: 4, message: { content: [{ type: 'text', text: 'https://youtu.be/zzzzzzzzzzz' }] } } },
]
const seeds = collectTurnSeeds(events, 3)
assert.equal(seeds.length, value.items.length + 1, 'search cards plus one YouTube link')
// The quoted Bilibili URL is the same video as the first search card, so it must not reappear.
assert.equal(seeds.filter((seed) => seed.platform === 'bilibili').length, value.items.length)
assert.equal(seeds[seeds.length - 1].platform, 'youtube')
assert.equal(seeds[seeds.length - 1].id, 'dQw4w9WgXcQ')
assert.equal(collectTurnSeeds(events, 4).length, 1, 'other turns only see their own links')

const folded = foldTurnCards(events, 3)
assert.ok(folded, 'fold found the turn record')
assert.equal(folded.length, value.items.length)
assert.equal(folded[0].title, value.items[0].title)
assert.equal(foldTurnCards(events, 2), undefined, 'turns without videos stay empty')
assert.equal(foldTurnCards(events, 4), undefined, 'link-only turns are resolved by the RPC path, not the fold')

/* ---------- the card ceiling is per platform ---------- */
const crowd = [
  ...Array.from({ length: 15 }, (_, at) => ({ platform: 'bilibili', id: `BV${at}` })),
  ...Array.from({ length: 5 }, (_, at) => ({ platform: 'youtube', id: `yt${at}` })),
]
const capped = capPerPlatform(crowd)
assert.equal(capped.filter((seed) => seed.platform === 'bilibili').length, 15, 'a normal search is never truncated')
assert.equal(capped.filter((seed) => seed.platform === 'youtube').length, 5, 'youtube is untouched by the other row')
assert.equal(capped.length, 20, 'neither platform is starved by the other')
const flood = Array.from({ length: 140 }, (_, at) => ({ platform: 'bilibili', id: `BV${at}` }))
assert.equal(capPerPlatform(flood).length, 100, 'runaway turns still stop at the guard')

/* ---------- cover allowlist ---------- */
await assert.rejects(() => coverAsDataUrl('https://example.com/a.jpg'), /cover host not allowed/)
await assert.rejects(() => coverAsDataUrl('http://i0.hdslb.com/a.jpg'), /https/)

console.log(`host harness ok: ${value.items.length} cards, ${parsed.length} youtube fixtures, ${seeds.length} turn seeds`)