/**
 * Inspector engine for the turn queue.
 *
 * Folds every running session into a small excerpt (goal, recent reasoning,
 * recent tool calls), asks a cheap model to score how well the turn is
 * progressing, and keeps the last verdict per session. Pure scheduling lives
 * here; the model call is injected so tests can run without a provider.
 */

import { SCORING_PROMPT, SYSTEM_PROMPT, bandOf, buildPrompt, parseReply } from './judge.js'

export const DEFAULTS = {
  enabled: true,
  startAfterMs: 60_000,
  intervalMs: 60_000,
  lowBelow: 25,
  suspectBelow: 55,
  lingerMs: 5 * 60_000,
  staleMs: 10 * 60_000,
  maxCalls: 30,
  maxReasonings: 12,
  maxConcurrent: 2,
  timeoutMs: 60_000,
  provider: 'qwen-token-plan-cn-l',
  model: 'deepseek-v4.1-flash',
  maxTokens: 1000,
  promptSystem: SYSTEM_PROMPT,
  promptScoring: SCORING_PROMPT,
}

const MAX_SESSIONS = 200
/** How much of the user's instruction the judge gets; clipping it hid the requirement. */
const GOAL_LIMIT = 2000

function isChildSession(header) {
  return !!header && (header.origin === 'subagent' || (header.parentSession !== undefined && header.parentSession !== null))
}

function clip(text, max) {
  const chars = Array.from(String(text ?? ''))
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : chars.join('')
}

function oneLine(text) {
  return String(text ?? '').replace(/\s+/gu, ' ').trim()
}

/** What one tool call looked like, without dumping whole arguments. */
export function describeCall(name, rawArgs) {
  let args
  try { args = typeof rawArgs === 'string' ? JSON.parse(rawArgs) : rawArgs } catch { args = undefined }
  if (args === undefined || args === null || typeof args !== 'object') return clip(oneLine(rawArgs), 120)
  if (typeof args.command === 'string') return clip(oneLine(args.command), 120)
  const file = args.file_path ?? args.path ?? args.filePath
  if (typeof file === 'string') return clip(file, 120)
  if (typeof args.pattern === 'string') return clip(oneLine(args.pattern), 80)
  if (typeof args.prompt === 'string') return clip(oneLine(args.prompt), 80)
  return clip(oneLine(JSON.stringify(args)), 100)
}

/** The file a call touched, when it names one. */
export function fileOfCall(rawArgs) {
  let args
  try { args = typeof rawArgs === 'string' ? JSON.parse(rawArgs) : rawArgs } catch { return '' }
  if (args === undefined || args === null || typeof args !== 'object') return ''
  const file = args.file_path ?? args.path ?? args.filePath
  return typeof file === 'string' ? clip(file, 100) : ''
}

/** Text of a tool result, bounded. */
export function describeResult(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  const parts = []
  for (const block of content) if (typeof block?.text === 'string') parts.push(block.text)
  return clip(oneLine(parts.join(' ')), 90)
}

function reasoningOf(message) {
  const content = Array.isArray(message?.content) ? message.content : []
  const parts = []
  for (const block of content) if (block?.type === 'reasoning' && typeof block.text === 'string') parts.push(block.text)
  return oneLine(parts.join('\n'))
}

function freshTally() {
  return {
    calls: 0,
    byTool: Object.create(null),
    byFile: Object.create(null),
    written: Object.create(null),
    streak: 0,
    streakMax: 0,
    failures: 0,
  }
}

/** Tools that leave something behind, as opposed to reading or searching. */
function isWriteTool(name) {
  return /write|edit|patch|replace|create|apply/i.test(String(name ?? ''))
}

function pushCapped(list, value, cap) {
  list.push(value)
  if (list.length > cap) list.splice(0, list.length - cap)
}

