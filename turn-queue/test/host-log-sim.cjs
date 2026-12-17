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
  const ctx = {
    on() { /* the inspector listens too; route checks do not need the feed */ },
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

  // 紧急投影：客户端只送判定后的 true 集合，宿主原样落盘、拒绝畸形结构。
  const urgentRoute = routes.find(r => r.path === '/api/turn-queue/urgent')
  check('the urgent route is registered', urgentRoute !== undefined)
  check('the urgent route only accepts POST', Array.isArray(urgentRoute.methods) && urgentRoute.methods.length === 1 && urgentRoute.methods[0] === 'POST')
  const urgentFile = path.join(home, 'Library', 'Application Support', 'dsh-turn-queue', 'urgent.json')
  check('no projection file before the first post', fs.existsSync(urgentFile) === false)
  const wrote = await urgentRoute.fetch(request({ sessions: { A: true, B: false, C: 'yes' }, extra: 1 }))
  check('a projection answers 204', wrote.status === 204)
  const stored = JSON.parse(fs.readFileSync(urgentFile, 'utf8'))
  check('only judged-true sessions survive', JSON.stringify(stored.sessions) === JSON.stringify({ A: true }))
  check('the projection carries a timestamp', Number.isInteger(stored.updatedAt))
  const rejected = await urgentRoute.fetch(request({ sessions: [1, 2] }))
  check('an array is rejected', rejected.status === 400)
  const stillThere = JSON.parse(fs.readFileSync(urgentFile, 'utf8'))
  check('a rejected post leaves the previous projection intact', JSON.stringify(stillThere.sessions) === JSON.stringify({ A: true }))

  const settingsRoute = routes.find(r => r.path === '/api/turn-queue/inspect-settings')
  const settingsGet = await settingsRoute.fetch({ method: 'GET' })
  const settings = await settingsGet.json()
  check('inspect settings expose the system prompt', typeof settings.promptSystem === 'string' && settings.promptSystem.includes('第三方监工'))
  check('inspect settings expose the scoring prompt', typeof settings.promptScoring === 'string' && settings.promptScoring.includes('【怎么打分】'))
  check('inspect settings expose the prompt defaults', settings.promptDefaults?.system === settings.promptSystem && settings.promptDefaults?.scoring === settings.promptScoring)

  const savedSettings = await settingsRoute.fetch({
    method: 'POST',
    json: async () => ({ ...settings, promptSystem: 'CUSTOM_TQ_SYSTEM_PROMPT', promptScoring: 'CUSTOM_TQ_SCORING_PROMPT' }),
  })
  const savedValues = await savedSettings.json()
  check('saved inspect settings carry the custom prompts', savedValues.promptSystem === 'CUSTOM_TQ_SYSTEM_PROMPT' && savedValues.promptScoring === 'CUSTOM_TQ_SCORING_PROMPT')

  const resetSettings = await settingsRoute.fetch({
    method: 'POST',
    json: async () => ({ ...savedValues, promptSystem: '', promptScoring: '' }),
  })
  const resetValues = await resetSettings.json()
  check('blank prompts reset to the built-in defaults', resetValues.promptSystem === resetValues.promptDefaults.system && resetValues.promptScoring === resetValues.promptDefaults.scoring)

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
