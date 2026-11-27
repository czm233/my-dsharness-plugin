/**
 * agy-provider —— 把本机 Antigravity CLI（agy）注册成 DSH 的模型供应商。
 *
 * 会话绑定：一个 DSH 会话对应一个常驻 agy 进程（--input-format stream-json），
 * 每轮把用户消息写进它的 stdin，读回这一轮的 stream-json 事件。agy 自己记得上文，
 * 所以我们**只发最新一条用户消息**，不再重放历史。
 *
 * 生命周期：进程跟着会话走；空闲 idleTimeoutMs（默认 30 分钟）回收；
 * 会话删掉/手动结束由 /__agy-provider/kill 触发；模型切换会重启进程（上下文丢失）。
 */

import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

export const name = 'agy-provider'
export const inject = ['llm', 'tools']

const LOG = '[agy-provider]'
const DEFAULT_IDLE_MS = 30 * 60 * 1000
const AGY_CANDIDATES = [
  join(homedir(), '.local', 'bin', 'agy'),
  '/opt/homebrew/bin/agy',
  '/usr/local/bin/agy',
  join(homedir(), 'bin', 'agy'),
]

const CONTEXT_WINDOWS = [
  [/^gemini-4/, 1_000_000],
  [/^gemini-3/, 1_000_000],
  [/^claude/, 200_000],
  [/^gpt-oss/, 128_000],
]

function contextWindowOf(model) {
  for (const [pattern, size] of CONTEXT_WINDOWS) {
    if (pattern.test(model)) return size
  }
  return 200_000
}

function findAgy(configured) {
  if (typeof configured === 'string' && configured.length > 0) {
    if (existsSync(configured)) return configured
    throw new Error(`${LOG} 配置的 agyPath 不存在: ${configured}`)
  }
  for (const candidate of AGY_CANDIDATES) {
    if (existsSync(candidate)) return candidate
  }
  throw new Error(`${LOG} 找不到 agy；请安装 Antigravity CLI 或设置 agyPath`)
}

function blockText(block) {
  if (block === null || typeof block !== 'object') return ''
  switch (block.type) {
    case 'text':
      return typeof block.text === 'string' ? block.text : ''
    case 'reasoning':
    case 'thinking':
      return ''
    case 'tool-call':
      return `[工具 ${block.name ?? '?'}]`
    case 'tool-result':
      return `[工具结果] ${typeof block.text === 'string' ? block.text : ''}`
    case 'image':
      return '[图片]'
    case 'file':
      return `[文件 ${block.name ?? ''}]`
    default:
      return ''
  }
}

/** 只取最后一条用户消息的正文。 */
/** DSH 会往请求里塞合成的 user 消息（时间戳快照、系统提醒等），它们不是人要说的话。 */
const SYNTHETIC_PREFIXES = [
  'Time sampled while preparing turn',
  'Current runtime context.',
  '<system-reminder>',
  'The following workspace instructions may be relevant',
]

function isSyntheticUserMessage(message) {
  const kind = message?.source?.kind
  if (typeof kind === 'string' && kind !== 'user') return true
  const text = (message.content ?? []).map(blockText).filter(Boolean).join('\n').trimStart()
  return SYNTHETIC_PREFIXES.some((prefix) => text.startsWith(prefix))
}

function lastUserText(messages) {
  const list = Array.isArray(messages) ? messages : []
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const message = list[i]
    if (message?.role !== 'user') continue
    if (isSyntheticUserMessage(message)) continue
    const text = (message.content ?? []).map(blockText).filter(Boolean).join('\n').trim()
    if (text.length > 0) return text
  }
  return ''
}


