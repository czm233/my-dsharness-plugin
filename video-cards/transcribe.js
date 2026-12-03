// video-cards: 视频转写引擎。
//
// 一条链路：yt-dlp 取音频 → ffmpeg 压成 16k 单声道 mp3 → 超长切片 →
// 按设置里的渠道顺序调用 /audio/transcriptions（失败自动降级）→ 落缓存。
// 只依赖本机已有的 yt-dlp / ffmpeg，不额外装包；渠道都是 OpenAI 兼容协议。

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, statSync, writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { activeProviders } from './config.js'

export const LIMITS = {
  chunkSec: 45 * 60,
  chunkBytes: 45 * 1024 * 1024,
  maxDurationSec: 3 * 60 * 60,
}

const RUN_TIMEOUT_MS = 10 * 60 * 1000

/** 本机依赖：返回绝对路径或空串。 */
export function binaries() {
  return {
    ytdlp: which('yt-dlp'),
    ffmpeg: which('ffmpeg'),
    ffprobe: which('ffprobe'),
  }
}

function which(bin) {
  const dirs = String(process.env.PATH ?? '').split(':').filter(Boolean)
  for (const dir of dirs) {
    const candidate = join(dir, bin)
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
    } catch {
      /* 权限问题按不存在处理 */
    }
  }
  return ''
}

function runFile(file, args, { signal, timeoutMs = RUN_TIMEOUT_MS, cwd } = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, {
      cwd,
      signal,
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      encoding: 'utf8',
    }, (error, stdout, stderr) => {
      if (error) {
        const detail = String(stderr ?? '').trim().split('\n').slice(-3).join(' ')
        const wrapped = new Error(`${error.message}${detail === '' ? '' : `：${detail}`}`)
        wrapped.code = error.code
        reject(wrapped)
        return
      }
      resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
    })
  })
}

/** 缓存目录：按 video id 存一份纯文本，避免重复烧额度。 */
export function cacheDir() {
  return join(homedir(), '.dsh', 'storages', 'video-cards', 'transcripts')
}

function cacheKey({ platform = '', id = '', language = 'auto' }) {
  return `${platform}:${id}:${language}`
}

function cacheFile(key) {
  const hash = createHash('sha1').update(key).digest('hex')
  return join(cacheDir(), `${hash}.json`)
}

export function readCache(entry) {
  const file = cacheFile(cacheKey(entry))
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof parsed?.text === 'string' && parsed.text !== '') return parsed
  } catch {
    /* 没有缓存或缓存损坏都返回 null */
  }
  return null
}

function writeCache(entry, value) {
  const file = cacheFile(cacheKey(entry))
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({ ...value, at: new Date().toISOString() }, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  })
  chmodSync(file, 0o600)
}

/** yt-dlp 元信息：标题与秒数，失败不致命。 */
export async function fetchMetadata(url, deps, signal) {
  const out = { title: '', durationSec: 0 }
  if (deps.ytdlp === '') return out
  try {
    const { stdout } = await runFile(deps.ytdlp, [
      '--no-playlist', '--no-warnings', '--skip-download',
      '--print', '%(title)s\t%(duration)s', url,
    ], { signal, timeoutMs: 60_000 })
    const line = stdout.trim().split('\n').filter(Boolean).pop() ?? ''
    const [title, duration] = line.split('\t')
    if (typeof title === 'string' && title.trim() !== '') out.title = title.trim()
    const seconds = Number(duration)
    if (Number.isFinite(seconds) && seconds > 0) out.durationSec = Math.round(seconds)
  } catch {
    /* 拿不到元信息就靠 ffprobe */
  }
  return out
}

/** 下载最好的一条音轨；返回本地文件路径。 */
export async function downloadAudio(url, dir, deps, signal) {
  await runFile(deps.ytdlp, [
    '--no-playlist', '--no-warnings', '--no-progress', '--socket-timeout', '20',
    '-f', 'bestaudio/best', '-o', join(dir, 'src.%(ext)s'), url,
  ], { signal })
  const found = readdirSync(dir).filter((name) => name.startsWith('src.'))
  if (found.length === 0) throw new Error('yt-dlp 没有产出音频文件')
  return join(dir, found[0])
}

