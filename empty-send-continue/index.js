/**
 * Host half of empty-send-continue.
 *
 * The patch lives in the client composer. This half also carries the one
 * action the shipped API cannot perform: delivery of the zero-content `retry`
 * user message that the shipped "Continue generating" retry delivers. The
 * shipped prompt command accepts an empty prompt only after a whitelisted
 * failed attempt (its continuation projection), and answers every other
 * stopped turn with `session/agent-busy` ("generation continuation is
 * unavailable"). We therefore call the same Agent entry the shipped retry
 * ends up in — `agent.followup(createUserMessage({ content: [], source:
 * { kind: 'retry' } }))` — through the Agent's own maintenance gate, so the
 * inbox stays atomic. The message is a turn-trigger, not a visible user
 * bubble, and the Session proceeds on the previous user message.
 *
 * The remaining routes only append diagnostics to a local JSONL file under
 * ~/Library/Application Support/dsh-empty-send-continue/.
 */
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const PROBE_PATH = '/api/empty-send-continue/probe'
export const CONTINUE_PATH = '/api/empty-send-continue/continue'
const MAX_LOG_BYTES = 512 * 1024

export function logFile() {
  return path.join(os.homedir(), 'Library', 'Application Support', 'dsh-empty-send-continue', 'client-events.jsonl')
}

/** Append one client diagnostic line; logging never throws. */
export function logEvent(payload) {
  try {
    const file = logFile()
    mkdirSync(path.dirname(file), { recursive: true })
    try {
      if (statSync(file).size > MAX_LOG_BYTES) renameSync(file, file.replace(/\.jsonl$/, '.1.jsonl'))
    } catch {
      /* first write: the file does not exist yet */
    }
    appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...payload }) + '\n', 'utf8')
  } catch {
    /* diagnostics must never affect the composer */
  }
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

/** The zero-content retry message the shipped retry would deliver. */
export function retryEmptyMessage() {
  return {
    id: randomUUID(),
    role: 'user',
    content: [],
    source: { kind: 'retry', rpcId: randomUUID() },
  }
}

/**
 * Deliver one empty retry follow-up to an idle Session, unless its inbox
 * already holds work. Matches the maintenance gate of the shipped prompt
 * command, minus the continuation-projection whitelist that is the gap this
 * patch fills.
 * @param ctx - scope with sessionController and sessions services.
 * @param sessionId - the Session whose empty Send was clicked.
 * @returns { ok: true } when accepted, otherwise an honest busy/resolve reason.
 */
export async function continueSession(ctx, sessionId) {
  let found
  try {
    found = await ctx.sessionController.resolveAgent(sessionId)
  } catch (_error) {
    return { ok: false, reason: 'resolve' }
  }
  if (found === null || found === undefined || !('agent' in found) || found.agent === undefined) {
    return { ok: false, reason: 'resolve' }
  }
  const agent = found.agent
  if (agent.status === 'running') return { ok: false, reason: 'busy' }

  let outcome
  try {
    outcome = await agent.runMaintenance(async () => {
      const inbox = agent.inbox
      const nextStepHasUser = inbox.nextStep.some((message) => message !== null && message !== undefined
        && message.source !== null && message.source !== undefined && message.source.kind === 'user')
      if (inbox.nextTurn.length > 0 || nextStepHasUser) return { ok: false, reason: 'busy' }
      agent.followup(retryEmptyMessage())
      return { ok: true }
    })
  } catch (_error) {
    return { ok: false, reason: 'busy' }
  }
  if (outcome === null || outcome === undefined || outcome.ok !== true) return outcome ?? { ok: false, reason: 'busy' }

  try {
    await ctx.sessions.flush(agent.session)
  } catch (_error) {
    /* the follow-up is already handed to the Agent; a failed flush is only a persistence warning */
  }
  return { ok: true }
}

export function apply(ctx) {
  ctx.inject(['connection', 'sessionController', 'sessions'], (scope) => {
    const connection = scope.connection
    if (!connection || !connection.fetch) return

    scope.effect(() => connection.fetch.register({
      path: PROBE_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        let body = null
        try {
          body = await request.json()
        } catch {
          return json({ error: 'bad-body' }, 400)
        }
        if (!body || typeof body !== 'object' || typeof body.event !== 'string') return json({ error: 'bad-body' }, 400)
        logEvent({
          event: body.event.slice(0, 64),
          ...(body.data && typeof body.data === 'object' ? { data: body.data } : {}),
        })
        return json({ ok: true })
      },
    }))

    scope.effect(() => connection.fetch.register({
      path: CONTINUE_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        let body = null
        try {
          body = await request.json()
        } catch {
          return json({ error: 'bad-body' }, 400)
        }
        if (!body || typeof body !== 'object' || typeof body.sessionId !== 'string' || body.sessionId === '') {
          return json({ error: 'bad-body' }, 400)
        }
        try {
          return json(await continueSession(scope, body.sessionId))
        } catch (_error) {
          return json({ ok: false, reason: 'failed' })
        }
      },
    }))
  })
}
