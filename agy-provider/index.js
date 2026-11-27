/**
 * agy-provider —— 把本机 Antigravity CLI（agy）注册成 DSH 的模型供应商。
 *
 * 一个 DSH 模型请求 = 一次 `agy --print --output-format stream-json` 进程：
 * agy 用它自己的工具在 workspace 里干活，我们只把它的 step_update 事件
 * 翻译成 DSH 的 StreamChunk（文本增量 / 用量 / 结束）。
 *
 * 重要限制（有意为之）：DSH 的 tool-call 协议这里不发。模型看到的是纯文本，
 * 工具调用发生在 agy 进程内部，所以 DSH 不会去执行 agy 已经执行过的工具。
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

export const name = 'agy-provider'
export const inject = ['llm']

const LOG = '[agy-provider]'
const AGY_CANDIDATES = [
  join(homedir(), '.local', 'bin', 'agy'),
  '/opt/homebrew/bin/agy',
  '/usr/local/bin/agy',
  join(homedir(), 'bin', 'agy'),
]

/** 已知模型的上下文窗口；未知模型给保守值。 */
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

/** 把一个 content block 摊平成文本。 */
function blockText(block) {
  if (block === null || typeof block !== 'object') return ''
  switch (block.type) {
    case 'text':
    case 'reasoning':
    case 'thinking':
      return typeof block.text === 'string' ? block.text : ''
    case 'tool-call':
      return `[调用工具 ${block.name ?? '?'}] ${block.arguments ?? ''}`
    case 'tool-result':
      return `[工具结果] ${typeof block.text === 'string' ? block.text : JSON.stringify(block.content ?? '')}`
    case 'image':
      return '[图片]'
    case 'file':
      return `[文件 ${block.name ?? block.path ?? ''}]`
    default:
      return ''
  }
}

/**
 * 把 DSH 的 system + 消息历史压成一段 agy 的输入。
 * agy 每轮是独立进程，所以历史要整段带上（不改 agy 那边的会话状态）。
 */
function buildPrompt(options) {
  const parts = []
  const system = typeof options.systemPrompt === 'string' ? options.systemPrompt.trim() : ''
  if (system.length > 0) parts.push(`<system>\n${system}\n</system>`)

  const turns = []
  for (const message of options.messages ?? []) {
    const text = (message.content ?? []).map(blockText).filter((t) => t.length > 0).join('\n')
    if (text.length === 0) continue
    const role = message.role === 'assistant' ? 'ASSISTANT' : message.role === 'system' ? 'SYSTEM' : 'USER'
    turns.push(`${role}:\n${text}`)
  }
  if (turns.length > 0) parts.push(`<conversation>\n${turns.join('\n\n')}\n</conversation>`)

  parts.push('以上是对话记录。请直接接着完成最后一条 USER 消息要求的任务，不要复述记录格式，只给出结果。')
  return parts.join('\n\n')
}

function permissionArgs(mode) {
  switch (mode) {
    case 'skip':
      return ['--dangerously-skip-permissions']
    case 'plan':
      return ['--mode', 'plan']
    case 'accept-edits':
      return ['--mode', 'accept-edits']
    default:
      return []
  }
}

export class AgyAdapter {
  constructor(config = {}, logger) {
    this.config = config
    this.logger = logger
    this.bin = findAgy(config.agyPath)
    this.provider = config.provider ?? 'agy'
    this.models = []
    this.modelsAt = 0
  }

  providerInfo(provider) {
    return { id: provider, name: 'agy（Antigravity CLI）' }
  }

  providerRetryPolicy() {
    return undefined
  }

  /** 模型目录来自 `agy models`，带 5 分钟缓存。 */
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

  /**
   * 跑一次 agy，把 stream-json 事件翻成 DSH 的 chunk 流。
   * @param {any} options GenerateOptions
   */
  async *stream(options) {
    const model = String(options.model ?? this.config.defaultModel ?? '')
    const prompt = buildPrompt(options)
    const cwd = this.config.workspaceRoot || process.cwd()
    const args = ['--print', prompt, '--output-format', 'stream-json', '--disable-slash-commands']
    if (model.length > 0) args.push('--model', model)
    args.push(...permissionArgs(this.config.permissionMode ?? 'skip'))

    const child = spawn(this.bin, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    })

