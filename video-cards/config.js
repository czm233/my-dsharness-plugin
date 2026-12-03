// video-cards: 视频转写的配置存储。
//
// 设置页写入 ~/.dsh/storages/video-cards.json；每次转写时现读，改完即生效。
// 文件权限 0600：里面有各渠道的 API Key，不能给同机其他用户读。
// 渠道是固定的三条（硅基流动 / DeepInfra / 自定义 OpenAI 兼容端点），
// 数组顺序就是降级顺序；启用但没配 Key 的渠道在运行时直接跳过。

import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const LANGUAGES = ['auto', 'zh', 'en']

export const DEFAULT_PROVIDERS = [
  {
    id: 'siliconflow',
    label: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'FunAudioLLM/SenseVoiceSmall',
    enabled: true,
    apiKey: '',
    timeoutSec: 300,
    sendLanguage: false,
  },
  {
    id: 'deepinfra',
    label: 'DeepInfra',
    baseUrl: 'https://api.deepinfra.com/v1/openai',
    model: 'openai/whisper-large-v3-turbo',
    enabled: true,
    apiKey: '',
    timeoutSec: 300,
    sendLanguage: true,
  },
  {
    id: 'custom',
    label: '自定义',
    baseUrl: '',
    model: '',
    enabled: false,
    apiKey: '',
    timeoutSec: 300,
    sendLanguage: true,
  },
]

const PROVIDER_IDS = DEFAULT_PROVIDERS.map((provider) => provider.id)

const DEFAULTS = {
  enabled: false,
  autoTranscribe: true,
  maxVideos: 2,
  maxChars: 8000,
  language: 'auto',
  returnText: true,
  providers: DEFAULT_PROVIDERS,
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== ''
}

function clampInt(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isSafeInteger(number)) return fallback
  return Math.min(max, Math.max(min, number))
}

