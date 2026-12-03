// vision-bridge: 插件自己的配置存储。
//
// 设置页写入 ~/.dsh/storages/vision-bridge.json；每次用到配置时现读，
// 所以页面里改完立即生效，不需要重启、不需要改 profile。
// 文件不存在时回落到 bundle 配置（cordis.patch.yml 里的 provider/model）。
//
// 启用策略不再读模型的 image 声明：DSH 用同一个声明当准入开关，
// 声明了才能把图粘进来，所以声明值无法区分"真能看图"和"只是放行"。
// 这里改用白名单 nativeModels（按模型 id 判断）：在名单里 → 原生读图；
// 不在名单里 → 图片交给视觉模型转述。

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** always = 全部走桥；listed = 白名单模型原生读图；off = 桥不插手。 */
export const STRATEGIES = ['always', 'listed', 'off']

const DEFAULT_STRATEGY = 'always'

/** 配置文件路径。 */
export function configPath() {
  return join(homedir(), '.dsh', 'storages', 'vision-bridge.json')
}

function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim() !== ''
}

/** 名单里的模型 id：去空、去重、保持顺序。 */
function normalizeList(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const out = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const id = item.trim()
    if (id === '' || seen.has(id.toLowerCase())) continue
    seen.add(id.toLowerCase())
    out.push(id)
  }
  return out
}

/** 归一化一份配置；非法字段丢弃，不抛错。 */
export function normalizeStored(raw, base) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const fallback = base && typeof base === 'object' ? base : {}
  const out = {}
  if (isNonEmptyString(source.provider) && isNonEmptyString(source.model)) {
    out.provider = source.provider.trim()
    out.model = source.model.trim()
  } else if (isNonEmptyString(fallback.provider) && isNonEmptyString(fallback.model)) {
    out.provider = fallback.provider.trim()
    out.model = fallback.model.trim()
  }
  // 旧版本写过 auto：等价于新的 listed。
  const rawStrategy = source.strategy === 'auto' ? 'listed' : source.strategy
  const strategy = STRATEGIES.includes(rawStrategy)
    ? rawStrategy
    : STRATEGIES.includes(fallback.strategy)
      ? fallback.strategy
      : DEFAULT_STRATEGY
  out.strategy = strategy
  out.nativeModels = Array.isArray(source.nativeModels)
    ? normalizeList(source.nativeModels)
    : Array.isArray(fallback.nativeModels)
      ? normalizeList(fallback.nativeModels)
      : []
  return out
}

/** 读当前配置；文件缺失或损坏时用 base 兜底。 */
export function readConfig(base) {
  let raw = null
  try {
    raw = JSON.parse(readFileSync(configPath(), 'utf8'))
  } catch {
    raw = null
  }
  return normalizeStored(raw, base)
}

/** 合并写入（只覆盖给出的字段），先写临时文件再改名，避免半截文件。 */
export function writeConfig(patch, base) {
  const current = readConfig(base)
  const next = normalizeStored({ ...current, ...(patch || {}) }, base)
  const target = configPath()
  mkdirSync(dirname(target), { recursive: true })
  const tmp = target + '.tmp'
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8')
  renameSync(tmp, target)
  return next
}