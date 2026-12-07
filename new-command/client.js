/**
 * new-command（沿用标题新会话） · Client half
 *
 * 注册客户端指令 /new：在当前会话所在的工作区新建一个【空白】会话，把当前会话的
 * 标题原样写给它，然后切换过去。当前会话不动（不归档、不改名、不丢记录）。
 *
 * 不走官方「分叉会话」：分叉会把整段历史带过去，这里要的正是「没有上文」。
 */

window.__ModuleLoader__.load({
  id: '@local/new-command',
  factory(require) {
    const NS = 'newCommand'
    const SERVICES = ['commandUi', 'sessions', 'uiWorkspace', 'workspaces']

    const zh = {
      label: '新会话（沿用标题）',
      description: '在同一工作区新建空白会话并沿用当前标题；旧会话改名加时间后缀后归档',
      blank: '当前会话还是空的，没有可沿用的内容',
      noWorkspace: '找不到当前会话所在的工作区',
      createFailed: '新建会话失败：{message}',
      renameFailed: '新会话已打开，但标题没有沿用成功，旧会话未归档：{message}',
      archiveFailed: '新会话已就绪，但旧会话没有归档成功：{message}',
    }
    const en = {
      label: 'New session (same title)',
      description: 'Create a blank session in the same workspace with the current title; the old session gets a time suffix and is archived',
      blank: 'This session is still blank',
      noWorkspace: 'The workspace of this session was not found',
      createFailed: 'Could not create the session: {message}',
      renameFailed: 'The new session is open, but its title was not carried over, so the old session was kept: {message}',
      archiveFailed: 'The new session is ready, but the old session was not archived: {message}',
    }

    // 诊断落盘：桌面客户端没有控制台，客户端行为写进 Host 路由能落到的文件。
    const LOG_PATH = '/api/new-command/log'
    function report(event, detail) {
      try {
        fetch(LOG_PATH, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ event, detail }),
        }).catch(() => {})
      } catch { /* 诊断失败不影响功能 */ }
    }

    const text = (error) => (error instanceof Error ? error.message : String(error))

    /** 本地时间 yyyymmddhhmmss，如 20261207112345。 */
    function stamp(date = new Date()) {
      const p = (n, w) => String(n).padStart(w, '0')
      return `${date.getFullYear()}${p(date.getMonth() + 1, 2)}${p(date.getDate(), 2)}`
        + `${p(date.getHours(), 2)}${p(date.getMinutes(), 2)}${p(date.getSeconds(), 2)}`
    }

    return {
      inject: SERVICES,
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'new-command: dictionaries')
        const t = ctx.locale.bind(NS)

        ctx.inject(SERVICES, (scope) => {
          report('services-ready')
          scope.effect(() => scope.commandUi.register({
            name: 'new',
            label: () => t('label'),
            description: () => t('description'),
            available: (session) => scope.sessions.subagentAddress(session.sessionId) === undefined,
            ui: {
              kind: 'action',
              run: (session) => { void startNew(scope, t, session.sessionId) },
            },
          }), 'new-command: /new')
        }, 'new-command: services')
      },
    }

    /**
     * 新建空白会话 → 切换过去 → 新会话沿用标题 → 旧会话改名加时间后缀并归档。
     * 新会话标题没写成时不动旧会话，保证 titled 的那个会话始终还在列表里。
     * @returns 完成后 resolve；失败已通过会话输入框的提示通道告知。
     */
    async function startNew(scope, t, sessionId) {
      const notice = (id, key, params) => scope.commandUi.noticeFor(id, 'error', t(key, params))
      try {
        const row = scope.sessions.list.getSnapshot().byId[sessionId]
        if (row === undefined) return
        if (row.blank === true) {
          notice(sessionId, 'blank')
          return
        }
        // 优先按工作区建（新会话进同一个工作区分组）；不在任何工作区时退回按目录建。
        const workspace = scope.workspaces.list.getSnapshot().items
          .find((item) => item.sessionIds.includes(sessionId))
        const target = workspace !== undefined
          ? { workspaceId: workspace.workspaceId }
          : row.cwd !== undefined ? { cwd: row.cwd } : undefined
        if (target === undefined) {
          notice(sessionId, 'noWorkspace')
          return
        }

        let newId
        try {
          newId = await scope.sessions.create(target)
        } catch (error) {
          report('create-failed', text(error))
          notice(sessionId, 'createFailed', { message: text(error) })
          return
        }
        report('created', JSON.stringify({ from: sessionId, to: newId, titled: row.title !== undefined }))

        // 先切过去，后面的步骤失败时用户已经站在新会话里。
        scope.uiWorkspace.openSession(newId)
        if (row.title !== undefined) {
          const renamed = await scope.sessions.manager.rename(newId, row.title)
          if (!renamed.ok) {
            report('rename-failed', `${renamed.error.code}: ${renamed.error.message}`)
            notice(newId, 'renameFailed', { message: renamed.error.message })
            return
          }
          const suffixed = await scope.sessions.manager.rename(sessionId, `${row.title}-${stamp()}`)
          if (!suffixed.ok) report('old-rename-failed', `${suffixed.error.code}: ${suffixed.error.message}`)
        }
        try {
          await scope.workspaces.archiveSession(sessionId)
          report('archived', sessionId)
        } catch (error) {
          report('archive-failed', text(error))
          notice(newId, 'archiveFailed', { message: text(error) })
        }
      } catch (error) {
        report('failed', text(error))
      }
    }
  },
})