function normaliseWhitespace(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/** 一条渠道：字段非法就回落到默认值，绝不因为一条坏配置让整个设置页打不开。 */
function normaliseProvider(raw, fallback) {
  const source = isPlainObject(raw) ? raw : {}
  const base = isPlainObject(fallback) ? fallback : {}
  const baseUrl = normaliseWhitespace(source.baseUrl)
  const model = normaliseWhitespace(source.model)
  const apiKey = typeof source.apiKey === 'string' ? source.apiKey.trim() : ''
  const timeoutSec = clampInt(source.timeoutSec, base.timeoutSec ?? 300, 30, 900)
  return {
    id: base.id,
    label: base.label,
    baseUrl: baseUrl === '' ? (base.baseUrl ?? '') : baseUrl.replace(/\/+$/, ''),
    model: model === '' ? (base.model ?? '') : model,
    enabled: typeof source.enabled === 'boolean' ? source.enabled : base.enabled === true,
    apiKey,
    timeoutSec,
    sendLanguage: typeof source.sendLanguage === 'boolean' ? source.sendLanguage : base.sendLanguage === true,
  }
}

/** 渠道数组：固定三条、按 id 对齐；数组顺序即降级顺序，其余 id 忽略。 */
function normaliseProviders(raw) {
  const list = Array.isArray(raw) ? raw : []
  const byId = new Map()
  for (const entry of list) {
    if (isPlainObject(entry) && PROVIDER_IDS.includes(entry.id)) byId.set(entry.id, entry)
  }
  const ordered = []
  for (const entry of list) {
    if (isPlainObject(entry) && PROVIDER_IDS.includes(entry.id) && !ordered.includes(entry.id)) {
      ordered.push(entry.id)
    }
  }
  for (const id of PROVIDER_IDS) {
    if (!ordered.includes(id)) ordered.push(id)
  }
  return ordered.map((id) => normaliseProvider(
    byId.get(id),
    DEFAULT_PROVIDERS.find((provider) => provider.id === id),
  ))
}

/** 读一份配置：坏字段丢弃、缺字段补默认。 */
export function normalizeConfig(raw, base = DEFAULTS) {
  const source = isPlainObject(raw) ? raw : {}
  const fallback = isPlainObject(base) ? base : DEFAULTS
  return {
    enabled: typeof source.enabled === 'boolean' ? source.enabled : fallback.enabled === true,
    autoTranscribe: typeof source.autoTranscribe === 'boolean'
      ? source.autoTranscribe
      : fallback.autoTranscribe !== false,
    maxVideos: clampInt(source.maxVideos, fallback.maxVideos ?? 2, 0, 10),
    maxChars: clampInt(source.maxChars, fallback.maxChars ?? 8000, 1000, 40000),
    language: LANGUAGES.includes(source.language)
      ? source.language
      : (LANGUAGES.includes(fallback.language) ? fallback.language : 'auto'),
    returnText: typeof source.returnText === 'boolean' ? source.returnText : fallback.returnText !== false,
    providers: normaliseProviders(source.providers ?? fallback.providers),
  }
}

export function configPath() {
  return join(homedir(), '.dsh', 'storages', 'video-cards.json')
}

/** 当前配置；文件缺失或损坏时用默认值。 */
export function readConfig() {
  let raw = null
  try {
    raw = JSON.parse(readFileSync(configPath(), 'utf8'))
  } catch {
    raw = null
  }
  return normalizeConfig(raw)
}

/**
 * 合并写入：只覆盖给出的字段。
 * apiKey 省略或空串 = 保留原 Key；clearKey: true = 删除该渠道的 Key。
 * 返回写入后的完整配置（含明文 Key，仅供宿主内部使用）。
 */
export function writeConfig(patch) {
  const current = readConfig()
  const source = isPlainObject(patch) ? patch : {}
  const next = { ...current, ...source }

  if (Array.isArray(source.providers)) {
    const currentById = new Map(current.providers.map((provider) => [provider.id, provider]))
    const incoming = new Map()
    for (const entry of source.providers) {
      if (isPlainObject(entry) && PROVIDER_IDS.includes(entry.id) && !incoming.has(entry.id)) {
        incoming.set(entry.id, entry)
      }
    }
    // 三条渠道都给了 = 用户调了顺序，按数组顺序写；
    // 只给了一部分 = 局部更新，保持现有顺序，别把渠道顺序打乱。
    const full = incoming.size === PROVIDER_IDS.length
    const order = full
      ? [...incoming.keys()]
      : [
          ...current.providers.map((provider) => provider.id),
          ...[...incoming.keys()].filter((id) => !currentById.has(id)),
        ]
    next.providers = order.map((id) => {
      const entry = incoming.get(id) ?? {}
      const existing = currentById.get(id) ?? {}
      const key = entry.clearKey === true
        ? ''
        : (typeof entry.apiKey === 'string' && entry.apiKey.trim() !== ''
            ? entry.apiKey.trim()
            : (existing.apiKey ?? ''))
      return { ...existing, ...entry, apiKey: key }
    })
  }

  const normalized = normalizeConfig(next)
  const target = configPath()
  mkdirSync(dirname(target), { recursive: true })
  const tmp = `${target}.tmp`
  writeFileSync(tmp, JSON.stringify(normalized, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, target)
  return normalized
}

/** 只露出末四位，设置页回显用；明文 Key 永不出宿主。 */
export function maskKey(key) {
  const value = typeof key === 'string' ? key : ''
  if (value === '') return ''
  return value.length <= 4 ? '••••' : `••••${value.slice(-4)}`
}

/** 发给设置页的配置：去掉明文 Key，只给 hasKey / keyHint。 */
export function publicConfig(config) {
  const cfg = normalizeConfig(config)
  return {
    ...cfg,
    providers: cfg.providers.map(({ apiKey, ...rest }) => ({
      ...rest,
      hasKey: apiKey !== '',
      keyHint: maskKey(apiKey),
    })),
  }
}

/** 运行时选中的渠道：启用 + 有 Key + 有地址和模型，按顺序。 */
export function activeProviders(config) {
  return normalizeConfig(config).providers.filter((provider) => (
    provider.enabled
    && provider.baseUrl !== ''
    && provider.model !== ''
    && provider.apiKey !== ''
  ))
}