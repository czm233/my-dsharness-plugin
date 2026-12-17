/**
 * Host half of Quick Ask (临时提问).
 *
 * The floating card is a browser-only surface; this half owns the one thing it
 * cannot do safely itself: call a model without creating a Session. Every ask
 * is a single `llm.stream` round trip with the quote as system context and the
 * card's own thread as messages, so nothing lands in the session log, the
 * sidebar, or the workspace.
 *
 * Routes:
 * - POST /api/quick-ask/ask       NDJSON stream: {type:"delta"|"done"|"error"}
 * - GET/POST /api/quick-ask/settings
 * - POST /api/quick-ask/log       bounded client diagnostics (no DevTools here)
 */

import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const HOME = process.env.HOME ?? '.'
const DIR = join(HOME, 'Library', 'Application Support', 'dsh-quick-ask')
const LOG_FILE = join(DIR, 'client-events.jsonl')
const SETTINGS_FILE = join(DIR, 'settings.json')
const MAX_LOG_BYTES = 2 * 1024 * 1024

const DEFAULTS = { provider: '', model: '', maxTokens: 900, suggestions: true }
const MAX_QUOTE = 8000
const MAX_MESSAGE = 8000
const MAX_CONTEXT = 6000
const MAX_MESSAGES = 20
/** Whole-session transcript budget; older lines drop first so recent work stays readable. */
const MAX_TRANSCRIPT = 60000

/** 追问建议：回答短于这个长度就不生成，免得「好的，我改好了」下面也挂三个问题。 */
const MIN_SUGGEST_ANSWER = 160
const MAX_SUGGEST_ANSWER = 6000
const MAX_SUGGEST_PICK = 3
const SUGGEST_CACHE_MAX = 300
const SUGGEST_TIMEOUT_MS = 120000

const SUGGEST_PROMPT = [
  "你是「回复后追问」生成器。看完用户这一轮的问题和助手刚发的回答，生成三组各 3 条的内容：",
  "- questions：帮用户把正在做的事继续推进下去的问题；",
  "- quizzes：检验用户是否真看懂这条回答的小题；",
  "- wonders：用户可能不懂的术语，用用户自己的口吻发问。",
  "",
  "【questions｜继续推进】",
  "- 3 条，每条不超过 36 个汉字，必须是完整、具体的问句，目的是让用户手头的任务继续推进下去。",
  "- 恰好 1 条「卡点确认」，kind 填 check：指出这条回答里还悬着、会挡住下一步的环节，问清它（要谁确认、依赖什么前提、现在还缺什么）。",
  "- 另外 2 条「下一步」，kind 填 extend：1 条问马上能做什么、具体怎么做；另 1 条问怎么验证做成了，或者还差哪些信息/条件。两条不要问同一件事。",
  "- 不要问名词解释、概念含义或流程介绍（这些归 wonders）；也不要问空泛的「接下来怎么办」，或这条回答已经讲清楚的内容。",
  "",
  "【quizzes｜你知道吗】",
  "- 3 道检验用户是否真看懂这条回答的小题，像朋友随口一问，不强制固定开头。",
  "- 每道只问一个点，不超过 32 个汉字；必须一句话能答，答错能立刻指出错在哪。",
  "- 三道题问不同的点：比如一道问结论、一道问前提、一道问边界；不要换个说法问同一件事。",
  "- 只能问这条回答里已经给出的内容（结论、前提、代价、边界），不许引入回答之外的概念。",
  "- 优先问：这轮最关键的结论是什么？它依赖哪个前提？什么情况下就不成立？",
  "- 不要是非题；禁止评价题和论文题（「怎么评价」「有什么取舍」「失去了什么、换来了什么」这类要写一段话的）。",
  "- 不要和 questions 重复。",
  "",
  "【wonders｜我想知道】",
  "- 3 条用户口吻的术语追问，每条不超过 40 个汉字。",
  "- 从回答里挑 3 个用户可能不懂、又真正影响理解的非常识术语或说法（专业名词、缩写、工具名、流程名等）；优先挑回答里没解释过的，不要选常识词。",
  "- 三条句式不要一样；可参考：「我想知道 xxxx 是什么」「xxxx 的流程是什么，给我介绍一下」「xxx 是怎么做到的」。",
  "- xxxx 要换成回答里原样出现过的具体词，每条只问一个；不要问回答里已经讲清楚的，不要和 questions 重复。",
  "",
  "【共同要求】",
  "- 三组各自正好 3 条，组内和组间都不要重复或换着说法问同一件事。",
  "- 只依据用户的问题和这条回答，不要编造对话里没出现过的目标或背景。",
  "- 用户用什么语言提问，就用什么语言出题。",
  "- 只输出 JSON，不要解释、不要代码块：",
  "{\"questions\":[{\"kind\":\"check\",\"text\":\"...\"},{\"kind\":\"extend\",\"text\":\"...\"},{\"kind\":\"extend\",\"text\":\"...\"}],\"quizzes\":[\"...\",\"...\",\"...\"],\"wonders\":[\"...\",\"...\",\"...\"]}",
].join('\n')

