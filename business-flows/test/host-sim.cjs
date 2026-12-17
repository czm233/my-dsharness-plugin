/**
 * Host-half contract test for business-flows 1.x (snapshot × template ×
 * schedule). Drives the real index.js apply() against a fake ctx with
 * DSH_HOME / BUSINESS_FLOWS_VAULT pointed at a temp dir, and fakes the two
 * kernel seams a run needs (sessionController.create + agents.get).
 *
 * Run: node business-flows/test/host-sim.cjs
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')

function ok(condition, message) {
  assert.ok(condition, message)
}

async function main() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bfc-sim-'))
  process.env.DSH_HOME = home
  const VAULT = path.join(home, 'vault')
  fs.mkdirSync(VAULT, { recursive: true })
  process.env.BUSINESS_FLOWS_VAULT = VAULT

  const SESSION_ID = 'test-session-1'
  const WS = '--Users-czm-test-project--'
  const PROJECT = path.join(home, 'test-project')
  fs.mkdirSync(PROJECT, { recursive: true })
  const SHELF = path.join(VAULT, 'business-flows', 'test-project')
  fs.mkdirSync(path.join(home, 'sessions', WS, `session-${SESSION_ID}`), { recursive: true })

  // 0.4.x data left under ~/.dsh must move into the vault on first use.
  const LEGACY_KEY = '--Users-czm-legacy-project--'
  const LEGACY_SHELF = path.join(home, 'storages', 'business-flows', LEGACY_KEY)
  fs.mkdirSync(path.join(LEGACY_SHELF, 'f-old.assets'), { recursive: true })
  fs.writeFileSync(path.join(LEGACY_SHELF, 'f-old.md'), '# 旧笔记\n\n![截图](f-old.assets/old.png)\n', 'utf8')
  fs.writeFileSync(path.join(LEGACY_SHELF, 'f-old.assets', 'old.png'), Buffer.from('89504e47', 'hex'))
  fs.writeFileSync(path.join(LEGACY_SHELF, 'index.json'), JSON.stringify({ flows: [{ id: 'f-old', title: '旧笔记', createdAt: 1, updatedAt: 2 }] }), 'utf8')
  fs.mkdirSync(path.join(home, 'sessions', LEGACY_KEY, 'legacy-session-9'), { recursive: true })

  const EVENTS = [
    { type: 'user/message', seq: 1, data: { content: [{ type: 'text', text: '第一个问题' }], source: { kind: 'user' } } },
    { type: 'assistant/message', seq: 2, data: { turn: 0, message: { id: 'm-0-a', content: [{ type: 'text', text: '思考中' }] } } },
    { type: 'tool/call', seq: 3, data: {} },
    { type: 'assistant/message', seq: 4, data: { turn: 0, message: { id: 'm-0-final', content: [{ type: 'text', text: '最终答案' }] } } },
    { type: 'user/message', seq: 5, data: { content: [{ type: 'text', text: '系统提醒' }], source: { kind: 'reminder' } } },
    { type: 'user/message', seq: 6, data: { content: [{ type: 'text', text: '第二个问题' }], source: { kind: 'user' } } },
    { type: 'assistant/message', seq: 7, data: { turn: 1, message: { id: 'm-1-final', content: [{ type: 'text', text: '答案二' }] } } },
  ]

  // ---- fake kernel: sessions created by a run answer with a canned body ----
  const runs = []
  let nextRunAnswer = ''
  const agents = new Map()
  const sessionController = {
    async create(request) {
      const id = `session-run-${runs.length + 1}`
      runs.push({ id, cwd: request.cwd })
      const agent = {
        status: 'idle',
        followup(message) {
          this.message = message
          this.status = 'running'
          agent.queue = new Promise((resolve) => setTimeout(resolve, 60))
          agent.queue.then(() => {
            agents.get(id).answer = nextRunAnswer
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
  const child = {
    connection: { fetch: { register(route) { routes.set(`${route.methods?.[0] ?? 'GET'} ${route.path}`, route); return () => {} } } },
    effect(fn) { return fn() },
  }
  const disposers = []
  const ctx = {
    inject(_deps, fn) { fn(child) },
    effect(fn) { const off = fn(); if (typeof off === 'function') disposers.push(off); return typeof off === 'function' ? off : () => {} },
    get(name) {
      if (name === 'sessionQuery') {
        return {
          readSession: async (id) => {
            const key = String(id)
            const bare = key.startsWith('session-') ? key.slice('session-'.length) : key
            if (key.startsWith('session-run-')) {
              const agent = agents.get(key)
              return {
                cwd: PROJECT,
                events: agent?.answer === undefined || agent.answer === ''
                  ? []
                  : [{ type: 'assistant/message', seq: 1, data: { turn: 0, message: { id: 'r1', content: [{ type: 'text', text: agent.answer }] } } }],
              }
            }
            if (bare === 'ghost-cwd-1') return { events: EVENTS, cwd: PROJECT }
            if (bare === 'legacy-session-9') return { events: [], cwd: '/Users/czm/legacy-project' }
            if (bare === 'other-1' || bare === 'ghost-session') return { events: [] }
            return { events: EVENTS, cwd: PROJECT }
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
  const internal = mod._internal

  const route = routes.get('POST /api/business-flows/rpc')
  ok(route !== undefined, 'rpc route registered')

  // DSH 0.3.0-rc.2 hands an exact Fetch route a bodyless Request unless it declares
  // requestBody: 'buffered'; the plugin then answers 400 before it reads the envelope.
  for (const [key, exact] of routes) {
    ok(exact.requestBody === 'buffered', `${key} declares requestBody: 'buffered'`)
  }

  /** The Request the DSH node:http bridge hands an exact route (http-bridge.ts). */
  function bridgeRequest(route, method, envelope) {
    const url = `http://PLACEHOLDER.example.com${route.path}`
    const headers = { 'content-type': 'application/json' }
    return route.requestBody === 'buffered'
      ? new Request(url, { method, headers, body: JSON.stringify(envelope) })
      : new Request(url, { method, headers, signal: new AbortController().signal })
  }

  async function rpc(payload) {
    const response = await route.fetch(bridgeRequest(route, 'POST', { rpcId: 'sim', payload }))
    const body = await response.json()
    ok(body && typeof body === 'object' && body.type === 'server-response', 'rpc envelope')
    return body.result
  }

  // ---- 1. legacy migration + list ----
  let result = await rpc({ action: 'list', sessionId: SESSION_ID })
  ok(result.ok === true, `list ok: ${JSON.stringify(result.error ?? {})}`)
  ok(fs.existsSync(SHELF), 'shelf created in the vault')
  const legacyShelf = path.join(VAULT, 'business-flows', 'legacy-project')
  ok(fs.existsSync(legacyShelf), 'legacy shelf moved into the vault, named after its project')
  const migrated = fs.readdirSync(legacyShelf).filter((name) => name.endsWith('.md'))
  ok(migrated.length === 1 && /旧笔记\.md$/.test(migrated[0]), `legacy note renamed after its title, got ${migrated}`)
  ok(!fs.existsSync(LEGACY_SHELF), 'legacy shelf moved away')
  let snapshots = result.value.snapshots
  ok(snapshots.length === 0, `a fresh project starts with no snapshots, got ${snapshots.length}`)

  // ---- 2. create + collect ----
  result = await rpc({ action: 'create', sessionId: SESSION_ID })
  ok(result.ok === true, `create ok: ${JSON.stringify(result.error ?? {})}`)
  const snapId = result.value.snapshot.id
  ok(/^\d{4}-\d{2}-\d{2} \d{4}\.md$/.test(result.value.snapshot.file), `default timestamp title, got ${result.value.snapshot.file}`)

  result = await rpc({ action: 'collect', sessionId: SESSION_ID, turn: 0, snapshotId: snapId })
  ok(result.ok === true, `collect ok: ${JSON.stringify(result.error ?? {})}`)
  ok(result.value.appended === true, 'collect appended a section')

  result = await rpc({ action: 'collect', sessionId: SESSION_ID, turn: 0, snapshotId: snapId })
  ok(result.ok === true && result.value.duplicate === true, 'collect is idempotent per turn')

  // messageId form
  result = await rpc({ action: 'collect', sessionId: SESSION_ID, messageId: 'm-1-final', snapshotId: snapId })
  ok(result.ok === true && result.value.appended === true, 'collect by messageId')

  // ---- 3. save / assets ----
  result = await rpc({ action: 'save', sessionId: SESSION_ID, id: snapId, body: `# 手写内容\n\n![截图](${snapId}.assets/截图-测试.png)\n\n- 要点一\n` })
  ok(result.ok === true, `save ok: ${JSON.stringify(result.error ?? {})}`)

  const pngBase64 = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64')
  result = await rpc({ action: 'upload', sessionId: SESSION_ID, id: snapId, name: '截图-测试.png', dataBase64: `data:image/png;base64,${pngBase64}` })
  ok(result.ok === true, `upload ok: ${JSON.stringify(result.error ?? {})}`)
  result = await rpc({ action: 'assets', sessionId: SESSION_ID, id: snapId, names: ['截图-测试.png', '不存在.png'] })
  ok(result.ok === true && Object.keys(result.value.images).length === 1, 'assets returns only present images')

  // ---- 3.5 prompt settings: read / write / placeholders ----
  const promptRoute = routes.get('GET /api/business-flows/prompts')
  ok(promptRoute !== undefined, 'prompt settings route registered')
  const promptUrl = 'http://PLACEHOLDER.example.com/api/business-flows/prompts'
  const promptGet = await (await promptRoute.fetch(new Request(promptUrl, { method: 'GET' }))).json()
  ok(typeof promptGet.prompts.run === 'string' && promptGet.prompts.run.includes('{{prompt}}'), 'prompt settings expose the run prompt')
  ok(typeof promptGet.prompts.distill === 'string' && promptGet.prompts.distill.includes('{{body}}'), 'prompt settings expose the distill prompt')
  ok(promptGet.defaults.run === promptGet.prompts.run && promptGet.defaults.distill === promptGet.prompts.distill, 'prompt settings expose the defaults')
  const promptPosted = await (await promptRoute.fetch(new Request(promptUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompts: {
      run: 'CUSTOM_RUN {{templateName}}|{{version}}|{{prompt}}|{{previous}}',
      distill: 'CUSTOM_DISTILL {{body}}|{{question}}',
    } }),
  }))).json()
  ok(promptPosted.prompts.run.startsWith('CUSTOM_RUN '), 'prompt settings save the custom run prompt')
  ok(promptPosted.prompts.distill.startsWith('CUSTOM_DISTILL '), 'prompt settings save the custom distill prompt')

  // ---- 4. distill: snapshot → template ----
  nextRunAnswer = [
    '<<<BFC-TEMPLATE>>>',
    'name: 登录流程梳理',
    '---',
    '读 src/auth 下的代码，画出登录流程的 5 步以内流程图。',
    '',
    '```markdown',
    '# 登录流程',
    '```',
    '<<<BFC-END>>>',
  ].join('\n')
  result = await rpc({ action: 'distill', sessionId: SESSION_ID, id: snapId })
  ok(result.ok === true, `distill ok: ${JSON.stringify(result.error ?? {})}`)
  const templateId = result.value.template.id
  ok(result.value.template.name === '登录流程梳理', `distilled name, got ${result.value.template.name}`)
  ok(result.value.template.prompt.startsWith('读 src/auth'), 'distilled prompt body')
  ok(runs.length === 1, 'distill used exactly one session')
  ok(runs[0].cwd === PROJECT, `run used the project cwd, got ${runs[0].cwd}`)
  const distillMessage = agents.get(runs[0].id)?.message?.content?.[0]?.text ?? ''
  ok(distillMessage.startsWith('CUSTOM_DISTILL '), 'the custom distill prompt reaches the model')
  ok(distillMessage.includes('手写内容'), 'the custom distill prompt still carries the snapshot body')

  result = await rpc({ action: 'list', sessionId: SESSION_ID })
  const tplRow = result.value.templates.find((item) => item.id === templateId)
  ok(tplRow !== undefined, 'template listed')
  ok(tplRow.latestVersion === 1, `the source snapshot counts as v1, got ${tplRow.latestVersion}`)
  ok(tplRow.last?.status === 'ok', 'template shows a last result')

  // ---- 5. run the template twice → v2, v3 with a delta ----
  nextRunAnswer = '<<<BFC-SNAPSHOT>>>\n# 登录流程\n\n一、输入账号\n二、校验\n<<<BFC-END>>>'
  result = await rpc({ action: 'run', sessionId: SESSION_ID, templateId })
  ok(result.ok === true, `run ok: ${JSON.stringify(result.error ?? {})}`)
  // The host fires the run without awaiting it; poll until the version lands.
  const waitVersion = async (want) => {
    for (let i = 0; i < 60; i += 1) {
      const listed = await rpc({ action: 'list', sessionId: SESSION_ID })
      const row = listed.value.templates.find((item) => item.id === templateId)
      if (row !== undefined && row.latestVersion >= want) return row
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    return null
  }
  let row = await waitVersion(2)
  ok(row !== null, 'v2 landed')
  ok(row.last?.status === 'ok', `v2 ok, got ${JSON.stringify(row.last)}`)
  const runMessage = agents.get(runs.at(-1).id)?.message?.content?.[0]?.text ?? ''
  ok(runMessage.startsWith('CUSTOM_RUN '), 'the custom run prompt reaches the model')
  ok(runMessage.includes('登录流程梳理'), 'the custom run prompt still carries the template name')
  ok(runMessage.includes('读 src/auth'), 'the custom run prompt still carries the template instruction')

  const promptReset = await (await promptRoute.fetch(new Request(promptUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompts: { run: '', distill: '' } }),
  }))).json()
  ok(promptReset.prompts.run === promptGet.defaults.run && promptReset.prompts.distill === promptGet.defaults.distill, 'blank prompts fall back to defaults')

  nextRunAnswer = '<<<BFC-SNAPSHOT>>>\n# 登录流程\n\n一、输入账号\n二、校验\n三、下发令牌\n<<<BFC-END>>>'
  await rpc({ action: 'run', sessionId: SESSION_ID, templateId })
  row = await waitVersion(3)
  ok(row !== null, 'v3 landed')

  ok(runs.length === 2, `the second run reuses the template session instead of opening a new one, got ${runs.length} sessions`)

  const v3 = row.versions.find((item) => item.version === 3)
  ok(v3 !== undefined && /新增 1 行/.test(String(v3.delta)), `v3 delta talks about the new lines, got ${v3?.delta}`)

  // generated file carries the marker and does not leak it into the body
  const generated = fs.readdirSync(SHELF).filter((name) => /登录流程梳理 v3\.md$/.test(name))
  ok(generated.length === 1, `v3 file exists, got ${generated}`)
  const v3Text = fs.readFileSync(path.join(SHELF, generated[0]), 'utf8')
  ok(/^<!--bfc tpl=/.test(v3Text), 'v3 carries the version marker')
  ok(!v3Text.includes('<<<BFC-SNAPSHOT>>>'), 'markers are stripped from the snapshot')

  // ---- 6. compare two versions ----
  const v2 = row.versions.find((item) => item.version === 2)
  result = await rpc({ action: 'diff', sessionId: SESSION_ID, a: v2.id, b: v3.id })
  ok(result.ok === true, `diff ok: ${JSON.stringify(result.error ?? {})}`)
  ok(result.value.lines.some((line) => line.kind === 'add' && line.text.includes('下发令牌')), 'diff marks the added line')
  ok(result.value.lines.every((line) => ['same', 'add', 'del'].includes(line.kind)), 'diff kinds are closed')

  // ---- 7. schedule: set, then a tick with no change records a skip ----
  result = await rpc({ action: 'schedule', sessionId: SESSION_ID, templateId, mode: 'every', everySeconds: 600 })
  ok(result.ok === true, `schedule ok: ${JSON.stringify(result.error ?? {})}`)
  ok(result.value.schedule.mode === 'every' && result.value.schedule.everySeconds === 600, 'schedule stored')

  result = await rpc({ action: 'template', sessionId: SESSION_ID, id: templateId })
  ok(result.ok === true && result.value.schedule.mode === 'every', 'schedule read back')

  result = await rpc({ action: 'schedule', sessionId: SESSION_ID, templateId, mode: 'custom' })
  ok(result.ok === false, 'unknown schedule mode rejected')

  result = await rpc({ action: 'schedule', sessionId: SESSION_ID, templateId, mode: 'off' })
  ok(result.ok === true && result.value.schedule === null, 'schedule can be cleared')

  // ---- 8. remove template keeps its snapshots, drops the schedule ----
  result = await rpc({ action: 'removeTemplate', sessionId: SESSION_ID, id: templateId })
  ok(result.ok === true, `removeTemplate ok: ${JSON.stringify(result.error ?? {})}`)
  ok(!fs.existsSync(path.join(VAULT, 'business-flows', 'templates', `${templateId}.md`)), 'template file removed')
  result = await rpc({ action: 'list', sessionId: SESSION_ID })
  ok(result.value.snapshots.some((item) => item.file === generated[0]), 'generated snapshots survive the template')

  // ---- 9. rename + remove a snapshot ----
  result = await rpc({ action: 'rename', sessionId: SESSION_ID, id: snapId, title: '登录流程（修订）' })
  ok(result.ok === true, `rename ok: ${JSON.stringify(result.error ?? {})}`)
  ok(/登录流程（修订）\.md$/.test(result.value.snapshot.file), 'rename renames the file')

  result = await rpc({ action: 'remove', sessionId: SESSION_ID, id: snapId })
  ok(result.ok === true, `remove ok: ${JSON.stringify(result.error ?? {})}`)
  result = await rpc({ action: 'list', sessionId: SESSION_ID })
  ok(!result.value.snapshots.some((item) => item.id === snapId), 'removed snapshot is gone')
  ok(fs.existsSync(path.join(legacyShelf, migrated[0])), 'the migrated legacy note is untouched by remove')

  // ---- 10. error surface ----
  result = await rpc({ action: 'list', sessionId: 'ghost-session' })
  ok(result.ok === false && /known workspace/.test(result.error.message), 'unknown workspace rejected')
  result = await rpc({ action: 'collect', sessionId: SESSION_ID, turn: 5 })
  ok(result.ok === false && /no collectable answer/.test(result.error.message), 'empty turn rejected')

  // ---- 11. pure helpers ----
  ok(internal.cronMatches('*/30 * * * *', new Date(2026, 11, 1, 10, 30)) === true, 'cron step')
  ok(internal.cronMatches('*/30 * * * *', new Date(2026, 11, 1, 10, 15)) === false, 'cron step miss')
  ok(internal.cronMatches('0 9 * * 1', new Date(2026, 11, 1, 9, 0)) === false, 'cron weekday miss (Dec 1 2026 is a Tuesday)')
  ok(internal.parseMarker('<!--bfc tpl=t-1 ver=2 trigger=timer at=2026-12-01T10:00:00Z -->')?.version === 2, 'marker parse')
  ok(internal.parseMarker('# 普通笔记') === null, 'plain note has no marker')
  ok(internal.gitSignature(home) === null, 'non-git dir has no signature')

  for (const dispose of disposers) { try { dispose() } catch { /* already gone */ } }
  console.log('host-sim: all assertions passed')
  process.exit(0)
}

main().catch((error) => {
  console.error('host-sim crashed:', error)
  process.exit(1)
})