/** 统一压成 16k 单声道 32kbps mp3：1 小时约 14MB，稳在渠道体积限制内。 */
export async function convertAudio(input, dir, deps, signal) {
  const output = join(dir, 'audio.mp3')
  await runFile(deps.ffmpeg, [
    '-y', '-i', input, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '32k', output,
  ], { signal })
  if (!existsSync(output)) throw new Error('ffmpeg 没有产出 mp3')
  return output
}

export async function probeDuration(file, deps, signal) {
  try {
    const { stdout } = await runFile(deps.ffprobe, [
      '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file,
    ], { signal, timeoutMs: 60_000 })
    const seconds = Number(String(stdout).trim())
    return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : 0
  } catch {
    return 0
  }
}

/** 需要切几片：时长或体积任一项超限就切。 */
export function planChunks(durationSec, sizeBytes) {
  const byTime = Math.ceil((Number(durationSec) || 0) / LIMITS.chunkSec) || 1
  const bySize = Math.ceil((Number(sizeBytes) || 0) / LIMITS.chunkBytes) || 1
  return Math.max(1, byTime, bySize)
}

/** 切片：按总时长均分；mp3 直接 copy，不重编码。 */
export async function splitAudio(input, dir, count, durationSec, deps, signal) {
  if (count <= 1) return [input]
  const segmentTime = Math.max(60, Math.ceil((durationSec || LIMITS.chunkSec * count) / count))
  await runFile(deps.ffmpeg, [
    '-y', '-i', input, '-f', 'segment', '-segment_time', String(segmentTime),
    '-reset_timestamps', '1', '-c', 'copy', join(dir, 'part-%03d.mp3'),
  ], { signal })
  const parts = readdirSync(dir).filter((name) => name.startsWith('part-')).sort()
    .map((name) => join(dir, name))
  if (parts.length === 0) throw new Error('ffmpeg 切片失败')
  return parts
}

/** 兼容几种常见返回：OpenAI 的 {text}、Deepgram 的 results.channels[].alternatives[].transcript。 */
export function parseProviderResponse(json) {
  if (!json || typeof json !== 'object') return ''
  if (typeof json.text === 'string') return json.text.trim()
  if (typeof json.transcript === 'string') return json.transcript.trim()
  const alternative = json?.results?.channels?.[0]?.alternatives?.[0]?.transcript
  if (typeof alternative === 'string') return alternative.trim()
  if (typeof json?.data?.text === 'string') return json.data.text.trim()
  return ''
}

/** 调一个渠道的一段时间。 */
export async function callProvider(provider, buffer, language, { fetchImpl = fetch, signal, allowEmpty = false } = {}) {
  const form = new FormData()
  form.append('file', new Blob([buffer], { type: 'audio/mpeg' }), 'audio.mp3')
  form.append('model', provider.model)
  if (provider.sendLanguage && language !== 'auto') form.append('language', language)
  const endpoint = `${provider.baseUrl.replace(/\/+$/, '')}/audio/transcriptions`
  const timeout = AbortSignal.timeout(Math.max(30, provider.timeoutSec || 300) * 1000)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  let response
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { authorization: `Bearer ${provider.apiKey}` },
      body: form,
      signal: combined,
    })
  } catch (error) {
    throw new Error(`请求失败：${error?.name === 'TimeoutError' ? '超时' : String(error?.message ?? error)}`)
  }
  const raw = await response.text()
  if (!response.ok) throw new Error(`HTTP ${response.status}：${raw.slice(0, 200).replace(/\s+/g, ' ')}`)
  let json
  try {
    json = JSON.parse(raw)
  } catch {
    throw new Error(`返回不是 JSON：${raw.slice(0, 120)}`)
  }
  const text = parseProviderResponse(json)
  // 静音样本本来就不该有字：测试端点时允许空文本，真实转写仍然算失败。
  if (text === '' && allowEmpty !== true) throw new Error('返回文本为空')
  return text
}