/** 新进程的第一轮：把 DSH 已有历史摊平成一段，避免切渠道/重启进程后上下文断层。 */
function firstPayload(options, text) {
  const system = typeof options.systemPrompt === 'string' ? options.systemPrompt.trim() : ''
  const history = []
  for (const message of options.messages ?? []) {
    if (isSyntheticUserMessage(message)) continue
    const body = (message.content ?? []).map(blockText).filter(Boolean).join('\n').trim()
    if (body.length === 0) continue
    const role = message.role === 'assistant' ? 'ASSISTANT' : message.role === 'user' ? 'USER' : 'NOTE'
    history.push(`${role}: ${body}`)
  }
  // 最后一条就是本次要回答的用户消息，从历史里摘掉，避免重复
  if (history.length > 0) history.pop()

  const parts = []
  if (system.length > 0) parts.push(`<system>\n${system}\n</system>`)
  if (history.length > 0) parts.push(`<history>\n${history.join('\n\n')}\n</history>`)
  parts.push(text)
  if (history.length > 0) parts.push('（以上是这次会话之前的内容，直接接着做，不要复述格式。）')
  return parts.join('\n\n')
}


/** 宿主侧诊断日志：用户报「没反应」时先看这里，不依赖界面。 */
const LOG_DIR = join(homedir(), '.dsh', 'storages', 'agy-provider')
const LOG_FILE = join(LOG_DIR, 'runtime.log')

function logLine(line) {
  try {
    mkdirSync(LOG_DIR, { recursive: true })
    try {
      if (statSync(LOG_FILE).size > 2_000_000) writeFileSync(LOG_FILE, '')
    } catch { /* 文件还不存在 */ }
    appendFileSync(LOG_FILE, `${new Date().toISOString()} ${line}\n`)
  } catch {
    /* 日志失败不能影响主流程 */
  }
}



/** DSH 会话 ↔ agy 会话（conversation_id）绑定表，落在磁盘上，进程回收/重启都不丢。 */
const BIND_FILE = join(homedir(), '.dsh', 'storages', 'agy-provider', 'bindings.json')
const BIND_TTL_MS = 60 * 24 * 3600 * 1000

function loadBindings() {
  try {
    const raw = JSON.parse(readFileSync(BIND_FILE, 'utf8'))
    const now = Date.now()
    const clean = {}
    for (const [key, value] of Object.entries(raw ?? {})) {
      if (typeof value?.conversationId !== 'string' || value.conversationId.length === 0) continue
      if (typeof value.updatedAt === 'number' && now - value.updatedAt > BIND_TTL_MS) continue
      clean[key] = value
    }
    return clean
  } catch {
    return {}
  }
}

function saveBindings(map) {
  try {
    mkdirSync(join(homedir(), '.dsh', 'storages', 'agy-provider'), { recursive: true })
    writeFileSync(BIND_FILE, JSON.stringify(map, null, 2))
  } catch {
    /* 写盘失败不影响对话 */
  }
}

/** 只等到 deadline：agy 不吭声也不能把一轮挂死。 */
function withTimeout(promise, ms) {
  let timer
  const guard = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ event: 'timeout' }), Math.max(0, ms))
    timer.unref?.()
  })
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer))
}

function permissionArgs(mode) {
  if (mode === 'skip') return ['--dangerously-skip-permissions']
  if (mode === 'plan') return ['--mode', 'plan']
  if (mode === 'accept-edits') return ['--mode', 'accept-edits']
  return []
}

/** 一个会话对应的常驻 agy 进程。 */
class AgySessionRuntime {
  constructor(key, adapter, model, resumeId = '') {
    this.key = key
    this.resumeId = resumeId
    this.respawnedFresh = false
    this.adapter = adapter
    this.model = model
    this.child = null
    this.events = []
    this.waiter = null
    this.closed = false
    this.stderr = ''
    this.conversationId = ''
    this.turn = 0
    this.busy = false
    this.lastUsed = Date.now()
    this.startedAt = Date.now()
    this.idleTimer = null
    this.locked = false
    this.lockQueue = []
    this.spawn()
  }