const QUIZ_PROMPT = [
  '你是判卷人。用户刚看完助手的一段回答，现在用自己的话回答一道检验题，你要判断他的答案对不对。',
  '按三档判定：对 / 半对 / 不对。',
  '规则：',
  '1. 第一行只写结论，用「对」「半对」「不对」开头；评的是答案，不是用户本人。',
  '2. 然后指出他答对了什么、漏了哪个环节、错在哪；不要复述题目。',
  '3. 如果半对或不对，用一两句话给出正确说法。',
  '4. 用户答「不知道」「不会」或明显放弃时：不要说「你放弃了」「没认真」这类话，直接给出答案，一句话讲清关键点。',
  '5. 不要场面话，不要因为用户写得多就算对；答得含糊按半对处理。',
  '6. 总共不超过 150 字，用用户的语言。',
].join('\n')

const SYSTEM_PROMPT = [
  '你是一个即问即答的助手。用户从正在进行的对话里引用了一段文字，然后向你提问。',
  '系统会给出这段文字所在的上下文（原消息及前文），用来理解用户所指；只回答用户的问题。',
  '回答要短、直接、可读。用户使用什么语言就用什么语言回答。',
  '可以用 Markdown，但不要写开场白、不要复述引用或上下文、不要附加无关建议。',
].join('\n')

const SESSION_PROMPT = [
  '你是一个即问即答的助手。用户正在盯一个还在跑的会话，想先弄清情况，再决定要不要补资料或纠偏。',
  '系统会给出：用户发过的每条消息（可能是很早以前的），以及这个会话当前这一回合从开始到现在的过程——它的回复、思考摘要、工具调用与结果。',
  '更早回合的回复不会给出，那是已经汇报过的内容；不要假装看过。',
  '回答要短、直接、可读，基于给出的内容说，不要猜；用户使用什么语言就用什么语言回答。',
  '可以用 Markdown，但不要写开场白、不要复述记录、不要附加无关建议。',
].join('\n')

/** 设置页里可查看 / 可修改的 prompt，键是存盘名。 */
export const PROMPT_DEFAULTS = {
  answer: SYSTEM_PROMPT,
  session: SESSION_PROMPT,
  suggest: SUGGEST_PROMPT,
  quiz: QUIZ_PROMPT,
}
const PROMPT_KEYS = Object.keys(PROMPT_DEFAULTS)
const MAX_PROMPT = 20000

/** Append one bounded diagnostics line; never throws into the request path. */
function trace(event, extra = {}) {
  try {
    mkdirSync(DIR, { recursive: true })
    try {
      if (statSync(LOG_FILE).size > MAX_LOG_BYTES) renameSync(LOG_FILE, join(DIR, 'client-events.1.jsonl'))
    } catch { /* missing file is the normal case */ }
    const line = JSON.stringify({ t: new Date().toISOString(), event, ...extra })
    appendFileSync(LOG_FILE, `${line.slice(0, 2000)}\n`)
  } catch { /* diagnostics only */ }
}

function readSettings() {
  try {
    const parsed = JSON.parse(readFileSync(SETTINGS_FILE, 'utf8'))
    return parsed !== null && typeof parsed === 'object' ? { ...DEFAULTS, ...parsed } : { ...DEFAULTS }
  } catch {
    return { ...DEFAULTS }
  }
}

function writeSettings(next) {
  try {
    mkdirSync(DIR, { recursive: true })
    writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2), 'utf8')
    return true
  } catch {
    return false
  }
}

