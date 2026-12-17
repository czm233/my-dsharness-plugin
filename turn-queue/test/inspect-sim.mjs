/**
 * Inspector gate: event folding, scheduling, verdict bands and prompt shape.
 * No provider is called — `complete` is injected.
 */

import assert from 'node:assert/strict'
import { createInspector } from '../inspector.js'
import { bandOf, buildPrompt, parseReply } from '../judge.js'

const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

function session(id, extra = {}) {
  return { header: { id, ...extra }, id }
}

// Real shape: user/message carries content/source directly (assistant messages
// are the ones wrapped in `message`).
function userSays(text, kind = 'user') {
  return { type: 'user/message', data: { source: { kind }, content: [{ type: 'text', text }] } }
}

// ---- judge.js -------------------------------------------------------------

assert.deepEqual(
  parseReply('{"score": 70, "verdict": "看起来正常。", "done": "改完了样式", "doing": "在跑测试"}'),
  { score: 70, verdict: '看起来正常。', done: '改完了样式', doing: '在跑测试', summary: '看起来正常。' },
  'plain JSON reply parses into three parts',
)
assert.deepEqual(
  parseReply('好的，结果如下：\n{"score": 12, "summary":"在查"}\n希望有帮助'),
  { score: 12, verdict: '在查', done: '', doing: '', summary: '在查' },
  'reply wrapped in prose still parses',
)
assert.equal(parseReply('我认为它没问题'), null, 'no JSON means no verdict')
assert.equal(parseReply('{"score": "abc"}'), null, 'non-numeric score is rejected')
assert.equal(parseReply('{"score": 140}').score, 100, 'score is clamped to the top')
assert.equal(parseReply('{"score": -5}').score, 0, 'score is clamped to the bottom')

assert.equal(bandOf(24, { lowBelow: 25, suspectBelow: 55 }), 'low', 'below the low line is low')
assert.equal(bandOf(25, { lowBelow: 25, suspectBelow: 55 }), 'suspect', 'the low line itself is already suspect')
assert.equal(bandOf(54, { lowBelow: 25, suspectBelow: 55 }), 'suspect', 'below the suspect line stays suspect')
assert.equal(bandOf(55, { lowBelow: 25, suspectBelow: 55 }), 'normal', 'the suspect line itself is normal')
assert.equal(bandOf(100, { lowBelow: 25, suspectBelow: 55 }), 'normal', 'a full score is healthy')

const prompt = buildPrompt({
  goal: '把登录页的错误提示修掉',
  minutes: 12,
  steps: 3,
  calls: [
    { name: 'read', detail: '/src/login.ts', result: 'ok', isError: false },
    { name: 'bash', detail: 'npm test', result: 'exit 1', isError: true },
  ],
  reasonings: ['先看看登录入口在哪'],
})
assert.equal(prompt.user.includes('把登录页的错误提示修掉'), true, 'prompt carries the user goal')
assert.equal(prompt.user.includes('/src/login.ts'), true, 'prompt carries the actions')
assert.equal(prompt.user.includes('（失败）'), true, 'prompt marks failed calls')
assert.equal(prompt.user.includes('先看看登录入口在哪'), true, 'prompt carries the reasoning')
assert.equal(prompt.system.includes('JSON'), true, 'system prompt demands JSON')

const customPrompt = buildPrompt(
  { goal: '目标', minutes: 1, steps: 1, calls: [], reasonings: [] },
  { system: 'CUSTOM_JUDGE_SYSTEM', scoring: 'CUSTOM_SCORING_INSTRUCTIONS' },
)
assert.equal(customPrompt.system, 'CUSTOM_JUDGE_SYSTEM', 'a settings system prompt replaces the built-in one')
assert.ok(customPrompt.user.includes('CUSTOM_SCORING_INSTRUCTIONS'), 'a settings scoring prompt reaches the model')
assert.ok(customPrompt.user.includes('目标'), 'the excerpt is still included beside a custom prompt')

