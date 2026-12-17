#!/usr/bin/env node
/**
 * Offline gate for 补丁·空发送继续 (empty-send-continue).
 *
 * 1. pure predicate: which last visible Chat node counts as "the user's message".
 * 2. pure condition: when the shipped Send button is turned on.
 * 3. the real client.js through a tiny React/DOM runtime:
 *    - registers one hidden anchor in conversation.input.right;
 *    - turns the shipped (disabled) Send button on only in the derived state;
 *    - a click on the marked button calls the harness's empty submission
 *      `submit('queue', 'click', true)`;
 *    - state changes hand the button back to React; changing back turns it on again;
 *    - the shipped continuation (non-null projection) leaves the button alone.
 */
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert')

const code = fs.readFileSync(path.join(__dirname, '..', 'client.js'), 'utf8')

let failures = 0
function check(name, condition, detail) {
  if (condition) {
    console.log(`ok   ${name}`)
    return
  }
  failures += 1
  console.log(`FAIL ${name}${detail === undefined ? '' : `\n     ${detail}`}`)
}

// ---------------------------------------------------------------- pure tests
let __test = null
let captured = null
try {
  const window = { __ModuleLoader__: { load: (entry) => { captured = entry } } }
  const ReactStub = { createElement: () => null, useRef: () => ({ current: null }) }
  new Function('window', 'require', code)(window, (id) => {
    if (id === 'react') return ReactStub
    throw new Error(`unexpected require: ${id}`)
  })
  check('client: module loader id', captured && captured.id === '@local/empty-send-continue')
  const entry = captured.factory((id) => {
    if (id === 'react') return ReactStub
    throw new Error(`unexpected require: ${id}`)
  })
  __test = entry.__test
  check('client: declares slots/sessions/conversation injections',
    Array.isArray(entry.inject) && entry.inject.includes('slots') && entry.inject.includes('sessions')
      && entry.inject.includes('conversation'))
  check('client: exposes test hooks', !!__test && typeof __test.shouldOfferEmptyContinue === 'function')
} catch (error) {
  console.log('FAIL loading client.js ::', error && error.stack || error)
  failures += 1
}

