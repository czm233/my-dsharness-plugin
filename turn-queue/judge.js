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

/** A verdict is meant to read like a colleague's note, never like source code. */
function looksLikeCode(text) {
  const value = oneLine(text)
  if (value.length === 0) return false
  return /[{}]|=>|\b(const|let|var|function|return|import|export|async|await)\b|\.(js|ts|mjs|cjs|css|jsx|tsx|py)\b|\bTypeError\b|\bError\b/u.test(value)
}

export const SYSTEM_PROMPT = [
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

export const SCORING_PROMPT = [
  '【怎么打分】',
  'score 是 0 到 100 的整数：100 表示明确在有效推进，0 表示明显在空转或跑偏。',
  '注意：任务本身很复杂、动作很多，不等于低效；只有当你看到"重复、无新信息、方向偏离、只查不做"的具体证据时才压低分数。',
  '没有证据时给高分，不要猜。',
  '',
  '【怎么输出】',
  '分成四项，每一项一句话，不要合并成一段：',
  '- verdict：判断。第一句就给结论：',
  '    正常写"看起来正常。"；可疑写"它有可能开始在绕圈了。"或"它有可能在死循环。"；低效写"它已经钻进死胡同了。"或"它已经在原地打转了。"',
  '    后面可以补半句你凭的是什么，以及要不要人介入，像跟主管汇报手下的员工。',
  '- done：它已经做出什么了。依据是【已经写过的东西】和成功完成的动作；还没有产出就写"还没有产出"。不要把正在做的说成做完了。',
  '- doing：它现在正在做什么。',
  '- advice 不要单独写，并进 verdict 末尾即可。',
  '每一项都要用大白话，不要出现代码、函数名、变量名、报错原文或日志片段，也不要逐条复述它做过的动作。',
  'verdict 不超过 40 个字，done 不超过 40 个字，doing 不超过 30 个字。',
  '只输出这个 JSON：',
  '{"score": 20, "verdict": "它已经钻进死胡同了。同一个样式改到第四次，建议叫停。", "done": "把登录页的间距改了三版，都被下一次改动覆盖了。", "doing": "正在第五次重试同一个样式文件。"}',
].join('\n')

/**
 * Build the user message for one judging round.
 * @param input - the session excerpt (see inspector.js for the shape).
 * @param options - optional system / scoring prompt overrides from settings.
 * @returns the prompt text.
 */
export function buildPrompt(input, options = {}) {
  const lines = []
  lines.push(`【用户让它做的事】\n${clip(oneLine(input.goal), 2000) || '（没有捕获到用户消息）'}`)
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
  if (Array.isArray(input.written) && input.written.length > 0) {
    lines.push(`【已经写过的东西】${input.written.map((item) => `${clip(oneLine(item.path), 50)}（${item.count} 次）`).join('、')}。这些是已经落地到文件里的产出，不是计划。`)
  }
  const tally = input.tally
  if (tally !== undefined && tally !== null && tally.calls > 0) {
    const top = (map) => {
      let best = null
      for (const key of Object.keys(map ?? {})) {
        const count = Number(map[key])
        if (!Number.isFinite(count) || count <= 0) continue
        if (best === null || count > best.count) best = { key, count }
      }
      return best
    }
    const parts = [`共 ${tally.calls} 次工具调用`]
    const tool = top(tally.byTool)
    if (tool !== null && tool.count >= 3) parts.push(`同一工具最多 ${tool.count} 次（${clip(tool.key, 24)}）`)
    const file = top(tally.byFile)
    if (file !== null && file.count >= 3) parts.push(`同一文件最多 ${file.count} 次（${clip(file.key, 40)}）`)
    if (tally.streakMax >= 3) parts.push(`最长连续失败 ${tally.streakMax} 次`)
    lines.push(`【本回合累计】${parts.join('；')}。这是整轮的总数，比上面只显示最近几条更能看出是否在原地打转。`)
  }

  const scoring = typeof options.scoring === 'string' && options.scoring.trim() !== '' ? options.scoring : SCORING_PROMPT
  lines.push(scoring)
  const system = typeof options.system === 'string' && options.system.trim() !== '' ? options.system : SYSTEM_PROMPT
  return { system, user: lines.join('\n\n') }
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
  const clean = (value, limit) => (looksLikeCode(value) ? '' : oneLine(value).slice(0, limit))
  const verdict = clean(parsed.verdict ?? parsed.summary, 120)
  return {
    score: Math.max(0, Math.min(100, Math.round(score))),
    verdict,
    done: clean(parsed.done, 120),
    doing: clean(parsed.doing, 90),
    summary: verdict,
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
  const verdict = textOf('verdict') || textOf('summary')
  return {
    score: Math.max(0, Math.min(100, Math.round(score))),
    verdict,
    done: textOf('done'),
    doing: textOf('doing'),
    summary: verdict,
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