    // 运行时状态
    let blockIndex = 0
    let open = null // { index, text }
    let usage
    let finishKind = 'stop'
    let failure
    let stderr = ''
    let settled = false

    const close = function* () {
      if (open === null) return
      const current = open
      open = null
      yield { type: 'block-end', index: current.index, block: { type: 'text', text: current.text } }
    }

    const pushText = function* (text) {
      if (text.length === 0) return
      if (open === null) {
        open = { index: blockIndex, text: '' }
        blockIndex += 1
        yield { type: 'block-start', index: open.index, blockType: 'text' }
      }
      open.text += text
      yield { type: 'text-delta', index: open.index, text }
    }

    const timeoutMs = this.config.timeoutMs ?? 900_000
    const timer = setTimeout(() => {
      failure = { code: 'TIMEOUT', message: `${LOG} agy 超过 ${timeoutMs}ms 未结束` }
      child.kill('SIGTERM')
    }, timeoutMs)

    const onAbort = () => child.kill('SIGTERM')
    options.signal?.addEventListener?.('abort', onAbort, { once: true })

    child.stderr.on('data', (chunk) => {
      stderr = (stderr + String(chunk)).slice(-2000)
    })

    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    try {
      for await (const line of lines) {
        if (line.trim().length === 0) continue
        let event
        try {
          event = JSON.parse(line)
        } catch {
          continue
        }

        if (event.event === 'step_update') {
          const step = event.step_update ?? {}
          if (step.step_type === 'agent_response' && step.state === 'ACTIVE') {
            if (typeof step.text_delta === 'string') {
              yield* pushText(step.text_delta)
            }
          } else if (step.step_type === 'agent_response' && step.state === 'DONE') {
            if (typeof step.text_delta === 'string') yield* pushText(step.text_delta)
            yield* close()
          } else if (step.step_type === 'tool' && step.state === 'ACTIVE') {
            // agy 在自己内部执行工具：这里只做可见性提示，不发 tool-call。
            yield* close()
            const params = step.tool_info?.parameters
            const brief = params === undefined ? '' : ' ' + JSON.stringify(params).slice(0, 200)
            yield* pushText(`▸ ${step.tool_name ?? 'tool'}${brief}\n`)
            yield* close()
          }
        } else if (event.event === 'result') {
          const result = event.result ?? {}
          if (result.status !== 'SUCCESS') {
            failure = { code: 'PROVIDER_ERROR', message: `${LOG} agy 结束状态 ${result.status}` }
            finishKind = 'error'
          }
          const raw = result.usage ?? {}
          usage = {
            inputTokens: raw.input_tokens ?? 0,
            outputTokens: (raw.output_tokens ?? 0) + (raw.thinking_tokens ?? 0),
            totalTokens: raw.total_tokens ?? ((raw.input_tokens ?? 0) + (raw.output_tokens ?? 0)),
            ...(typeof raw.cache_read_tokens === 'number' ? { cacheReadTokens: raw.cache_read_tokens } : {}),
          }
        }
      }

      yield* close()

      if (options.signal?.aborted === true) {
        yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: '请求已取消' } } }
        settled = true
        return
      }
      if (usage !== undefined) yield { type: 'usage', usage }
      if (failure !== undefined) {
        yield { type: 'finish', reason: { kind: 'error', failure } }
        settled = true
        return
      }
      if (stderr.trim().length > 0) this.logger?.debug?.(`${LOG} stderr: ${stderr.trim().slice(-400)}`)
      yield { type: 'finish', reason: { kind: finishKind } }
      settled = true
    } finally {
      clearTimeout(timer)
      options.signal?.removeEventListener?.('abort', onAbort)
      if (!settled) child.kill('SIGTERM')
    }
  }
}

export function apply(ctx, config = {}) {
  const adapter = new AgyAdapter(config, ctx.logger)
  const provider = config.provider ?? 'agy'
  ctx.llm.registerAdapter([provider], adapter)
  ctx.logger?.info?.(`${LOG} provider "${provider}" 已注册（agy: ${adapter.bin}）`)
}