if (__test) {
  const chatOf = (...nodes) => {
    const order = nodes.map((_, i) => `k${i}`)
    return { order, nodes: new Map(order.map((key, i) => [key, nodes[i]])) }
  }
  const isUser = (...nodes) => __test.lastVisibleMessageIsUser(chatOf(...nodes))
  const node = (kind, extra = {}) => ({ kind, visibility: 'visible', ...extra })

  check('chat: empty transcript is not a user message', isUser() === false)
  check('chat: bare user bubble is', isUser(node('user')) === true)
  check('chat: assistant reply after it is not', isUser(node('user'), node('assistant-step')) === false)
  check('chat: user, then assistant, then error is not',
    isUser(node('user'), node('assistant-step'), node('turn-error')) === false)
  check('chat: user, then an error row still is', isUser(node('user'), node('turn-error')) === true)
  check('chat: trailing process / tail rows are skipped',
    isUser(node('assistant-step'), node('user'), node('turn-error'), node('turn-tail')) === true)
  check('chat: retry / context trigger rows are skipped',
    isUser(node('user'), node('turn-trigger'), node('turn-error')) === true)
  check('chat: context notice does not hide the user bubble',
    isUser(node('user'), node('context')) === true)
  check('chat: context after an assistant reply stays an assistant turn',
    isUser(node('user'), node('assistant-step'), node('context')) === false)
  check('chat: a steering (mid-turn user) message counts',
    isUser(node('user'), node('steering')) === true)
  check('chat: hidden assistant step is not a visible answer',
    isUser(node('user'), node('assistant-step', { visibility: 'hidden' })) === true)
  check('chat: unknown / command rows are skipped',
    isUser(node('user'), node('command'), node('compaction')) === true)

  const isInterrupted = (...nodes) => __test.lastVisibleAssistantInterrupted(chatOf(...nodes))
  const interruptedStep = node('assistant-step', { data: { status: 'interrupted' } })
  const settledStep = node('assistant-step', { data: { status: 'settled' } })
  check('chat: interrupted assistant reply is detected', isInterrupted(interruptedStep) === true)
  check('chat: a settled assistant reply is not an interruption', isInterrupted(settledStep) === false)
  check('chat: a running assistant step is not an interruption', isInterrupted(node('assistant-step', { data: { status: 'running' } })) === false)
  check('chat: a last user bubble is not an interrupted assistant reply', isInterrupted(node('user')) === false)
  check('chat: a user bubble then an interrupted reply is detected', isInterrupted(node('user'), interruptedStep) === true)
  check('chat: later process / error / tail rows do not hide the interruption',
    isInterrupted(node('user'), interruptedStep, node('turn-process'), node('turn-tail'), node('turn-error')) === true)
  check('chat: a settled assistant reply after an interrupted step is not offered',
    isInterrupted(interruptedStep, settledStep) === false)
  check('chat: a hidden interrupted step is not a visible answer', isInterrupted(node('user'), node('assistant-step', { visibility: 'hidden', data: { status: 'interrupted' } })) === false)

  const base = {
    open: true,
    running: false,
    removed: false,
    subagent: null,
    pendingSubmissions: 0,
    phase: 'plain',
    empty: true,
    queue: 0,
    nextStepHuman: false,
    continuation: null,
    lastMessageIsUser: true,
    lastMessageInterrupted: false,
    accessDenied: false,
    block: undefined,
  }
  check('condition: baseline offers the empty send', __test.shouldOfferEmptyContinue(base) === true)
  check('condition: continuation projection (ships its own retry) wins', !__test.shouldOfferEmptyContinue({ ...base, continuation: 42 }))
  check('condition: undefined continuation offers too', __test.shouldOfferEmptyContinue({ ...base, continuation: undefined }) === true)
  check('condition: running blocks it', !__test.shouldOfferEmptyContinue({ ...base, running: true }))
  check('condition: removed blocks it', !__test.shouldOfferEmptyContinue({ ...base, removed: true }))
  check('condition: subagent blocks it', !__test.shouldOfferEmptyContinue({ ...base, subagent: { address: { mode: 'continuable' } } }))
  check('condition: pending submission blocks it', !__test.shouldOfferEmptyContinue({ ...base, pendingSubmissions: 1 }))
  check('condition: non-plain phase blocks it', !__test.shouldOfferEmptyContinue({ ...base, phase: 'sending' }))
  check('condition: non-empty draft blocks it', !__test.shouldOfferEmptyContinue({ ...base, empty: false }))
  check('condition: queued next-turn message blocks it', !__test.shouldOfferEmptyContinue({ ...base, queue: 1 }))
  check('condition: next-step human message blocks it', !__test.shouldOfferEmptyContinue({ ...base, nextStepHuman: true }))
  check('condition: last message not user blocks it', !__test.shouldOfferEmptyContinue({ ...base, lastMessageIsUser: false }))
  check('condition: interrupted assistant reply offers it too',
    __test.shouldOfferEmptyContinue({ ...base, lastMessageIsUser: false, lastMessageInterrupted: true }) === true)
  check('condition: a settled assistant reply offers nothing',
    !__test.shouldOfferEmptyContinue({ ...base, lastMessageIsUser: false, lastMessageInterrupted: false }))
  check('condition: prompt access denial blocks it', !__test.shouldOfferEmptyContinue({ ...base, accessDenied: true }))
  check('condition: a composer block blocks it', !__test.shouldOfferEmptyContinue({ ...base, block: { reason: 'busy' } }))
  check('condition: closed history blocks it', !__test.shouldOfferEmptyContinue({ ...base, open: false }))
  check('inbox: a next-step user message is detected',
    __test.hasPendingNextStepUser({ 'next-step': [{ source: { kind: 'user' } }] }) === true)
  check('inbox: a system next-step message is not',
    __test.hasPendingNextStepUser({ 'next-step': [{ source: { kind: 'time-context' } }] }) === false)
  check('inbox: missing projection is not', __test.hasPendingNextStepUser(undefined) === false)
}

