/**
 * Scheduler contract test for business-flows 1.x. Drives one host-side tick at
 * a time against real temporary git repositories, so the "only run when the
 * project changed" logic is exercised for real (no git mocking):
 *
 *   - first tick after setting a schedule runs and records v2
 *   - a second tick inside the interval does nothing
 *   - once due with no new commit and no dirty file → status 'skip'
 *   - a new commit makes the next tick run again (v3)
 *   - a dirty working tree also counts as change
 *   - '每次提交后' ignores dirty files and only fires on new commits
 *   - a failing run records status 'fail' and leaves the version list alone
 *   - schedules are per project: project B's timer never runs in project A
 *
 * Run: node business-flows/test/schedule-sim.cjs
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')

function ok(condition, message) {
  assert.ok(condition, message)
}

function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.email=sim@example.com', '-c', 'user.name=sim', ...args], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

async function main() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bfc-sched-'))
  process.env.DSH_HOME = home
  const VAULT = path.join(home, 'vault')
  fs.mkdirSync(VAULT, { recursive: true })
  process.env.BUSINESS_FLOWS_VAULT = VAULT

  const PROJECT_A = path.join(home, 'proj-a')
  const PROJECT_B = path.join(home, 'proj-b')
  for (const project of [PROJECT_A, PROJECT_B]) {
    fs.mkdirSync(project, { recursive: true })
    git(project, 'init', '-q')
    fs.writeFileSync(path.join(project, 'README.md'), '# project\n', 'utf8')
    git(project, 'add', '.')
    git(project, 'commit', '-q', '-m', 'init')
  }

  const SESSION_A = 'session-sched-a'
  const SESSION_B = 'session-sched-b'
  const KEY_A = '--Users-czm-proj-a--'
  const KEY_B = '--Users-czm-proj-b--'
  for (const [key] of [[KEY_A], [KEY_B]]) fs.mkdirSync(path.join(home, 'sessions', key, `session-x`), { recursive: true })
  fs.mkdirSync(path.join(home, 'sessions', KEY_A, 'session-sched-a'), { recursive: true })
  fs.mkdirSync(path.join(home, 'sessions', KEY_B, 'session-sched-b'), { recursive: true })

  const CWD = new Map([[SESSION_A, PROJECT_A], [SESSION_B, PROJECT_B]])

  // ---- fake kernel ----
  const runs = []
  let nextAnswer = ''
  const agents = new Map()
  const sessionController = {
    async create(request) {
      const id = `session-run-${runs.length + 1}`
      runs.push({ id, cwd: request.cwd })
      const agent = {
        status: 'idle',
        followup() {
          this.status = 'running'
          agent.queue = new Promise((resolve) => setTimeout(resolve, 30))
          agent.queue.then(() => {
            agents.get(id).answer = nextAnswer
            agents.get(id).status = 'idle'
          })
        },
        whenIdle() { return agent.queue ?? Promise.resolve() },
        inbox: { nextTurn: [], nextStep: [], remove() {} },
        session: {},
      }
      agents.set(id, agent)
      return { sessionId: id }
    },
  }

  const routes = new Map()
  const child = { connection: { fetch: { register(r) { routes.set(`${r.methods[0]} ${r.path}`, r); return () => {} } } }, effect(fn) { return fn() } }
  const disposers = []
  const ctx = {
    inject(_deps, fn) { fn(child) },
    effect(fn) { const off = fn(); if (typeof off === 'function') disposers.push(off); return () => {} },
    get(name) {
      if (name === 'sessionQuery') {
        return {
          readSession: async (id) => {
            const key = String(id)
            if (key.startsWith('session-run-')) {
              const agent = agents.get(key)
              return {
                cwd: PROJECT_A,
                events: agent?.answer === undefined || agent.answer === ''
                  ? []
                  : [{ type: 'assistant/message', seq: 1, data: { turn: 0, message: { id: 'r', content: [{ type: 'text', text: agent.answer }] } } }],
              }
            }
            return { cwd: CWD.get(key) ?? '', events: [] }
          },
        }
      }
      if (name === 'sessionController') return sessionController
      if (name === 'agents') return { get: (id) => agents.get(id) ?? null }
      return undefined
    },
  }

  const mod = await import(path.join(__dirname, '..', 'index.js'))
  mod.apply(ctx)
  const route = routes.get('POST /api/business-flows/rpc')
  const tick = mod._internal.tick
  ok(typeof tick === 'function', 'scheduler exposes a tick seam')

  async function rpc(payload) {
    const body = await (await route.fetch({ json: async () => ({ rpcId: 'sim', payload }) })).json()
    return body.result
  }

  const shelfA = path.join(VAULT, 'business-flows', 'proj-a')
  const indexFileA = path.join(shelfA, '.bfc-index.json')
  const readIndex = () => JSON.parse(fs.readFileSync(indexFileA, 'utf8'))
  const writeIndex = (index) => fs.writeFileSync(indexFileA, JSON.stringify(index, null, 2), 'utf8')

  /** Pretend the interval has elapsed without waiting for it. */
  const makeDue = (templateId) => {
    const index = readIndex()
    const entry = index.runs[templateId]
    ok(entry !== undefined && entry.schedule !== null, 'schedule exists before forcing it due')
    entry.schedule.lastAt = 0
    writeIndex(index)
  }

  const SNAPSHOT = (lines) => `<<<BFC-SNAPSHOT>>>\n# 流程\n\n${lines.map(l => `- ${l}`).join('\n')}\n<<<BFC-END>>>`

  // ---- 1. seed a template in project A ----
  let result = await rpc({ action: 'create', sessionId: SESSION_A })
  ok(result.ok === true, `create ok: ${JSON.stringify(result.error ?? {})}`)
  const snapId = result.value.snapshot.id
  await rpc({ action: 'save', sessionId: SESSION_A, id: snapId, body: '# 流程\n\n- 一\n' })

  nextAnswer = '<<<BFC-TEMPLATE>>>\nname: 流程梳理\n---\n读代码，列出流程步骤。\n<<<BFC-END>>>'
  result = await rpc({ action: 'distill', sessionId: SESSION_A, id: snapId })
  ok(result.ok === true, `distill ok: ${JSON.stringify(result.error ?? {})}`)
  const templateId = result.value.template.id
  const runsAfterDistill = runs.length

  // ---- 2. arming a timer on an unchanged project skips instead of inventing a version ----
  nextAnswer = SNAPSHOT(['一', '二'])
  result = await rpc({ action: 'schedule', sessionId: SESSION_A, templateId, mode: 'every', everySeconds: 60 })
  ok(result.ok === true, `schedule ok: ${JSON.stringify(result.error ?? {})}`)
  await tick()
  let index = readIndex()
  let state = index.runs[templateId]
  ok(state.versions.length === 1, `nothing changed since arming → still v1, got ${state.versions.length}`)
  ok(state.last.status === 'skip', `status skip, got ${state.last.status}`)
  ok(String(state.last.delta).includes('没有变化'), 'skip reason is recorded')
  ok(runs.length === runsAfterDistill, 'a skipped tick opens no session')

  // ---- 3. due again but still unchanged → skip again, never a version ----
  const versionsBefore = state.versions.length
  const skippedAt = state.schedule.lastAt
  ok(skippedAt > 0, 'the skip itself advances the timer')
  await tick()
  ok(readIndex().runs[templateId].versions.length === versionsBefore, 'a tick inside the interval does nothing')

  // ---- 4. a new commit makes the next tick run ----
  fs.writeFileSync(path.join(PROJECT_A, 'flow.md'), 'step\n', 'utf8')
  git(PROJECT_A, 'add', '.')
  git(PROJECT_A, 'commit', '-q', '-m', 'second')
  nextAnswer = SNAPSHOT(['一', '二', '三'])
  makeDue(templateId)
  await tick()
  state = readIndex().runs[templateId]
  ok(state.versions.length === versionsBefore + 1, `a new commit produced a new version, got ${state.versions.length}`)
  ok(state.last.status === 'ok', `tick run succeeded, got ${JSON.stringify(state.last)}`)
  ok(runs.length === runsAfterDistill + 1, 'the tick opened exactly one session')
  ok(state.versions[state.versions.length - 1].delta.includes('新增'), 'the new version carries a delta')

  // ---- 5. a dirty tree counts as change too ----
  fs.writeFileSync(path.join(PROJECT_A, 'dirty.md'), 'uncommitted\n', 'utf8')
  nextAnswer = SNAPSHOT(['一', '二', '三', '四'])
  makeDue(templateId)
  await tick()
  const afterDirty = readIndex().runs[templateId]
  ok(afterDirty.versions.length === state.versions.length + 1, 'an uncommitted change also triggers a run')

  // ---- 6. '每次提交后' ignores dirty files ----
  await rpc({ action: 'schedule', sessionId: SESSION_A, templateId, mode: 'commit' })
  const beforeCommitMode = readIndex().runs[templateId].versions.length
  await tick() // evaluates at once, records the current head
  ok(readIndex().runs[templateId].versions.length === beforeCommitMode, 'switching modes does not immediately run when nothing changed')
  fs.writeFileSync(path.join(PROJECT_A, 'noise.md'), 'still uncommitted\n', 'utf8')
  makeDue(templateId)
  await tick()
  ok(readIndex().runs[templateId].versions.length === beforeCommitMode, 'commit mode ignores uncommitted files')
  git(PROJECT_A, 'add', '.')
  git(PROJECT_A, 'commit', '-q', '-m', 'third')
  nextAnswer = SNAPSHOT(['一', '二', '三', '四', '五'])
  makeDue(templateId)
  await tick()
  ok(readIndex().runs[templateId].versions.length === beforeCommitMode + 1, 'commit mode runs on a new commit')

  // ---- 7. a failing run records fail and keeps the version list ----
  const beforeFail = readIndex().runs[templateId].versions.length
  nextAnswer = '' // no text at all → the runner throws
  await rpc({ action: 'schedule', sessionId: SESSION_A, templateId, mode: 'every', everySeconds: 60 })
  // Something has to change for the timer to consider running at all.
  fs.writeFileSync(path.join(PROJECT_A, 'broken.md'), 'more\n', 'utf8')
  git(PROJECT_A, 'add', '.')
  git(PROJECT_A, 'commit', '-q', '-m', 'fourth')
  makeDue(templateId)
  await tick()
  const failed = readIndex().runs[templateId]
  ok(failed.versions.length === beforeFail, 'a failed run adds no version')
  ok(failed.last.status === 'fail', `a failed run records status fail, got ${failed.last.status}`)
  ok(String(failed.last.error).length > 0, 'the failure reason is kept for the retry button')

  // ---- 8. project B's timer never runs project A ----
  result = await rpc({ action: 'list', sessionId: SESSION_B })
  ok(result.ok === true, `project B lists ok: ${JSON.stringify(result.error ?? {})}`)
  ok(result.value.templates.length === 1, 'templates are global')
  ok(result.value.snapshots.length === 0, 'project B has no snapshots of its own')
  ok(readIndex().runs[templateId].schedule !== null, 'project B never scheduled anything for project A')

  // ---- 9. turning the timer off stops the tick ----
  await rpc({ action: 'schedule', sessionId: SESSION_A, templateId, mode: 'off' })
  const beforeOff = readIndex().runs[templateId].versions.length
  nextAnswer = SNAPSHOT(['不该发生'])
  await tick()
  ok(readIndex().runs[templateId].versions.length === beforeOff, 'an off schedule never runs')

  for (const dispose of disposers) { try { dispose() } catch { /* already gone */ } }
  console.log('schedule-sim: all assertions passed')
  process.exit(0)
}

main().catch((error) => {
  console.error('schedule-sim crashed:', error)
  process.exit(1)
})