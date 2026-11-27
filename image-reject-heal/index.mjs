/**
 * image-reject-heal（Host 半）
 *
 * 网关判图片不当（400 + 错误文本提到 image/图片）时，DSH 内核只会整轮失败；
 * 那张图仍在会话上下文里，之后每一句都带着它一起被拒。本插件补上出口：
 *
 *   1. 只在 400 且错误文本明确提到 image/图片 时介入（纯文字 400 不动）；
 *   2. 在当前表面里找最近一张"还会被发出去"的图；
 *   3. 从它往前找最近一条人发消息作为切点（不切在 tool/result 中间，
 *      否则会留下没有配对结果的 tool_call，反而制造新的 400）；
 *   4. 追加一条遮蔽标记盖住切点到末尾，标记正文就是给用户看的那行提示；
 *   5. 返回 retry，内核用它重发一次请求——这次不再带那张图。
 *
 * 每轮最多自愈 MAX_HEALS_PER_TURN 次；用完仍失败就交回内核报错，不连环删。
 * 会话日志 append-only，原文不丢，只是被遮蔽出模型上下文与界面。
 */
import { appendFile, mkdir, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'

export const name = 'image-reject-heal'

/** 给用户看的那行提示（同时是遮蔽标记的正文，模型也会看到）。 */
export const HINT_TEXT = '图片被网关判定不当：含图的那段上下文已移除（原图仍在会话记录里）；继续时先别带图。'

/** 标记的 source.kind：非 user 源不触发新轮（与 edit-restart 同一做法）。 */
const MARKER_SOURCE_KIND = 'image-reject-heal'

/** 每轮最多自愈次数：防"连环误删"。 */
export const MAX_HEALS_PER_TURN = 2

const LOG_LIMIT = 64 * 1024

/** 失败是否属于"图片被拒"。只认 400（INVALID_REQUEST）且文本明确提到图片。 */
export function isImageRejection(failure) {
  if (failure === null || typeof failure !== 'object') return false
  if (failure.code !== 'INVALID_REQUEST') return false
  const text = String(failure.message ?? '')
  return /image|图片|图像/i.test(text)
}

/** 参与模型请求的输入事件（assistant 输出与标记不带图，跳过）。 */
function isInputEvent(event) {
  return event?.type === 'user/message' || event?.type === 'tool/result'
}

/** 人发的消息：只有它适合做切点（整轮移除，工具调用与结果配对被保住）。 */
function isHumanMessage(event) {
  return event?.type === 'user/message' && event?.data?.source?.kind === 'user'
}

/** 这条消息里还有没有被发出去的图（已被省略的不算）。 */
function hasLiveImage(message) {
  const blocks = Array.isArray(message?.content) ? message.content : []
  return blocks.some((block) => block?.type === 'image' && block.offloaded !== true)
}

/**
 * 纯函数：规划遮蔽范围。
 * @param {number[]} nodes 当前表面节点（请求顺序）
 * @param {(seq: number) => any} eventAt 按 seq 取事件
 * @param {(event: any) => any} derive 取投影后的消息（含 content）
 * @returns {{startSeq:number,endSeq:number,shadowed:number[],imageSeq:number}|null}
 */
export function planHeal(nodes, eventAt, derive) {
  const list = Array.isArray(nodes) ? nodes : []
  let imagePos = -1
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const event = eventAt(list[i])
    if (!isInputEvent(event)) continue
    if (hasLiveImage(derive(event))) {
      imagePos = i
      break
    }
  }
  if (imagePos < 0) return null
  let startPos = -1
  for (let i = imagePos; i >= 0; i -= 1) {
    if (!isHumanMessage(eventAt(list[i]))) continue
    startPos = i
    break
  }
  if (startPos < 0) return null
  // 遮蔽到末尾会把"你刚发的那句"一起吃掉（实测：回你"图片还没传进来"）。
  // 本轮最新那条人发消息若在图之后、自己不带图，就把它留在标记后面——只丢毒图所在的那段。
  let endPos = list.length - 1
  for (let i = list.length - 1; i > imagePos; i -= 1) {
    const event = eventAt(list[i])
    if (!isHumanMessage(event)) continue
    if (hasLiveImage(derive(event))) break
    endPos = i - 1
    break
  }
  if (endPos < startPos) endPos = list.length - 1
  const shadowed = list.slice(startPos, endPos + 1)
  return {
    startSeq: shadowed[0],
    endSeq: shadowed[shadowed.length - 1],
    shadowed,
    imageSeq: list[imagePos],
  }
}

function logFile() {
  const home = process.env.DSH_HOME && process.env.DSH_HOME.trim() !== '' ? process.env.DSH_HOME.trim() : path.join(os.homedir(), '.dsh')
  return path.join(home, 'storages', 'image-reject-heal', 'log.txt')
}

/** 诊断日志：桌面端没有控制台，出问题只能离线读这份文件。 */
export async function log(line) {
  try {
    const file = logFile()
    await mkdir(path.dirname(file), { recursive: true })
    let size = 0
    try {
      size = (await stat(file)).size
    } catch (_missing) {
      size = 0
    }
    if (size > LOG_LIMIT) await appendFile(file, '--- trimmed ---\n', 'utf8')
    await appendFile(file, `${new Date().toISOString()} ${line}\n`, 'utf8')
  } catch (_ignored) {
    /* 日志失败不影响主流程 */
  }
}

export function apply(ctx) {
  // 心跳：确认 Host 半被组合进进程（桌面端没有控制台，只能靠这份文件对时）。
  log('host loaded').catch(() => {})
  /** 每轮自愈计数：WeakMap<session, Map<turn, count>>，不阻塞再起轮次。 */
  const heals = new WeakMap()
  const healCount = (session, turn) => heals.get(session)?.get(turn) ?? 0
  const bumpHeal = (session, turn) => {
    const perTurn = heals.get(session) ?? new Map()
    perTurn.set(turn, (perTurn.get(turn) ?? 0) + 1)
    heals.set(session, perTurn)
  }

  ctx.on('agent/request-error', async ({ agent, turn, failure, signal }, next) => {
    if (!isImageRejection(failure)) return next()
    if (signal?.aborted) return next()
    const session = agent?.session
    if (!session || typeof session.append !== 'function') return next()
    if (healCount(session, turn) >= MAX_HEALS_PER_TURN) {
      await log(`give-up turn=${turn} reason=heal-cap`)
      return next()
    }
    const plan = planHeal(
      session.surface?.nodes ?? [],
      (seq) => session.eventAt(seq),
      (event) => session.deriveEventMessage(event),
    )
    if (!plan) {
      await log(`skip turn=${turn} reason=no-image-on-surface`)
      return next()
    }
    try {
      session.append('user/message', {
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: HINT_TEXT }],
        source: { kind: MARKER_SOURCE_KIND },
      }, {
        surfaceOp: { op: 'replace', startSeq: plan.startSeq, endSeq: plan.endSeq },
        sourceEventSeqs: [...plan.shadowed],
      })
    } catch (error) {
      await log(`skip turn=${turn} reason=append-failed error=${String(error?.message ?? error)}`)
      return next()
    }
    bumpHeal(session, turn)
    await log(`heal turn=${turn} imageSeq=${plan.imageSeq} range=${plan.startSeq}..${plan.endSeq}`
      + ` shadowed=${plan.shadowed.length} attempt=${healCount(session, turn)}`)
    return { kind: 'retry' }
  })
}