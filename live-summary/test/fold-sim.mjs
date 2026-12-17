import { SYSTEM_PROMPT, foldSession, buildMessages, parseSummary } from '../fold.js'

let failures = 0
function check(name, condition, detail) {
  if (condition) {
    console.log(`ok   ${name}`)
    return
  }
  failures += 1
  console.log(`FAIL ${name}${detail === undefined ? '' : `\n     ${detail}`}`)
}

function user(text, seq, extra = {}) {
  return { type: 'user/message', seq, surfaceOp: 'append', data: { content: [{ type: 'text', text }], source: { kind: 'user' }, ...extra } }
}

function assistant(text, seq, extra = {}) {
  return {
    type: 'assistant/message',
    seq,
    surfaceOp: 'append',
    data: { message: { role: 'assistant', content: [{ type: 'text', text }] }, ...extra },
  }
}

function call(id, name, args, seq) {
  return { type: 'tool/call', seq, data: { callId: id, name, arguments: args } }
}

function result(id, text, seq, isError = false) {
  return {
    type: 'tool/result',
    seq,
    surfaceOp: 'append',
    data: { message: { toolCallId: id, isError, content: [{ type: 'text', text }] } },
  }
}

{
  const events = [
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    user('帮我修一下登录重试', 2),
    assistant('先看代码', 3),
    call('c1', 'bash', '{"command":"rg retry"}', 4),
    result('c1', 'src/login.ts:42', 5),
    { type: 'turn/start', seq: 6, data: { turn: 2 } },
    assistant('改好了', 7),
  ]
  const folded = foldSession(events)
  check('task is the last user message', folded.task === '帮我修一下登录重试', folded.task)
  check('running follows the last turn edge', folded.running === true)
  check('tool call line carries its result', folded.lines.some((line) => line.includes('工具 bash') && line.includes('src/login.ts:42')))
  check('assistant text is kept', folded.lines.some((line) => line.startsWith('助手：改好了')))
  check('tool count is reported', folded.toolCount === 1, String(folded.toolCount))
}

{
  const events = [
    user('把导出功能做出来', 1),
    call('c1', 'bash', '{"command":"ls"}', 2),
    { type: 'goal/change', seq: 3, data: { goal: { objective: '做出 CSV 导出', phase: 'active' } } },
    assistant('开始写导出', 4),
  ]
  const folded = foldSession(events)
  check('active goal wins over the user message', folded.task === '做出 CSV 导出', folded.task)
  check('goal anchor drops earlier lines', !folded.lines.some((line) => line.includes('工具 bash')))
  check('activity after the goal is kept', folded.lines.some((line) => line.includes('开始写导出')))
}

{
  const events = [
    { type: 'goal/change', seq: 1, data: { goal: { objective: '旧任务', phase: 'active' } } },
    { type: 'goal/change', seq: 2, data: { goal: { objective: '旧任务', phase: 'complete' } } },
    user('新任务是改文档', 3),
    assistant('好的', 4),
  ]
  const folded = foldSession(events)
  check('a finished goal falls back to the last message', folded.task === '新任务是改文档', folded.task)
}

{
  const events = [
    { type: 'goal/change', seq: 1, data: { goal: { objective: '迁移数据库', phase: 'active' } } },
    user('继续', 2),
    assistant('继续跑迁移', 3),
  ]
  const folded = foldSession(events)
  check('an interjection does not reset an active goal', folded.task === '迁移数据库')
  check('the interjection still shows up as a line', folded.lines.some((line) => line.includes('用户：继续')))
}

{
  const events = [
    user('旧问题', 1),
    { type: 'user/message', seq: 2, surfaceOp: 'replace', data: { content: [{ type: 'text', text: '改写后的旧问题' }], source: { kind: 'user' } } },
    assistant('回答', 3),
  ]
  const folded = foldSession(events)
  check('replacement copies are ignored', folded.task === '旧问题', folded.task)
}

{
  const events = [user('只说不做', 1)]
  const folded = foldSession(events)
  check('no turn edge means idle', folded.running === false)
  check('no activity yields no lines', folded.lines.length === 0)
  const messages = buildMessages(folded.task, folded.lines)
  check('prompt names the task', messages.user.includes('任务：只说不做'))
  check('prompt says the turn just started', messages.user.includes('刚开了个头'))
}

{
  const events = [user('长跑', 1), { type: 'turn/start', seq: 2, data: { turn: 1 } }]
  for (let index = 0; index < 400; index += 1) {
    events.push(assistant(`第 ${index} 步：${'细节'.repeat(40)}`, 3 + index))
  }
  const folded = foldSession(events)
  check('line count is capped', folded.lines.length <= 90, String(folded.lines.length))
  check('budget keeps the newest step', folded.lines[folded.lines.length - 1].includes('第 399 步'))
}

