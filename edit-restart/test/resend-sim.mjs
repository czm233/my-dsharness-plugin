#!/usr/bin/env node
/*
 * edit-restart 门禁：遮蔽重发的主流程（假 agent + 假 session，不碰真会话）。
 *
 * 必须证明两件事（2026-11-25 事故）：
 *   1. 目标按消息 id 解析——表面被 replace 之后，旧消息即使事件还在也会被拒绝；
 *   2. 修改后的消息走 agent.followup（唤醒 driver、由宿主开新轮），
 *      而不是直接 session.append 一条没人接的用户消息。
 *
 * 用法：node edit-restart/test/resend-sim.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// 隔离诊断日志：shadowResend 会往 storageDir()/client.log 写一行，不能污染本机真实日志。
process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'edit-restart-resend-sim-'))
const { shadowResend } = await import('../host.js')

const failures = []
const check = (label, condition, detail) => {
  if (condition) console.log(`  ok  ${label}`)
  else {
    failures.push(label)
    console.error(`FAIL  ${label}${detail === undefined ? '' : ' :: ' + detail}`)
  }
}

const human = (seq, id, text) => ({
  type: 'user/message',
  seq,
  data: { id, source: { kind: 'user' }, content: [{ type: 'text', text }] },
  surfaceOp: 'append',
})
const events = [human(8, 'a', '一'), human(357, 'f', '旧目标'), human(367, 'g', '旧后续'), human(762, 'l', '最后一条')]

function fakeAgent(nodes) {
  const appends = []
  const followups = []
  const removed = []
  return {
    status: 'idle',
    session: {
      surface: { nodes },
      snapshotEvents: () => events,
      append: (type, data, intent) => { appends.push({ type, data, intent }) },
    },
    inbox: { nextTurn: [{ id: 'pending-1' }], nextStep: [], remove: (id) => { removed.push(id) } },
    followup: (message) => { followups.push(message) },
    _appends: appends,
    _followups: followups,
    _removed: removed,
  }
}
const ctxFor = (agent) => ({ get: (name) => (name === 'agents' ? { get: (id) => (id === 'sess-1' ? agent : null) } : undefined) })

console.log('[1] 改当前表面上的最后一条：只遮它，且用 followup 发出新消息')
{
  const agent = fakeAgent([8, 357, 367, 762])
  const result = await shadowResend(ctxFor(agent), { sessionId: 'sess-1', messageId: 'l', text: '改完的内容' })
  check('只追加遮蔽标记这一条事件', agent._appends.length === 1, String(agent._appends.length))
  const marker = agent._appends[0]
  check('标记是 edit-restart 源、非 user 源', marker?.data?.source?.kind === 'edit-restart', JSON.stringify(marker?.data?.source))
  check('replace 只盖住目标自己', marker?.intent?.surfaceOp?.startSeq === 762 && marker?.intent?.surfaceOp?.endSeq === 762,
    JSON.stringify(marker?.intent?.surfaceOp))
  check('sourceEventSeqs 记录被遮事件', JSON.stringify(marker?.intent?.sourceEventSeqs) === '[762]')
  check('新消息走 followup（唤醒宿主开新轮）', agent._followups.length === 1, String(agent._followups.length))
  check('followup 的内容是修改后的文本', agent._followups[0]?.content?.[0]?.text === '改完的内容' && agent._followups[0]?.source?.kind === 'user')
  check('排队消息被丢弃', JSON.stringify(agent._removed) === '["pending-1"]', JSON.stringify(agent._removed))
  check('返回 sent=true', result.sent === true && result.shadowedCount === 1, JSON.stringify(result))
}

console.log('[2] 改已被遮掉的消息：拒绝，且不写任何事件、不发消息')
{
  const agent = fakeAgent([8, 762])
  let failed = null
  try { await shadowResend(ctxFor(agent), { sessionId: 'sess-1', messageId: 'g', text: 'x' }) } catch (error) { failed = error }
  check('拒绝并说明不在上下文里', failed !== null && /已不在当前上下文/.test(failed.message), String(failed))
  check('没有任何 append', agent._appends.length === 0)
  check('没有 followup', agent._followups.length === 0)
}

console.log('[3] 改最后一条之前的消息：遮蔽它和它之后的全部表面节点')
{
  const agent = fakeAgent([8, 357, 367, 762])
  await shadowResend(ctxFor(agent), { sessionId: 'sess-1', messageId: 'f', text: 'x' })
  const op = agent._appends[0]?.intent?.surfaceOp
  check('范围 = 357..762', op?.startSeq === 357 && op?.endSeq === 762, JSON.stringify(op))
  check('被遮 3 条', agent._appends[0]?.intent?.sourceEventSeqs?.length === 3)
}

console.log('[4] 运行中 / 空文本：明确拒绝')
{
  const agent = fakeAgent([762])
  agent.status = 'running'
  let failed = null
  try { await shadowResend(ctxFor(agent), { sessionId: 'sess-1', messageId: 'l', text: 'x' }) } catch (error) { failed = error }
  check('运行中拒绝', failed !== null && /正在运行/.test(failed.message), String(failed))
  const idle = fakeAgent([762])
  failed = null
  try { await shadowResend(ctxFor(idle), { sessionId: 'sess-1', messageId: 'l', text: '   ' }) } catch (error) { failed = error }
  check('空文本拒绝', failed !== null && /内容不能为空/.test(failed.message), String(failed))
}

console.log('')
if (failures.length > 0) {
  console.error(`✗ ${failures.length} 项失败`)
  process.exit(1)
}
console.log('✓ all green')
