/**
 * 离线验收：不装进 DSH，直接驱动适配器，把 agy 的 stream-json 翻成 DSH chunk。
 *   node agy-provider/test/harness.mjs [model] [prompt]
 */
import { AgyAdapter } from '../index.js'

const model = process.argv[2] ?? 'gemini-4-hydrogen-low'
const prompt = process.argv[3] ?? '只回复 PONG，不要调用任何工具。'

const adapter = new AgyAdapter({ permissionMode: 'skip', workspaceRoot: process.cwd() })

const models = await adapter.listModels()
console.log(`[catalog] ${models.length} 个模型，前 5 个：`)
for (const entry of models.slice(0, 5)) console.log(`  - ${entry.id}  ${entry.name}`)
if (!models.some((entry) => entry.id === model)) {
  console.error(`[catalog] 没有模型 ${model}`)
  process.exit(1)
}

const { model: resolved, stream } = await adapter.prepareCall('agy', model)
console.log(`[resolve] ${resolved.id} context=${resolved.context.contextWindow}`)

const started = Date.now()
let text = ''
let seen = 0
for await (const chunk of stream({
  model: resolved.id,
  systemPrompt: '你是一个简洁的助手。',
  messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
})) {
  seen += 1
  if (chunk.type === 'text-delta') text += chunk.text
  else console.log(`[chunk] ${chunk.type} ${JSON.stringify(chunk).slice(0, 180)}`)
}
console.log(`[done] ${seen} chunks, ${Date.now() - started}ms`)
console.log('[text]')
console.log(text.trim())