// ---- scheduling -----------------------------------------------------------

const replies = []
let lastPrompt = null
const inspector = createInspector({
  complete: async (prompt) => { lastPrompt = prompt; return replies.shift() ?? '{"score": 0, "summary": "", "evidence": ""}' },
  settings: { startAfterMs: 60_000, intervalMs: 60_000, lowBelow: 25, suspectBelow: 55, lingerMs: 300_000 },
})

const a = session('s1')
const t0 = 1_000_000
inspector.onEvent(a, { type: 'turn/start', data: { turn: 1 } }, t0)
inspector.onEvent(a, userSays('把登录页的错误提示修掉'), t0 + 1_000)
inspector.onEvent(a, userSays('现在是上午', 'time-context'), t0 + 1_100)
inspector.onEvent(a, { type: 'tool/call', data: { callId: 'c1', name: 'read', arguments: '{"file_path":"/src/login.ts"}' } }, t0 + 2_000)
inspector.onEvent(a, { type: 'tool/result', data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'export const login' }] } } }, t0 + 3_000)
inspector.onEvent(a, { type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: '先看登录入口' }] } } }, t0 + 4_000)

assert.equal(inspector.tick(t0 + 30_000), 0, 'a turn younger than startAfterMs is not judged yet')

replies.push('{"score": 80, "summary": "在读登录代码", "evidence": "读了 login.ts"}')
assert.equal(inspector.tick(t0 + 61_000), 1, 'a turn past startAfterMs is judged')
await settle()
assert.equal(lastPrompt !== null && lastPrompt.user.includes('把登录页的错误提示修掉'), true, 'the judge is told what the user asked')
assert.equal(lastPrompt !== null && lastPrompt.user.includes('现在是上午'), false, 'synthetic context never overwrites the instruction')
const quiet = inspector.snapshot(t0 + 62_000)
assert.equal(quiet.sessions.length, 1, 'a judged session stays visible so the counter proves the sweep runs')
assert.equal(quiet.sessions[0].band, 'normal', 'a healthy session is reported as normal')
assert.equal(quiet.counts.low, 0, 'a healthy session is not counted as low')
assert.equal(quiet.running.length, 1, 'the snapshot reports running sessions for the queue')
assert.equal(quiet.running[0].id, 's1', 'the running entry names the session')
assert.equal(typeof quiet.running[0].minutes, 'number', 'the running entry carries the run length')

const longInstruction = `长指令开头。${'细'.repeat(1500)}`
inspector.onEvent(a, userSays(longInstruction), t0 + 100_000)
replies.push('{"score": 12, "summary": "反复改同一个 CSS", "evidence": "第 4 次改 login.css"}')
assert.equal(inspector.tick(t0 + 125_000), 1, 'the next interval judges again')
await settle()
assert.equal(lastPrompt !== null && lastPrompt.user.includes(longInstruction), true, 'a long instruction is not clipped away')
const loud = inspector.snapshot(t0 + 126_000)
assert.equal(loud.sessions.length, 1, 'a low session surfaces')
assert.equal(loud.sessions[0].band, 'low')
assert.equal(loud.sessions[0].score, 12)
assert.equal(loud.sessions[0].summary, '反复改同一个 CSS')
assert.equal(loud.counts.low, 1)
assert.equal(loud.sessions[0].title, '', 'title is empty until the host supplies one')
inspector.setTitle(a, '修登录提示')
assert.equal(inspector.snapshot(t0 + 126_000).sessions[0].title, '修登录提示', 'host-supplied title is kept')

assert.equal(inspector.tick(t0 + 130_000), 0, 'a session judged just now is not judged again')

// Child sessions are internal detail, never inspected.
const kid = session('kid', { origin: 'subagent' })
inspector.onEvent(kid, { type: 'turn/start', data: { turn: 1 } }, t0)
inspector.onEvent(kid, userSays('子任务'), t0 + 1_000)
assert.equal(inspector.sessions.has('kid'), false, 'subagent sessions are skipped')