  spawn() {
    const args = [
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--disable-slash-commands',
    ]
    if (this.model.length > 0) args.push('--model', this.model)
    if (this.resumeId.length > 0) args.push('--conversation', this.resumeId)
    args.push(...permissionArgs(this.adapter.config.permissionMode ?? 'skip'))

    this.child = spawn(this.adapter.bin, args, {
      cwd: this.adapter.workspaceRoot,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
    })
    const wasResumed = this.resumeId.length > 0
    this.conversationWasResumed = wasResumed
    this.child.on('exit', () => {
      // 续旧会话失败（agy 报错退出且没给 init）：丢掉绑定、换新会话重开一次
      if (this.closed === false && this.conversationId === '' && wasResumed && this.respawnedFresh === false) {
        this.respawnedFresh = true
        this.adapter.dropBinding(this.key, 'resume-failed')
        this.resumeId = ''
        logLine(`resume failed session=${this.key} → 新开 agy 会话`)
        this.spawn()
        return
      }
      this.closed = true
      this.push({ event: 'exit' })
    })
    this.child.on('error', (error) => {
      this.closed = true
      this.push({ event: 'exit', error: String(error?.message ?? error) })
    })
    this.child.stderr.on('data', (chunk) => {
      this.stderr = (this.stderr + String(chunk)).slice(-2000)
    })
    createInterface({ input: this.child.stdout, crlfDelay: Infinity }).on('line', (line) => {
      const text = line.trim()
      if (text.length === 0) return
      try {
        this.push(JSON.parse(text))
      } catch {
        /* 非 JSON 行忽略 */
      }
    })
    this.touch()
  }

  push(event) {
    if (event.event === 'init' && typeof event.conversation_id === 'string') {
      this.conversationId = event.conversation_id
      this.resumeId = event.conversation_id
      this.adapter.rememberConversation(this.key, this.conversationId, this.model)
      logLine(`init session=${this.key} conversation=${this.conversationId} resumed=${this.conversationWasResumed === true}`)
    }
    if (event.event === 'result' || event.event === 'exit') {
      this.busy = false
      this.touch()
    }
    if (this.waiter !== null) {
      const resolve = this.waiter
      this.waiter = null
      resolve(event)
      return
    }
    this.events.push(event)
  }

  next() {
    if (this.events.length > 0) return Promise.resolve(this.events.shift())
    if (this.closed) return Promise.resolve({ event: 'exit' })
    return new Promise((resolve) => { this.waiter = resolve })
  }

  write(text) {
    if (this.closed || this.child === null) return false
    this.turn += 1
    this.busy = true
    this.touch()
    logLine(`turn session=${this.key} n=${this.turn} chars=${text.length}`)
    this.child.stdin.write(JSON.stringify({ event: 'user', message: { content: text } }) + '\n')
    return true
  }

  /** 同一会话的 agy 进程一次只能跑一轮：并发请求排队，避免两轮 stdin 串在一起。 */
  lock(signal) {
    if (this.locked === false) {
      this.locked = true
      return Promise.resolve(true)
    }
    return new Promise((resolve) => {
      const waiter = { resolve }
      this.lockQueue.push(waiter)
      signal?.addEventListener?.('abort', () => {
        const at = this.lockQueue.indexOf(waiter)
        if (at >= 0) this.lockQueue.splice(at, 1)
        resolve(false)
      }, { once: true })
    })
  }

  unlock() {
    const next = this.lockQueue.shift()
    if (next === undefined) {
      this.locked = false
      return
    }
    next.resolve(true)
  }

  touch() {
    this.lastUsed = Date.now()
    if (this.idleTimer !== null) clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => {
      if (this.busy) {
        // 一轮还没结束：顺延，别把正在干活的进程杀掉
        this.touch()
        return
      }
      this.dispose('idle')
    }, this.adapter.idleTimeoutMs)
    this.idleTimer.unref?.()
  }

  dispose(reason) {
    if (this.idleTimer !== null) clearTimeout(this.idleTimer)
    this.idleTimer = null
    this.closed = true
    // 关键：先把还在 await next() 的那一轮唤醒，否则请求会永久挂着、停止也无效
    if (this.waiter !== null) {
      const resolve = this.waiter
      this.waiter = null
      resolve({ event: 'exit', reason })
    }
    try { this.child?.kill('SIGTERM') } catch { /* ignore */ }
    const hard = setTimeout(() => { try { this.child?.kill('SIGKILL') } catch { /* ignore */ } }, 1500)
    hard.unref?.()
    this.adapter.forget(this.key, this, reason)
  }

  info() {
    return {
      sessionId: this.key,
      model: this.model,
      pid: this.child?.pid ?? null,
      conversationId: this.conversationId,
      turn: this.turn,
      running: !this.closed,
      idleSeconds: Math.round((Date.now() - this.lastUsed) / 1000),
      aliveSeconds: Math.round((Date.now() - this.startedAt) / 1000),
    }
  }
}

