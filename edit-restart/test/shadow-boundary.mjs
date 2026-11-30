#!/usr/bin/env node
/*
 * edit-restart 门禁：遮蔽重发的边界计算。
 *
 * 核心语义（与官方 /compact 同一条 surface replace 管线）：
 *   - 遮蔽范围 = 目标消息及其后的全部表面节点（时间旅行：回到这条消息之前）；
 *   - 目标必须还在当前表面上（已被压缩遮蔽的消息不可作为修改点）；
 *   - 排队未消费的消息属于被作废的「之后」，发送前丢弃（dsh-rewind 同款语义）。
 *
 * 用法：node edit-restart/test/shadow-boundary.mjs
 */
import { planShadow, pendingInboxIds, humanMessageById, resolveSurfaceTarget, laterHumansOf, shadowedSummary } from '../host.js'

const failures = []
const check = (label, condition, detail) => {
  if (condition) console.log(`  ok  ${label}`)
  else {
    failures.push(label)
    console.error(`FAIL  ${label}${detail === undefined ? '' : ' :: ' + detail}`)
  }
}

console.log('[1] 目标在中间：遮住它和它之后的所有表面节点')
{
  const plan = planShadow([2, 5, 9, 12, 15], 9)
  check('遮蔽范围 = 9,12,15', JSON.stringify(plan.shadowedSeqs) === '[9,12,15]', JSON.stringify(plan))
  check('replace 起点 = 目标自己（9）', plan.startSeq === 9, String(plan.startSeq))
  check('replace 终点 = 最后一个表面节点（15）', plan.endSeq === 15, String(plan.endSeq))
}

console.log('[2] 目标是最后一条：只遮住它自己')
{
  const plan = planShadow([2, 5, 9], 9)
  check('遮蔽范围 = [9]', JSON.stringify(plan.shadowedSeqs) === '[9]', JSON.stringify(plan))
  check('起点=终点=9', plan.startSeq === 9 && plan.endSeq === 9, JSON.stringify(plan))
}

console.log('[3] 目标是第一条：遮住整个表面')
{
  const plan = planShadow([3, 6, 8], 3)
  check('遮蔽范围 = 全部表面节点', JSON.stringify(plan.shadowedSeqs) === '[3,6,8]', JSON.stringify(plan))
}

console.log('[4] 目标已被压缩遮蔽（不在表面上）：拒绝')
{
  let failed = null
  try { planShadow([5, 8, 11], 2) } catch (error) { failed = error }
  check('planShadow 抛错', failed !== null, String(failed))
  check('错误说明目标是压缩导致的不可达', failed !== null && /已不在当前上下文/.test(failed.message), failed && failed.message)
}

console.log('[5] 表面为空 / 非数组：拒绝且不崩溃')
{
  let failed = null
  try { planShadow([], 1) } catch (error) { failed = error }
  check('空表面抛错', failed !== null, String(failed))
  failed = null
  try { planShadow(undefined, 1) } catch (error) { failed = error }
  check('非数组表面抛错', failed !== null, String(failed))
}

console.log('[6] 排队消息：next-turn 与 next-step 都收集，发送前丢弃')
{
  const inbox = {
    nextTurn: [{ id: 'b1' }, { id: 'b2' }],
    nextStep: [{ id: 's1' }],
  }
  const dropped = pendingInboxIds(inbox)
  check('收集到 3 条排队消息', dropped.length === 3, JSON.stringify(dropped))
  check('队列名与 id 都在', dropped.some((item) => item.queue === 'nextTurn' && item.id === 'b1')
    && dropped.some((item) => item.queue === 'nextStep' && item.id === 's1'), JSON.stringify(dropped))
  check('空队列返回空数组', pendingInboxIds({ nextTurn: [], nextStep: [] }).length === 0)
  check('缺队列字段不崩溃', pendingInboxIds({}).length === 0)
  check('缺 inbox 不崩溃', pendingInboxIds(undefined).length === 0)
}

