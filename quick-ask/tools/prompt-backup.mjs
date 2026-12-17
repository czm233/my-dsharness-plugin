#!/usr/bin/env node
/**
 * Snapshot every current quick-ask default prompt (answer / session / suggest / quiz).
 *
 * Usage:
 *   node quick-ask/tools/prompt-backup.mjs <label> [note...]
 *
 * Writes quick-ask/prompt-backups/NNN-<label>.json and never overwrites an
 * existing snapshot. The prompt texts come from the live PROMPT_DEFAULTS export
 * so they cannot drift from index.js.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { PROMPT_DEFAULTS } from '../index.js'

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const backupDir = path.join(pkgDir, 'prompt-backups')
const args = process.argv.slice(2)
const label = (args.shift() ?? '').trim()
if (label === '' || /[^\w.\u4e00-\u9fff-]/.test(label)) {
  console.error('usage: node quick-ask/tools/prompt-backup.mjs <label> [note...]')
  console.error('label: letters, digits, _, -, ., or Chinese; no slashes/spaces')
  process.exit(2)
}
const note = args.join(' ').trim()
fs.mkdirSync(backupDir, { recursive: true })

const existing = fs.readdirSync(backupDir).filter((name) => /^\d{3}-.+\.json$/.test(name)).sort()
let seq = 0
if (existing.length > 0) {
  for (const name of existing) seq = Math.max(seq, Number(name.slice(0, 3)))
  seq += 1
}
const fileName = `${String(seq).padStart(3, '0')}-${label}.json`
const filePath = path.join(backupDir, fileName)

let commit = ''
try {
  commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: pkgDir, encoding: 'utf8' }).trim()
} catch {}

const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'))
const snapshot = {
  seq,
  label,
  version: pkg.version,
  takenAt: new Date().toISOString(),
  commit,
  note,
  prompts: PROMPT_DEFAULTS,
}
fs.writeFileSync(filePath, `${JSON.stringify(snapshot, null, 2)}\n`, { flag: 'wx' })
console.log(path.relative(process.cwd(), filePath) || filePath)
