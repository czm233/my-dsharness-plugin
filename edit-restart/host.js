/**
 * Host half of edit-restart.
 *
 *   POST /api/edit-restart/rpc   { action, ... }
 *     { action: 'log', lines }                  → 追加诊断到 ~/.dsh/storages/edit-restart/client.log
 *     { action: 'clear' }                       → 清空诊断日志
 *     { action: 'resolve', sessionId, messageId }
 *                                               → 按消息 id 从当前表面解析正文（编辑框回填用）
 *     { action: 'resend', sessionId, messageId, text }
 *                                               → 同会话遮蔽重发：追加遮蔽标记盖住被改消息及其后内容，
 *                                                 再追加修改后的新消息（不 fork、不归档、不切会话）
 *     { action: 'saveDraft', ... }              → 保存一份待发送草稿（客户端无法可靠使用 prompt 时由 AI 代为发出）
 *     { action: 'drafts' }                      → 列出所有草稿
 *     { action: 'send', draftId }               → 对草稿执行与 resend 相同的遮蔽重发
 *     { action: 'forget', draftId }             → 删除草稿
 *
 * 草稿保存在 ~/.dsh/storages/edit-restart/drafts.json。
 *
 * 遮蔽重发机制（与官方 /compact 同一条管线）：会话日志 append-only，
 * 追加一条 user/message 标记事件，surfaceOp = { op:'replace', startSeq, endSeq } 盖住
 * 目标消息及其后的全部表面节点（模型与界面只见标记之前的历史 + 标记 + 新消息），
 * 被遮内容留在日志里可审计。标记 source.kind = 'edit-restart'（非 user 源：
 * 不触发新轮，界面按注入上下文节点渲染，与 dsh-rewind 同款做法）。
 */
import { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const LOG_SIZE_LIMIT = 256 * 1024

/** 遮蔽标记的内容：OpenAI 兼容网关拒发空正文 user 消息，用一句占位文本（dsh-rewind 实证模型忽略它）。 */
const MARKER_TEXT = '(empty message)'
/** 标记的 producer 身份：producer 拥有自己的 source kind，非 'user' 不会触发新轮。 */
const MARKER_SOURCE_KIND = 'edit-restart'

function storageDir() {
  const home = process.env.DSH_HOME && process.env.DSH_HOME.trim() !== '' ? process.env.DSH_HOME.trim() : path.join(os.homedir(), '.dsh')
  return path.join(home, 'storages', 'edit-restart')
}

function stamp() {
  const now = new Date()
  const pad = (n, w = 2) => String(n).padStart(w, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} `
    + `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`
}

let logChain = Promise.resolve()
/** 串行化追加：并发请求同时读写同一个文件会把行写坏（实测出现被截断的乱码行）。 */
function appendLog(lines) {
  const task = logChain.then(() => appendLogNow(lines), () => appendLogNow(lines))
  logChain = task.catch(() => {})
  return task
}

async function appendLogNow(lines) {
  await fsp.mkdir(storageDir(), { recursive: true })
  const file = path.join(storageDir(), 'client.log')
  let previous = ''
  try {
    const stat = await fsp.stat(file)
    const text = await fsp.readFile(file, 'utf8')
    previous = stat.size > LOG_SIZE_LIMIT ? `--- trimmed ---\n${text.slice(-LOG_SIZE_LIMIT / 2)}` : text
  } catch (_missing) {
    previous = ''
  }
  const body = lines.map((line) => `${stamp()} ${line}`).join('\n')
  await fsp.writeFile(file, `${previous}${previous === '' ? '' : '\n'}${body}\n`, 'utf8')
}

async function readDrafts() {
  try {
    const raw = await fsp.readFile(path.join(storageDir(), 'drafts.json'), 'utf8')
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed?.drafts) ? parsed.drafts : []
  } catch (_missing) {
    return []
  }
}

async function writeDrafts(drafts) {
  await fsp.mkdir(storageDir(), { recursive: true })
  await fsp.writeFile(path.join(storageDir(), 'drafts.json'), JSON.stringify({ drafts }, null, 2), 'utf8')
}

const isHumanMessage = (event) => event && event.type === 'user/message' && event.surfaceOp === 'append'
  && event.data?.source?.kind === 'user'

/**
 * 遮蔽范围规划（纯函数，可单测）：
 *   目标消息必须还在当前表面上（已被压缩遮蔽的消息不可作为修改点——模型上下文已不达）；
 *   遮蔽范围 = 目标及其后的全部表面节点（时间旅行语义：回到这条消息之前）。
 * @returns {{ shadowedSeqs: number[], startSeq: number, endSeq: number }}
 */
function planShadow(surface, targetSeq) {
  const nodes = Array.isArray(surface) ? surface : []
  const index = nodes.indexOf(targetSeq)
  if (index === -1) {
    throw new Error(`目标消息（seq ${targetSeq}）已不在当前上下文里，可能已被压缩遮蔽`)
  }
  const shadowedSeqs = nodes.slice(index)
  if (shadowedSeqs.length === 0) throw new Error(`目标消息（seq ${targetSeq}）不在表面上`)
  return { shadowedSeqs, startSeq: shadowedSeqs[0], endSeq: shadowedSeqs[shadowedSeqs.length - 1] }
}

/**
 * 收集还没被消费的排队消息（next-turn / next-step 两个队列的 id）。
 * 遮蔽重发 = 回到那条消息之前重新说话，之后的一切（含排队的消息）作废，所以发送前丢弃。
 */
function pendingInboxIds(inbox) {
  const dropped = []
  for (const queue of ['nextTurn', 'nextStep']) {
    for (const message of Array.isArray(inbox?.[queue]) ? inbox[queue] : []) {
      if (message && typeof message.id === 'string') dropped.push({ queue, id: message.id })
    }
  }
  return dropped
}

/**
 * 从完整日志里汇总「已移出上下文」的内容（客户端置灰用）：
 *   - `assistant/message` 的 turn → 整轮（含工具步骤）都标灰；
 *   - `user/message` 的 data.id → 只遮到单条时按消息 id 兜底。
 * 只认遮蔽标记（source kind edit-restart + surfaceOp replace）的 sourceEventSeqs，
 * 被遮事件本身仍在日志里，取的是它们的 turn / id。
 * @returns {{ ids: string[], turns: number[] }}
 */
function shadowedSummary(events) {
  const list = Array.isArray(events) ? events : []
  const bySeq = new Map()
  for (const event of list) {
    if (event && typeof event.seq === 'number') bySeq.set(event.seq, event)
  }
  const ids = new Set()
  const turns = new Set()
  for (const event of list) {
    if (event?.data?.source?.kind !== MARKER_SOURCE_KIND) continue
    if (!event.surfaceOp || typeof event.surfaceOp !== 'object') continue
    for (const seq of Array.isArray(event.sourceEventSeqs) ? event.sourceEventSeqs : []) {
      const shadowed = bySeq.get(seq)
      if (!shadowed) continue
      if (shadowed.type === 'assistant/message' && Number.isSafeInteger(shadowed.data?.turn)) turns.add(shadowed.data.turn)
      else if (shadowed.type === 'user/message' && shadowed.data?.id !== undefined) ids.add(String(shadowed.data.id))
    }
  }
  return { ids: [...ids], turns: [...turns] }
}

/** 人发消息正文（附件用占位符表达，编辑器不复制二进制）。 */
function messageText(event) {
  return (Array.isArray(event?.data?.content) ? event.data.content : [])
    .map((block) => (block?.type === 'text' ? block.text : block?.type === 'image' ? '[图片]' : block?.type === 'file' ? `[文件 ${block.file?.name ?? ''}]` : ''))
    .filter((part) => part !== '')
    .join('\n\n')
}

/**
 * 按消息 id 在给定事件里找人发消息。id 来自官方 Chat 节点键
 * （`13:input-message<id>`，见 client 的 messageIdOf），与 DOM 序号和事件顺序都无关：
 * 表面被 replace 过之后，事件的先后序号会漂移，id 不会。
 */
function humanMessageById(events, messageId) {
  if (typeof messageId !== 'string' || messageId === '') return undefined
  return (Array.isArray(events) ? events : [])
    .find((event) => isHumanMessage(event) && String(event.data?.id ?? '') === messageId)
}

/** 从目标之后还有几条人发消息（影响范围的客观描述，发送不再做二次确认）。 */
function laterHumansOf(events, target) {
  const list = Array.isArray(events) ? events : []
  const at = list.indexOf(target)
  if (at < 0) return null
  return list.slice(at + 1).filter(isHumanMessage).length
}

/** 目标必须仍在当前表面上（被压缩/遮蔽的消息不能再改）。 */
function resolveSurfaceTarget(events, surfaceNodes, messageId) {
  if (typeof messageId !== 'string' || messageId === '') throw new Error('messageId is required')
  const target = humanMessageById(events, messageId)
  if (!target) throw new Error('找不到这条消息，可能已不在当前记录里')
  const surface = new Set(Array.isArray(surfaceNodes) ? surfaceNodes : [])
  if (!surface.has(target.seq)) {
    throw new Error(`目标消息（seq ${target.seq}）已不在当前上下文里，可能已被压缩遮蔽`)
  }
  return target
}

/** 从当前表面按消息 id 解析正文（Host 只读日志，不依赖 client 的会话绑定）。 */
async function resolveMessage(ctx, request) {
  const sessionId = String(request.sessionId ?? '')
  const messageId = String(request.messageId ?? '')
  if (sessionId === '') throw new Error('sessionId is required')
  if (messageId === '') throw new Error('messageId is required')
  const query = typeof ctx.get === 'function' ? ctx.get('sessionQuery') : undefined
  if (!query || typeof query.readSession !== 'function') throw new Error('sessionQuery is unavailable')
  const onSurface = typeof query.readSurface === 'function'
  const snapshot = onSurface ? await query.readSurface(sessionId) : await query.readSession(sessionId)
  const events = Array.isArray(snapshot?.events) ? snapshot.events : []
  const target = humanMessageById(events, messageId)
  if (!target) return { found: false }
  // 从目标到表面末尾会被整段 replace：把「这条之后还有几条人发消息」一并回给客户端，供诊断/展示影响范围。
  // readSession 在旧宿主上拿不到当前表面，返回 null 让客户端按「未知，必须确认」处理。
  const laterHumans = onSurface ? laterHumansOf(events, target) : null
  return { found: true, initial: messageText(target), seq: target.seq, laterHumans }
}

/** 在 Host 进程里找 live agent（限定当前 profile 的注册表）。 */
function liveAgent(ctx, sessionId) {
  const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
  if (!agents || typeof agents.get !== 'function') return null
  return agents.get(sessionId) ?? null
}

/**
 * 同会话遮蔽重发（核心）：不 fork、不归档、不切会话。
 *   1. 会话必须空闲（运行中拒绝——遮蔽会中断运行中的轮，宁可让用户等它跑完）；
 *   2. 按「该消息是不是还在当前表面上」定位目标，再规划遮蔽范围（目标 → 最后一个表面节点）；
 *   3. 丢弃排队未消费的消息（它们属于被作废的「之后」）；
 *   4. append 遮蔽标记（盖住目标及其后）→ agent.followup(修改后的消息)（唤醒 driver，由宿主开新轮）。
 * 标记不可撤销（append-only）：失败时遮蔽已落地，只能在当前状态上重试——
 * 这是与 fork 方案的本质取舍，换来的是侧栏永远只有一条会话。
 */
async function shadowResend(ctx, request) {
  const sessionId = String(request.sessionId ?? '')
  const messageId = String(request.messageId ?? '')
  const text = String(request.text ?? '').trim()
  if (sessionId === '') throw new Error('sessionId is required')
  if (messageId === '') throw new Error('messageId is required')
  if (text === '') throw new Error('内容不能为空')
  const agent = liveAgent(ctx, sessionId)
  if (!agent || !agent.session) throw new Error(`会话 ${sessionId} 不在本进程里（请打开这个会话再修改）`)
  if (agent.status !== undefined && agent.status !== 'idle') throw new Error('会话正在运行，结束后再修改')
  const session = agent.session
  const target = resolveSurfaceTarget(
    typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : [],
    session.surface?.nodes,
    messageId,
  )
  const plan = planShadow(session.surface?.nodes, target.seq)
  const dropped = pendingInboxIds(agent.inbox)
  for (const item of dropped) {
    try { agent.inbox.remove(item.id) } catch (error) {
      await appendLog([`resend: drop inbox ${item.queue}/${item.id} failed: ${String(error?.message ?? error)}`]).catch(() => {})
    }
  }
  const { randomUUID } = await import('node:crypto')
  // 标记（非 user 源：不触发新轮；replace 盖住目标及其后的全部表面节点）
  session.append('user/message', {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: MARKER_TEXT }],
    source: { kind: MARKER_SOURCE_KIND },
  }, {
    surfaceOp: { op: 'replace', startSeq: plan.startSeq, endSeq: plan.endSeq },
    sourceEventSeqs: [...plan.shadowedSeqs],
  })
  // 修改后的新消息走 agent.followup：它把消息排进 next-turn 并唤醒 driver，
  // 由宿主在自己的回合里 append 成正常的 append 用户消息并触发新轮。
  // （直接 session.append 只会留下一条没人接的消息——宿主不会因为日志多了条用户消息就自动开轮。）
  const message = {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  }
  if (typeof agent.followup !== 'function') throw new Error('当前宿主没有 agent.followup，无法发出修改后的消息')
  agent.followup(message)
  const summary = shadowedSummary(typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : [])
  await appendLog([`resend session=${sessionId} message=${messageId} shadowed=${plan.shadowedSeqs.length}`
    + ` range=${plan.startSeq}..${plan.endSeq} droppedInbox=${dropped.length}`])
  return { sent: true, shadowedCount: plan.shadowedSeqs.length, droppedInbox: dropped.length, ...summary }
}

/** 草稿发送：与 resend 同一条遮蔽路径。 */
async function sendDraft(ctx, draft) {
  return shadowResend(ctx, { sessionId: draft.sessionId, messageId: draft.messageId, text: draft.text })
}

export { planShadow, pendingInboxIds, humanMessageById, resolveSurfaceTarget, shadowResend, laterHumansOf, shadowedSummary }

export function apply(ctx) {
  // 把当前 Host 进程的 ctx 暴露给同进程的诊断脚本（桌面端没有控制台，只能由进程内脚本代调 RPC）。
  try {
    globalThis.__editRestartCtx = ctx
    const host = ctx.get('typertGateway') ?? ctx.get('connection')?.gateway
    if (host) globalThis.__editRestartGateway = host
  } catch (_noCtx) { /* 非标准装配下忽略 */ }

  ctx.inject(['connection'], (child) => {
    // 启动即写一条心跳：既能确认 Host 半被载入，也方便对时。
    appendLog(['host loaded']).catch(() => {})
    child.effect(() => child.connection.fetch.register({
      path: '/api/edit-restart/rpc',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        let body = null
        try {
          body = await request.json()
        } catch {
          return new Response('bad body', { status: 400 })
        }
        const action = typeof body?.action === 'string' ? body.action : ''
        try {
          if (action === 'log') {
            const lines = Array.isArray(body.lines) ? body.lines.map((line) => String(line)).slice(0, 200) : []
            await appendLog(lines)
            return Response.json({ ok: true })
          }
          if (action === 'clear') {
            await fsp.mkdir(storageDir(), { recursive: true })
            await fsp.writeFile(path.join(storageDir(), 'client.log'), '', 'utf8')
            return Response.json({ ok: true })
          }
          if (action === 'saveDraft') {
            const drafts = await readDrafts()
            const draft = {
              id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
              sessionId: String(body.sessionId ?? ''),
              messageId: String(body.messageId ?? ''),
              text: String(body.text ?? ''),
              initial: String(body.initial ?? ''),
              createdAt: Date.now(),
            }
            drafts.push(draft)
            await writeDrafts(drafts)
            await appendLog([`saveDraft ${draft.id} session=${draft.sessionId} message=${draft.messageId}`])
            return Response.json({ ok: true, draft })
          }
          if (action === 'resolve') {
            const resolved = await resolveMessage(ctx, body)
            await appendLog([`resolve ${body.sessionId}#${body.messageId} -> ${JSON.stringify(resolved).slice(0, 160)}`])
            return Response.json({ ok: true, ...resolved })
          }
          if (action === 'shadowed') {
            const sessionId = String(body.sessionId ?? '')
            if (sessionId === '') return Response.json({ ok: false, error: 'sessionId is required' }, { status: 400 })
            const query = typeof ctx.get === 'function' ? ctx.get('sessionQuery') : undefined
            if (!query || typeof query.readSession !== 'function') throw new Error('sessionQuery is unavailable')
            // 必须读完整日志：被遮事件已不在表面上（readSurface 里没有它们），只有全量日志能取到 turn / id。
            const snapshot = typeof query.readSession === 'function'
              ? await query.readSession(sessionId)
              : await query.readSurface(sessionId)
            return Response.json({ ok: true, ...shadowedSummary(snapshot?.events) })
          }
          if (action === 'drafts') {
            return Response.json({ ok: true, drafts: await readDrafts() })
          }
          if (action === 'resend') {
            const result = await shadowResend(ctx, body)
            await appendLog([`resend -> ${JSON.stringify(result)}`])
            return Response.json({ ok: true, ...result })
          }
          if (action === 'send') {
            const drafts = await readDrafts()
            const draft = drafts.find((item) => item.id === body.draftId)
            if (!draft) return Response.json({ ok: false, error: 'draft not found' }, { status: 404 })
            const result = await sendDraft(ctx, draft)
            await appendLog([`send ${draft.id} -> ${JSON.stringify(result)}`])
            return Response.json({ ok: true, ...result })
          }
          if (action === 'forget') {
            const drafts = (await readDrafts()).filter((item) => item.id !== body.draftId)
            await writeDrafts(drafts)
            return Response.json({ ok: true })
          }
          return Response.json({ ok: false, error: 'unknown action' }, { status: 400 })
        } catch (error) {
          await appendLog([`error ${action}: ${String(error?.stack ?? error)}`]).catch(() => {})
          return Response.json({ ok: false, error: String(error?.message ?? error) }, { status: 500 })
        }
      },
    }), 'edit-restart: rpc route')
  })
}
