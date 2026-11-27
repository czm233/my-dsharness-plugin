/**
 * 离线验收：不装进 DSH，直接驱动适配器。
 * 同一个 sessionId 连喂两轮，验证会话记忆确实靠 agy 进程保留。
 *   node agy-provider/test/harness.mjs [model]
 */
import { AgyAdapter } from '../index.js'

const model = process.argv[2] ?? 'gemini-4-hydrogen-low'
const sessionId = 'harness-session-1'

const adapter = new AgyAdapter({ permissionMode: 'skip', workspaceRoot: process.cwd(), idleTimeoutMs: 120_000 })

async function turn(text) {
  const { model: resolved, stream } = await adapter.prepareCall('agy', model)
  let answer = ''
  const started = Date.now()
  for await (const chunk of stream({
    model: resolved.id,
    sessionId,
    systemPrompt: '你是一个简洁的助手。',
    messages: [{ role: 'user', content: [{ type: 'text', text }] }],
  })) {
    if (chunk.type === 'text-delta') answer += chunk.text
    else if (chunk.type === 'usage') console.log(`  [usage] in=${chunk.usage.inputTokens} out=${chunk.usage.outputTokens} cache=${chunk.usage.cacheReadTokens ?? 0}`)
    else if (chunk.type === 'finish') console.log(`  [finish] ${JSON.stringify(chunk.reason)}`)
  }
  console.log(`  (${Date.now() - started}ms)\n  > ${answer.trim().replace(/\n/g, '\n  > ')}\n`)
  return answer
}

console.log('== 第 1 轮 ==')
await turn('记住这个数字：42。只回复 OK。')
console.log('== 进程状态 ==')
console.log(JSON.stringify(adapter.listSessions(), null, 2))
console.log('\n== 第 2 轮（同一个会话，不带历史）==')
const second = await turn('我刚才让你记住的数字是多少？只回复数字。')
console.log('\n== 判定 ==')
console.log(second.includes('42') ? 'PASS：agy 记得上一轮（进程内存生效）' : `FAIL：没记住 → ${second.slice(0, 80)}`)
adapter.killSession(sessionId)
console.log('已结束该会话的 agy 进程，剩余：', adapter.listSessions().length)