{
  const parsed = parseSummary('好的：\n```json\n{"now":"在跑测试","done":["读完入口","改了重试"],"block":""}\n```')
  check('fenced json parses', parsed !== null && parsed.now === '在跑测试')
  check('done list is kept', parsed !== null && parsed.done.length === 2)
  check('empty block stays empty', parsed !== null && parsed.block === '')
  check('garbage is rejected', parseSummary('我觉得还行') === null)
  check('missing now is rejected', parseSummary('{"done":["a"]}') === null)
  const long = parseSummary(`{"now":"${'字'.repeat(200)}","done":["${'条'.repeat(80)}"],"block":"${'卡'.repeat(200)}"}`)
  check('fields are clipped', long !== null && long.now.length <= 81 && long.done[0].length <= 41 && long.block.length <= 81)
}

{
  const flow = parseSummary(JSON.stringify({
    now: '在接图', done: ['定好图型'], block: '',
    viz: { kind: 'flow', steps: [{ label: '定图型', state: 'done' }, { label: '接渲染', state: 'active' }], branch: { after: 1, label: '失败', node: { label: '回修', state: 'pending' } } },
  }))
  check('flow diagram is kept', flow !== null && flow.viz.kind === 'flow' && flow.viz.steps.length === 2)
  check('flow branch is kept', flow.viz.branch.after === 1 && flow.viz.branch.node.label === '回修')

  const junk = parseSummary(JSON.stringify({ now: '在接图', viz: { kind: 'sankey', nodes: [] } }))
  check('unknown diagram kinds are dropped', junk !== null && junk.viz === null)

  const long = parseSummary(JSON.stringify({
    now: 'x',
    viz: { kind: 'flow', steps: Array.from({ length: 9 }, (_, i) => ({ label: `第${i}步`, state: 'done' })) },
  }))
  check('diagram rows are capped', long.viz.steps.length === 5, String(long.viz.steps.length))

  const odd = parseSummary(JSON.stringify({ now: 'x', viz: { kind: 'seq', actors: ['你', '助手'], messages: [{ from: 0, to: 1, label: '问', state: 'weird' }] } }))
  check('unknown states fall back to pending', odd.viz.messages[0].state === 'pending', odd.viz.messages[0].state)

  const bad = parseSummary(JSON.stringify({ now: 'x', viz: { kind: 'git', branches: [{ name: 'main', commits: [{}, {}] }], merge: { from: 0, to: 3 } } }))
  check('out-of-range merge is dropped', bad.viz.merge === undefined)

  const hinted = buildMessages('接图', ['助手：在写'], 'seq')
  check('the prompt carries the chosen kind', hinted.user.includes('上一轮的图类型是 seq'))
  check('no hint without a kind', !buildMessages('接图', []).user.includes('上一轮的图类型'))
  check('a custom system prompt replaces the default', buildMessages('接图', [], null, 'CUSTOM_PROMPT').system === 'CUSTOM_PROMPT')
  check('a blank system prompt keeps the default', buildMessages('接图', [], null, '  ').system.includes('用三句话汇报'))

  const decision = parseSummary(JSON.stringify({
    now: 'x',
    viz: { kind: 'block', nodes: [{ label: '开始' }, { label: '发请求' }, { label: '成功?', state: 'decision' }, { label: '落盘' }], loop: { from: 2, to: 1, label: '否' } },
  }))
  check('decision nodes keep their shape', decision.viz.nodes[2].state === 'decision')

  const diverged = parseSummary(JSON.stringify({
    now: 'x',
    viz: { kind: 'git', branches: [
      { name: 'main', commits: [{}, {}, {}], ahead: 44 },
      { name: 'origin/main', commits: [{}], ahead: '10' },
    ] },
  }))
  check('git ahead is kept on each branch', diverged !== null && diverged.viz.branches[0].ahead === 44 && diverged.viz.branches[1].ahead === 10)
  const junkAhead = parseSummary(JSON.stringify({
    now: 'x',
    viz: { kind: 'git', branches: [
      { name: 'main', commits: [{}], ahead: -3 },
      { name: 'fix', commits: [{}], ahead: 'abc' },
    ] },
  }))
  check('non-positive or junk ahead is dropped', junkAhead.viz.branches.every((branch) => branch.ahead === undefined))
  check('the prompt sends divergence to git', SYSTEM_PROMPT.includes('领先/落后') && SYSTEM_PROMPT.includes('就优先用它'))
  check('the prompt forbids gantt for ordered steps', SYSTEM_PROMPT.includes('按顺序走完的步骤') && SYSTEM_PROMPT.includes('都不是 gantt'))
  check('the prompt names ahead as commits of one branch', SYSTEM_PROMPT.includes('这条分支比另一条多出的提交数'))
}

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