// ---------------------------------------------------- client DOM/React runtime
async function clientRuntimeTest() {
  const listeners = []
  const document = {
    addEventListener(type, fn, capture) { listeners.push({ type, fn, capture }) },
    removeEventListener(type, fn) { for (let i = listeners.length - 1; i >= 0; i -= 1) { if (listeners[i].type === type && listeners[i].fn === fn) listeners.splice(i, 1) } },
  }
  globalThis.document = document

  let cursor = 0
  const hookState = []
  let pending = []
  const React = {
    createElement: (type, props, ...children) => ({ type, props: { ...(props || {}) }, children }),
    useRef(initial) {
      const i = cursor++
      if (!(i in hookState)) hookState[i] = { ref: { current: initial } }
      return hookState[i].ref
    },
    useLayoutEffect(fn, deps) {
      const i = cursor++
      const previous = hookState[i]
      const changed = previous === undefined || !deps || !previous.deps
        || deps.length !== previous.deps.length || deps.some((value, at) => !Object.is(value, previous.deps[at]))
      if (changed) pending.push({ i, fn, deps })
    },
    useEffect(fn, deps) { React.useLayoutEffect(fn, deps) },
    useSyncExternalStore(_subscribe, getSnapshot) {
      cursor += 1
      return getSnapshot()
    },
  }

  const loadWindow = { __ModuleLoader__: { load: (entry) => { captured = entry } } }
  new Function('window', 'require', code)(loadWindow, (id) => {
    if (id === 'react') return React
    throw new Error(`unexpected require: ${id}`)
  })
  const entry = captured.factory((id) => {
    if (id === 'react') return React
    throw new Error(`unexpected require: ${id}`)
  })

  const probeCalls = []
  globalThis.fetch = (url, init) => {
    let body = null
    try { body = init && init.body ? JSON.parse(init.body) : null } catch {}
    probeCalls.push({ url, body })
    return Promise.resolve({ ok: true, json: async () => ({ ok: true }) })
  }

  const registered = []
  const state = {
    session: { running: false, removed: false, subagent: null, pendingSubmissions: [], openState: 'open' },
    input: { phase: 'plain', draft: '', attachmentIds: [], queue: [] },
    conversation: { views: { get: (target) => (target === 'chat' ? chatValue : undefined) } },
    continuation: null,
    inbox: { 'next-step': [] },
    access: true,
    block: undefined,
  }
  const chatValue = {
    order: ['u1'],
    nodes: new Map([['u1', { kind: 'user', visibility: 'visible' }]]),
  }

  const ctx = {
    slots: {
      inject(name, fn) {
        check('slot: injects the composer right control list', name === 'conversation.input.right')
        fn()
      },
      register(options, Component) {
        registered.push({ options, Component })
        return () => {}
      },
    },
    sessions: {
      binding(sessionId) {
        return sessionId === 's1' ? { ctx: { scope: 's1' } } : undefined
      },
    },
    conversation: {
      blocks: {
        storeFor: () => ({ getSnapshot: () => state.block, subscribe: () => () => {} }),
      },
    },
  }

  entry.apply(ctx)
  check('probe: client-loaded is posted on apply', probeCalls.some((c) => c.body && c.body.event === 'client-loaded'))
  check('slot: exactly one registration', registered.length === 1)
  const reg = registered[0]
  check('slot: options name/id/order',
    reg.options.name === 'conversation.input.right' && reg.options.id === 'empty-send-continue' && reg.options.order === 90)

  const button = {
    disabled: true,
    __reactProps$test: { disabled: true },
    attrs: new Map(),
    hasAttribute(name) { return this.attrs.has(name) },
    setAttribute(name, value) { this.attrs.set(name, value) },
    removeAttribute(name) { this.attrs.delete(name) },
    closest(selector) {
      if (selector === 'button[data-empty-send-continue]') {
        return this.attrs.has('data-empty-send-continue') ? this : null
      }
      return null
    },
  }
  const addButton = { disabled: false, attrs: new Map(), hasAttribute: () => false }
  const card = {
    querySelectorAll(selector) {
      return selector === 'button' ? [addButton, button] : []
    },
  }
  const anchor = {
    closest(selector) { return selector === '[data-composer-card]' ? card : null },
  }

  function makeProps() {
    return {
      sessionId: 's1',
      ctx,
      useSession: (selector) => selector(state.session),
      useInput: (selector) => selector(state.input),
      useConversation: (selector) => selector(state.conversation),
      useProjection: (key, selector) => {
        if (key === 'conversationContinuation') return state.continuation
        if (key === 'inbox') return selector ? selector(state.inbox) : state.inbox
        return undefined
      },
      useAccess: () => state.access,
    }
  }

  function render() {
    cursor = 0
    pending = []
    const element = reg.Component(makeProps())
    assert.equal(typeof element.type, 'function')
    const tree = element.type(element.props)
    assert.equal(tree.type, 'span')
    assert.equal(tree.props['data-empty-send-continue-anchor'], '')
    if (tree.props.ref.current === null) tree.props.ref.current = anchor
    const effects = pending
    pending = []
    for (const item of effects) {
      const previous = hookState[item.i]
      if (previous && typeof previous.cleanup === 'function') previous.cleanup()
      const cleanup = item.fn()
      hookState[item.i] = { deps: item.deps, cleanup }
    }
    return tree
  }

  render()
  check('dom: empty idle user-ended session marks the shipped button',
    button.hasAttribute('data-empty-send-continue') && button.disabled === false)
  check('dom: the button is still the shipped last button (not a new control)', card.querySelectorAll('button').at(-1) === button)
  check('probe: the first state line reports the offer', probeCalls.some((c) => c.body && c.body.event === 'state' && c.body.data && c.body.data.offer === true && c.body.data.lastMessageIsUser === true))

  // Click → the Host continue endpoint (not the shipped prompt command,
  // which rejects an empty prompt outside its whitelist with agent-busy).
  const listener = listeners.find((entry) => entry.type === 'click')
  check('dom: installs a capture click listener', listener !== undefined && listener.capture === true)
  let prevented = 0
  let stopped = 0
  listener.fn({
    target: button,
    preventDefault() { prevented += 1 },
    stopPropagation() { stopped += 1 },
  })
  check('click: consumes the event', prevented === 1 && stopped === 1)
  check('probe: the click is logged', probeCalls.some((c) => c.body && c.body.event === 'click' && c.body.data.sessionId === 's1'))
  await new Promise((resolve) => setTimeout(resolve, 0))
  const continueCalls = probeCalls.filter((c) => c.url === '/api/empty-send-continue/continue')
  check('click: asks the host continue endpoint for this session',
    continueCalls.length === 1 && continueCalls[0].body && continueCalls[0].body.sessionId === 's1',
    JSON.stringify(probeCalls.map((c) => [c.url, c.body])))
  check('click: the host accepted the continuation',
    probeCalls.some((c) => c.body && c.body.event === 'continue' && c.body.data.ok === true))
  // A fast second click is ignored while the first request is in flight.
  listener.fn({ target: button, preventDefault() { prevented += 1 }, stopPropagation() { stopped += 1 } })
  await new Promise((resolve) => setTimeout(resolve, 0))
  check('click: a second click while busy is ignored',
    probeCalls.filter((c) => c.url === '/api/empty-send-continue/continue').length === 1)

  // A non-user last message (e.g. assistant answered) is not offered.
  chatValue.order.push('a1')
  chatValue.nodes.set('a1', { kind: 'assistant-step', visibility: 'visible' })
  render()
  check('state: last message assistant → button handed back to React',
    !button.hasAttribute('data-empty-send-continue') && button.disabled === true)
  // A stopped assistant reply (assistant-step data.status === 'interrupted')
  // is the other continuation state: the partial answer was cut off.
  chatValue.nodes.set('a1', { kind: 'assistant-step', visibility: 'visible', data: { status: 'interrupted' } })
  render()
  check('state: interrupted assistant reply → button on',
    button.hasAttribute('data-empty-send-continue') && button.disabled === false)
  chatValue.order.pop()

  // Back to eligible → turns on again.
  render()
  check('state: eligible again → button on again',
    button.hasAttribute('data-empty-send-continue') && button.disabled === false)

  // Running → off.
  state.session.running = true
  render()
  check('state: running → off', !button.hasAttribute('data-empty-send-continue'))
  state.session.running = false
  render()
  check('state: idle again → on', button.hasAttribute('data-empty-send-continue'))

  // A typed draft → the shipped flow owns the button, patch releases it.
  state.input.draft = 'hello'
  render()
  check('state: typed draft → off', !button.hasAttribute('data-empty-send-continue') && button.disabled === true)
  state.input.draft = ''
  render()

  // Shipped continuation → leave the shipped retry alone.
  state.continuation = 12
  render()
  check('state: shipped continuation present → patch stays off',
    !button.hasAttribute('data-empty-send-continue') && button.disabled === true)
  state.continuation = null
  render()

  // A composer block (another plugin holding the input) → off.
  state.block = { reason: 'busy' }
  render()
  check('state: composer block → off', !button.hasAttribute('data-empty-send-continue'))
  state.block = undefined
  render()

  // Low-level: never claim a button React already enabled itself.
  const ownButton = {
    disabled: false,
    __reactProps$own: { disabled: false },
    attrs: new Map(),
    hasAttribute(name) { return this.attrs.has(name) },
    setAttribute(name, value) { this.attrs.set(name, value) },
    removeAttribute(name) { this.attrs.delete(name) },
  }
  __test.syncPrimaryButton({ querySelectorAll: () => [ownButton] }, true)
  check('sync: a button React enabled itself is never claimed',
    !ownButton.hasAttribute('data-empty-send-continue') && ownButton.disabled === false)

  // Low-level: claim / release transitions and React's rendered value wins on release.
  const b2 = {
    disabled: true,
    __reactProps$b2: { disabled: true },
    attrs: new Map(),
    hasAttribute(name) { return this.attrs.has(name) },
    setAttribute(name, value) { this.attrs.set(name, value) },
    removeAttribute(name) { this.attrs.delete(name) },
  }
  __test.syncPrimaryButton({ querySelectorAll: () => [b2] }, true)
  check('sync: claims a disabled shipped button', b2.hasAttribute('data-empty-send-continue') && b2.disabled === false)
  b2.__reactProps$b2 = { disabled: true }
  __test.syncPrimaryButton({ querySelectorAll: () => [b2] }, false)
  check('sync: releases back to disabled', !b2.hasAttribute('data-empty-send-continue') && b2.disabled === true)

  // No marker / no buttons is a harmless no-op.
  __test.syncPrimaryButton(null, true)
  __test.syncPrimaryButton({ querySelectorAll: () => [] }, true)

  // detach cleanup: removing the listener works (mounting/unmounting the composer).
  for (const entry of [...listeners]) document.removeEventListener(entry.type, entry.fn)
  check('dom: click listener removed', listeners.length === 0)
}

