import test from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../index.js'
import { describeContent, lastUserInstruction } from '../extract.js'

const message = (seq, text, source = { kind: 'user' }, extra = []) => ({
  type: 'user/message',
  seq,
  time: 1_700_000_000_000 + seq,
  data: {
    source,
    content: text === null ? extra : [{ type: 'text', text }, ...extra],
  },
})

test('the newest user message wins', () => {
  const result = lastUserInstruction([
    message(1, 'first'),
    message(2, 'second'),
  ])
  assert.equal(result.empty, false)
  assert.equal(result.text, 'second')
  assert.equal(result.seq, 2)
})

test('a goal round injected after the user is not mistaken for the user', () => {
  const result = lastUserInstruction([
    message(1, '把登录页改成蓝色'),
    message(2, '<goal_round>\nObjective: "ship it"\nRound: 1/10\n</goal_round>', { kind: 'goal' }),
  ])
  assert.equal(result.empty, false)
  assert.equal(result.text, '把登录页改成蓝色')
})

test('a goal-only log has no user instruction', () => {
  const result = lastUserInstruction([
    message(1, '<goal_round>\nObjective: "ship it"\n</goal_round>', { kind: 'goal' }),
    message(2, '<goal_round>\nObjective: "ship it"\nRound: 2/10\n</goal_round>', { kind: 'goal' }),
  ])
  assert.deepEqual(result, { empty: true })
})

test('scheduled prompts, time context and notices are ignored', () => {
  const result = lastUserInstruction([
    message(1, '真正的指令'),
    message(2, '[SCHEDULE REMINDER] ...', { kind: 'schedule' }),
    message(3, '<system-reminder>Time sampled ...</system-reminder>', { kind: 'time-context' }),
    message(4, '[model changed]', { kind: 'model-selection' }),
    message(5, 'This is a checkpoint ...', { kind: 'compact-checkpoint' }),
  ])
  assert.equal(result.text, '真正的指令')
})

test('an image-only message reports the attachment kind', () => {
  const result = lastUserInstruction([
    message(1, null, { kind: 'user' }, [{ type: 'image', attachment: { attachmentId: 'sha256:x' } }]),
  ])
  assert.equal(result.empty, false)
  assert.equal(result.text, '')
  assert.equal(result.hasImage, true)
  assert.equal(result.hasFile, false)
})

test('text plus an image keeps the text', () => {
  const result = lastUserInstruction([
    message(1, '看图', { kind: 'user' }, [{ type: 'image', attachment: { attachmentId: 'sha256:x' } }]),
  ])
  assert.equal(result.text, '看图')
  assert.equal(result.hasImage, true)
})

test('a goal round mislabeled as user content is still skipped', () => {
  const result = lastUserInstruction([
    message(1, '上一句'),
    message(2, '<goal_round>\nObjective: "x"\n</goal_round>', { kind: 'user' }),
  ])
  assert.equal(result.text, '上一句')
})

test('content descriptions survive strings and unknown blocks', () => {
  assert.deepEqual(describeContent('  hi  '), { text: 'hi', hasImage: false, hasFile: false })
  assert.deepEqual(describeContent([{ type: 'reasoning', text: 'x' }, { type: 'file', attachment: {} }]), {
    text: '',
    hasImage: false,
    hasFile: true,
  })
  assert.deepEqual(lastUserInstruction(null), { empty: true })
})

test('the host route returns the extracted message', async () => {
  let handler = null
  const events = [message(1, 'hello'), message(2, '<goal_round>', { kind: 'goal' })]
  const ctx = {
    get: (name) => (name === 'sessionQuery' ? { readSession: async () => ({ events }) } : undefined),
    inject: (_names, fn) => fn(ctx),
    effect: (fn) => { fn() },
    connection: {
      fetch: {
        register: (route) => {
          handler = route.fetch
          return () => {}
        },
      },
    },
  }
  apply(ctx)
  assert.equal(typeof handler, 'function')
  const response = await handler({ url: 'http://localhost/api/last-instruction/get?session=s-1' })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), {
    empty: false,
    text: 'hello',
    hasImage: false,
    hasFile: false,
    time: 1_700_000_000_001,
    seq: 1,
  })
  const missing = await handler({ url: 'http://localhost/api/last-instruction/get' })
  assert.equal(missing.status, 400)
})
