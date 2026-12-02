/**
 * Host half of the Session Inspector.
 *
 * Listens to every session event the harness emits, folds each top-level
 * session into a small behavioural window (see logic.js) and serves the
 * resulting verdicts over one GET route. Nothing here calls a model: all
 * signals are counts and string comparisons over events that already exist.
 */

import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { applyEvent, createSession, evaluate, levelOf, prune, RULES } from './logic.js'

const TICK_MS = 5_000
const MAX_SESSIONS = 200

/** Diagnostics go outside the workspace: the desktop client has no console. */
function stateRoot() {
  const base = process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Application Support')
    : join(homedir(), '.dsh-session-inspector')
  return join(base, 'dsh-session-inspector')
}

function isChildSession(header) {
  return !!header && (header.origin === 'subagent' || header.parentSession !== undefined && header.parentSession !== null)
}

/** Only top-level user sessions are inspected; subagents are their internals. */
function inspectable(session) {
  if (!session) return false
  if (session.header === undefined || session.header === null) return true
  return !isChildSession(session.header)
}

function snapshotEntry(record, now) {
  const state = record.state
  return {
    id: state.id,
    title: record.title,
    running: state.running,
    turn: state.turn,
    step: state.step,
    startedAt: state.turnStartedAt,
    minutes: state.turnStartedAt > 0 && state.running ? Math.max(0, Math.round((now - state.turnStartedAt) / 60_000)) : 0,
    level: levelOf(state.findings),
    findings: state.findings,
  }
}

export function apply(ctx) {
  try {
    return applyInner(ctx)
  } catch (error) {
    // The desktop client has no console; a failed compose must leave a trace.
    try {
      mkdirSync(stateRoot(), { recursive: true })
      writeFileSync(join(stateRoot(), 'error.txt'), String(error?.stack ?? error), 'utf8')
    } catch { /* nothing left to report to */ }
    throw error
  }
}

function applyInner(ctx) {
  const bootAt = Date.now()
  /** @type {Map<string, {state: ReturnType<typeof createSession>, title: string, session: any}>} */
  const records = new Map()
  let lastSweep = 0
  let ticks = 0
  let lastPersist = 0

  const titleOf = (session) => {
    try {
      const service = typeof ctx.get === 'function' ? ctx.get('sessionTitle') : undefined
      const title = service?.get?.(session)?.title
      return typeof title === 'string' && title.length > 0 ? title : ''
    } catch {
      return ''
    }
  }

  const recordFor = (session) => {
    const id = session?.header?.id ?? session?.id
    if (typeof id !== 'string' || id.length === 0) return undefined
    let record = records.get(id)
    if (record === undefined) {
      record = { state: createSession(id), title: '', session }
      records.set(id, record)
      if (records.size > MAX_SESSIONS) {
        // Oldest idle sessions fall off first; live ones must stay.
        for (const [key, value] of records) {
          if (records.size <= MAX_SESSIONS) break
          if (!value.state.running) records.delete(key)
        }
      }
    }
    record.session = session
    return record
  }

  ctx.on('session/event', (session, event) => {
    if (!inspectable(session)) return
    try {
      const record = recordFor(session)
      if (record === undefined) return
      const type = event?.type
      if (type === 'assistant/message' || type === 'tool/call' || type === 'tool/result' || type === 'step/start') {
        // A plugin reloaded mid-turn misses turn/start; the first event it
        // sees is the proof that this session is running right now.
        if (!record.state.running && record.state.endedAt === 0 && type !== 'step/start') {
          record.state.running = true
          if (record.state.turnStartedAt === 0) record.state.turnStartedAt = Date.now()
          const turn = event?.data?.turn
          if (Number.isInteger(turn) && turn > record.state.turn) record.state.turn = turn
        }
      }
      if (type === 'turn/start' || type === 'turn/end' || type === 'session/title') {
        record.title = titleOf(session) || record.title
      }
      applyEvent(record.state, event, Date.now())
      evaluate(record.state, Date.now())
      const now = Date.now()
      if (now - lastPersist > 1000) {
        lastPersist = now
        persist(now)
      }
    } catch { /* inspecting must never disturb the session it watches */ }
  })

  // Time-based rules (minutes, lingering finished sessions) need their own tick.
  const buildSnapshot = (now) => {
    const sessions = []
    let alerts = 0
    let watches = 0
    let running = 0
    for (const record of records.values()) {
      try {
        const entry = snapshotEntry(record, now)
        if (entry.running) {
          running += 1
          if (entry.startedAt === 0) entry.startedAt = now
        }
        if (entry.level === 'alert') alerts += 1
        else if (entry.level === 'watch') watches += 1
        if (entry.level !== null || entry.running) sessions.push(entry)
      } catch { /* skip a malformed record rather than fail the whole view */ }
    }
    sessions.sort((a, b) => {
      const rank = (value) => (value === 'alert' ? 0 : value === 'watch' ? 1 : 2)
      const byLevel = rank(a.level) - rank(b.level)
      return byLevel !== 0 ? byLevel : b.minutes - a.minutes
    })
    return {
      now,
      bootAt,
      ticks,
      sweptAt: lastSweep,
      counts: { alert: alerts, watch: watches, running },
      thresholds: {
        stepWarn: RULES.stepWarn,
        minutesWarn: RULES.minutesWarn,
        repeatWarn: RULES.repeatWarn,
      },
      sessions,
    }
  }

  const timer = setInterval(() => {
    const now = Date.now()
    lastSweep = now
    ticks += 1
    for (const [id, record] of records) {
      try {
        if (record.state.running) {
          if (record.state.turnStartedAt === 0) record.state.turnStartedAt = now
          evaluate(record.state, now)
          if (record.title === '') record.title = titleOf(record.session)
        } else if (!prune(record.state, now) || record.state.findings.length === 0) {
          records.delete(id)
        }
      } catch { /* one broken record must not stop the sweep */ }
    }
    persist(now)
  }, TICK_MS)

  function persist(now) {
    try {
      mkdirSync(stateRoot(), { recursive: true })
      writeFileSync(join(stateRoot(), 'state.json'), JSON.stringify(buildSnapshot(now)), 'utf8')
    } catch { /* diagnostics only; never disturb the sweep */ }
  }
  persist(Date.now())

  const onDispose = () => clearInterval(timer)
  if (typeof ctx.effect === 'function') ctx.effect(() => onDispose, 'session-inspector: sweep timer')

  ctx.inject(['connection'], (child) => {
    child.effect(() => {
      const disposeLog = child.connection.fetch.register({
        path: '/api/session-inspector/log',
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: async (request) => {
          try {
            const body = await request.json()
            mkdirSync(stateRoot(), { recursive: true })
            appendFileSync(join(stateRoot(), 'client.log'), `${JSON.stringify(body).slice(0, 2000)}\n`)
          } catch { /* diagnostics only */ }
          return new Response(null, { status: 204 })
        },
      })
      return () => { if (typeof disposeLog === 'function') disposeLog() }
    }, 'session-inspector: client trace route')

    child.effect(() => {
      const dispose = child.connection.fetch.register({
        path: '/api/session-inspector/state',
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: () => Response.json(buildSnapshot(Date.now())),
      })
      return () => { if (typeof dispose === 'function') dispose() }
    }, 'session-inspector: state route')
  })
}