/** 当前生效的 prompt：设置里存了非空值就用它，否则回落到内置默认。 */
function promptValues(settings) {
  const stored = settings?.prompts !== null && typeof settings?.prompts === 'object' ? settings.prompts : {}
  const out = {}
  for (const key of PROMPT_KEYS) {
    const value = stored[key]
    out[key] = typeof value === 'string' && value.trim() !== '' ? value : PROMPT_DEFAULTS[key]
  }
  return out
}

function sanitizeSettings(input) {
  const out = {}
  if (input === null || typeof input !== 'object') return out
  if (typeof input.provider === 'string') out.provider = input.provider.trim().slice(0, 200)
  if (typeof input.model === 'string') out.model = input.model.trim().slice(0, 200)
  if (input.maxTokens !== undefined) {
    const value = Math.round(Number(input.maxTokens))
    if (Number.isFinite(value)) out.maxTokens = Math.min(4000, Math.max(64, value))
  }
  if (typeof input.suggestions === 'boolean') out.suggestions = input.suggestions
  if (input.prompts !== null && typeof input.prompts === 'object' && !Array.isArray(input.prompts)) {
    const prompts = {}
    for (const key of PROMPT_KEYS) {
      if (typeof input.prompts[key] !== 'string') continue
      const text = input.prompts[key].trim()
      if (text.length === 0) continue
      prompts[key] = text.slice(0, MAX_PROMPT)
    }
    out.prompts = prompts
  }
  return out
}

function textOf(message) {
  if (message === null || typeof message !== 'object') return null
  if (message.role !== 'user' && message.role !== 'assistant') return null
  if (typeof message.text !== 'string') return null
  const text = message.text.trim()
  if (text.length === 0 || text.length > MAX_MESSAGE) return null
  return { role: message.role, text }
}

/** Visible text of one message's content blocks; reasoning and tool payloads stay out. */
function visibleText(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) parts.push(block.text)
    else if (block.type === 'image') parts.push('[图片]')
    else if (block.type === 'file') parts.push('[文件]')
  }
  return parts.join('\n\n').trim()
}

/** One message's worth of text, capped so a single paste cannot eat the budget. */
const MAX_USER_MESSAGE = 4000
const MAX_ASSISTANT = 6000
const MAX_THINKING = 400
const MAX_CALL_DETAIL = 150
const MAX_CALL_RESULT = 200
/** `goal` rounds carry the task the user set, so a clipped copy is kept. */
const TASK_SOURCE = 'goal'
const TASK_CLIP = 400

function oneLine(text) {
  return String(text ?? '').replace(/\s+/gu, ' ').trim()
}

function clipTo(text, max) {
  return text.length <= max ? text : `${text.slice(0, max)}…`
}

/** Reasoning blocks of one assistant message, joined into one line. */
function reasoningOf(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  const parts = []
  for (const block of content) {
    if (block?.type === 'reasoning' && typeof block.text === 'string') parts.push(block.text)
  }
  return oneLine(parts.join('\n'))
}

/** The one useful line of a tool call: the command or the path it touched. */
function describeCall(name, argumentsText) {
  let args
  try { args = JSON.parse(argumentsText) } catch { args = undefined }
  if (args === null || typeof args !== 'object') return clipTo(oneLine(argumentsText), MAX_CALL_DETAIL)
  if (typeof args.command === 'string') return clipTo(oneLine(args.command), MAX_CALL_DETAIL)
  const file = args.file_path ?? args.path ?? args.filePath
  if (typeof file === 'string') return clipTo(oneLine(file), MAX_CALL_DETAIL)
  if (typeof args.pattern === 'string') return clipTo(oneLine(args.pattern), 100)
  return clipTo(oneLine(JSON.stringify(args)), 120)
}

function renderEntry(entry) {
  if (entry.kind === 'user') return `用户：\n${entry.text}`
  if (entry.kind === 'task') return `任务：\n${entry.text}`
  if (entry.kind === 'assistant') return `助手：\n${entry.text}`
  if (entry.kind === 'thinking') return `思考：${entry.text}`
  if (entry.result.length === 0) return `工具：${entry.name} ${entry.detail}${entry.error ? '\n结果：（失败）' : ''}`
  return `工具：${entry.name} ${entry.detail}\n结果：${entry.result}${entry.error ? '（失败）' : ''}`
}

