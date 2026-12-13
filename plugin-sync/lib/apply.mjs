// Writing side of 插件同步 (plugin-sync): turn a plan into the profile's
// package.json, then let pnpm rebuild the links. Shared by the settings route
// and the `scripts/sync-plugins.mjs` CLI so both do exactly the same thing.

import { execFile } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { REPO_ROOT, applyPlanToProfile, planActions, scanRepo } from './manifest.mjs'

const PNPM = join(homedir(), '.dsh', 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.cjs')
const BACKUP_DIR = join(homedir(), '.dsh', 'backups')

/** Run pnpm install inside the profile so a rewritten registration takes effect. */
export function runPnpm(profileDirPath) {
  if (!existsSync(PNPM)) {
    return Promise.resolve({ ok: false, output: `找不到 pnpm：${PNPM}（登记表已改，需要手动 pnpm install）` })
  }
  return new Promise((resolve) => {
    execFile(process.execPath, [PNPM, 'install'], {
      cwd: profileDirPath,
      encoding: 'utf8',
      timeout: 240_000,
      env: { ...process.env, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
    }, (error, stdout, stderr) => {
      const text = [stdout, stderr, error?.message].filter(Boolean).join('\n').trim()
      resolve({ ok: !error, output: text.slice(-2000) })
    })
  })
}

/**
 * Follow the list: install what is missing (this repo's plugins as links,
 * third-party ones by package name), switch on what should run, switch off what
 * should not. Never uninstalls anything.
 */
export async function applyToDisk({ rows, profileDir, repoRoot = REPO_ROOT, repo = scanRepo(), backupDir = BACKUP_DIR }) {
  const plan = planActions(rows)
  if (plan.total === 0) {
    return {
      ok: true,
      changed: [],
      skipped: plan.skipped,
      output: plan.skipped.length === 0 ? '已经和清单一致，没有要做的。' : '本机没有可自动执行的项；清单里有本机仓库没有的插件，先 git pull。',
    }
  }

  const pkgFile = join(profileDir, 'package.json')
  let pkg = null
  try {
    pkg = JSON.parse(readFileSync(pkgFile, 'utf8'))
  } catch (error) {
    return { ok: false, output: `读不了 profile 登记表：${String(error?.message ?? error)}` }
  }

  let backup = ''
  try {
    mkdirSync(backupDir, { recursive: true })
    backup = join(backupDir, `package.json.bak-${new Date().toISOString().replace(/[:.]/g, '-')}-plugin-sync`)
    copyFileSync(pkgFile, backup)
  } catch (error) {
    return { ok: false, output: `备份 profile 失败，已停止：${String(error?.message ?? error)}` }
  }

  const { pkg: next, changed, skipped } = applyPlanToProfile({ pkg, rows, repoRoot, repo })
  if (changed.length === 0) {
    return { ok: true, changed, skipped, backup, output: '没有可以自动执行的项。' }
  }

  try {
    writeFileSync(pkgFile, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  } catch (error) {
    return { ok: false, output: `写登记表失败：${String(error?.message ?? error)}` }
  }

  const pnpm = await runPnpm(profileDir)
  const label = { install: '装上', enable: '打开', disable: '关掉' }
  const lines = changed.map((item) => `- ${label[item.action] ?? item.action} ${item.target}`)
  for (const item of skipped) lines.push(`- 跳过 ${item.target}（${item.reason}）`)
  if (pnpm.ok) lines.push('依赖已就绪，重启 DSH 后生效。')
  else lines.push(`登记表已改，但 pnpm install 没成功：${pnpm.output.split('\n').pop()}`)
  return { ok: pnpm.ok, changed, skipped, backup, output: lines.join('\n') }
}