/**
 * 按渠道顺序转写所有切片：一个渠道从头跑到尾，失败才换下一个。
 * 返回 { text, provider, attempts }。
 */
export async function callProviders(buffers, providers, { language = 'auto', signal, fetchImpl } = {}) {
  const attempts = []
  for (const provider of providers) {
    try {
      const texts = []
      for (const buffer of buffers) {
        if (signal?.aborted === true) throw new Error('已取消')
        texts.push(await callProvider(provider, buffer, language, { fetchImpl, signal }))
      }
      return { text: texts.join('\n').trim(), provider: provider.id, attempts }
    } catch (error) {
      attempts.push(`${provider.label || provider.id}：${String(error?.message ?? error)}`)
      if (signal?.aborted === true) throw error
    }
  }
  throw new Error(`全部转写渠道失败（${attempts.join('；')}）`)
}

/**
 * 完整转写一个视频。entry: {url, platform, id, title}
 * 返回 { text, provider, title, durationSec, cached, parts }。
 */
export async function transcribeVideo(entry, config, options = {}) {
  const language = options.language ?? config.language ?? 'auto'
  const refresh = options.refresh === true
  const signal = options.signal
  const fetchImpl = options.fetchImpl ?? fetch
  const deps = options.deps ?? binaries()

  if (config.enabled !== true) throw new Error('转写未启用：请先在 设置 › 视频转写 打开开关')
  const providers = activeProviders(config)
  if (providers.length === 0) {
    throw new Error('没有可用的转写渠道：请在 设置 › 视频转写 里填一个 API Key')
  }
  if (deps.ytdlp === '') throw new Error('找不到 yt-dlp，请先安装（brew install yt-dlp）')
  if (deps.ffmpeg === '') throw new Error('找不到 ffmpeg，请先安装（brew install ffmpeg）')

  const cacheEntry = { platform: entry.platform ?? '', id: entry.id ?? '', language }
  if (!refresh) {
    const cached = readCache(cacheEntry)
    if (cached !== null) {
      return {
        text: cached.text,
        provider: cached.provider ?? 'cache',
        title: cached.title ?? entry.title ?? '',
        durationSec: cached.durationSec ?? 0,
        cached: true,
        parts: cached.parts ?? 1,
      }
    }
  }

  const dir = mkdtempSync(join(tmpdir(), 'video-cards-'))
  try {
    const meta = await fetchMetadata(entry.url, deps, signal)
    const durationSec = meta.durationSec
    if (durationSec > LIMITS.maxDurationSec) {
      throw new Error(`视频超过 ${Math.round(LIMITS.maxDurationSec / 3600)} 小时，暂不支持整段转写`)
    }
    const source = await downloadAudio(entry.url, dir, deps, signal)
    const audio = await convertAudio(source, dir, deps, signal)
    const probed = durationSec > 0 ? durationSec : await probeDuration(audio, deps, signal)
    const size = statSync(audio).size
    if (probed > LIMITS.maxDurationSec) {
      throw new Error(`视频超过 ${Math.round(LIMITS.maxDurationSec / 3600)} 小时，暂不支持整段转写`)
    }
    const count = planChunks(probed, size)
    const parts = await splitAudio(audio, dir, count, probed, deps, signal)
    const buffers = parts.map((part) => readFileSync(part))
    const result = await callProviders(buffers, providers, { language, signal, fetchImpl })
    writeCache(cacheEntry, {
      text: result.text,
      provider: result.provider,
      title: meta.title || entry.title || '',
      durationSec: probed,
      parts,
    })
    return {
      text: result.text,
      provider: result.provider,
      title: meta.title || entry.title || '',
      durationSec: probed,
      cached: false,
      parts: parts.length,
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}