export function createInspector({ complete, settings = {}, trace = () => {} } = {}) {
  const config = { ...DEFAULTS, ...settings }
  /** @type {Map<string, any>} */
  const sessions = new Map()
  let inflight = 0

  function recordFor(session) {
    const id = session?.header?.id ?? session?.id
    if (typeof id !== 'string' || id.length === 0) return undefined
    let record = sessions.get(id)
    if (record === undefined) {
      record = {
        id,
        title: '',
        running: false,
        turn: 0,
        step: 0,
        startedAt: 0,
        endedAt: 0,
        goal: '',
        reasonings: [],
        calls: [],
        seenCalls: new Map(),
        lastJudgeAt: 0,
        judgedAt: 0,
        score: null,
        band: 'normal',
        summary: '',
        done: '',
        doing: '',
        evidence: '',
        judging: false,
        judgeStartedAt: 0,
        lastEventAt: 0,
        judgements: 0,
        tally: freshTally(),
        failures: 0,
      }
      sessions.set(id, record)
      if (sessions.size > MAX_SESSIONS) {
        for (const [key, value] of sessions) {
          if (sessions.size <= MAX_SESSIONS) break
          if (!value.running) sessions.delete(key)
        }
      }
    }
    return record
  }

  function resetForTurn(record, turn, now) {
    record.running = true
    record.turn = Number.isInteger(turn) ? turn : record.turn + 1
    record.step = 0
    record.startedAt = now
    record.endedAt = 0
    record.reasonings = []
    record.calls = []
    record.seenCalls.clear()
    record.tally = freshTally()
    record.lastJudgeAt = 0
    record.judgedAt = 0
    record.score = null
    record.band = 'normal'
    record.summary = ''
    record.done = ''
    record.doing = ''
    record.evidence = ''
    record.failures = 0
  }

  /**
   * A plugin reloaded mid-turn never saw `turn/start`. The first activity after
   * that is the proof this session is running right now, so the excerpt starts
   * from here instead of waiting for a turn boundary that may be minutes away.
   */
  function adoptRunning(record, now) {
    if (record.running) return
    // A `turn/end` may never have reached us (reload, missed edge), so activity
    // that only happens inside a turn is enough proof that one is running.
    record.running = true
    if (record.startedAt === 0) record.startedAt = now
    trace('adopt', { id: record.id })
  }

  /** Fold one session event. The caller has already dropped child sessions. */
  function onEvent(session, event, now = Date.now()) {
    if (!config.enabled) return
    if (isChildSession(session?.header)) return
    const type = event?.type
    const data = event?.data ?? {}
    let record
    try {
      record = recordFor(session)
    } catch { return }
    if (record === undefined) return
    record.lastEventAt = now
    try {
      if (type === 'turn/start') {
        resetForTurn(record, data.turn, now)
        return
      }
      if (type === 'turn/end') {
        record.running = false
        record.endedAt = now
        // Leave the start at zero so a turn whose `turn/start` was missed
        // measures from its own first activity, not from the previous turn.
        record.startedAt = 0
        return
      }
      if (type === 'step/start') {
        if (Number.isInteger(data.step)) record.step = data.step
        adoptRunning(record, now)
        return
      }
      if (type === 'user/message') {
        // A user message carries `content`/`source` directly; only assistant
        // messages are wrapped in `data.message`. Synthetic context (time,
        // reminders, skill catalogs) must never overwrite what the user asked.
        const source = data?.source
        if (source === undefined || source?.kind === 'user') {
          const content = Array.isArray(data?.content) ? data.content : []
          const text = content.filter(block => block?.type === 'text').map(block => block.text).join(' ')
          if (oneLine(text).length > 0) record.goal = clip(oneLine(text), GOAL_LIMIT)
        }
        return
      }
      if (type === 'assistant/message') {
        adoptRunning(record, now)
        if (!record.running) return
        const text = reasoningOf(data.message)
        if (text.length > 0) pushCapped(record.reasonings, text, config.maxReasonings)
        return
      }
      if (type === 'tool/call') {
        adoptRunning(record, now)
        if (!record.running) return
        const call = {
          callId: typeof data.callId === 'string' ? data.callId : '',
          name: String(data.name ?? 'tool'),
          detail: describeCall(String(data.name ?? 'tool'), data.arguments),
          file: fileOfCall(data.arguments),
          write: isWriteTool(data.name),
          result: '',
          isError: false,
        }
        pushCapped(record.calls, call, config.maxCalls)
        if (call.callId) record.seenCalls.set(call.callId, call)
        // Running totals live outside the window, so a task that keeps doing
        // the same thing for fifty steps is visible even when only the last
        // thirty are shown.
        const tally = record.tally
        tally.calls += 1
        tally.byTool[call.name] = (tally.byTool[call.name] ?? 0) + 1
        const file = fileOfCall(data.arguments)
        if (file.length > 0) tally.byFile[file] = (tally.byFile[file] ?? 0) + 1
        return
      }
      if (type === 'tool/result') {
        if (!record.running) return
        const message = data.message ?? {}
        const callId = typeof data.callId === 'string' ? data.callId
          : typeof message.toolCallId === 'string' ? message.toolCallId
            : typeof message.source?.callId === 'string' ? message.source.callId : ''
        const call = callId ? record.seenCalls.get(callId) : undefined
        if (call !== undefined) {
          call.result = describeResult(message)
          call.isError = message.isError === true
        }
        const tally = record.tally
        if (call !== undefined && call.write && call.file.length > 0 && message.isError !== true) {
          tally.written[call.file] = (tally.written[call.file] ?? 0) + 1
        }
        if (message.isError === true) {
          tally.failures += 1
          tally.streak += 1
          if (tally.streak > tally.streakMax) tally.streakMax = tally.streak
        } else {
          tally.streak = 0
        }
        return
      }
    } catch { /* inspecting must never disturb the session */ }
  }

  function excerptOf(record, now) {
    return {
      title: record.title,
      goal: record.goal,
      minutes: record.startedAt > 0 ? Math.max(0, Math.round((now - record.startedAt) / 60_000)) : 0,
      steps: record.calls.length,
      calls: record.calls,
      reasonings: record.reasonings,
      tally: record.tally,
      written: Object.keys(record.tally.written).slice(-6).map((path) => ({
        path,
        count: record.tally.written[path],
      })),
    }
  }

  async function judge(record, now) {
    record.judging = true
    record.judgeStartedAt = now
    inflight += 1
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), config.timeoutMs)
    try {
      const prompt = buildPrompt(excerptOf(record, now), { system: config.promptSystem, scoring: config.promptScoring })
      trace('judge-start', { id: record.id, minutes: Math.round((now - record.startedAt) / 60_000) })
      const reply = await complete(prompt, { signal: controller.signal })
      const parsed = parseReply(reply)
      if (parsed === null) {
        // Not a failure of the call, but it must still wait a full interval:
        // otherwise a truncated reply retries on the very next tick.
        record.lastJudgeAt = now
        trace('judge-unparsed', { id: record.id, reply: clip(reply, 300) })
        return
      }
      const band = bandOf(parsed.score, config)
      record.score = parsed.score
      record.band = band
      record.summary = parsed.summary
      record.done = parsed.done ?? ''
      record.doing = parsed.doing ?? ''
      record.judgedAt = Date.now()
      record.lastJudgeAt = now
      record.judgements += 1
      record.failures = 0
      trace('judge-done', { id: record.id, score: parsed.score, band, summary: clip(parsed.summary, 120) })
    } catch (error) {
      record.failures += 1
      record.lastJudgeAt = now
      trace('judge-failed', { id: record.id, error: String(error?.message ?? error) })
      if (record.failures >= 3) trace('judge-give-up', { id: record.id })
    } finally {
      clearTimeout(timer)
      inflight = Math.max(0, inflight - 1)
      record.judging = false
    }
  }

  /** Start judging whatever is due. Never blocks; returns the number started. */
  function tick(now = Date.now()) {
    if (!config.enabled) return 0
    for (const [id, record] of sessions) {
      if (!record.running && record.endedAt > 0 && now - record.endedAt > config.lingerMs) sessions.delete(id)
    }
    for (const record of sessions.values()) {
      // A lost `turn/end` would keep judging a session that already stopped,
      // so silence for long enough is treated as the turn being over.
      if (record.running && record.lastEventAt > 0 && now - record.lastEventAt > config.staleMs) {
        record.running = false
        record.endedAt = now
        record.startedAt = 0
        trace('stale', { id: record.id, silentMs: now - record.lastEventAt })
      }
      // A judgment that never settles must not block the session forever.
      if (record.judging && record.judgeStartedAt > 0 && now - record.judgeStartedAt > config.timeoutMs * 3) {
        record.judging = false
        trace('judge-timeout', { id: record.id })
      }
    }
    const due = []
    for (const record of sessions.values()) {
      if (!record.running || record.judging) continue
      if (record.failures >= 3) continue
      if (record.startedAt === 0 || now - record.startedAt < config.startAfterMs) continue
      if (record.lastJudgeAt > 0 && now - record.lastJudgeAt < config.intervalMs) continue
      due.push(record)
    }
    due.sort((a, b) => a.lastJudgeAt - b.lastJudgeAt)
    let started = 0
    for (const record of due) {
      if (inflight >= config.maxConcurrent) break
      started += 1
      void judge(record, now)
    }
    return started
  }

  /** Running sessions only, healthy ones included, so the counter proves the sweep runs. */
  function snapshot(now = Date.now()) {
    // Run length belongs to the turn, not to the inspector: it is served even
    // when judging is switched off, so the queue can still show how long a
    // session has been working.
    const running = []
    for (const record of sessions.values()) {
      if (!record.running) continue
      running.push({
        id: record.id,
        startedAt: record.startedAt,
        minutes: record.startedAt > 0 ? Math.max(0, Math.round((now - record.startedAt) / 60_000)) : 0,
      })
    }
    if (!config.enabled) return { now, enabled: false, counts: { low: 0, suspect: 0 }, running, sessions: [] }
    const items = []
    for (const record of sessions.values()) {
      // Inspection means watching a turn that is running right now: once the
      // turn ends there is nothing left to inspect, so it leaves the list.
      if (!record.running) continue
      if (record.score === null) continue
      // Thresholds are re-applied here so a settings change takes effect on the
      // very next poll instead of waiting for the session to be judged again.
      const band = bandOf(record.score, config)
      items.push({
        id: record.id,
        title: record.title,
        band,
        score: record.score,
        summary: record.summary,
        done: record.done,
        doing: record.doing,
        running: record.running,
        turn: record.turn,
        step: record.step,
        minutes: record.startedAt > 0 ? Math.max(0, Math.round((now - record.startedAt) / 60_000)) : 0,
        judgedAt: record.judgedAt,
        judgements: record.judgements,
        nextAt: record.lastJudgeAt > 0
          ? record.lastJudgeAt + config.intervalMs
          : record.startedAt + config.startAfterMs,
      })
    }
    items.sort((a, b) => {
      const rank = (item) => (item.band === 'low' ? 0 : 1)
      const byBand = rank(a) - rank(b)
      return byBand !== 0 ? byBand : a.score - b.score
    })
    return {
      now,
      enabled: config.enabled,
      counts: {
        low: items.filter(item => item.band === 'low').length,
        suspect: items.filter(item => item.band === 'suspect').length,
      },
      running,
      sessions: items,
    }
  }

  function setSettings(next = {}) {
    Object.assign(config, next)
  }

  function setTitle(session, title) {
    const record = recordFor(session)
    if (record !== undefined && typeof title === 'string' && title.length > 0) record.title = title
  }

  return { onEvent, tick, snapshot, setSettings, setTitle, config, sessions }
}