/**
 * Fold one committed session log into the excerpt the card sends.
 *
 * The user's own messages are kept from the whole session: "did I already tell
 * it this" is exactly what the card is for. For the agent, only the current
 * turn counts — from the last human message to now — because earlier turns were
 * already reported and answered. Append-origin surface events are the human
 * transcript; replacement copies are model-only (`/compact`, shadowed resends).
 */
export function foldTranscript(events) {
  const turns = []
  const current = []
  const calls = new Map()
  let goal = null
  let goalPrompt = ''
  let title = ''

  for (const event of events) {
    const data = event?.data
    if (event?.type === 'session/title' && typeof data?.title === 'string') {
      title = data.title.trim()
      continue
    }
    if (event?.type === 'goal/change') {
      const objective = data?.goal?.objective
      if (typeof objective === 'string' && objective.trim().length > 0) {
        goal = { objective: objective.trim(), phase: typeof data.goal.phase === 'string' ? data.goal.phase : '' }
      }
      continue
    }
    if (event?.type === 'user/message') {
      const text = visibleText(data?.content)
      if (text.length === 0) continue
      const kind = data?.source?.kind
      if (kind === 'user') {
        const message = { kind: 'user', text: clipTo(text, MAX_USER_MESSAGE) }
        turns.push(message)
        current.length = 0
        calls.clear()
        current.push(message)
      } else if (kind === TASK_SOURCE) {
        // Fallback for logs without goal/change: the continuation prompt names
        // the task too.
        goalPrompt = clipTo(text, TASK_CLIP)
      }
      continue
    }
    // `tool/call` is a log record, not a surface event: it never carries surfaceOp.
    if (event?.type !== 'tool/call' && event?.surfaceOp !== 'append') continue
    if (event?.type === 'assistant/message') {
      const message = data?.message
      const thinking = reasoningOf(message)
      if (thinking.length > 0) current.push({ kind: 'thinking', text: clipTo(thinking, MAX_THINKING) })
      const text = visibleText(message?.content)
      if (text.length > 0) current.push({ kind: 'assistant', text: clipTo(text, MAX_ASSISTANT) })
    } else if (event?.type === 'tool/call') {
      const name = typeof data?.name === 'string' && data.name.length > 0 ? data.name : 'tool'
      const entry = { kind: 'tool', name, detail: describeCall(name, data?.arguments), result: '', error: false }
      current.push(entry)
      if (typeof data?.callId === 'string' && data.callId.length > 0) calls.set(data.callId, entry)
    } else if (event?.type === 'tool/result') {
      const message = data?.message
      const callId = typeof message?.toolCallId === 'string' ? message.toolCallId
        : typeof data?.callId === 'string' ? data.callId : ''
      const entry = calls.get(callId)
      if (entry === undefined) continue
      entry.result = clipTo(oneLine(visibleText(message?.content)), MAX_CALL_RESULT)
      entry.error = message?.isError === true
    }
  }

  // A finished goal is history; the user's own messages carry what happened next.
  const task = goal === null
    ? goalPrompt
    : (goal.phase === 'complete' ? '' : clipTo(goal.objective, TASK_CLIP))
  const prior = turns.slice(0, -1).map(renderEntry)
  const headParts = task.length === 0 ? prior : [`任务：\n${task}`, ...prior]
  const parts = [...headParts, ...current.map(renderEntry)]
  if (parts.length === 0) return ''
  const head = title.length === 0 ? '' : `会话标题：${title.slice(0, 200)}\n\n`
  const dropped = new Set()
  const size = () => head.length + parts.reduce((sum, part, index) => (dropped.has(index) ? sum : sum + part.length + 2), 0)
  let clipped = false
  // Older steps of this turn go first; the message that started it stays.
  let index = headParts.length + 1
  while (size() > MAX_TRANSCRIPT && index < parts.length - 1) {
    dropped.add(index)
    clipped = true
    index += 1
  }
  // Then the oldest of the user's own earlier messages.
  index = task.length === 0 ? 0 : 1
  while (size() > MAX_TRANSCRIPT && index < headParts.length) {
    dropped.add(index)
    clipped = true
    index += 1
  }
  const body = parts.filter((_, position) => !dropped.has(position)).join('\n\n')
  return `${clipped ? '（较早的内容已省略）\n\n' : ''}${head}${body}`.trim()
}

