// vision-bridge: 插件自己的配置存储。
//
// 设置页写入 ~/.dsh/storages/vision-bridge.json；每次用到配置时现读，
// 所以页面里改完立即生效，不需要重启、不需要改 profile。
// 文件不存在时回落到 bundle 配置（cordis.patch.yml 里的 provider/model）。

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const STRATEGIES = ['always', 'auto', 'off']

const DEFAULT_STRATEGY = 'always'

/** 配置文件路径。 */
export function configPath() {
  return join(homedir(), '.dsh', 'storages', 'vision-bridge.json')
}

function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim() !== ''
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
  const strategy = STRATEGIES.includes(source.strategy)
    ? source.strategy
    : STRATEGIES.includes(fallback.strategy)
      ? fallback.strategy
      : DEFAULT_STRATEGY
  out.strategy = strategy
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