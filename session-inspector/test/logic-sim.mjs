// Gate for the Session Inspector: the folding rules, with no Host and no DOM.
// Run: node test/logic-sim.mjs

import assert from 'node:assert/strict'
import { applyEvent, createSession, evaluate, levelOf } from '../logic.js'

const T0 = 1_800_000_000_000

function feed(events, base = T0) {
  const state = createSession('s1')
  let at = base
  for (const event of events) {
    applyEvent(state, event, at)
    at += 1000
  }
  evaluate(state, at)
  return state
}

let callSeq = 0

function call(name, args) {
  callSeq += 1
  return { type: 'tool/call', data: { name, arguments: JSON.stringify(args), callId: `call_${callSeq}` } }
}

function result(text, isError = false, callId = `call_${callSeq}`) {
  return {
    type: 'tool/result',
    data: {
      message: {
        role: 'tool',
        toolCallId: callId,
        source: { kind: 'tool', callId },
        content: [{ type: 'text', text }],
        isError,
      },
    },
  }
}

function reasoning(text) {
  return { type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text }] } } }
}

const start = (turn = 1) => ({ type: 'turn/start', data: { turn } })
const codes = (state) => state.findings.map(item => item.code)

// --- one repeated command is the headline signal -----------------------------
{
  const state = feed([
    start(),
    ...Array.from({ length: 5 }, () => call('bash', { command: 'grep -rn foo src' })),
  ])
  assert.ok(codes(state).includes('repeat_tool'), 'five identical calls must repeat')
  assert.equal(state.findings.find(item => item.code === 'repeat_tool').level, 'watch')
}
{
  const state = feed([
    start(),
    ...Array.from({ length: 8 }, () => call('bash', { command: 'npm test' })),
  ])
  assert.equal(state.findings.find(item => item.code === 'repeat_tool').level, 'alert', 'eight identical calls escalate')
}

// --- same call, same answer: the clearest sign of standing still ------------
{
  const state = feed([
    start(),
    call('bash', { command: 'grep -n token src' }), result('no matches'),
    call('bash', { command: 'grep -n token src' }), result('no matches'),
    call('bash', { command: 'grep -n token src' }), result('no matches'),
  ])
  const noGain = state.findings.find(item => item.code === 'repeat_no_gain')
  assert.ok(noGain, 'three identical calls with identical answers')
  assert.equal(state.findings.some(item => item.code === 'repeat_tool'), false, 'no-gain replaces the plain repeat')
}

// --- the same file rewritten over and over -----------------------------------
{
  const state = feed([
    start(),
    call('edit', { file_path: 'src/a.ts', old_string: 'x', new_string: 'y' }),
    call('edit', { file_path: 'src/a.ts', old_string: 'y', new_string: 'x' }),
    call('edit', { file_path: 'src/a.ts', old_string: 'x', new_string: 'z' }),
    call('edit', { file_path: 'src/a.ts', old_string: 'z', new_string: 'y' }),
  ])
  assert.ok(codes(state).includes('same_file'), 'four edits on one file is a loop')
}

// --- consecutive failures -----------------------------------------------------
{
  const state = feed([
    start(),
    call('bash', { command: 'make' }), result('boom', true),
    call('bash', { command: 'make -j' }), result('boom', true),
    call('bash', { command: 'make clean' }), result('boom', true),
  ])
  assert.ok(codes(state).includes('error_streak'), 'three failures in a row')
}

// --- identical results --------------------------------------------------------
{
  const state = feed([
    start(),
    call('read', { file_path: 'a.ts' }), result('same body'),
    call('read', { file_path: 'b.ts' }), result('same body'),
    call('read', { file_path: 'c.ts' }), result('same body'),
  ])
  assert.ok(codes(state).includes('no_progress'), 'three identical outputs')
}

// --- circling reasoning -------------------------------------------------------
{
  const a = '用户想要一个插件来检查会话，我需要先看看事件流里有什么，然后决定怎么统计重复。'
  const b = '用户想要一个插件来检查会话，我需要先看看事件流里有什么，然后决定如何统计重复。'
  const state = feed([start(), reasoning(a), reasoning(b), reasoning(a)])
  assert.ok(codes(state).includes('reasoning_loop'), 'near-identical reasoning twice in a row')
}

// --- a normal, varied turn stays quiet ---------------------------------------
{
  const state = feed([
    start(),
    call('read', { file_path: 'src/a.ts' }), result('alpha'),
    call('grep', { pattern: 'foo', path: 'src' }), result('src/a.ts:1 foo'),
    call('edit', { file_path: 'src/a.ts', old_string: 'foo', new_string: 'bar' }),
    call('bash', { command: 'npm test' }), result('ok'),
    call('write', { file_path: 'docs/note.md', content: 'done' }),
    reasoning('实现完成，测试通过。'),
  ])
  assert.deepEqual(state.findings, [], 'varied work must not raise anything')
  assert.equal(levelOf(state.findings), null)
}

// --- budgets ------------------------------------------------------------------
{
  const state = feed([start(), { type: 'step/start', data: { step: 60 } }])
  assert.ok(codes(state).includes('over_steps'), '60 steps')
  const long = createSession('s2')
  applyEvent(long, start(), T0)
  evaluate(long, T0 + 21 * 60_000)
  assert.ok(codes(long).includes('over_time'), '21 minutes')
}

// --- a new turn clears the window --------------------------------------------
{
  const state = createSession('s3')
  applyEvent(state, start(1), T0)
  for (let i = 0; i < 5; i += 1) {
    applyEvent(state, call('bash', { command: 'npm test' }), T0 + i * 1000)
  }
  evaluate(state, T0 + 5000)
  assert.ok(codes(state).includes('repeat_tool'))
  applyEvent(state, start(2), T0 + 6000)
  evaluate(state, T0 + 6000)
  assert.deepEqual(state.findings, [], 'the previous turn does not leak into the next')
}

// --- child-session filtering lives in the Host; the fold is session agnostic --
{
  const state = feed([start(), result('quiet')])
  assert.equal(levelOf(state.findings), null)
}

console.log('session-inspector logic: all assertions passed')