/** Read one session's whole transcript without making it live. */
async function readTranscript(ctx, sessionId) {
  const query = typeof ctx.get === 'function' ? ctx.get('sessionQuery') : undefined
  if (query === undefined || typeof query.readSession !== 'function') return { error: '会话读取服务不可用', status: 503 }
  let snapshot
  try {
    snapshot = await query.readSession(sessionId)
  } catch {
    return { error: '读不到这个会话的记录', status: 404 }
  }
  const events = Array.isArray(snapshot?.events) ? snapshot.events : []
  return { text: foldTranscript(events) }
}

/** Resolve the model: plugin settings first, then the calling session, then the default. */
function resolveModel(ctx, body) {
  const settings = readSettings()
  if (settings.provider.length > 0 && settings.model.length > 0) {
    return { provider: settings.provider, model: settings.model, source: 'settings' }
  }
  const session = body?.session
  if (session !== null && typeof session === 'object'
    && typeof session.provider === 'string' && session.provider.length > 0
    && typeof session.model === 'string' && session.model.length > 0) {
    return { provider: session.provider, model: session.model, source: 'session' }
  }
  try {
    const fallback = ctx.get('agentDefaultModel')?.currentSelection?.()
    if (typeof fallback?.provider === 'string' && fallback.provider.length > 0
      && typeof fallback?.model === 'string' && fallback.model.length > 0) {
      return { provider: fallback.provider, model: fallback.model, source: 'default' }
    }
  } catch { /* service unavailable — reported as an error below */ }
  return null
}

// ---- 追问建议 ------------------------------------------------------------

/** 会话里最大的 turn 号；没有回合时是 0。 */
export function lastTurnOf(events) {
  let max = 0
  for (const event of events) {
    if (event?.type === 'turn/start' && typeof event.data?.turn === 'number') {
      max = Math.max(max, event.data.turn)
    }
  }
  return max
}

/** 取某一轮的用户提问与最终回答（只算追加到表面的消息）。 */
export function extractTurn(events, turn) {
  let pending = ''
  let question = ''
  let inTurn = false
  const answers = []
  for (const event of events) {
    const data = event?.data
    if (event?.type === 'turn/start') {
      if (data?.turn === turn) { inTurn = true; question = pending }
      else if (inTurn) break
      continue
    }
    if (event?.type === 'user/message' && event.surfaceOp === 'append' && data?.source?.kind === 'user') {
      const text = visibleText(data?.content)
      if (text.length === 0) continue
      // 用户消息有时落在 turn/start 之前，有时落在之后；两种都认。
      if (inTurn) { if (question.length === 0) question = text }
      else pending = text
      continue
    }
    if (!inTurn) continue
    if (event?.type === 'assistant/message' && event.surfaceOp === 'append') {
      const text = visibleText(data?.message?.content)
      if (text.length > 0) answers.push(text)
    }
  }
  return {
    question: clipTo(question, MAX_USER_MESSAGE),
    answer: clipTo(answers.join('\n\n'), MAX_SUGGEST_ANSWER),
  }
}

