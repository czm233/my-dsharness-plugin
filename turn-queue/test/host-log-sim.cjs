#!/usr/bin/env node
/**
 * Host-half check for the Turn Queue bundle.
 *
 * The desktop client has no console, so the client half POSTs its trail and
 * the host half appends it to a file. This harness applies the real index.js
 * against a stub context and runs the registered handler with a real file
 * system, so the path, the method gate and the append behaviour are covered
 * without starting DSH.
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

let failures = 0
function check(name, condition) {
  if (condition) { console.log(`  ok   ${name}`); return }
  failures += 1
  console.log(`  FAIL ${name}`)
}

async function main() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'turn-queue-home-'))
  process.env.HOME = home
  const routes = []
  const disposers = []
  const handlers = {}
  const ctx = {
    on(type, handler) { handlers[type] = handler },
    effect(run) { const dispose = run(); if (typeof dispose === 'function') disposers.push(dispose) },
    get() { return undefined },
    inject(names, factory) {
      check('host asks for the connection service', names.length === 1 && names[0] === 'connection')
      factory({
        connection: { fetch: { register(route) { routes.push(route); return () => {} } } },
        effect(run) { const dispose = run(); if (typeof dispose === 'function') disposers.push(dispose) },
      })
    },
  }
  const mod = await import(pathToFileURL(path.join(__dirname, '..', 'index.js')).href)
  mod.apply(ctx)

  const route = routes.find(r => r.path === '/api/turn-queue/log')
  check('the trail route is registered', route !== undefined)
  check('all four routes are registered', routes.length === 4)
  check('the route is the one the client posts to', route.path === '/api/turn-queue/log')
  check('only POST is accepted', Array.isArray(route.methods) && route.methods.length === 1 && route.methods[0] === 'POST')

  const file = path.join(home, 'Library', 'Application Support', 'dsh-turn-queue', 'client-events.jsonl')
  const request = (body) => ({ json: async () => body })

  const empty = await route.fetch(request({ lines: [] }))
  check('an empty batch answers 204', empty.status === 204)
  check('an empty batch writes nothing', fs.existsSync(file) === false)

  await route.fetch(request({ lines: [{ t: 1, ev: 'enqueue', id: 'A' }, { t: 2, ev: 'drop', id: 'A', k: 'working' }] }))
  check('the trail file is created', fs.existsSync(file))
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n')
  check('one JSON line per event', lines.length === 2)
  check('the lines survive intact', JSON.parse(lines[0]).ev === 'enqueue' && JSON.parse(lines[1]).k === 'working')

  await route.fetch(request({ lines: [{ t: 3, ev: 'boot' }] }))
  check('appending keeps the earlier trail', fs.readFileSync(file, 'utf8').trim().split('\n').length === 3)

  const broken = await route.fetch({ json: async () => { throw new Error('bad body') } })
  check('a broken body is not fatal', broken.status === 204)

  const userAtRoute = routes.find(r => r.path === '/api/turn-queue/user-at')
  check('the user-message route is registered', userAtRoute !== undefined)
  check('it only accepts GET', userAtRoute.methods.length === 1 && userAtRoute.methods[0] === 'GET')
  const emptyTimes = await (await userAtRoute.fetch({})).json()
  check('nothing is reported before a message', Object.keys(emptyTimes.userAt).length === 0)

  const feed = (session, event) => handlers['session/event']?.(session, event)
  feed({ header: { id: 'A' } }, { type: 'user/message', data: { source: { kind: 'time-context' } } })
  feed({ header: { id: 'A' } }, { type: 'user/message', data: { source: { kind: 'agent-instructions' } } })
  const afterSynthetic = await (await userAtRoute.fetch({})).json()
  check('synthetic context is not a user message', Object.keys(afterSynthetic.userAt).length === 0)

  feed({ header: { id: 'A' } }, { type: 'user/message', data: { source: { kind: 'user' } } })
  const afterReal = await (await userAtRoute.fetch({})).json()
  check('a real message is reported', typeof afterReal.userAt.A === 'number' && afterReal.userAt.A > 0)

  feed({ header: { id: 'B' } }, { type: 'user/message', data: { message: { source: { kind: 'user' } } } })
  const afterNested = await (await userAtRoute.fetch({})).json()
  check('the nested message shape is understood too', typeof afterNested.userAt.B === 'number')

  for (const dispose of disposers) dispose()
  fs.rmSync(home, { recursive: true, force: true })

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed`)
    process.exit(1)
  }
  for (const dispose of disposers.splice(0)) {
    try { dispose() } catch { /* one broken disposer must not hide the result */ }
  }
  console.log('\nall host checks passed')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})