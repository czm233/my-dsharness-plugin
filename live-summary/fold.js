const MAX_LINES = 90
const MAX_CHARS = 12000
const MAX_ASSISTANT = 500
const MAX_THINKING = 160
const MAX_CALL = 120
const MAX_RESULT = 120
const MAX_USER = 200
const MAX_TASK = 120

const SYSTEM_PROMPT = [
  '你在看一个正在运行的会话，用三句话汇报它此刻的进展。',
  '只依据给出的过程，不猜测、不评价、不给建议。',
  '只输出一个 JSON 对象，不要代码块、不要任何额外文字：',
  '{"now":"此刻正在做什么","done":["已经完成的事"],"block":"卡点或风险"}',
  'now 一句话、40 字内，说这件事对任务的意义；只是等待、重试或查看结果时，概括成用户能懂的动作，不要复述命令。',
  'done 0-4 条、每条 25 字内，写具体做完的事；block 没有就留空字符串，有就 40 字内说清卡在哪。',
  '用中文、说人话，不要出现工具名、命令原文或文件路径。',
].join('\n')

function clip(text, max) {
  const chars = Array.from(String(text ?? ''))
  if (chars.length <= max) return chars.join('')
  return `${chars.slice(0, max).join('')}…`
}

function oneLine(text) {
  return String(text ?? '').replace(/\s+/gu, ' ').trim()
}

function visibleText(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    else if (block?.type === 'image') parts.push('[图片]')
    else if (block?.type === 'file') parts.push('[文件]')
  }
  return parts.join('\n').trim()
}

function reasoningOf(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  const parts = []
  for (const block of content) {
    if (block?.type === 'reasoning' && typeof block.text === 'string') parts.push(block.text)
  }
  return oneLine(parts.join(' '))
}

export function describeCall(name, raw) {
  let args
  try { args = typeof raw === 'string' ? JSON.parse(raw) : raw } catch { args = undefined }
  if (args === null || typeof args !== 'object') return clip(oneLine(raw), MAX_CALL)
  if (typeof args.command === 'string') return clip(oneLine(args.command), MAX_CALL)
  const file = args.file_path ?? args.path ?? args.filePath
  if (typeof file === 'string') return clip(oneLine(file), MAX_CALL)
  if (typeof args.pattern === 'string') return clip(oneLine(args.pattern), 80)
  if (typeof args.prompt === 'string') return clip(oneLine(args.prompt), 80)
  if (typeof args.description === 'string') return clip(oneLine(args.description), 80)
  return clip(oneLine(JSON.stringify(args)), 100)
}

export function foldSession(events) {
  const list = Array.isArray(events) ? events : []
  let goal = null
  let userIndex = -1
  let userText = ''
  let goalPrompt = ''
  let lastTurn = ''

  for (let index = 0; index < list.length; index += 1) {
    const event = list[index]
    const type = event?.type
    if (type === 'goal/change') {
      const value = event?.data?.goal
      if (value !== null && typeof value?.objective === 'string' && value.objective.trim().length > 0) {
        goal = {
          index,
          text: oneLine(value.objective),
          phase: typeof value.phase === 'string' ? value.phase : '',
        }
      }
      continue
    }
    if (type === 'turn/start') { lastTurn = 'start'; continue }
    if (type === 'turn/end') { lastTurn = 'end'; continue }
    if (type !== 'user/message') continue
    if (event?.surfaceOp !== 'append') continue
    const kind = event?.data?.source?.kind
    const text = visibleText(event?.data?.content)
    if (text.length === 0) continue
    if (kind === 'goal') { goalPrompt = text; continue }
    if (kind !== undefined && kind !== 'user') continue
    userIndex = index
    userText = text
  }

  const activeGoal = goal !== null && goal.phase !== 'complete' ? goal : null
  let task = ''
  let start = -1
  if (activeGoal !== null) {
    task = activeGoal.text
    start = activeGoal.index
  } else if (userIndex >= 0) {
    task = userText
    start = userIndex
  } else if (goalPrompt.length > 0) {
    task = goalPrompt
    start = 0
  }
  if (start < 0) start = Math.max(0, list.length - 120)

  const lines = []
  const calls = new Map()
  let toolCount = 0

  for (let index = start + 1; index < list.length; index += 1) {
    const event = list[index]
    const type = event?.type
    const data = event?.data

    if (type === 'user/message') {
      if (event?.surfaceOp !== 'append') continue
      const kind = data?.source?.kind
      if (kind !== undefined && kind !== 'user') continue
      const text = oneLine(visibleText(data?.content))
      if (text.length === 0) continue
      lines.push(`用户：${clip(text, MAX_USER)}`)
      continue
    }

    if (type === 'assistant/message') {
      if (event?.surfaceOp !== 'append') continue
      const message = data?.message
      const thinking = reasoningOf(message)
      if (thinking.length > 0) lines.push(`思考：${clip(thinking, MAX_THINKING)}`)
      const text = oneLine(visibleText(message?.content))
      if (text.length > 0) lines.push(`助手：${clip(text, MAX_ASSISTANT)}`)
      continue
    }

    if (type === 'tool/call') {
      toolCount += 1
      const name = typeof data?.name === 'string' && data.name.length > 0 ? data.name : 'tool'
      const entry = { name, detail: describeCall(name, data?.arguments), failed: false, text: '' }
      entry.text = `工具 ${name}：${entry.detail}`
      lines.push(entry.text)
      if (typeof data?.callId === 'string' && data.callId.length > 0) {
        calls.set(data.callId, { entry, at: lines.length - 1 })
      }
      continue
    }

    if (type === 'tool/result') {
      const message = data?.message
      const callId = typeof message?.toolCallId === 'string'
        ? message.toolCallId
        : (typeof data?.callId === 'string' ? data.callId : '')
      const found = calls.get(callId)
      if (found === undefined) continue
      const result = clip(oneLine(visibleText(message?.content)), MAX_RESULT)
      const failed = message?.isError === true
      found.entry.failed = failed
      lines[found.at] = `${found.entry.text}${result.length > 0 ? ` → ${result}` : ''}${failed ? '（失败）' : ''}`
    }
  }

  let total = 0
  const kept = []
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]
    total += line.length + 1
    if (kept.length >= MAX_LINES) break
    if (total > MAX_CHARS && kept.length >= 20) break
    kept.push(line)
  }
  kept.reverse()

  return {
    task: clip(oneLine(task), MAX_TASK),
    running: lastTurn === 'start',
    lines: kept,
    toolCount,
    started: start >= 0,
  }
}

export function buildMessages(task, lines) {
  const head = task.length > 0 ? `任务：${task}` : '任务：（没有识别到明确任务，只看最近的过程）'
  const body = lines.length > 0 ? lines.join('\n') : '（刚开了个头，还没有动作）'
  return {
    system: SYSTEM_PROMPT,
    user: `${head}\n\n过程（从任务开始到现在）：\n${body}`,
  }
}

export function parseSummary(text) {
  const raw = String(text ?? '').trim()
  if (raw.length === 0) return null
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let value
  try { value = JSON.parse(raw.slice(start, end + 1)) } catch { return null }
  if (value === null || typeof value !== 'object') return null
  const now = clip(oneLine(value.now), 80)
  if (now.length === 0) return null
  const done = Array.isArray(value.done)
    ? value.done.filter((item) => typeof item === 'string').map((item) => clip(oneLine(item), 40)).filter((item) => item.length > 0).slice(0, 4)
    : []
  const block = clip(oneLine(value.block), 80)
  return { now, done, block }
}