console.log('[7] 目标按消息 id 定位：表面 replace 之后序号漂移，id 不漂移')
{
  const human = (seq, id, text) => ({
    type: 'user/message',
    seq,
    data: { id, source: { kind: 'user' }, content: [{ type: 'text', text }] },
    surfaceOp: 'append',
  })
  // 真实事故现场（2026-11-25）：用户在很长的会话里改了最后一条，DOM 只挂了 6 行，
  // 老逻辑拿 DOM 序号 5 去数事件，改到的是第 6 条旧消息并把后面 6 轮全遮了。
  const events = [
    human(8, 'a', '第一条'),
    human(80, 'b', '第二条'),
    human(185, 'c', '第三条'),
    human(222, 'd', '第四条'),
    human(291, 'e', '第五条'),
    human(357, 'f', '流程图太细'),
    human(367, 'g', 'Skill 怎么写'),
    human(474, 'h', '按这个写 skill'),
    human(691, 'i', '少儿编程机构'),
    human(722, 'j', 'SPI 缺信息'),
    human(752, 'k', '画一下流程图'),
    human(762, 'l', '改成等 SPI 返回'),
    human(772, 'm', '改成等 SPI 返回（改）'),
  ]
  // 772 是上一次（错的）遮蔽重发写进去的新消息，遮蔽从 357 开始。
  const surfaceAfter = [8, 80, 185, 222, 291, 771, 772]
  const target = resolveSurfaceTarget(events, surfaceAfter, 'm')
  check('能按 id 找到新消息', target.seq === 772, String(target.seq))
  check('按 id 找不受事件顺序影响', humanMessageById(events, 'l').seq === 762, String(humanMessageById(events, 'l')?.seq))
  check('同样的正文也能唯一定位（内容重复不影响）', humanMessageById(events, 'm').seq === 772)
  let shadowed = null
  try { resolveSurfaceTarget(events, surfaceAfter, 'l') } catch (error) { shadowed = error }
  check('被遮掉的消息拒绝编辑', shadowed !== null && /已不在当前上下文/.test(shadowed.message), String(shadowed))
  let missing = null
  try { resolveSurfaceTarget(events, surfaceAfter, 'zzz') } catch (error) { missing = error }
  check('不存在的 id 拒绝', missing !== null && /找不到这条消息/.test(missing.message), String(missing))
  check('空 id 拒绝', (() => { try { resolveSurfaceTarget(events, surfaceAfter, '') } catch { return true } return false })())
  const lastPlan = planShadow(surfaceAfter, target.seq)
  check('只遮新消息自己（不会误伤历史）', JSON.stringify(lastPlan.shadowedSeqs) === '[772]', JSON.stringify(lastPlan))
}

console.log('[8] 旧消息确认：数目标之后还有几条人发消息')
{
  const human = (seq, id, text) => ({
    type: 'user/message', seq, surfaceOp: 'append',
    data: { id, source: { kind: 'user' }, content: [{ type: 'text', text }] },
  })
  const surface = [
    human(8, 'a', '第一条'),
    { type: 'assistant/message', seq: 9, data: {} },
    { type: 'tool/result', seq: 10, data: {} },
    human(15, 'b', '第二条'),
    { type: 'assistant/message', seq: 16, data: {} },
    human(20, 'c', '第三条'),
  ]
  check('第一条之后还有 2 条人发消息', laterHumansOf(surface, surface[0]) === 2, String(laterHumansOf(surface, surface[0])))
  check('第二条之后还有 1 条', laterHumansOf(surface, surface[3]) === 1)
  check('最后一条之后是 0（不需要确认）', laterHumansOf(surface, surface[5]) === 0)
  check('不在数组里的目标返回 null（客户端按未知处理）', laterHumansOf(surface, { seq: 999 }) === null)
  check('空输入不崩溃', laterHumansOf(undefined, surface[0]) === null)
}

console.log('')
console.log('[9] 界面置灰：按遮蔽标记汇总「已移出上下文的轮次 / 消息 id」')
{
  const events = [
    { type: 'user/message', seq: 10, data: { id: 'u-1', source: { kind: 'user' } } },
    { type: 'assistant/message', seq: 11, data: { turn: 17, step: 1 } },
    { type: 'user/message', seq: 12, data: { id: 'u-2', source: { kind: 'user' } } },
    { type: 'user/message', seq: 20, sourceEventSeqs: [10, 11], surfaceOp: { op: 'replace', startSeq: 10, endSeq: 11 }, data: { source: { kind: 'edit-restart' } } },
    { type: 'user/message', seq: 21, sourceEventSeqs: [12], surfaceOp: { op: 'replace', startSeq: 12, endSeq: 12 }, data: { source: { kind: 'edit-restart' } } },
  ]
  const summary = shadowedSummary(events)
  check('assistant 的 turn 收进 turns', JSON.stringify(summary.turns) === '[17]', JSON.stringify(summary))
  check('被遮的 user 消息 id 收进 ids', JSON.stringify(summary.ids.sort()) === '["u-1","u-2"]', JSON.stringify(summary))
  check('没有标记时为空', JSON.stringify(shadowedSummary(events.slice(0, 3))) === '{"ids":[],"turns":[]}',
    JSON.stringify(shadowedSummary(events.slice(0, 3))))
  check('非 edit-restart 的 replace 不算（例如 /compact）',
    JSON.stringify(shadowedSummary([events[0], events[1], { type: 'user/message', seq: 30, sourceEventSeqs: [10, 11], surfaceOp: { op: 'replace', startSeq: 10, endSeq: 11 }, data: { source: { kind: 'compaction' } } }])) === '{"ids":[],"turns":[]}')
  check('空日志不崩溃', JSON.stringify(shadowedSummary(undefined)) === '{"ids":[],"turns":[]}')
}

if (failures.length > 0) {
  console.error(`✗ ${failures.length} 项失败`)
  process.exit(1)
}
console.log('✓ all green')