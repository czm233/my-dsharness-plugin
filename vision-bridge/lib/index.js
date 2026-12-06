// vision-bridge: DeepSeek Harness 多模态视觉桥
//
// 给不支持图片输入的主模型（如 deepseek v4 flash）提供 vision 工具，并且：
//   A. 条件隐藏 read_image —— 纯文本主模型会话里藏掉必失败的 read_image，
//      让模型只能走 vision（动态跟随：切到多模态模型自动恢复原生读图）；
//   B. 粘图自动转述 —— 用户直接粘贴进对话的图片，在进入模型前被自动转述
//      成文本，主模型只看到文字（图片永不进入主会话上下文）。
//
// 模型路由（三级）：
//   1. config.provider + config.model 同时给出 -> 直接使用，挂载期校验 image 模态；
//   2. 未显式配置 -> 自动发现：扫描已注册 provider，选第一个声明 image 模态的模型；
//   3. 都找不到 -> 挂载期抛错并给出修复指引。
//
// 设置页写入 ~/.dsh/storages/vision-bridge.json（视觉模型 + 启用策略），
// 每次用到配置时现读，所以改完立即生效；bundle 配置只作为兜底。
//
// 零外部 import：纯用宿主服务（tools/fs/systemPrompt/llm/attachments/webServer）。

import { appendFileSync } from 'node:fs'
import { STRATEGIES, readConfig, configPath } from './config.js'
import { makeRoutes } from './routes.js'

/** 宿主侧诊断日志：追加写，失败静默（日志本身不能影响主流程）。 */
function logHost(event, detail) {
  try {
    appendFileSync(
      configPath().replace(/\.json$/, '-host.log'),
      JSON.stringify({ at: new Date().toISOString(), event, ...(detail !== undefined ? { detail } : {}) }) + '\n'
    )
  } catch {
    /* ignore */
  }
}

export const name = 'vision-bridge'

export const inject = ['tools', 'fs', 'systemPrompt', 'llm', 'webServer']

const IMAGE_EXTENSIONS = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

const VISION_SYSTEM =
  '你是一个视觉识别代理。只描述图片里确实可见的内容：文字照抄，界面元素和位置如实描述；' +
  '看不清就说看不清，不要推测用途、风格或原因。'

/** 没有用户提问时的兜底指令：只做提取，不做判断。 */
const FALLBACK_INSTRUCTION = '逐项列出图中可见的文字、界面元素和异常提示，不要推测。'

/** 有用户提问时：问题原样带上，只回答与问题相关的可见内容。 */
function buildInstruction(question) {
  const q = typeof question === 'string' ? question.trim() : ''
  if (q === '') return FALLBACK_INSTRUCTION
  return '用户的问题：' + q + '\n只回答与这个问题相关的可见内容；图里没有相关信息就直接说没有。'
}

const TRANSCRIBE_FAILED_TEXT = '[图片自动转述失败：视觉模型调用出错。请稍后重试，或把图片保存为文件后让我用 vision 工具读取。]'

function baseName(p) {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  return i >= 0 ? p.slice(i + 1) : p
}

/** 归一化并校验插件配置。 */
function normalizeConfig(raw) {
  const config = raw || {}
  const provider = typeof config.provider === 'string' && config.provider.trim() ? config.provider.trim() : undefined
  const model = typeof config.model === 'string' && config.model.trim() ? config.model.trim() : undefined
  if ((provider === undefined) !== (model === undefined)) {
    throw new Error('vision-bridge: config.provider and config.model must be provided together (or both omitted to auto-discover an image-capable model)')
  }
  const prefer = Array.isArray(config.prefer)
    ? config.prefer.map((x) => String(x)).filter((x) => x.length > 0)
    : []
  if (prefer.some((x) => /[^a-zA-Z0-9._-]/.test(x))) {
    throw new Error('vision-bridge: config.prefer must be a list of provider route ids')
  }
  const discovery = config.discovery !== false
  const autoHideReadImage = config.autoHideReadImage !== false
  const transcribeImages = config.transcribeImages !== false
  const rawStrategy = config.strategy === 'auto' ? 'listed' : config.strategy
  const strategy = STRATEGIES.includes(rawStrategy) ? rawStrategy : 'always'
  const nativeModels = Array.isArray(config.nativeModels) ? config.nativeModels.filter((x) => typeof x === 'string') : []
  return { provider, model, prefer, discovery, autoHideReadImage, transcribeImages, strategy, nativeModels }
}

