/**
 * Behavioural inspector for running turns.
 *
 * Pure logic, no timers and no I/O: the Host half feeds it session events, the
 * client renders whatever `evaluate` returns. Every signal here is a local
 * count or a string comparison, so watching every session costs nothing beyond
 * the events the harness already emits.
 *
 * Two levels only: `watch` (worth a glance) and `alert` (clearly stuck).
 */

const LIMITS = {
  calls: 40,
  results: 20,
  reasonings: 8,
}

const READ_TOOLS = new Set(['read', 'grep', 'glob', 'list', 'ls', 'web_fetch', 'web_search', 'vision'])
const WRITE_TOOLS = new Set(['write', 'edit', 'multi_edit', 'apply_patch', 'notebook_edit'])

/** Thresholds. Kept in one place so a noisy rule is a one-line change. */
export const RULES = {
  repeatWarn: 5,
  repeatAlert: 8,
  repeatWindow: 16,
  noGainWarn: 3,
  noGainAlert: 5,
  fileEditWarn: 4,
  fileEditAlert: 6,
  sameOutputWarn: 3,
  errorStreakWarn: 3,
  errorStreakAlert: 5,
  reasoningSim: 0.75,
  reasoningPairs: 2,
  readOnlyWarn: 15,
  readOnlyRatio: 0.85,
  stepWarn: 60,
  stepAlert: 100,
  minutesWarn: 20,
  minutesAlert: 40,
  retryWarn: 3,
  errorRateWarn: 0.5,
  errorRateMin: 8,
  lingerMs: 5 * 60_000,
}

export function createSession(id) {
  return {
    id,
    title: '',
    running: false,
    turn: 0,
    step: 0,
    turnStartedAt: 0,
    endedAt: 0,
    calls: [],
    results: [],
    reasonings: [],
    retries: 0,
    findings: [],
  }
}