export class AgyAdapter {
  constructor(config = {}, logger) {
    this.config = config
    this.logger = logger
    this.bin = findAgy(config.agyPath)
    this.provider = config.provider ?? 'agy'
    this.workspaceRoot = config.workspaceRoot || process.cwd()
    this.idleTimeoutMs = Number(config.idleTimeoutMs ?? DEFAULT_IDLE_MS)
    this.sessions = new Map()
    this.bindings = loadBindings()
    this.models = []
    this.modelsAt = 0
    this.turnTimeoutMs = Number(config.timeoutMs ?? 900_000)
  }

  providerInfo(provider) {
    return { id: provider, name: 'agy（Antigravity CLI）' }
  }

  providerRetryPolicy() {
    return undefined
  }

  rememberConversation(key, conversationId, model) {
    const previous = this.bindings[key]
    if (previous?.conversationId === conversationId) {
      this.bindings[key] = { conversationId, model, updatedAt: Date.now() }
      return
    }
    this.bindings[key] = { conversationId, model, updatedAt: Date.now() }
    saveBindings(this.bindings)
  }

  dropBinding(key, reason) {
    if (this.bindings[key] === undefined) return
    delete this.bindings[key]
    saveBindings(this.bindings)
    logLine(`drop binding session=${key} reason=${reason}`)
  }

  forget(key, runtime, reason) {
    if (this.sessions.get(key) === runtime) this.sessions.delete(key)
    if (reason !== undefined) {
      logLine(`dispose session=${key} reason=${reason} turn=${runtime.turn}`)
      this.logger?.info?.(`${LOG} 会话 ${key.slice(0, 8)} 的 agy 进程结束（${reason}）`)
    }
  }

  /** 已绑定但当前没有进程的会话（休眠中，可随时恢复）。 */
  listBindings() {
    return Object.entries(this.bindings).map(([sessionId, value]) => ({
      sessionId,
      conversationId: value.conversationId,
      model: value.model ?? '',
      updatedAt: value.updatedAt ?? 0,
    }))
  }

  /** 供 HTTP 路由与界面使用。 */
  listSessions() {
    return [...this.sessions.values()].map((runtime) => runtime.info())
  }

  killSession(sessionId) {
    const runtime = this.sessions.get(sessionId)
    if (runtime === undefined) {
      this.dropBinding(sessionId, 'manual')
      return false
    }
    runtime.dispose('manual')
    this.dropBinding(sessionId, 'manual')
    return true
  }

  runtimeFor(sessionId, model) {
    const key = sessionId.length > 0 ? sessionId : 'anonymous'
    let runtime = this.sessions.get(key)
    if (runtime !== undefined && (runtime.closed || runtime.model !== model)) {
      runtime.dispose('model-switch')
      runtime = undefined
    }
    if (runtime === undefined) {
      const resumeId = this.bindings[key]?.conversationId ?? ''
      runtime = new AgySessionRuntime(key, this, model, resumeId)
      this.sessions.set(key, runtime)
      logLine(`spawn session=${key} model=${model || 'default'} resume=${runtime.resumeId || 'new'}`)
      this.logger?.info?.(`${LOG} 会话 ${key.slice(0, 8)} 启动 agy（model=${model || '默认'}）`)
    }
    return runtime
  }

  async listModels() {
    if (this.models.length > 0 && Date.now() - this.modelsAt < 300_000) return this.models
    const parsed = await this.readModelCatalog()
    if (parsed.length > 0) {
      this.models = parsed
      this.modelsAt = Date.now()
    }
    return this.models
  }

  readModelCatalog() {
    return new Promise((resolve) => {
      const child = spawn(this.bin, ['models'], { stdio: ['ignore', 'pipe', 'pipe'] })
      let out = ''
      child.stdout.on('data', (chunk) => { out += String(chunk) })
      child.on('error', () => resolve([]))
      child.on('close', () => {
        const models = []
        for (const line of out.split('\n')) {
          const match = /^([A-Za-z0-9._-]+)\t+(.+)$/.exec(line.trim())
          if (match === null) continue
          models.push({ provider: this.provider, id: match[1], name: `${match[2]}（agy）` })
        }
        resolve(models)
      })
    })
  }