/**
 * 收集视觉模型候选列表（failover 顺序）。不武断排除任何模型：
 *   候选 = 已注册 provider 中所有声明 image 模态的模型，
 *   顺序按偏好：config.prefer > settings 用户配置的 provider > 其余已注册 provider。
 * 这样用户配置过的模型（如 bailian/qwen3.7-plus）总是排最前、优先成功；
 * 用户也可能配置 deepseek 官方视觉模型（未来或别的环境），它若可用同样会被用上；
 * catalog 里"声明了 image 但实际不可用"的坏模型只排在后面，由 failover 自动跳过。
 */
async function collectVisualCandidates(llm, prefer, providers, settings) {
  let userProviders = []
  if (settings && typeof settings.get === 'function') {
    try {
      const v = settings.get('llm-pi-ai')
      const provs = v && typeof v === 'object' ? v.providers : undefined
      if (provs && typeof provs === 'object') userProviders = Object.keys(provs)
    } catch {
      /* 读不到就回退 */
    }
  }
  const ordered = []
  const seen = new Set()
  for (const id of [...prefer, ...userProviders, ...providers]) {
    if (!seen.has(id)) {
      seen.add(id)
      ordered.push(id)
    }
  }
  const candidates = []
  for (const provider of ordered) {
    if (!providers.includes(provider)) continue // prefer 给了个未注册的，跳过
    let models
    try {
      models = await llm.listModels(provider)
    } catch {
      continue
    }
    for (const entry of models || []) {
      if (entry.inputModalities && entry.inputModalities.includes('image')) {
        candidates.push({ provider, model: entry.id })
      }
    }
  }
  return candidates
}

/**
 * 按候选列表调用视觉模型：按序尝试，失败自动降级到下一个，全部失败返回聚合错误。
 * 优先尝试上次成功过的候选（lastGoodRef.current），避免每次都先撞坏模型。
 * @returns {ok:true, text, provider, model} 或 {ok:false, errors:string[]}
 */
async function callVisual(llm, candidates, lastGoodRef, instruction, attachmentsRefs, signal) {
  const order = []
  const seenIdx = new Set()
  if (lastGoodRef.current !== null && lastGoodRef.current >= 0 && lastGoodRef.current < candidates.length) {
    order.push(lastGoodRef.current)
    seenIdx.add(lastGoodRef.current)
  }
  for (let i = 0; i < candidates.length; i++) {
    if (!seenIdx.has(i)) {
      seenIdx.add(i)
      order.push(i)
    }
  }
  const errors = []
  for (const idx of order) {
    const cand = candidates[idx]
    const parts = []
    let finished = null
    try {
      // 先图后问：图片在前，指令在后。
      const content = []
      for (const r of attachmentsRefs || []) {
        content.push({
          type: 'image',
          attachment: {
            attachmentId: r.attachmentId,
            mediaType: r.mediaType,
            bytes: r.bytes,
            width: r.width,
            height: r.height,
          },
        })
      }
      content.push({ type: 'text', text: instruction })
      for await (const chunk of llm.stream({
        provider: cand.provider,
        model: cand.model,
        system: VISION_SYSTEM,
        messages: [{ role: 'user', content }],
        signal,
      })) {
        if (chunk.type === 'text-delta') parts.push(chunk.text)
        if (chunk.type === 'finish') finished = chunk.reason
      }
    } catch (e) {
      errors.push(cand.provider + '/' + cand.model + ': ' + (e && e.message ? e.message : String(e)))
      continue
    }
    if (finished === 'error' || finished === 'aborted') {
      errors.push(cand.provider + '/' + cand.model + ': finished(' + String(finished) + ')')
      continue
    }
    const text = parts.join('').trim()
    if (!text) {
      errors.push(cand.provider + '/' + cand.model + ': empty content')
      continue
    }
    lastGoodRef.current = idx
    return { ok: true, text: text, provider: cand.provider, model: cand.model }
  }
  return { ok: false, errors: errors }
}

/**
 * 等待 provider 适配器注册完成并稳定。插件 loader 行与 llm adapter 行并发
 * 启动：内置 provider 先注册，settings 声明的 provider 随后异步注册。等到
 * 快照连续 stableMs 毫秒不变（或超时）才返回最终 id 列表。
 */
