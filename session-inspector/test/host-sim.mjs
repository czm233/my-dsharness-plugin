// Gate for the Host half: event wiring and the served snapshot, with a fake
// cordis context instead of the real harness. Run: node test/host-sim.mjs

import assert from 'node:assert/strict'
import { apply } from '../index.js'

function fakeContext() {
  const handlers = new Map()
  const disposers = []
  const routes = new Map()
  const titles = new WeakMap()

  const child = {
    effect: (fn) => {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    connection: {
      fetch: {
        register: (spec) => {
        routes.set(spec.path, spec)
        return () => { routes.delete(spec.path) }
      },
      },
    },
  }

  const ctx = {
    on(type, handler) {
      const list = handlers.get(type) ?? []
      list.push(handler)
      handlers.set(type, list)
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    inject(_deps, fn) { fn(child) },
    get(name) {
      if (name === 'sessionTitle') return { get: (session) => ({ title: titles.get(session) ?? '未命名会话' }) }
      if (name === 'connection') return child.connection
      return undefined
    },
  }

  const emit = (session, event) => {
    for (const handler of handlers.get('session/event') ?? []) handler(session, event)
  }

  return {
    ctx,
    emit,
    routeOf: (path = '/api/session-inspector/state') => routes.get(path),
    nameSession: (session, title) => titles.set(session, title),
    dispose: () => disposers.splice(0).forEach((fn) => fn()),
  }
}

const call = (callId, name, args) => ({ type: 'tool/call', data: { callId, name, arguments: JSON.stringify(args) } })
const result = (callId, text, isError = false) => ({
  type: 'tool/result',
  data: { message: { role: 'tool', toolCallId: callId, source: { kind: 'tool', callId }, content: [{ type: 'text', text }], isError } },
})

const { ctx, emit, routeOf, nameSession, dispose } = fakeContext()
apply(ctx)

const top = { header: { id: 'session-top' } }
const childSession = { header: { id: 'session-child', origin: 'subagent' } }
nameSession(top, '测试会话')

const snapshot = async () => {
  const route = routeOf()
  assert.ok(route, 'the state route must be registered')
  assert.equal(route.path, '/api/session-inspector/state')
  const response = await route.fetch()
  return response.json()
}

// A quiet session stays out of the list.
emit(top, { type: 'turn/start', data: { turn: 1 } })
emit(top, call('c1', 'read', { file_path: 'a.ts' }))
emit(top, result('c1', 'alpha'))
let body = await snapshot()
assert.equal(body.counts.alert, 0)
assert.equal(body.sessions.find(item => item.id === 'session-top').level, null)

// The same call, the same answer: now it is worth a look.
emit(top, call('c2', 'read', { file_path: 'a.ts' }))
emit(top, result('c2', 'alpha'))
emit(top, call('c3', 'read', { file_path: 'a.ts' }))
emit(top, result('c3', 'alpha'))
body = await snapshot()
const entry = body.sessions.find(item => item.id === 'session-top')
assert.equal(entry.level, 'watch')
assert.ok(entry.findings.some(item => item.code === 'repeat_no_gain'), JSON.stringify(entry.findings))
assert.equal(entry.title, '测试会话')

// Subagent sessions are its internals, never rows of their own.
emit(childSession, { type: 'turn/start', data: { turn: 1 } })
emit(childSession, call('x1', 'bash', { command: 'npm test' }))
emit(childSession, result('x1', 'boom', true))
body = await snapshot()
assert.equal(body.sessions.some(item => item.id === 'session-child'), false)

// Ending the turn keeps the finding around for the linger window.
emit(top, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
body = await snapshot()
const ended = body.sessions.find(item => item.id === 'session-top')
assert.equal(ended.running, false)
assert.ok(ended.level, 'a turn that just went wrong stays visible')

// A reloaded plugin that only catches the tail of a turn still inspects it.
{
  const second = fakeContext()
  second.ctx.apply = undefined
  apply(second.ctx)
  const late = { header: { id: 'session-late' } }
  second.emit(late, call('l1', 'bash', { command: 'grep -n x src' }))
  second.emit(late, result('l1', 'nothing'))
  second.emit(late, call('l2', 'bash', { command: 'grep -n x src' }))
  second.emit(late, result('l2', 'nothing'))
  second.emit(late, call('l3', 'bash', { command: 'grep -n x src' }))
  second.emit(late, result('l3', 'nothing'))
  const res = await second.routeOf().fetch()
  const lateBody = await res.json()
  const lateEntry = lateBody.sessions.find(item => item.id === 'session-late')
  assert.ok(lateEntry, 'a mid-turn session is picked up from its events')
  assert.equal(lateEntry.running, true)
  second.dispose()
}

dispose()

console.log('session-inspector host: all assertions passed')