/** 模型可能把 JSON 包在代码块或解释里，只取最外层对象。 */
export function parseQuestions(text) {
  const empty = { items: [], quizzes: [], wonders: [] }
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return empty
  let parsed
  try { parsed = JSON.parse(text.slice(start, end + 1)) } catch { return empty }
  const list = Array.isArray(parsed?.questions) ? parsed.questions : []
  const out = []
  const seen = new Set()
  for (const item of list) {
    if (out.length >= MAX_SUGGEST_PICK) break
    const raw = typeof item === 'string' ? item : item?.text
    const line = oneLine(String(raw ?? '')).replace(/^["'「]+|["'」]+$/gu, '')
    if (line.length < 4 || line.length > 60) continue
    if (seen.has(line)) continue
    seen.add(line)
    out.push({ kind: item?.kind === 'check' ? 'check' : 'extend', text: line })
  }
  const rawQuizzes = Array.isArray(parsed?.quizzes) ? parsed.quizzes : (typeof parsed?.quiz === 'string' ? [parsed.quiz] : [])
  const quizzes = []
  for (const candidate of rawQuizzes) {
    const line = oneLine(String(candidate ?? '')).replace(/^["'「]+|["'」]+$/gu, '')
    if (line.length < 4 || line.length > 80) continue
    if (quizzes.includes(line)) continue
    quizzes.push(line)
    if (quizzes.length >= 3) break
  }
  const rawWonders = Array.isArray(parsed?.wonders) ? parsed.wonders : []
  const wonders = []
  for (const candidate of rawWonders) {
    const line = oneLine(String(candidate ?? '')).replace(/^["'「]+|["'」]+$/gu, '')
    if (line.length < 4 || line.length > 80) continue
    if (wonders.includes(line)) continue
    wonders.push(line)
    if (wonders.length >= 3) break
  }
  return { items: out, quizzes, wonders }
}

/** sessionId:turn → 已生成的问题。纯内存，进程重启后重新生成即可。 */
const suggestCache = new Map()
const suggestInflight = new Map()

function rememberSuggestions(key, payload) {
  suggestCache.set(key, payload)
  while (suggestCache.size > SUGGEST_CACHE_MAX) {
    const oldest = suggestCache.keys().next().value
    suggestCache.delete(oldest)
  }
}

/** 追问这么短的输出一律 low 档：推理模型的高档位会把 token 全用在想上，一分钟也吐不出字。 */
async function collectSuggestionText(llm, options) {
  let text = ''
  let finish = ''
  let usage
  const upstream = llm.stream(options)
  for await (const chunk of upstream) {
    if (chunk?.type === 'text-delta') text += chunk.text
    else if (chunk?.type === 'usage') usage = chunk.usage
    else if (chunk?.type === 'finish') {
      finish = String(chunk.reason?.kind ?? '')
      if (chunk.reason?.kind === 'error') throw new Error(chunk.reason?.failure?.message ?? 'model error')
    }
  }
  return { text, finish, usage }
}

/** One non-streaming model round trip: the JSON is only usable once it is complete. */
async function generateSuggestions(ctx, body, question, answer) {
  const llm = typeof ctx.get === 'function' ? ctx.get('llm') : undefined
  if (llm === undefined || typeof llm.stream !== 'function') return { items: [], quizzes: [], wonders: [] }
  const selection = resolveModel(ctx, body)
  if (selection === null) return { items: [], quizzes: [], wonders: [] }
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), SUGGEST_TIMEOUT_MS)
  const started = Date.now()
  try {
    const prompts = promptValues(readSettings())
    const options = {
      provider: selection.provider,
      model: selection.model,
      maxTokens: 12000,
      messages: [{
        id: randomUUID(),
        role: 'system',
        content: [{
          type: 'text',
          text: `${prompts.suggest}\n\n用户的问题：\n<<<\n${question}\n>>>\n\n助手的回答：\n<<<\n${answer}\n>>>`,
        }],
      }],
      signal: abort.signal,
    }
    let result
    let effort = 'low'
    try {
      result = await collectSuggestionText(llm, { ...options, reasoningEffort: 'low' })
    } catch (error) {
      // 有的模型不声明 off 档，这种就直接用它的默认档重试一次。
      if (!/reasoning effort/i.test(String(error?.message ?? error))) throw error
      effort = 'unset'
      result = await collectSuggestionText(llm, options)
    }
    const text = result.text
    const parsed = parseQuestions(text)
    trace('suggest-done', {
      count: parsed.items.length,
      quizzes: parsed.quizzes.length,
      wonders: parsed.wonders.length,
      chars: text.length,
      finish: result.finish,
      effort,
      out: result.usage?.outputTokens,
      think: result.usage?.reasoningTokens,
      ms: Date.now() - started,
    })
    return parsed
  } catch (error) {
    trace('suggest-error', { message: String(error?.message ?? error), ms: Date.now() - started })
    return { items: [], quizzes: [], wonders: [] }
  } finally {
    clearTimeout(timer)
  }
}

async function handleSuggest(ctx, request) {
  let body
  try { body = await request.json() } catch { return jsonResponse(400, { error: 'invalid json' }) }
  const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : ''
  const turn = Number(body?.turn)
  if (sessionId.length === 0 || !Number.isFinite(turn) || turn < 1) {
    return jsonResponse(400, { error: 'missing sessionId or turn' })
  }
  if (readSettings().suggestions === false) return jsonResponse(200, { items: [], quizzes: [], wonders: [] })

  const key = `${sessionId}:${turn}`
  const cached = suggestCache.get(key)
  if (cached !== undefined) return jsonResponse(200, cached)

  const query = typeof ctx.get === 'function' ? ctx.get('sessionQuery') : undefined
  if (query === undefined || typeof query.readSession !== 'function') return jsonResponse(200, { items: [], quizzes: [], wonders: [] })
  let events = []
  try {
    const snapshot = await query.readSession(sessionId)
    events = Array.isArray(snapshot?.events) ? snapshot.events : []
  } catch {
    return jsonResponse(200, { items: [], quizzes: [], wonders: [] })
  }
  // 只有最后完成的一轮现生成；更早的轮次只在缓存命中时显示，免得滚历史把模型调爆。
  if (lastTurnOf(events) !== turn) return jsonResponse(200, { items: [], quizzes: [], wonders: [] })

  const { question, answer } = extractTurn(events, turn)
  if (answer.length < MIN_SUGGEST_ANSWER) return jsonResponse(200, { items: [], quizzes: [], wonders: [] })

  let pending = suggestInflight.get(key)
  if (pending === undefined) {
    pending = generateSuggestions(ctx, body, question, answer)
      .finally(() => { suggestInflight.delete(key) })
    suggestInflight.set(key, pending)
  }
  const result = await pending
  if (result.items.length === 0 && result.quizzes.length === 0 && result.wonders.length === 0) {
    return jsonResponse(200, { items: [], quizzes: [], wonders: [] })
  }
  const payload = { items: result.items, answer, quizzes: result.quizzes, wonders: result.wonders }
  rememberSuggestions(key, payload)
  return jsonResponse(200, payload)
}

function jsonResponse(status, value) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

/**
 * Stream one answer as NDJSON lines so the card can paint before the model finishes.
 * @param ctx - Host context.
 * @param request - buffered POST request.
 * @returns streaming response.
 */
async function handleAsk(ctx, request) {
  let body
  try {
    body = await request.json()
  } catch {
    return jsonResponse(400, { error: 'invalid json' })
  }

  const scope = body?.scope === 'quiz' ? 'quiz' : (body?.scope === 'session' ? 'session' : 'quote')
  const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : ''
  let quote = typeof body?.quote === 'string' ? body.quote.trim() : ''
  let context = typeof body?.context === 'string' ? body.context.trim().slice(0, MAX_CONTEXT) : ''
  const quizQuestion = typeof body?.question === 'string' ? body.question.trim().slice(0, 500) : ''
  let transcript = ''
  if (scope === 'session') {
    if (sessionId.length === 0) return jsonResponse(400, { error: 'missing sessionId' })
    const read = await readTranscript(ctx, sessionId)
    if (read.error !== undefined) return jsonResponse(read.status, { error: read.error })
    if (read.text.length === 0) return jsonResponse(409, { error: '这个会话还没有可以读取的内容' })
    transcript = read.text
    quote = ''
    context = ''
  } else {
    if (quote.length === 0) return jsonResponse(400, { error: 'quote is empty' })
    if (quote.length > MAX_QUOTE) return jsonResponse(400, { error: 'quote is too long' })
    if (scope === 'quiz' && quizQuestion.length === 0) return jsonResponse(400, { error: 'missing question' })
  }
  const messages = Array.isArray(body?.messages) ? body.messages.map(textOf).filter(Boolean).slice(-MAX_MESSAGES) : []
  if (messages.length === 0) return jsonResponse(400, { error: 'no question' })

  const llm = typeof ctx.get === 'function' ? ctx.get('llm') : undefined
  if (llm === undefined || typeof llm.stream !== 'function') return jsonResponse(503, { error: '模型服务不可用' })

  const selection = resolveModel(ctx, body)
  if (selection === null) return jsonResponse(409, { error: '没有可用的模型，请先在设置里选一个' })

  const settings = readSettings()
  const prompts = promptValues(settings)
  const maxTokens = Math.min(4000, Math.max(64, Number(settings.maxTokens) || DEFAULTS.maxTokens))
  const abort = new AbortController()
  const onAbort = () => abort.abort()
  if (request.signal.aborted) abort.abort()
  else request.signal.addEventListener('abort', onAbort, { once: true })

  trace('ask-start', {
    source: selection.source,
    provider: selection.provider,
    model: selection.model,
    scope,
    quoteChars: quote.length,
    contextChars: context.length,
    transcriptChars: transcript.length,
    messages: messages.length,
  })

  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    async start(controller) {
      const send = (value) => controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`))
      let text = ''
      try {
        const upstream = llm.stream({
          provider: selection.provider,
          model: selection.model,
          maxTokens,
          messages: [
            {
              id: randomUUID(),
              role: 'system',
              content: [{
                type: 'text',
                text: scope === 'session'
                  ? `${prompts.session}\n\n会话记录：\n<<<\n${transcript}\n>>>`
                  : scope === 'quiz'
                    ? `${prompts.quiz}\n\n助手的回答：\n<<<\n${quote}\n>>>\n\n检验题：\n${quizQuestion}`
                    : (context.length === 0
                      ? `${prompts.answer}\n\n引用原文：\n<<<\n${quote}\n>>>`
                      : `${prompts.answer}\n\n引用原文：\n<<<\n${quote}\n>>>\n\n引用在会话中的上下文（仅用于理解所指）：\n<<<\n${context}\n>>>`),
              }],
            },
            ...messages.map((message) => ({
              id: randomUUID(),
              role: message.role,
              content: [{ type: 'text', text: message.text }],
              // Adapters read `source` on assistant history (pi-ai: source.replayState,
              // deepseek: source.kind); a bare assistant message breaks turn two.
              ...(message.role === 'assistant'
                ? { source: { kind: 'model', provider: selection.provider, model: selection.model } }
                : {}),
            })),
          ],
          signal: abort.signal,
        })
        for await (const chunk of upstream) {
          if (chunk?.type === 'text-delta') {
            text += chunk.text
            send({ type: 'delta', text: chunk.text })
          } else if (chunk?.type === 'finish' && chunk.reason?.kind === 'error') {
            throw new Error(chunk.reason?.failure?.message ?? 'model error')
          }
        }
        send({ type: 'done' })
        trace('ask-done', { chars: text.length })
      } catch (error) {
        const message = String(error?.message ?? error)
        try { send({ type: 'error', message }) } catch { /* the peer is gone */ }
        trace('ask-error', { message })
      } finally {
        try { controller.close() } catch { /* already closed */ }
        request.signal.removeEventListener('abort', onAbort)
      }
    },
    cancel() {
      abort.abort()
      trace('ask-cancel', {})
    },
  })

  return new Response(stream, {
    headers: {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store',
      'x-accel-buffering': 'no',
    },
  })
}

function handleSettings(request) {
  if (request.method === 'GET') {
    const settings = readSettings()
    return jsonResponse(200, {
      provider: settings.provider,
      model: settings.model,
      maxTokens: settings.maxTokens,
      suggestions: settings.suggestions !== false,
      prompts: promptValues(settings),
      promptDefaults: PROMPT_DEFAULTS,
    })
  }
  return request.json().then((body) => {
    const next = { ...readSettings(), ...sanitizeSettings(body?.settings ?? body) }
    if (next.provider.length === 0) next.model = ''
    writeSettings(next)
    trace('settings-saved', { provider: next.provider, model: next.model })
    return jsonResponse(200, { ...next, prompts: promptValues(next), promptDefaults: PROMPT_DEFAULTS })
  }).catch(() => jsonResponse(400, { error: 'invalid json' }))
}

function handleLog(request) {
  return request.json().then((body) => {
    const lines = Array.isArray(body?.lines) ? body.lines.slice(0, 200) : []
    for (const line of lines) trace('client', line !== null && typeof line === 'object' ? line : { value: String(line) })
    return new Response(null, { status: 204 })
  }).catch(() => new Response(null, { status: 204 }))
}

export function apply(ctx) {
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['connection'], (child) => {
    const routes = [
      { path: '/api/quick-ask/ask', methods: ['POST'], fetch: (request) => handleAsk(ctx, request), name: 'quick-ask: ask route' },
      { path: '/api/quick-ask/suggest', methods: ['POST'], fetch: (request) => handleSuggest(ctx, request), name: 'quick-ask: suggest route' },
      { path: '/api/quick-ask/settings', methods: ['GET', 'POST'], fetch: (request) => handleSettings(request), name: 'quick-ask: settings route' },
      { path: '/api/quick-ask/log', methods: ['POST'], fetch: (request) => handleLog(request), name: 'quick-ask: log route' },
    ]
    for (const route of routes) {
      child.effect(() => {
        const dispose = child.connection.fetch.register({
          path: route.path,
          methods: route.methods,
          requestBody: 'buffered',
          fetch: route.fetch,
        })
        return () => { if (typeof dispose === 'function') dispose() }
      }, route.name)
    }
  })
  trace('boot', {})
}