async function waitForProviders(llm, timeoutMs, stableMs) {
  const deadline = Date.now() + timeoutMs
  let lastKey = null
  let lastChange = Date.now()
  while (Date.now() < deadline) {
    const ids = llm.listProviders().map((p) => p.id)
    const key = ids.join('\u0000')
    if (key !== lastKey) {
      lastKey = key
      lastChange = Date.now()
    }
    if (lastKey !== null && Date.now() - lastChange >= stableMs) return ids
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  return lastKey === null ? [] : lastKey.split('\u0000')
}

/**
 * 把一条 user message 里的 image 块逐个转述为文本块（走候选 failover）。
 * @returns 替换后的 content 块数组；不包含 image 时返回原 content。
 */
async function transcribeBlocks(llm, candidates, lastGoodRef, blocks, signal, cache, question) {
  let sawImage = false
  const out = []
  const instruction = buildInstruction(question)
  for (const block of blocks || []) {
    if (!block || block.type !== 'image') {
      out.push(block)
      continue
    }
    sawImage = true
    const att = block.attachment
    // 缓存键带上提问：同一张图换了问题必须重新识别。
    const key = att && att.attachmentId ? att.attachmentId + '\u0000' + instruction : null
    let text = null
    if (key && cache.has(key)) {
      text = cache.get(key)
    } else if (att && att.attachmentId) {
      const res = await callVisual(llm, candidates, lastGoodRef, instruction, [att], signal)
      if (!res.ok) logHost('visual-failed', { errors: res.errors })
      text = res.ok ? res.text : null
      if (text && key) {
        cache.set(key, text)
        if (cache.size > 256) {
          const first = cache.keys().next().value
          if (first !== undefined) cache.delete(first)
        }
      }
    }
    out.push({ type: 'text', text: text ? '【图片转述】' + text : TRANSCRIBE_FAILED_TEXT })
  }
  return { sawImage, blocks: out }
}

/** async apply：挂载阶段完成路由解析与校验，并注册工具与两个扩展钩子。 */
export async function apply(ctx, config) {
  const cfg = normalizeConfig(config)

  const llm = ctx.get('llm')
  if (!llm) throw new Error('vision-bridge: no llm service mounted')

  // ── 配置：bundle 兜底 + 设置页存储覆盖；每次用到现读，改完即生效 ─────
  const base = { provider: cfg.provider, model: cfg.model, strategy: cfg.strategy, nativeModels: cfg.nativeModels }
  const effective = () => readConfig(base)

  const providers = await waitForProviders(llm, 20000, 1000)
  const settings = ctx.get('settings')

  /** 当前生效的视觉模型候选（显式配置 > 自动发现）。 */
  async function resolveCandidates() {
    const current = effective()
    if (current.provider && current.model) return [{ provider: current.provider, model: current.model }]
    if (!cfg.discovery) return []
    return collectVisualCandidates(llm, cfg.prefer, providers, settings)
  }

  /**
   * 主模型是否在白名单里（按模型 id 判断）。
   *
   * 不能用模型的 image 声明来判：DSH 把这同一个声明当成消息准入开关，
   * 声明了才允许粘贴图片，所以"能进来"不等于"真能看图"。
   */
  function isNativeModel(agent, config) {
    const ro = (agent && agent.options) || {}
    const id = typeof ro.model === 'string' ? ro.model.trim().toLowerCase() : ''
    if (id === '') return false
    return (config.nativeModels || []).some((entry) => entry.trim().toLowerCase() === id)
  }

  // 挂载期校验：配置写错时立刻报出可操作的错误，而不是等调用才崩。
  {
    const mount = effective()
    if (mount.provider) {
      if (!providers.includes(mount.provider)) {
        throw new Error(
          'vision-bridge: configured provider ' + mount.provider + ' is not registered (registered: [' + providers.join(', ') + ']). ' +
          'Add the provider to settings and restart the profile.'
        )
      }
      const info = await llm.resolveModelInfo(mount.provider, mount.model)
      if (!(info.inputModalities && info.inputModalities.includes('image'))) {
        throw new Error(
          'vision-bridge: configured model ' + mount.provider + '/' + mount.model +
          ' does not declare image input (inputModalities=' + JSON.stringify(info.inputModalities) + '). ' +
          'Declare it as image-capable (e.g. add "input: [text, image]" to the model entry in settings.yaml) or pick another model in Settings → 视觉桥.'
        )
      }
    } else if (cfg.discovery) {
      if ((await resolveCandidates()).length === 0) {
        const ids = providers.join(', ') || '(none)'
        throw new Error(
          'vision-bridge: no image-capable model found. 已注册 provider [' + ids + ']；' +
          '请在多模态模型条目声明 "input: [text, image]"，或在 Settings → 视觉桥 里选一个视觉模型。'
        )
      }
    } else {
      throw new Error('vision-bridge: disabled in config: no provider/model and discovery is turned off')
    }
  }
  const lastGoodRef = { current: null }

  // ── 方案 A：动态隐藏 read_image（仅对纯文本主模型会话） ──────────────
  // tools.restrict 要求 agent 级 scoped context（profile 层 ctx 会被拒绝），
  // 且必须早于工具列表快照：agent/created 时执行首轮判定（读 agent.options
  // 的默认模型），agent/request 时跟踪运行中的模型切换。挂在 agent ctx 上
  // 的 restrict 随 agent 销毁自动 unwind；deniedAgents 记录已 deny 的 agent。
  const deniedAgents = new Map()
  async function syncHide(agent, provider, model) {
    if (!cfg.autoHideReadImage || effective().strategy === 'off' || !agent || !provider || !model) return
    const actx = agent.ctx
    if (!actx) return
    let imageCapable = false
    try {
      const info = await llm.resolveModelInfo(provider, model)
      imageCapable = Boolean(info.inputModalities && info.inputModalities.includes('image'))
    } catch {
      imageCapable = false // fail-open：判定失败时不藏
    }
    const wantHide = !imageCapable
    if (wantHide && !deniedAgents.has(agent)) {
      try {
        deniedAgents.set(agent, actx.tools.restrict({ deny: ['read_image'] }))
      } catch {
        /* 保持未设状态 */
      }
    } else if (!wantHide && deniedAgents.has(agent)) {
      try { deniedAgents.get(agent)() } catch { /* noop */ }
      deniedAgents.delete(agent)
    }
  }
  ctx.on('agent/created', (payload) => {
    const agent = payload && payload.agent
    if (!agent) return
    const ro = agent.options || {}
    syncHide(agent, ro.provider, ro.model).catch(() => {})
  })
  ctx.on('agent/request', async (payload, next) => {
    const cfgResolved = await next()
    await syncHide(payload && payload.agent, cfgResolved && cfgResolved.provider, cfgResolved && cfgResolved.model).catch(() => {})
    return cfgResolved
  })

  // ── 方案 B：粘贴图片自动转述（agent/pre-step 替换消息） ──────────────
  const transcriptCache = new Map()
  if (cfg.transcribeImages) {
    ctx.on('agent/pre-step', async (payload, next) => {
      const p = payload || {}
      const msgs = Array.isArray(p.messages) ? p.messages : []
      let anyImage = false
      for (const m of msgs) {
        const c = m && m.content
        if (Array.isArray(c) && c.some((b) => b && b.type === 'image')) {
          anyImage = true
          break
        }
      }
      if (!anyImage) return next()
      if (p.signal && p.signal.aborted) return next()
      const current = effective()
      if (current.strategy === 'off') return next()
      // auto：主模型自己就能看图时，图原样交给它，桥不插手
      if (current.strategy === 'listed' && isNativeModel(p.agent, current)) return next()
      // fail-safe 底线：主模型不能看图时，任何一条消息都不允许带着 image 块
      // 走到 API——转述失败也必须把图替换成失败文本，否则纯文本模型直接 400。
      const stripImages = (ms) =>
        ms.map((m) => {
          const c = m && m.content
          if (!Array.isArray(c) || !c.some((b) => b && b.type === 'image')) return m
          return {
            ...m,
            content: c.map((b) =>
              b && b.type === 'image'
                ? { type: 'text', text: TRANSCRIBE_FAILED_TEXT }
                : b
            ),
          }
        })
      let candidates = []
      try {
        candidates = await resolveCandidates()
      } catch (e) {
        logHost('resolve-candidates-failed', { error: e && e.message ? e.message : String(e) })
      }
      if (candidates.length === 0) {
        logHost('no-candidates-strip-images', {})
        return { messages: stripImages(msgs) }
      }
      const out = []
      try {
        for (const m of msgs) {
          const c = m && m.content
          if (!Array.isArray(c) || !c.some((b) => b && b.type === 'image')) {
            out.push(m)
            continue
          }
          const question = c.filter((b) => b && b.type === 'text' && typeof b.text === 'string')
            .map((b) => b.text)
            .join('\n')
            .slice(0, 2000)
          const { blocks } = await transcribeBlocks(llm, candidates, lastGoodRef, c, p.signal, transcriptCache, question)
          out.push({ ...m, content: blocks })
        }
      } catch (e) {
        logHost('transcribe-threw-strip-images', { error: e && e.message ? e.message : String(e) })
        return { messages: stripImages(msgs) }
      }
      return { messages: out }
    })
  }

  ctx.systemPrompt.section({
    name: 'tool:vision',
    order: 96,
    text:
      '本会话由 vision-bridge 提供图片能力。' +
      '遇到图片文件路径时，一律先用 vision 工具（file_path 指向单张图片，multi 张用 file_paths 传路径数组，instruction 说明要看什么）取得识别文本后再继续；' +
      '不要尝试用 read_image 或直接猜测图片内容。用户直接粘贴进对话的图片会被自动转述成文字，' +
      '模型看到以【图片转述】开头的文本即为转述结果。',
  })

  // 设置页路由：读写配置、列出可用的视觉模型。
  const webServer = ctx.get('webServer')
  if (webServer) {
    ctx.effect(() => {
      const warn = (error) => {
        try {
          if (ctx.logger && typeof ctx.logger.warn === 'function') ctx.logger.warn(error)
        } catch {
          /* 日志失败不影响功能 */
        }
      }
      const disposers = makeRoutes({ llm, base, warn }).map((route) => webServer.register(route))
      return () => {
        for (const dispose of disposers) dispose()
      }
    }, 'vision-bridge: routes')
  }

  return ctx.tools.register({
    name: 'vision',
    description:
      '使用内置多模态模型读取并识别本地图片，把识别结果作为纯文本返回。当当前主模型不支持图片输入（无法使用 read_image）时，用本工具代替：主模型只需要给图片路径和你想从图片里获取的信息。支持一次读取多张图片（file_paths 传路径数组）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        file_path: { type: 'string', description: '图片文件路径（单图场景；与 file_paths 二选一或并用）。支持 PNG/JPEG/WebP/GIF' },
        file_paths: { type: 'array', items: { type: 'string' }, description: '图片文件路径数组（多图场景，最多 10 张；与 file_path 二选一或并用）。' },
        instruction: { type: 'string', description: '识别要求，例如"描述图里的内容""提取图中文字""图中有什么动物/人/物体"。缺省为详细描述图片（多图时按编号逐张描述）。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string' },
        },
        required: ['text'],
      },
      render: (_args, value) => [{
        type: 'text',
        text: '<vision-result>\n' + String(value.text) + '\n</vision-result>',
      }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      // ── 收集全部图片路径：file_path（单）与 file_paths（多）合并 ──────
      const paths = []
      if (typeof args.file_path === 'string' && args.file_path.trim()) paths.push(args.file_path.trim())
      if (Array.isArray(args.file_paths)) {
        for (const p of args.file_paths) {
          if (typeof p === 'string' && p.trim()) paths.push(p.trim())
        }
      }
      if (paths.length === 0) throw new Error('vision: provide file_path (single) or file_paths (multiple, up to 10)')
      const MAX_IMAGES = 10
      if (paths.length > MAX_IMAGES) throw new Error('vision: too many images (' + paths.length + '), max ' + MAX_IMAGES + ' per call')

      const attachments = ctx.get('attachments')
      if (!attachments) throw new Error('vision: no attachment service is mounted')

      // ── 逐张校验并持久化为附件引用 ──────────────────────────────────
      const refs = []
      for (const p of paths) {
        const dot = p.lastIndexOf('.')
        const ext = dot >= 0 ? p.slice(dot).toLowerCase() : ''
        const mediaType = IMAGE_EXTENSIONS[ext]
        if (!mediaType) throw new Error('vision: unsupported image format for "' + p + '" (PNG/JPEG/WebP/GIF only)')
        if (!attachments.imageLimits.mediaTypes.includes(mediaType)) {
          throw new Error('vision: ' + mediaType + ' images are not accepted by this deployment')
        }
        const target = await ctx.fs.resolve(p)
        const byteCap = Math.min(attachments.imageLimits.maxImageBytes, attachments.imageLimits.maxMessageImageBytes)
        const data = await ctx.fs.readBytes(target, exec.signal, byteCap)
        const ref = await attachments.saveImage({ data: data, mediaType: mediaType, name: baseName(p) })
        refs.push(ref)
      }

      const instruction =
        typeof args.instruction === 'string' && args.instruction.trim()
          ? args.instruction.trim()
          : refs.length === 1
            ? FALLBACK_INSTRUCTION
            : '按顺序逐张列出以下 ' + refs.length + ' 张图片中可见的文字、界面元素和异常提示（标注编号 1..' + refs.length + '），不要推测。'

      const candidates = await resolveCandidates()
      if (candidates.length === 0) throw new Error('vision: no visual model is configured; pick one in Settings → 视觉桥')
      const res = await callVisual(llm, candidates, lastGoodRef, instruction, refs, exec.signal)
      if (!res.ok) {
        throw new Error('vision: all visual models failed: ' + res.errors.join('; '))
      }
      return { text: res.text }
    },
  })
}