// A finished turn lingers for a while, then disappears.
inspector.onEvent(a, { type: 'turn/end', data: { reason: { kind: 'completed' } } }, t0 + 200_000)
assert.equal(inspector.snapshot(t0 + 201_000).sessions.length, 0, 'a finished turn leaves the list at once: nothing is running')
inspector.tick(t0 + 200_000 + 300_001)
assert.equal(inspector.sessions.has('s1'), false, 'the record itself is dropped after the linger window')

// Thresholds are live: the same score can move band.
const b = session('s2')
inspector.onEvent(b, { type: 'turn/start', data: { turn: 1 } }, t0)
inspector.onEvent(b, userSays('整理一下文档'), t0 + 1_000)
replies.push('{"score": 40, "summary": "在改文档", "evidence": "改了 README"}')
inspector.tick(t0 + 61_000)
await settle()
assert.equal(inspector.snapshot(t0 + 62_000).sessions.find(s => s.id === 's2')?.band, 'suspect', '40 lands in suspect under default thresholds')
inspector.setSettings({ suspectBelow: 40 })
assert.equal(inspector.snapshot(t0 + 62_000).sessions.find(s => s.id === 's2')?.band, 'normal', 'lowering the suspect line clears it')

// Disabled means silent.
inspector.setSettings({ enabled: false })
assert.equal(inspector.tick(t0 + 500_000), 0, 'disabled inspector schedules nothing')
assert.equal(inspector.snapshot(t0 + 500_000).sessions.length, 0, 'disabled inspector reports nothing')

// A malformed reply must not invent a verdict.
const c = session('s3')
const broken = createInspector({
  complete: async () => 'the model rambled',
  settings: { startAfterMs: 0, intervalMs: 0 },
})
broken.onEvent(c, { type: 'turn/start', data: { turn: 1 } }, 0)
broken.onEvent(c, userSays('跑个测试'), 0)
broken.tick(1)
await settle()
assert.equal(broken.snapshot(2).sessions.length, 0, 'an unparsable reply produces no finding')
assert.equal(broken.snapshot(2).counts.low, 0)

// A truncated reply must wait a full interval, never retry on the next tick.
let calls = 0
const flaky = createInspector({
  complete: async () => { calls += 1; return '{"score": 12, "summary": "在绕圈' },
  settings: { startAfterMs: 0, intervalMs: 60_000 },
})
const d = session('s4')
flaky.onEvent(d, { type: 'turn/start', data: { turn: 1 } }, 1)
flaky.onEvent(d, userSays('修个东西'), 1)
flaky.tick(2)
await settle()
assert.equal(calls, 1, 'the first tick calls the model once')
flaky.tick(3)
await settle()
assert.equal(calls, 1, 'an unparsable reply does not retry on the next tick')
assert.equal(flaky.snapshot(4).sessions.length, 1, 'a truncated reply still yields a score')

// A plugin reloaded mid-turn adopts the session from its first activity.
const late = createInspector({ complete: async () => '{"score": 10}', settings: {} })
const mid = session('s5')
late.onEvent(mid, { type: 'tool/call', data: { callId: 'x', name: 'read', arguments: '{}' } }, 1_000)
assert.equal(late.sessions.get('s5').running, true, 'a mid-turn tool call marks the session running')
assert.equal(late.sessions.get('s5').startedAt, 1_000, 'the excerpt starts at adoption time')

// After the turn ends, a late result must not resurrect it.
late.onEvent(mid, { type: 'turn/end', data: {} }, 2_000)
late.onEvent(mid, { type: 'tool/result', data: { message: { toolCallId: 'x', content: [] } } }, 3_000)
assert.equal(late.sessions.get('s5').running, false, 'activity after turn/end does not revive the session')