  async resolveModel(provider, model) {
    const known = this.models.find((candidate) => candidate.id === model)
    const contextWindow = contextWindowOf(model)
    return {
      provider,
      id: model,
      name: known?.name ?? model,
      inputModalities: ['text'],
      context: { contextWindow },
      defaultMaxTokens: Math.min(65_536, Math.floor(contextWindow / 4)),
    }
  }

  async prepareCall(provider, model) {
    const resolved = await this.resolveModel(provider, model)
    return { model: resolved, stream: (options) => this.stream(options) }
  }

  /** 一次性请求：单独起一个 agy 进程跑完丢弃，用于带 purpose 的辅助调用。 */
  async *streamOneShot(options) {
    const model = String(options.model ?? '')
    const text = lastUserText(options.messages)
    if (text.length === 0) {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'EMPTY_INPUT', message: '没有可发送的用户消息' } } }
      return
    }

    const args = ['-p', text, '--output-format', 'stream-json', ...permissionArgs(this.permissionMode)]
    if (model.length > 0) args.push('--model', model)
    logLine(`oneshot purpose=${String(options.purpose)} chars=${text.length} model=${model || 'default'}`)

    const child = spawn(this.bin, args, {
      cwd: this.workspaceRoot,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    child.stderr?.on('data', (chunk) => { stderr = (stderr + String(chunk)).slice(-2000) })

    let open = null
    let blockIndex = 0
    let usage
    let failure
    let done = false

    const closeBlock = function* () {
      if (open === null) return
      const current = open
      open = null
      yield { type: 'block-end', index: current.index, block: { type: 'text', text: current.text } }
    }
    const pushText = function* (chunk) {
      if (chunk.length === 0) return
      if (open === null) {
        open = { index: blockIndex, text: '' }
        blockIndex += 1
        yield { type: 'block-start', index: open.index, blockType: 'text' }
      }
      open.text += chunk
      yield { type: 'text-delta', index: open.index, text: chunk }
    }

    const onAbort = () => { try { child.kill('SIGTERM') } catch { /* 已经退出 */ } }
    options.signal?.addEventListener?.('abort', onAbort, { once: true })

    try {
      const lines = createInterface({ input: child.stdout })
      for await (const line of lines) {
        if (line.trim().length === 0) continue
        let event
        try { event = JSON.parse(line) } catch { continue }
        if (event.event === 'step_update') {
          const step = event.step_update ?? {}
          if (step.step_type === 'agent_response' && typeof step.text_delta === 'string') {
            yield* pushText(step.text_delta)
          }
        } else if (event.event === 'result') {
          const result = event.result ?? {}
          if (result.status !== 'SUCCESS') {
            failure = { code: 'PROVIDER_ERROR', message: `${LOG} agy 状态 ${result.status}${result.error ? `: ${result.error}` : ''}` }
          }
          const raw = result.usage ?? {}
          if (typeof raw.input_tokens === 'number') {
            usage = {
              inputTokens: raw.input_tokens,
              outputTokens: raw.output_tokens ?? 0,
              totalTokens: raw.total_tokens ?? (raw.input_tokens + (raw.output_tokens ?? 0)),
              ...(typeof raw.cache_read_tokens === 'number' ? { cacheReadTokens: raw.cache_read_tokens } : {}),
            }
          }
          done = true
          break
        }
      }
      yield* closeBlock()
      if (done === false && failure === undefined) {
        failure = { code: 'PROVIDER_ERROR', message: `${LOG} agy 没给出结果：${stderr.slice(-300)}` }
      }
    } finally {
      options.signal?.removeEventListener?.('abort', onAbort)
      try { child.kill('SIGTERM') } catch { /* 已经退出 */ }
    }

    if (usage !== undefined) yield { type: 'usage', usage }
    if (failure !== undefined) {
      yield { type: 'finish', reason: { kind: 'error', failure } }
      return
    }
    yield { type: 'finish', reason: options.signal?.aborted === true ? { kind: 'aborted' } : { kind: 'stop' } }
  }

  /** 一轮请求：把用户消息写进该会话的 agy 进程，读回这一轮的事件。 */
  async *stream(options) {
    // 辅助请求（标题生成、摘要等，带 purpose）不进会话进程：一次性跑完就退出，
    // 既不污染 agy 的对话记忆，也不会和主回合抢同一个 stdin。
    if (options.purpose !== undefined) {
      yield* this.streamOneShot(options)
      return
    }

    const model = String(options.model ?? '')
    const sessionId = String(options.sessionId ?? '')
    const runtime = this.runtimeFor(sessionId, model)
    const text = lastUserText(options.messages)

    if (text.length === 0) {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'EMPTY_INPUT', message: '没有可发送的用户消息' } } }
      return
    }

    // 新进程的第一轮：带上系统提示和已有历史（切渠道/进程重启后不至于断片）；之后只发新消息。
    const payload = runtime.turn === 0 ? firstPayload(options, text) : text

    let blockIndex = 0
    let open = null
    let usage
    let failure
    let finished = false

    const closeBlock = function* () {
      if (open === null) return
      const current = open
      open = null
      yield { type: 'block-end', index: current.index, block: { type: 'text', text: current.text } }
    }

    const pushText = function* (chunk) {
      if (chunk.length === 0) return
      if (open === null) {
        open = { index: blockIndex, text: '' }
        blockIndex += 1
        yield { type: 'block-start', index: open.index, blockType: 'text' }
      }
      open.text += chunk
      yield { type: 'text-delta', index: open.index, text: chunk }
    }

    const onAbort = () => runtime.dispose('aborted')
    options.signal?.addEventListener?.('abort', onAbort, { once: true })

    // 并发请求排队：拿到锁之前不往 stdin 写任何东西
    const granted = await runtime.lock(options.signal)
    if (granted === false) {
      options.signal?.removeEventListener?.('abort', onAbort)
      yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: '请求已取消（排队中）' } } }
      return
    }
    logLine(`begin session=${runtime.key} turn=${runtime.turn + 1} chars=${payload.length} queued=${runtime.lockQueue.length}`)

    try {
      runtime.write(payload)
      const deadline = Date.now() + this.turnTimeoutMs

      while (finished === false) {
        const event = await withTimeout(runtime.next(), deadline - Date.now())
        if (event.event === 'exit') {
          if (options.signal?.aborted === true || event.reason === 'aborted') {
            finished = true
            break
          }
          failure = { code: 'PROVIDER_ERROR', message: `${LOG} agy 进程结束：${(runtime.stderr || event.error || '').slice(-300)}` }
          break
        }
        if (event.event === 'timeout') {
          runtime.dispose('timeout')
          failure = { code: 'TIMEOUT', message: `${LOG} 这一轮超过 ${Math.round(this.turnTimeoutMs / 1000)} 秒没有结果` }
          break
        }
        if (event.event === 'step_update') {
          const step = event.step_update ?? {}
          if (step.step_type === 'agent_response' && typeof step.text_delta === 'string') {
            yield* pushText(step.text_delta)
          } else if (step.step_type === 'tool' && step.state === 'ACTIVE') {
            yield* closeBlock()
            const params = step.tool_info?.parameters
            const brief = params === undefined ? '' : ' ' + JSON.stringify(params).slice(0, 160)
            yield* pushText(`▸ ${step.tool_name ?? 'tool'}${brief}\n`)
            yield* closeBlock()
          }
        } else if (event.event === 'result') {
          const result = event.result ?? {}
          if (result.status !== 'SUCCESS') {
            failure = { code: 'PROVIDER_ERROR', message: `${LOG} agy 状态 ${result.status}${result.error ? `: ${result.error}` : ''}` }
          }
          const raw = result.usage ?? {}
          logLine(`result session=${runtime.key} status=${result.status} in=${raw.input_tokens ?? '?'} out=${raw.output_tokens ?? '?'}`)
          if (typeof raw.input_tokens === 'number') {
            usage = {
              inputTokens: raw.input_tokens ?? 0,
              outputTokens: (raw.output_tokens ?? 0) + (raw.thinking_tokens ?? 0),
              totalTokens: raw.total_tokens ?? ((raw.input_tokens ?? 0) + (raw.output_tokens ?? 0)),
              ...(typeof raw.cache_read_tokens === 'number' ? { cacheReadTokens: raw.cache_read_tokens } : {}),
            }
          }
          finished = true
        }
        if (Date.now() > deadline) {
          runtime.dispose('timeout')
          failure = { code: 'TIMEOUT', message: `${LOG} 单轮超过 ${this.turnTimeoutMs}ms` }
          break
        }
      }

      yield* closeBlock()
      if (options.signal?.aborted === true) {
        yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: '请求已取消' } } }
        return
      }
      if (usage !== undefined) yield { type: 'usage', usage }
      if (failure !== undefined) {
        yield { type: 'finish', reason: { kind: 'error', failure } }
        return
      }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } finally {
      options.signal?.removeEventListener?.('abort', onAbort)
      runtime.unlock()
    }
  }
}

