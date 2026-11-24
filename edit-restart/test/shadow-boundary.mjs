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
import { planShadow, pendingInboxIds } from '../host.js'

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

console.log('')
if (failures.length > 0) {
  console.error(`✗ ${failures.length} 项失败`)
  process.exit(1)
}
console.log('✓ all green')
