const MAX_LINES = 90
const MAX_CHARS = 12000
const MAX_ASSISTANT = 500
const MAX_THINKING = 160
const MAX_CALL = 120
const MAX_RESULT = 120
const MAX_USER = 200
const MAX_TASK = 120

export const SYSTEM_PROMPT = [
  '你在看一个正在运行的会话，用三句话汇报它此刻的进展。',
  '只依据给出的过程，不猜测、不评价、不给建议。',
  '只输出一个 JSON 对象，不要代码块、不要任何额外文字：',
  '{"now":"此刻正在做什么","done":["已经完成的事"],"block":"卡点或风险","viz":{"kind":"flow","steps":[{"label":"复现","state":"done"}]}}',
  'now 一句话、40 字内，说这件事对任务的意义；只是等待、重试或查看结果时，概括成用户能懂的动作，不要复述命令。',
  'done 0-4 条、每条 25 字内，写具体做完的事；block 没有就留空字符串，有就 40 字内说清卡在哪。',
  '用中文、说人话，不要出现工具名、命令原文或文件路径。',
  '',
  'viz 是一张图，只从下面七种里挑一种；没有合适的结构就不要 viz 字段。',
  'state 只能是 done / active / pending / blocked，active 最多一个；label 2-6 个汉字。',
  'flow：任务分成几步，有失败、回退、重试时用。{"kind":"flow","steps":[{"label":"复现","state":"done"},{"label":"改重试","state":"active"}],"branch":{"after":1,"label":"失败","node":{"label":"回修","state":"pending"}}}',
  'block：程序框图，有判断和循环时用。{"kind":"block","nodes":[{"label":"开始","state":"done"},{"label":"发请求","state":"active"},{"label":"成功?","state":"decision"},{"label":"落盘","state":"pending"}],"loop":{"from":2,"to":1,"label":"否"}}',
  'seq：几方来回，比如你、助手、工具、子智能体。{"kind":"seq","actors":["你","助手","工具"],"messages":[{"from":0,"to":1,"label":"布置","state":"done"}]}',
  'git：当下的核心事实是提交、分支、领先/落后、分叉、合并时就优先用它。{"kind":"git","branches":[{"name":"main","commits":[{},{},{}],"ahead":44},{"name":"origin/main","commits":[{}],"ahead":10}]}；ahead 是这条分支比另一条多出的提交数，没有就不写；commits 用 1-4 个点表示。',
  'gantt：只有多件事同时在跑、各有起止且时间重叠时才用。{"kind":"gantt","now":0.6,"tasks":[{"label":"读文档","start":0,"end":0.4,"state":"done"}]}，start、end、now 用 0 到 1 的小数。按顺序走完的步骤、循环巡检、只有一个活动都不是 gantt，改用 flow 或 block。',
  'kanban：条目在待做、在做、完成之间流动。{"kind":"kanban","cards":[{"label":"扫引用","col":2,"state":"done"}]}，col 是 0、1、2。',
  'donut：只剩数量占比。{"kind":"donut","segments":[{"label":"通过","value":128,"tone":"brand"},{"label":"失败","value":6,"tone":"red"}]}',
  '同一任务里沿用已经选好的图类型；阶段、卡片的名字保持一致，不要改名，也不要合并已经画过的步骤。',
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

export function buildMessages(task, lines, kind, systemPrompt) {
  const head = task.length > 0 ? `任务：${task}` : '任务：（没有识别到明确任务，只看最近的过程）'
  const body = lines.length > 0 ? lines.join('\n') : '（刚开了个头，还没有动作）'
  const hint = typeof kind === 'string' && kind.length > 0 ? `上一轮的图类型是 ${kind}，这个任务继续用它。\n\n` : ''
  return {
    system: typeof systemPrompt === 'string' && systemPrompt.trim() !== '' ? systemPrompt : SYSTEM_PROMPT,
    user: `${hint}${head}\n\n过程（从任务开始到现在）：\n${body}`,
  }
}

const VIZ_STATES = new Set(['done', 'active', 'pending', 'blocked'])
const VIZ_TONES = new Set(['brand', 'red', 'mute'])
const MAX_LABEL = 8

function label(value) {
  return clip(oneLine(value), MAX_LABEL)
}

function state(value, fallback = 'pending') {
  const text = typeof value === 'string' ? value : ''
  return VIZ_STATES.has(text) ? text : fallback
}

function index(value, max) {
  const number = Math.round(Number(value))
  return Number.isFinite(number) && number >= 0 && number < max ? number : -1
}

function ratio(value, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(1, Math.max(0, number))
}

function items(value, max) {
  return Array.isArray(value) ? value.filter((item) => item !== null && typeof item === 'object').slice(0, max) : []
}

function vizSteps(list, max) {
  return items(list, max)
    .map((item) => ({ label: label(item.label), state: state(item.state) }))
    .filter((item) => item.label.length > 0)
}

export function parseViz(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const kind = typeof value.kind === 'string' ? value.kind : ''

  if (kind === 'flow') {
    const steps = vizSteps(value.steps, 5)
    if (steps.length < 2) return null
    const out = { kind, steps }
    const branch = value.branch
    if (branch !== null && typeof branch === 'object') {
      const after = index(branch.after, steps.length)
      const node = branch.node !== null && typeof branch.node === 'object'
        ? { label: label(branch.node.label), state: state(branch.node.state) }
        : null
      if (after >= 0 && node !== null && node.label.length > 0) {
        out.branch = { after, label: label(branch.label), node }
      }
    }
    return out
  }

  if (kind === 'block') {
    const nodes = items(value.nodes, 5)
      .map((item) => ({ label: label(item.label), state: item.state === 'decision' ? 'decision' : state(item.state) }))
      .filter((item) => item.label.length > 0)
    if (nodes.length < 2) return null
    const out = { kind, nodes }
    const loop = value.loop
    if (loop !== null && typeof loop === 'object') {
      const from = index(loop.from, nodes.length)
      const to = index(loop.to, nodes.length)
      if (from >= 0 && to >= 0 && from !== to) out.loop = { from, to, label: label(loop.label) }
    }
    return out
  }

  if (kind === 'seq') {
    const actors = Array.isArray(value.actors)
      ? value.actors.filter((item) => typeof item === 'string').map((item) => clip(oneLine(item), 6)).filter((item) => item.length > 0).slice(0, 3)
      : []
    if (actors.length < 2) return null
    const messages = items(value.messages, 6)
      .map((item) => ({
        from: index(item.from, actors.length),
        to: index(item.to, actors.length),
        label: label(item.label),
        state: state(item.state),
      }))
      .filter((item) => item.from >= 0 && item.to >= 0 && item.from !== item.to && item.label.length > 0)
    if (messages.length === 0) return null
    return { kind, actors, messages }
  }

  if (kind === 'git') {
    const branches = items(value.branches, 3)
      .map((item) => {
        const branch = {
          name: clip(oneLine(item.name), 12),
          commits: items(item.commits, 4).map((commit) => ({ state: state(commit.state, 'done') })),
        }
        const ahead = Number(item.ahead)
        if (Number.isFinite(ahead) && ahead > 0) branch.ahead = Math.min(9999, Math.round(ahead))
        return branch
      })
      .filter((item) => item.name.length > 0 && item.commits.length > 0)
    if (branches.length === 0) return null
    const out = { kind, branches }
    const merge = value.merge
    if (merge !== null && typeof merge === 'object') {
      const from = index(merge.from, branches.length)
      const to = index(merge.to, branches.length)
      if (from >= 0 && to >= 0 && from !== to) out.merge = { from, to, state: state(merge.state, 'done') }
    }
    return out
  }

  if (kind === 'gantt') {
    const tasks = items(value.tasks, 4)
      .map((item) => {
        const start = ratio(item.start, 0)
        const end = ratio(item.end, start + 0.1)
        return { label: label(item.label), start, end: end > start ? end : Math.min(1, start + 0.05), state: state(item.state) }
      })
      .filter((item) => item.label.length > 0 && item.end > item.start)
    if (tasks.length === 0) return null
    return { kind, now: ratio(value.now, 0), tasks }
  }

  if (kind === 'kanban') {
    const cards = items(value.cards, 9)
      .map((item) => ({ label: label(item.label), col: index(item.col, 3), state: state(item.state) }))
      .filter((item) => item.label.length > 0 && item.col >= 0)
    if (cards.length === 0) return null
    return { kind, cards }
  }

  if (kind === 'donut') {
    const segments = items(value.segments, 3)
      .map((item) => ({
        label: label(item.label),
        value: Math.max(0, Math.round(Number(item.value)) || 0),
        tone: VIZ_TONES.has(item.tone) ? item.tone : 'brand',
      }))
      .filter((item) => item.label.length > 0 && item.value > 0)
    if (segments.length === 0) return null
    return { kind, segments }
  }

  return null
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
  const viz = parseViz(value.viz)
  return { now, done, block, viz }
}