function isSameOrigin(req) {
  const origin = req.headers?.origin
  if (typeof origin !== 'string') return true
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

function sendJson(res, status, body) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(body))
}


/** 工具用的一次性执行：起一个 agy 进程把任务跑完，收全文。 */
function runAgyOnce(adapter, prompt, model, workdir, timeoutMs = 900_000) {
  return new Promise((resolve, reject) => {
    const args = ['-p', prompt, '--output-format', 'stream-json', ...permissionArgs(adapter.config.permissionMode ?? 'skip')]
    if (model.length > 0) args.push('--model', model)
    const child = spawn(adapter.bin, args, {
      cwd: workdir ?? adapter.workspaceRoot,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    let text = ''
    let usage = null
    let conversationId = ''
    let settled = false
    child.stderr?.on('data', (chunk) => { stderr = (stderr + String(chunk)).slice(-2000) })

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { child.kill('SIGKILL') } catch { /* ignore */ }
      reject(new Error(`agy 超过 ${Math.round(timeoutMs / 1000)} 秒没有结束`))
    }, timeoutMs)
    timer.unref?.()

    createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', (line) => {
      const raw = line.trim()
      if (raw.length === 0) return
      let event
      try { event = JSON.parse(raw) } catch { return }
      if (event.event === 'init' && typeof event.conversation_id === 'string') conversationId = event.conversation_id
      if (event.event === 'step_update' && event.step_update?.step_type === 'agent_response') {
        text += event.step_update.text_delta ?? ''
      }
      if (event.event === 'result' && settled === false) {
        settled = true
        clearTimeout(timer)
        usage = event.result?.usage ?? null
        const status = event.result?.status ?? 'SUCCESS'
        try { child.kill('SIGTERM') } catch { /* ignore */ }
        if (status !== 'SUCCESS') {
          reject(new Error(`agy 状态 ${status}${event.result?.error ? `: ${event.result.error}` : ''}`))
          return
        }
        resolve({ text: text.trim(), usage, conversationId })
      }
    })

    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error(`agy 启动失败：${error.message}`))
    })
    child.on('exit', () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error(`agy 没有给出结果${stderr.length > 0 ? `：${stderr.slice(-300)}` : ''}`))
    })
  })
}