function normalizeArgs(raw) {
  if (raw === undefined || raw === null) return ''
  if (typeof raw === 'string') {
    try { return canonical(JSON.parse(raw)) } catch { return raw.trim() }
  }
  if (typeof raw === 'object') return canonical(raw)
  return String(raw)
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort()
    return `{${keys.map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

function parseArgs(raw) {
  if (!raw) return undefined
  if (typeof raw === 'object') return raw
  try { return JSON.parse(raw) } catch { return undefined }
}

/** A tool call's identity: the same tool with the same effective arguments. */
export function signature(name, rawArgs) {
  const args = parseArgs(rawArgs)
  if (name === 'bash' && typeof args?.command === 'string') {
    return `bash:${args.command.replace(/\s+/gu, ' ').trim()}`
  }
  if ((name === 'edit' || name === 'multi_edit' || name === 'write') && typeof args?.file_path === 'string') {
    const old = typeof args.old_string === 'string' ? args.old_string.slice(0, 80) : ''
    const body = typeof args.content === 'string' ? args.content.slice(0, 80) : ''
    return `${name}:${args.file_path}|${old}|${body}`
  }
  return `${name}:${normalizeArgs(rawArgs)}`
}

/** One-line human wording of what was repeated. */
export function describeCall(call) {
  if (call?.name === 'bash') {
    const args = parseArgs(call.args)
    if (typeof args?.command === 'string') return short(args.command.replace(/\s+/gu, ' ').trim(), 60)
  }
  const file = filePath(call?.name, call?.args)
  if (file) return `${call.name} ${short(file, 60)}`
  return call?.name ?? 'tool'
}

function short(text, max) {
  const chars = Array.from(String(text ?? ''))
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : chars.join('')
}

export function filePath(name, rawArgs) {
  if (name !== 'read' && name !== 'write' && name !== 'edit' && name !== 'multi_edit' && name !== 'apply_patch') return null
  const args = parseArgs(rawArgs)
  const value = args?.file_path ?? args?.path ?? args?.filePath
  return typeof value === 'string' && value.length > 0 ? value : null
}

function textOfMessage(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  const parts = []
  for (const block of content) {
    if (typeof block?.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

function resultFingerprint(message) {
  const text = textOfMessage(message)
  // Keep the head only: a tool that returns a growing log still counts as
  // "the same answer" - what matters is whether the session learned anything.
  return `${message?.isError === true ? 'E' : 'O'}:${text.slice(0, 400)}`
}

function reasoningText(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  const parts = []
  for (const block of content) {
    if (block?.type === 'reasoning' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n').trim()
}

function pushCapped(list, value, cap) {
  list.push(value)
  if (list.length > cap) list.splice(0, list.length - cap)
}

/** Fold one session event into the state. Unknown events are ignored. */
export function applyEvent(state, event, now = Date.now()) {
  const type = event?.type
  const data = event?.data ?? {}
  if (!type) return state
  if (type === 'turn/start') {
    state.running = true
    state.turn = Number.isInteger(data.turn) ? data.turn : state.turn + 1
    state.step = 0
    state.turnStartedAt = now
    state.endedAt = 0
    state.calls = []
    state.results = []
    state.reasonings = []
    state.retries = 0
    state.findings = []
    return state
  }
  if (type === 'turn/end') {
    state.running = false
    state.endedAt = now
    return state
  }
  if (type === 'step/start') {
    if (Number.isInteger(data.step)) state.step = data.step
    return state
  }
  if (type === 'tool/call') {
    pushCapped(state.calls, {
      name: String(data.name ?? 'tool'),
      args: data.arguments,
      callId: typeof data.callId === 'string' ? data.callId : '',
      sig: signature(String(data.name ?? 'tool'), data.arguments),
      path: filePath(String(data.name ?? 'tool'), data.arguments),
      at: now,
      step: state.step,
    }, LIMITS.calls)
    return state
  }
  if (type === 'tool/result') {
    const message = data.message ?? {}
    const callId = typeof data.callId === 'string' ? data.callId
      : typeof message.callId === 'string' ? message.callId
        : typeof message.toolCallId === 'string' ? message.toolCallId
          : typeof message.source?.callId === 'string' ? message.source.callId : ''
    pushCapped(state.results, {
      callId,
      hash: resultFingerprint(message),
      isError: message.isError === true,
      at: now,
      step: state.step,
    }, LIMITS.results)
    return state
  }
  if (type === 'assistant/message') {
    const text = reasoningText(data.message)
    if (text.length > 0) {
      pushCapped(state.reasonings, { text, at: now, step: state.step }, LIMITS.reasonings)
    }
    return state
  }
  if (type === 'llm/retry') {
    state.retries += 1
    return state
  }
  return state
}

function trigrams(text) {
  const compact = text.replace(/\s+/gu, ' ')
  const set = new Set()
  for (let i = 0; i + 3 <= compact.length; i += 1) set.add(compact.slice(i, i + 3))
  return set
}

function similarity(a, b) {
  if (!a || !b) return 0
  const left = trigrams(a)
  const right = trigrams(b)
  if (left.size === 0 || right.size === 0) return 0
  let shared = 0
  for (const gram of left) if (right.has(gram)) shared += 1
  return shared / (left.size + right.size - shared)
}

function topGroups(calls) {
  const groups = new Map()
  for (const call of calls) {
    const entry = groups.get(call.sig)
    if (entry) entry.count += 1
    else groups.set(call.sig, { count: 1, call })
  }
  return [...groups.values()].sort((a, b) => b.count - a.count)
}

/**
 * Calls that came back with exactly the same answer, more than once: the
 * clearest form of "doing it again did not teach me anything".
 */
function repeatedNoGain(calls, results) {
  const byId = new Map()
  for (const result of results) if (result.callId) byId.set(result.callId, result)
  const groups = new Map()
  for (const call of calls) {
    const result = byId.get(call.callId)
    if (!result || result.isError) continue
    let group = groups.get(call.sig)
    if (group === undefined) groups.set(call.sig, group = { call, count: 0, hashes: new Set() })
    group.count += 1
    group.hashes.add(result.hash)
  }
  let best = null
  for (const group of groups.values()) {
    if (group.hashes.size !== 1 || group.count < RULES.noGainWarn) continue
    if (best === null || group.count > best.count) best = group
  }
  return best
}

function fileEdits(calls) {
  const counts = new Map()
  for (const call of calls) {
    if (!call.path || !WRITE_TOOLS.has(call.name)) continue
    const entry = counts.get(call.path)
    if (entry) entry.count += 1
    else counts.set(call.path, { count: 1, path: call.path })
  }
  return [...counts.values()].sort((a, b) => b.count - a.count)
}

function errorStreak(results) {
  let streak = 0
  for (let i = results.length - 1; i >= 0; i -= 1) {
    if (!results[i].isError) break
    streak += 1
  }
  return streak
}

function sameOutputStreak(results) {
  let streak = 0
  for (let i = results.length - 1; i >= 0; i -= 1) {
    if (results[i].isError) break
    if (streak === 0) { streak = 1; continue }
    if (results[i].hash !== results[i + 1].hash) break
    streak += 1
  }
  return streak
}

function finding(code, level, label, detail) {
  return { code, level, label, detail }
}

/**
 * Recompute the session's findings. Called after every event; the work is
 * linear in a 40-item window, so this is cheap enough to run per event.
 */
export function evaluate(state, now = Date.now()) {
  if (!state.running) return state.findings
  const findings = []
  const calls = state.calls
  const results = state.results

  {
    const recent = calls.slice(-RULES.repeatWindow)
    const noGain = repeatedNoGain(recent, results)
    if (noGain !== null) {
      findings.push(finding(
        'repeat_no_gain',
        noGain.count >= RULES.noGainAlert ? 'alert' : 'watch',
        `同样的事做了 ${noGain.count} 次，结果一字不差：${describeCall(noGain.call)}`,
        '重复的调用拿到了完全相同的返回，再试一次不会有新信息',
      ))
    } else {
      const groups = topGroups(recent)
      const top = groups[0]
      if (top && top.count >= RULES.repeatWarn) {
        findings.push(finding(
          'repeat_tool',
          top.count >= RULES.repeatAlert ? 'alert' : 'watch',
          `重复执行 ${describeCall(top.call)} ×${top.count}`,
          `最近 ${recent.length} 次工具调用里，同一个操作出现 ${top.count} 次`,
        ))
      }
    }
    const edits = fileEdits(recent)
    const hot = edits[0]
    if (hot && hot.count >= RULES.fileEditWarn) {
      findings.push(finding(
        'same_file',
        hot.count >= RULES.fileEditAlert ? 'alert' : 'watch',
        `同一文件改了 ${hot.count} 次：${short(hot.path, 70)}`,
        '同一个文件反复修改，可能在被同一处来回折腾',
      ))
    }
    const same = sameOutputStreak(results)
    if (same >= RULES.sameOutputWarn) {
      findings.push(finding('no_progress', 'watch', `连续 ${same} 次结果没变化`, '最近几步拿到的内容完全一样，没有新信息'))
    }
    const streak = errorStreak(results)
    if (streak >= RULES.errorStreakWarn) {
      findings.push(finding(
        'error_streak',
        streak >= RULES.errorStreakAlert ? 'alert' : 'watch',
        `连续失败 ${streak} 次`,
        '连续几次工具调用都报错，可能卡在同一个问题上',
      ))
    }
    const pairs = []
    for (let i = 1; i < state.reasonings.length; i += 1) {
      const score = similarity(state.reasonings[i - 1].text, state.reasonings[i].text)
      pairs.push(score)
    }
    let repeatPairs = 0
    for (let i = pairs.length - 1; i >= 0; i -= 1) {
      if (pairs[i] >= RULES.reasoningSim) repeatPairs += 1
      else break
    }
    if (repeatPairs >= RULES.reasoningPairs) {
      findings.push(finding('reasoning_loop', 'watch', '思考在原地重复', '连续几段思考几乎一样，没有推进'))
    }
    const readCalls = calls.filter(call => READ_TOOLS.has(call.name)).length
    const writeCalls = calls.filter(call => WRITE_TOOLS.has(call.name) || call.name === 'bash').length
    if (calls.length >= RULES.readOnlyWarn && writeCalls === 0 && readCalls / calls.length >= RULES.readOnlyRatio) {
      findings.push(finding('read_only', 'watch', `看了 ${calls.length} 步还没动手`, '一直在读、查、搜，没有写入或执行任何改动'))
    }
    if (state.step >= RULES.stepWarn) {
      findings.push(finding(
        'over_steps',
        state.step >= RULES.stepAlert ? 'alert' : 'watch',
        `本轮已 ${state.step} 步`,
        `单轮步数超过 ${RULES.stepWarn} 步`,
      ))
    }
    const minutes = state.turnStartedAt > 0 ? Math.round((now - state.turnStartedAt) / 60_000) : 0
    if (minutes >= RULES.minutesWarn) {
      findings.push(finding(
        'over_time',
        minutes >= RULES.minutesAlert ? 'alert' : 'watch',
        `本轮已跑 ${minutes} 分钟`,
        `单轮时长超过 ${RULES.minutesWarn} 分钟`,
      ))
    }
    if (state.retries >= RULES.retryWarn) {
      findings.push(finding('llm_retry', 'watch', `模型请求重试 ${state.retries} 次`, '上游请求反复失败重试，可能是网络或服务端问题'))
    }
    if (results.length >= RULES.errorRateMin) {
      const errors = results.filter(result => result.isError).length
      if (errors / results.length >= RULES.errorRateWarn) {
        findings.push(finding('error_rate', 'watch', `最近 ${results.length} 步里 ${errors} 次失败`, '错误率偏高，方向可能不对'))
      }
    }
  }

  state.findings = findings
  return findings
}

/** Overall level for one session, or null when nothing is worth saying. */
export function levelOf(findings) {
  if (!findings || findings.length === 0) return null
  return findings.some(item => item.level === 'alert') ? 'alert' : 'watch'
}

/** Drop a finished session's findings after the linger window. */
export function prune(state, now = Date.now()) {
  if (state.running) return true
  return state.endedAt > 0 && now - state.endedAt > RULES.lingerMs ? false : true
}