// ----------------------------------------------- host probe + continue round trip
async function hostTest() {
  const os = require('node:os')
  const { pathToFileURL } = require('node:url')
  const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'empty-send-host-'))
  const oldHome = process.env.HOME
  process.env.HOME = tempHome
  try {
    const host = await import(pathToFileURL(path.join(__dirname, '..', 'index.js')).href)
    check('host: paths exported',
      host.PROBE_PATH === '/api/empty-send-continue/probe'
        && host.CONTINUE_PATH === '/api/empty-send-continue/continue')

    const followups = []
    const agent = {
      status: 'idle',
      session: { id: 's1' },
      inbox: { nextTurn: [], nextStep: [] },
      busyMaintenance: false,
      runMaintenance(task) {
        if (agent.busyMaintenance) return Promise.reject(new Error('busy'))
        agent.busyMaintenance = true
        try {
          return Promise.resolve(task(new AbortController().signal)).finally(() => { agent.busyMaintenance = false })
        } catch (error) {
          agent.busyMaintenance = false
          return Promise.reject(error)
        }
      },
      followup(message) {
        followups.push(message)
        agent.inbox.nextTurn.push(message)
      },
    }

    const routes = []
    const seenDeps = []
    let flushed = 0
    host.apply({
      inject(deps, cb) {
        seenDeps.push(...deps)
        cb({
          connection: { fetch: { register(registered) { routes.push(registered); return () => {} } } },
          sessionController: {
            async resolveAgent(id) {
              return id === 's1' ? { agent } : { error: { code: 'session/not-found' } }
            },
          },
          sessions: { async flush() { flushed += 1; return true } },
          effect(fn) { return fn() },
        })
      },
    })

    check('host: injects connection/sessionController/sessions',
      seenDeps.includes('connection') && seenDeps.includes('sessionController') && seenDeps.includes('sessions'))
    const probeRoute = routes.find((route) => route.path === host.PROBE_PATH)
    const continueRoute = routes.find((route) => route.path === host.CONTINUE_PATH)
    check('host: registers both POST routes',
      !!probeRoute && probeRoute.methods.includes('POST') && !!continueRoute && continueRoute.methods.includes('POST'))

    const response = await probeRoute.fetch(new Request('http://127.0.0.1' + host.PROBE_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event: 'client-loaded', data: { offer: true } }),
    }))
    check('host: probe answers 200', response.status === 200)
    const file = host.logFile()
    check('host: probe wrote the JSONL line under the temp home',
      fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('client-loaded'))
    const bad = await probeRoute.fetch(new Request('http://127.0.0.1' + host.PROBE_PATH, { method: 'POST', body: '{' }))
    check('host: malformed probe body is 400', bad.status === 400)

    const callContinue = async (sessionId) => {
      const answer = await continueRoute.fetch(new Request('http://127.0.0.1' + host.CONTINUE_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId }),
      }))
      return { status: answer.status, body: await answer.json() }
    }

    const accepted = await callContinue('s1')
    check('continue: answer is ok', accepted.status === 200 && accepted.body.ok === true, JSON.stringify(accepted))
    check('continue: one empty retry follow-up was delivered', followups.length === 1)
    const message = followups[0]
    check('continue: message is a zero-content user retry (a turn-trigger, not a bubble)',
      !!message && message.role === 'user' && Array.isArray(message.content) && message.content.length === 0
        && message.source && message.source.kind === 'retry' && typeof message.source.rpcId === 'string'
        && typeof message.id === 'string' && message.id.length > 0,
      JSON.stringify(message))
    check('continue: the session is flushed after the follow-up', flushed === 1)

    const again = await callContinue('s1')
    check('continue: an inbox that already holds work answers busy, delivers nothing',
      again.body.ok === false && again.body.reason === 'busy' && followups.length === 1)

    const missing = await callContinue('nope')
    check('continue: unresolved session answers not-ok and delivers nothing',
      missing.body.ok === false && followups.length === 1)

    const badContinue = await continueRoute.fetch(new Request('http://127.0.0.1' + host.CONTINUE_PATH, {
      method: 'POST', body: JSON.stringify({ sessionId: 7 }),
    }))
    check('continue: malformed body is 400', badContinue.status === 400)

    // A running Agent is refused before its maintenance gate is even entered.
    agent.status = 'running'
    agent.inbox.nextTurn.length = 0
    const busy = await callContinue('s1')
    check('continue: a running agent answers busy', busy.body.ok === false && busy.body.reason === 'busy' && followups.length === 1)
    agent.status = 'idle'
  } finally {
    if (oldHome === undefined) delete process.env.HOME
    else process.env.HOME = oldHome
    fs.rmSync(tempHome, { recursive: true, force: true })
  }
}

Promise.allSettled([clientRuntimeTest(), hostTest()]).then((results) => {
  for (const result of results) {
    if (result.status === 'rejected') {
      failures += 1
      console.log('FAIL test block ::', result.reason && result.reason.stack || result.reason)
    }
  }
  console.log(failures === 0 ? 'ALL GREEN' : `${failures} FAILED`)
  process.exit(failures === 0 ? 0 : 1)
})