const TOOL_NAME = 'agy_task'
const TOOL_DESCRIPTION = 'Hand a self-contained task to the local Antigravity CLI (agy) and get its finished answer back. '
  + 'agy runs headless in the workspace with its own file/command tools, so it can build, edit and verify things by itself. '
  + 'Use it whenever the user explicitly wants agy / Antigravity to do the work (for example "让 agy 做", "delegate this to agy"). '
  + 'Only agy-served models are selectable, so this never bills another paid channel. '
  + 'The task description must be self-contained: say what to build, where to put it, and what "done" looks like. '
  + 'Returns {output, model, conversationId, usage}: `output` is agy\'s final message.'

export function apply(ctx, config = {}) {
  const adapter = new AgyAdapter(config, ctx.logger)
  const provider = config.provider ?? 'agy'
  ctx.llm.registerAdapter([provider], adapter)
  globalThis.__agyProviderAdapter = adapter
  ctx.logger?.info?.(`${LOG} provider "${provider}" 已注册（agy: ${adapter.bin}，会话级常驻）`)


  ctx.inject(['tools'], (host) => {
    const tools = host?.tools ?? ctx.tools
    if (typeof tools?.register !== 'function') return
    const dispose = tools.register({
      name: TOOL_NAME,
      description: TOOL_DESCRIPTION,
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          task: {
            type: 'string',
            description: 'The full task for agy: what to do, where the files go, and what counts as done.',
          },
          model: {
            type: 'string',
            description: 'Optional agy model id (gemini-4-hydrogen-high, gemini-4-hydrogen-low, gemini-3.8-flash-high, claude-sonnet-4-6, ...). Defaults to gemini-4-hydrogen-high.',
          },
          workdir: {
            type: 'string',
            description: 'Optional absolute directory agy should work in. Defaults to this session\'s workspace.',
          },
        },
        required: ['task'],
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            output: { type: 'string' },
            model: { type: 'string' },
            conversationId: { type: 'string' },
          },
        },
        render: (_args, value) => [{ type: 'text', text: value.output }],
      },
      async execute(args) {
        const task = String(args?.task ?? '').trim()
        if (task.length === 0) throw new Error('task must be a non-empty string')
        const wanted = String(args?.model ?? '').trim() || config.defaultModel || 'gemini-4-hydrogen-high'
        const workdir = String(args?.workdir ?? '').trim()
        const target = workdir.length > 0 ? workdir : (config.workspaceRoot || process.cwd())
        logLine(`tool agy_task model=${wanted} cwd=${target} chars=${task.length}`)
        const result = await runAgyOnce(adapter, task, wanted, target)
        logLine(`tool done model=${wanted} out=${result.usage?.output_tokens ?? '?'}`)
        const output = result.text.length > 0 ? result.text : '（agy 没有输出正文）'
        return {
          output: output.length > 20_000 ? `${output.slice(0, 20_000)}\n…（已截断）` : output,
          model: wanted,
          conversationId: result.conversationId,
        }
      },
    })
    if (typeof ctx.effect === 'function' && typeof dispose === 'function') {
      ctx.effect(() => () => { try { dispose() } catch { /* ignore */ } }, 'agy-provider: agy_task tool')
    }
  })

  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (host) => {
      const server = host?.webServer ?? ctx.webServer
      if (typeof server?.register !== 'function') return

      const stateRoute = server.register({
        kind: 'exact',
        path: '/__agy-provider/v2/state',
        handler: (req, res) => {
          if (!isSameOrigin(req)) return sendJson(res, 403, { error: 'forbidden' })
          const current = globalThis.__agyProviderAdapter
          let providers = []
          try {
            providers = ctx.llm.listProviders?.() ?? []
          } catch {
            /* 诊断用，拿不到就算了 */
          }
          sendJson(res, 200, {
            providers,
            sessions: current?.listSessions?.() ?? [],
            bindings: current?.listBindings?.() ?? [],
          })
        },
      })
      const killRoute = server.register({
        kind: 'exact',
        path: '/__agy-provider/v2/kill',
        handler: (req, res) => {
          if (!isSameOrigin(req)) return sendJson(res, 403, { error: 'forbidden' })
          if (req.method !== 'POST') return sendJson(res, 405, { error: 'POST only' })
          let body = ''
          req.on('data', (chunk) => { body += String(chunk) })
          req.on('end', () => {
            const current = globalThis.__agyProviderAdapter
            let sessionId = ''
            try { sessionId = String(JSON.parse(body || '{}').sessionId ?? '') } catch { /* ignore */ }
            if (sessionId.length === 0) return sendJson(res, 400, { error: 'sessionId required' })
            const killed = current?.killSession?.(sessionId) ?? false
            sendJson(res, killed ? 200 : 404, { ok: killed })
          })
        },
      })

      // 热重载时必须把旧路由摘掉，否则同名 path 再次注册会撞车、旧处理器继续生效。
      if (typeof ctx.effect === 'function') {
        ctx.effect(() => () => {
          try { stateRoute?.() } catch { /* ignore */ }
          try { killRoute?.() } catch { /* ignore */ }
        }, 'agy-provider: routes')
      }
    })
  }
}
