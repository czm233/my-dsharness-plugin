#!/usr/bin/env node
/*
 * new-command 装机前门禁：加载【真实 client.js】，用假的 DSH 客户端服务跑 /new 的各条分支。
 *
 * 用法：node new-command/test/sim.cjs
 * 退出码：全绿 0；任何断言失败 1。
 */
const fs = require('fs')
const path = require('path')

let plugin
global.window = {
  __ModuleLoader__: {
    load(mod) { plugin = mod.factory(() => { throw new Error('unexpected require') }) },
  },
}
const posts = []
global.fetch = (url, init) => {
  posts.push({ url, body: JSON.parse(init.body) })
  return Promise.resolve({ ok: true })
}
// eslint-disable-next-line no-eval
(0, eval)(fs.readFileSync(path.join(__dirname, '..', 'client.js'), 'utf8'))

let failed = 0
function check(name, ok) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`)
  if (!ok) failed++
}
const tick = () => new Promise((r) => setTimeout(r, 0))

/** 建一份假的客户端上下文与服务。 */
function build({ rows, workspaces, createError, renameOk = true, archiveError, renameFailsFor } = {}) {
  const state = {
    created: [], renamed: [], opened: [], notices: [], archived: [], registered: null, required: null,
  }
  const byId = Object.fromEntries((rows || []).map((row) => [row.id, row]))
  const services = {
    locale: {
      register: (ns, dict) => { state.dict = dict; return () => {} },
      bind: () => (key, params = {}) => state.dict.zh[key].replace('{message}', params.message || ''),
    },
    commandUi: {
      register: (c) => { state.registered = c; return () => {} },
      noticeFor: (id, level, text) => state.notices.push({ id, level, text }),
    },
    sessions: {
      list: { getSnapshot: () => ({ byId }) },
      subagentAddress: () => undefined,
      create: async (target) => {
        if (createError) throw createError
        state.created.push(target)
        return 'new-1'
      },
      manager: {
        rename: async (id, title) => {
          state.renamed.push({ id, title })
          if (renameFailsFor === id) return { ok: false, error: { code: 'x', message: 'boom' } }
          return renameOk ? { ok: true } : { ok: false, error: { code: 'x', message: 'boom' } }
        },
      },
    },
    workspaces: {
      list: { getSnapshot: () => ({ items: workspaces || [] }) },
      archiveSession: async (id) => {
        if (archiveError) throw archiveError
        state.archived.push(id)
      },
    },
    uiWorkspace: {
      openSession: (id) => state.opened.push(id),
    },
  }
  const ctx = {
    effect: (fn) => fn(),
    locale: services.locale,
    inject: (names, cb) => { state.required = names; cb(Object.assign(Object.create(ctx), services)) },
  }
  plugin.apply(ctx)
  return { state, services }
}

const row = (extra = {}) => ({ id: 's1', title: '我的插件', cwd: '/w/proj', blank: false, ...extra })

async function run(name, opts, sessionId = 's1') {
  const { state } = build(opts)
  await state.registered.ui.run({ sessionId })
  await tick()
  return state
}

;(async () => {
  const base = { rows: [row()], workspaces: [{ workspaceId: 'w1', path: '/w/proj', sessionIds: ['s1'] }] }

  // 1. 注册的是 /new，动作型指令；子代理会话不可用
  const first = build(base)
  check('注册指令名 new、kind=action', first.state.registered?.name === 'new' && first.state.registered.ui.kind === 'action')
  check('普通会话可用', first.state.registered.available({ sessionId: 's1' }) === true)

  // 2. 常规：按工作区建、切换、标题原样写入
  let s = await run('normal', base)
  check('按工作区新建', s.created.length === 1 && s.created[0].workspaceId === 'w1')
  check('切换到新会话', JSON.stringify(s.opened) === '["new-1"]')
  check('标题原样沿用', s.renamed[0]?.id === 'new-1' && s.renamed[0]?.title === '我的插件')
  check('旧会话改名加 14 位时间后缀并归档', /^我的插件-\d{14}$/.test(s.renamed[1]?.title || '') && s.renamed[1]?.id === 's1' && s.archived[0] === 's1')
  check('归档发生在切换之后（切换在最前）', s.opened[0] === 'new-1')
  check('无错误提示', s.notices.length === 0)

  // 3. 不在任何工作区：退回按目录建
  s = await run('cwd', { rows: [row()], workspaces: [] })
  check('不在工作区时按目录新建', s.created[0]?.cwd === '/w/proj' && s.renamed[0]?.title === '我的插件')

  // 4. 当前会话是空白：不建
  s = await run('blank', { ...base, rows: [row({ blank: true })] })
  check('空白会话不新建并提示', s.created.length === 0 && s.notices.length === 1 && s.notices[0].text.includes('空的'))

  // 5. 没有自定义标题：只建不改名
  s = await run('untitled', { ...base, rows: [row({ title: undefined })] })
  check('无标题时只新建、不改名，旧会话仍归档', s.created.length === 1 && s.opened[0] === 'new-1' && s.renamed.length === 0 && s.archived[0] === 's1')

  // 6. 新建失败：提示、不切换
  s = await run('create-fail', { ...base, createError: new Error('session/conflict') })
  check('新建失败时提示且不切换', s.created.length === 0 && s.opened.length === 0 && s.notices[0]?.text.includes('session/conflict'))

  // 7. 改名失败：仍切换，提示落在新会话
  s = await run('rename-fail', { ...base, renameOk: false })
  check('新会话改名失败：仍切换、提示、旧会话不归档', s.opened[0] === 'new-1' && s.notices[0]?.id === 'new-1' && s.notices[0]?.text.includes('boom') && s.archived.length === 0)

  // 7b. 旧会话改名失败：照常归档
  s = await run('old-rename-fail', { ...base, renameFailsFor: 's1' })
  check('旧会话改名失败仍归档', s.renamed.length === 2 && s.archived[0] === 's1' && s.notices.length === 0)

  // 7c. 归档失败：新会话已就绪，提示落在新会话
  s = await run('archive-fail', { ...base, archiveError: new Error('workspace archive failed: x: nope') })
  check('归档失败时提示落在新会话', s.renamed[0]?.title === '我的插件' && s.opened[0] === 'new-1' && s.notices[0]?.id === 'new-1' && s.notices[0]?.text.includes('nope'))

  // 8. 诊断路由独立
  check('诊断走 /api/new-command/log', posts.length > 0 && posts.every((c) => c.url === '/api/new-command/log'))

  // 9. Host 半与 locale 可解析
  const pkg = require('../package.json')
  for (const lang of ['zh', 'en']) {
    const file = require(`../locale/${lang}.json`)
    check(`locale/${lang}.json 含 meta.title/description`, !!file.meta?.title && !!file.meta?.description)
  }
  check('package.json 导出 locale 与 client', pkg.exports['./locale/*.json'] === './locale/*.json' && pkg.exports['./client'] === './client.js')

  console.log(failed ? `\n${failed} 项失败` : '\n全部通过')
  process.exit(failed ? 1 : 0)
})()
