/**
 * Prompt construction and reply parsing for the inspector.
 *
 * Pure functions only: the caller owns the model call. The prompt asks for one
 * strict JSON object so a stray sentence cannot turn into a verdict.
 */

export const PROMPT_VERSION = 1

function clip(text, max) {
  const value = typeof text === 'string' ? text : ''
  const chars = Array.from(value)
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : chars.join('')
}

function oneLine(text) {
  return String(text ?? '').replace(/\s+/gu, ' ').trim()
}

const SYSTEM = [
  '你是一个第三方监工，负责判断另一个 AI 代理当前是否在有效推进任务。',
  '你看不到它的完整历史，只能看到下面摘录的：用户的要求、它最近的思考片段、它最近的工具调用与结果。',
  '你的任务不是评价代码质量，而是判断它有没有在浪费时间：',
  '- 它在做的事和用户的要求有没有关系；',
  '- 是否反复尝试同一种做法而没有获得新信息；',
  '- 是否在一个不重要的细节上打转；',
  '- 是否长时间只读不写、始终没有产出；',
  '- 是否已经偏离用户真正要的东西。',
  '只输出一个 JSON 对象，不要输出任何其他文字。',
].join('\n')

/**
 * Build the user message for one judging round.
 * @param input - the session excerpt (see inspector.js for the shape).
 * @returns the prompt text.
 */
export function buildPrompt(input) {
  const lines = []
  lines.push(`【用户让它做的事】\n${clip(oneLine(input.goal), 600) || '（没有捕获到用户消息）'}`)
  lines.push(`【已经跑了】${input.minutes} 分钟，第 ${input.steps} 步`)
  if (Array.isArray(input.calls) && input.calls.length > 0) {
    lines.push('【最近的动作】')
    input.calls.forEach((call, index) => {
      const error = call.isError ? '（失败）' : ''
      lines.push(`${index + 1}. ${clip(oneLine(call.name), 40)} ${clip(oneLine(call.detail), 120)}${error}${call.result ? ` → ${clip(oneLine(call.result), 90)}` : ''}`)
    })
  }
  if (Array.isArray(input.reasonings) && input.reasonings.length > 0) {
    lines.push('【最近的思考】')
    input.reasonings.forEach((text, index) => {
      lines.push(`${index + 1}. ${clip(oneLine(text), 320)}`)
    })
  }
  lines.push([
    '【怎么打分】',
    'score 是 0 到 100 的整数：100 表示明确在有效推进，0 表示明显在空转或跑偏。',
    '注意：任务本身很复杂、动作很多，不等于低效；只有当你看到"重复、无新信息、方向偏离、只查不做"的具体证据时才压低分数。',
    '没有证据时给高分，不要猜。',
    '',
    'summary 不超过 60 个字，evidence 不超过 160 个字，不要展开分析。',
    '只输出这个 JSON：',
    '{"score": 100, "summary": "一句话：它现在在干什么", "evidence": "你看到了什么导致这个分数，引用上面的具体动作或原话；没有就写空字符串"}',
  ].join('\n'))
  return { system: SYSTEM, user: lines.join('\n\n') }
}

/** Pull the first JSON object out of a model reply; `null` when there is none. */
export function parseReply(text) {
  const raw = typeof text === 'string' ? text : ''
  const start = raw.indexOf('{')
  if (start < 0) return null
  const end = raw.lastIndexOf('}')
  if (end <= start) return salvageReply(raw)
  let parsed
  try {
    parsed = JSON.parse(raw.slice(start, end + 1))
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object') return null
  const score = Number(parsed.score)
  if (!Number.isFinite(score)) return salvageReply(raw)
  return {
    score: Math.max(0, Math.min(100, Math.round(score))),
    summary: oneLine(parsed.summary).slice(0, 200),
    evidence: oneLine(parsed.evidence).slice(0, 400),
  }
}

/**
 * A reply cut off mid-object still carries a usable score. Keep the number and
 * whatever text was already written instead of throwing the round away.
 */
function salvageReply(raw) {
  const scoreMatch = /"score"\s*:\s*(-?\d+(?:\.\d+)?)/u.exec(raw)
  if (scoreMatch === null) return null
  const score = Number(scoreMatch[1])
  if (!Number.isFinite(score)) return null
  const textOf = (key) => {
    const match = new RegExp(`"${key}"\\s*:\\s*"([^"]*)`, 'u').exec(raw)
    return match === null ? '' : oneLine(match[1]).slice(0, 200)
  }
  return {
    score: Math.max(0, Math.min(100, Math.round(score))),
    summary: textOf('summary'),
    evidence: textOf('evidence'),
    truncated: true,
  }
}

/**
 * Map a health score onto the three bands. Higher is healthier; a band fires
 * when the score falls BELOW its cut line.
 * @returns 'low' | 'suspect' | 'normal'
 */
export function bandOf(score, { lowBelow, suspectBelow }) {
  if (!Number.isFinite(score)) return 'normal'
  if (score < lowBelow) return 'low'
  if (score < suspectBelow) return 'suspect'
  return 'normal'
}