// A lost turn/end must not keep a dead session on the judging list.
const silent = createInspector({
  complete: async () => '{"score": 80, "summary": "看起来正常。"}',
  settings: { startAfterMs: 0, intervalMs: 0, staleMs: 600_000 },
})
const q = session('s9')
silent.onEvent(q, { type: 'turn/start', data: { turn: 1 } }, 1_000)
silent.tick(2_000)
await settle()
assert.equal(silent.sessions.get('s9').running, true, 'a live turn stays running')
silent.tick(1_000 + 600_001)
assert.equal(silent.sessions.get('s9').running, false, 'silence for staleMs ends the turn')

// A judgment that never settles must not block its session forever.
const hung = createInspector({
  complete: () => new Promise(() => {}),
  settings: { startAfterMs: 0, intervalMs: 0, timeoutMs: 1_000 },
})
const h = session('s10')
hung.onEvent(h, { type: 'turn/start', data: { turn: 1 } }, 1_000)
hung.tick(2_000)
await settle()
assert.equal(hung.sessions.get('s10').judging, true, 'the round is in flight')
hung.tick(2_000 + 3_001)
assert.equal(hung.sessions.get('s10').judging, true, 'the guard waits past its window')

// A verdict must read like a note from a colleague, not like source code.
const codeNote = parseReply('{"score": 80, "verdict": "看起来正常。", "done": "const trace = (ev, id, k) => ... Error", "doing": "return x"}')
assert.equal(codeNote.done, '', 'code in the done line is dropped')
assert.equal(codeNote.doing, '', 'code in the doing line is dropped')
const plainNote = parseReply('{"score": 80, "verdict": "看起来正常。", "done": "改完了两处样式", "doing": "在核第三个页面"}')
assert.equal(plainNote.done, '改完了两处样式', 'plain done survives')
assert.equal(plainNote.doing, '在核第三个页面', 'plain doing survives')

// Whole-turn totals stay visible even when only a window of calls is kept.
const tallyRun = createInspector({
  complete: async () => '{"score": 80}',
  settings: { startAfterMs: 0, intervalMs: 600_000 },
})
const t1 = session('s11')
tallyRun.onEvent(t1, { type: 'turn/start', data: { turn: 1 } }, 1_000)
for (let index = 0; index < 3; index += 1) {
  tallyRun.onEvent(t1, {
    type: 'tool/call',
    data: { callId: 'c' + index, name: 'bash', arguments: { path: 'a.js' } },
  }, 1_001 + index)
}
tallyRun.onEvent(t1, { type: 'tool/result', data: { callId: 'c0', message: { isError: true, content: [] } } }, 1_010)
tallyRun.onEvent(t1, { type: 'tool/result', data: { callId: 'c1', message: { isError: true, content: [] } } }, 1_011)
const tally = tallyRun.sessions.get('s11').tally
assert.equal(tally.calls, 3, 'every call is counted')
assert.equal(tally.byTool.bash, 3, 'per-tool totals')
assert.equal(tally.byFile['a.js'], 3, 'per-file totals')
assert.equal(tally.streakMax, 2, 'longest failure streak')
const withTally = buildPrompt({ goal: 'x', minutes: 1, steps: 3, calls: [], reasonings: [], tally })
assert.ok(withTally.user.includes('共 3 次工具调用'), 'totals reach the prompt')

let capturedPrompt = null
const prompted = createInspector({
  complete: async (p) => { capturedPrompt = p; return '{"score": 80}' },
  settings: { startAfterMs: 0, intervalMs: 600_000, promptSystem: 'SETTINGS_SYSTEM_PROMPT', promptScoring: 'SETTINGS_SCORING_PROMPT' },
})
const ps = session('s12')
prompted.onEvent(ps, { type: 'turn/start', data: { turn: 1 } }, 1_000)
prompted.tick(2_000)
await settle()
assert.equal(capturedPrompt.system, 'SETTINGS_SYSTEM_PROMPT', 'inspector config carries a custom system prompt')
assert.ok(capturedPrompt.user.includes('SETTINGS_SCORING_PROMPT'), 'inspector config carries a custom scoring prompt')

console.log('turn-queue inspector: all assertions passed')
