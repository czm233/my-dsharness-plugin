/**
 * Host half of Business Flows (业务流程) — snapshot × template × schedule.
 *
 * Three layers:
 *   1. Snapshot — a markdown file in the user's Obsidian vault
 *      (<vault>/business-flows/<project>/). Collected from a turn with one
 *      click, or produced by running a template. Editable in place.
 *   2. Template — a reusable instruction distilled from a snapshot, stored in
 *      <vault>/business-flows/templates/. Templates are global (every project
 *      shares them); running one appends another version to that project.
 *   3. Schedule — a per-(project × template) timer. Ticks inside the host
 *      process: a run only happens when the project changed (new commit or
 *      dirty working tree), the previous run is finished, and the due time has
 *      passed.
 *
 * Running a template creates an ordinary session under the project directory
 * (via the host's sessionController), sends one prompt, waits for idle, and
 * reads the answer out of the session log; the markdown between the
 * <<<BFC-SNAPSHOT>>> markers becomes the new version. Nothing is scraped from
 * the DOM and no project file is modified by the run.
 *
 * RPC actions (client → host, /api/business-flows/rpc):
 *   list        { sessionId }                              → { snapshots, templates }
 *   snapshot    { sessionId, id }                          → { snapshot }
 *   create      { sessionId }                              → { snapshot }
 *   collect     { sessionId, turn | messageId, snapshotId? | title? }
 *                                                          → { snapshot, duplicate? , appended? }
 *   save        { sessionId, id, body }                     → { snapshot }
 *   rename      { sessionId, id, title }                    → { snapshot }
 *   remove      { sessionId, id }                           → { removed: true }
 *   upload      { sessionId, id, name, dataBase64 }         → { name }
 *   assets      { sessionId, id, names }                    → { images }
 *   openPath    { sessionId, path }                         → { opened: true }
 *   template    { sessionId, id }                           → { template }
 *   saveTemplate{ sessionId, id, name?, prompt? }           → { template }
 *   removeTemplate { sessionId, id }                        → { removed: true }
 *   distill     { sessionId, id }                           → { template }        (AI)
 *   run         { sessionId, templateId }                   → { started: true }   (AI)
 *   runState    { sessionId }                               → { running, last }
 *   schedule    { sessionId, templateId, mode, everySeconds?, rrule?, enabled? }
 *                                                          → { schedule }
 *   diff        { sessionId, a, b }                         → { lines }
 * GET /api/business-flows/asset?flow=<id>&name=<file> serves note images.
 */

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'

const ROUTE = '/api/business-flows/rpc'
const ASSET_ROUTE = '/api/business-flows/asset'
const LIMITS = {
  titleMax: 60,
  nameMax: 40,
  questionMax: 20000,
  answerMax: 120000,
  bodyMax: 512 * 1024,
  promptMax: 64 * 1024,
  uploadMax: 12 * 1024 * 1024,
  flowsMax: 400,
  versionsMax: 200,
  runTimeoutMs: 10 * 60 * 1000,
  idlePollMs: 700,
}
const ASSET_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }

/** Marker line carried by every template-produced snapshot. */
const SNAP_MARKER = /^<!--bfc tpl=([a-z0-9-]+) ver=(\d+) trigger=([a-z]+) at=([0-9T:.-]+Z?) -->\s*$/
/** Section marker written by collect (session + turn). */
const SECTION_MARKER = /<!--bfc s=([^ ]+) t=(\d+)-->/
const SNAP_OPEN = '<<<BFC-SNAPSHOT>>>'
const SNAP_CLOSE = '<<<BFC-END>>>'
const TPL_OPEN = '<<<BFC-TEMPLATE>>>'
const TPL_CLOSE = '<<<BFC-END>>>'

const STORAGE_DIR = 'business-flows'
const TEMPLATES_DIR = 'templates'
const INDEX_FILE = '.bfc-index.json'
const SHELF_MARKER = '.bfc-workspace'

function dshHome() {
  const raw = process.env.DSH_HOME && process.env.DSH_HOME.trim() !== '' ? process.env.DSH_HOME.trim() : ''
  return raw !== '' ? raw : path.join(os.homedir(), '.dsh')
}

function sessionsRoot() {
  return path.join(dshHome(), 'sessions')
}

function legacyRoot() {
  return path.join(dshHome(), 'storages', STORAGE_DIR)
}

/** Obsidian's own bookkeeping file: tells us which vault the user has open. */
function obsidianConfigPath() {
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'obsidian', 'obsidian.json')
  }
  if (process.platform === 'win32') {
    const appData = typeof process.env.APPDATA === 'string' && process.env.APPDATA.trim() !== ''
      ? process.env.APPDATA
      : path.join(os.homedir(), 'AppData', 'Roaming')
    return path.join(appData, 'obsidian', 'obsidian.json')
  }
  return path.join(os.homedir(), '.config', 'obsidian', 'obsidian.json')
}

/**
 * Root of the vault to write into: BUSINESS_FLOWS_VAULT when set, otherwise
 * the vault Obsidian currently has open, otherwise the most recently used
 * one. '' means no vault could be found.
 */
function obsidianVault() {
  const explicit = String(process.env.BUSINESS_FLOWS_VAULT ?? '').trim()
  if (explicit !== '') return explicit
  let config = null
  try {
    config = JSON.parse(fs.readFileSync(obsidianConfigPath(), 'utf8'))
  } catch {
    return ''
  }
  const vaults = config !== null && typeof config === 'object' && config.vaults !== null && typeof config.vaults === 'object'
    ? Object.values(config.vaults)
    : []
  const usable = vaults
    .filter(entry => entry !== null && typeof entry === 'object' && typeof entry.path === 'string' && entry.path.trim() !== '')
    .filter(entry => fs.existsSync(entry.path))
    .sort((a, b) => Number(b.ts ?? 0) - Number(a.ts ?? 0))
  if (usable.length === 0) return ''
  const open = usable.find(entry => entry.open === true)
  return (open ?? usable[0]).path
}

function shelvesRoot() {
  const vault = obsidianVault()
  if (vault === '') {
    throw new Error('未找到 Obsidian 库：请先在 Obsidian 打开一个库，或设置 BUSINESS_FLOWS_VAULT 指向库目录')
  }
  return path.join(vault, STORAGE_DIR)
}

function templatesRoot() {
  return path.join(shelvesRoot(), TEMPLATES_DIR)
}

/** Safe folder name from a project path; '' when nothing usable is left. */
function folderNameFromCwd(cwd) {
  if (typeof cwd !== 'string' || cwd.trim() === '') return ''
  const base = path.basename(path.resolve(cwd)).replace(/[\0/\\:*?"<>|]+/g, '-').replace(/^\.+/, '').trim()
  return base.slice(0, 80)
}

/** Fallback name when the project path is unknown: the encoded key itself. */
function folderNameFromKey(wsKey) {
  const raw = String(wsKey ?? '')
  const body = raw.startsWith('--') && raw.endsWith('--') && raw.length > 4 ? raw.slice(2, -2) : raw
  const name = body.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '')
  return (name !== '' ? name : 'workspace').slice(0, 80)
}

function shortHash(text) {
  let hash = 2166136261
  for (const char of String(text)) {
    hash ^= char.codePointAt(0)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return hash.toString(36).slice(0, 6)
}

/** Find an already claimed shelf by its workspace marker (name may differ). */
function shelfByMarker(wsKey) {
  const root = shelvesRoot()
  let names
  try {
    names = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return null
  }
  for (const entry of names) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    try {
      if (fs.readFileSync(path.join(root, entry.name, SHELF_MARKER), 'utf8').trim() === wsKey) {
        return path.join(root, entry.name)
      }
    } catch {
      /* not our folder */
    }
  }
  return null
}

/**
 * Directory of one workspace inside the vault. The marker file records which
 * workspace key owns the folder, so two projects with the same basename never
 * silently share a shelf. Name comes from the project path when known.
 */
function shelfDirFor(wsKey, cwd) {
  const existing = shelfByMarker(wsKey)
  if (existing !== null) return existing
  const root = shelvesRoot()
  const preferred = folderNameFromCwd(cwd) || folderNameFromKey(wsKey)
  let dir = path.join(root, preferred)
  if (fs.existsSync(dir)) dir = path.join(root, `${preferred}-${shortHash(wsKey)}`)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, SHELF_MARKER), wsKey, 'utf8')
  return dir
}

/** Move one file/folder, falling back to copy when rename crosses volumes. */
async function moveEntry(from, to) {
  try {
    await fsp.rename(from, to)
    return
  } catch (error) {
    if (error?.code !== 'EXDEV') throw error
  }
  await fsp.cp(from, to, { recursive: true, errorOnExist: true, force: false })
  await fsp.rm(from, { recursive: true, force: true })
}

/** Merge a legacy shelf into its vault folder, keeping both sides on conflicts. */
async function mergeShelf(from, to) {
  await fsp.mkdir(to, { recursive: true })
  for (const child of await fsp.readdir(from)) {
    const target = path.join(to, child)
    if (!fs.existsSync(target)) {
      await moveEntry(path.join(from, child), target)
      continue
    }
    await moveEntry(path.join(from, child), path.join(to, `${child}.legacy-${Date.now().toString(36)}`))
  }
  await fsp.rm(from, { recursive: true, force: true })
}

/**
 * One-time migration of 0.4.x data (~/.dsh/storages/business-flows/<key>/)
 * into the vault. Idempotent.
 */
async function migrateLegacyShelves(readCwd) {
  const root = legacyRoot()
  let entries
  try {
    entries = await fsp.readdir(root, { withFileTypes: true })
  } catch {
    return { moved: [] }
  }
  const moved = []
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('--')) continue
    const from = path.join(root, entry.name)
    const cwd = typeof readCwd === 'function' ? await readCwd(entry.name).catch(() => '') : ''
    const to = shelfDirFor(entry.name, cwd)
    if (path.resolve(from) === path.resolve(to)) continue
    if (fs.existsSync(to) && (await fsp.readdir(to)).length > 0) await mergeShelf(from, to)
    else await moveEntry(from, to)
    await fsp.rename(path.join(to, 'index.json'), path.join(to, INDEX_FILE)).catch(() => {})
    moved.push({ from, to })
  }
  try {
    if ((await fsp.readdir(root)).length === 0) await fsp.rm(root, { recursive: true, force: true })
  } catch {
    /* legacy root already gone */
  }
  return { moved }
}

/**
 * One pass per process: move 0.4.x data into the vault, then bring every shelf
 * to the title-based file naming.
 */
async function prepareShelves(readCwd) {
  const report = await migrateLegacyShelves(readCwd)
  let root
  try {
    root = shelvesRoot()
  } catch {
    return report
  }
  let dirs
  try {
    dirs = await fsp.readdir(root, { withFileTypes: true })
  } catch {
    return report
  }
  for (const dir of dirs) {
    if (!dir.isDirectory() || dir.name.startsWith('.') || dir.name === TEMPLATES_DIR) continue
    await normalizeShelf(path.join(root, dir.name))
  }
  return report
}

let shelvesReady = null
/** Memoized: every storage call first makes sure the shelves are ready. */
function ensureShelves(readCwd) {
  if (shelvesReady === null) {
    shelvesReady = prepareShelves(readCwd).catch((error) => {
      shelvesReady = null
      throw error
    })
  }
  return shelvesReady
}

function sanitizeSessionId(raw) {
  const id = String(raw ?? '').trim()
  return /^[\w][\w.-]{0,99}$/.test(id) ? id : ''
}

function sanitizeFlowId(raw) {
  const id = String(raw ?? '').trim()
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(id) ? id : ''
}

function sanitizeTitle(raw) {
  const title = String(raw ?? '').replace(/\s+/g, ' ').trim()
  return title.slice(0, LIMITS.titleMax)
}

function mintFlowId() {
  return sanitizeFlowId(`f-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`) || `f-${Date.now().toString(36)}`
}

function mintTemplateId() {
  return sanitizeFlowId(`t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`) || `t-${Date.now().toString(36)}`
}

/**
 * Default note title: the creation timestamp itself (YYYY-MM-DD HH:mm:ss), so
 * a new note never waits for the user to type a name; same-second collisions
 * get a counter suffix.
 */
function defaultTitle(now = Date.now(), takenTitles = new Set()) {
  const d = new Date(now)
  const pad = (n) => String(n).padStart(2, '0')
  const base = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  if (!takenTitles.has(base)) return base
  let n = 2
  while (takenTitles.has(`${base} (${n})`)) n += 1
  return `${base} (${n})`
}

/**
 * Resolve the workspace key of a session from the session-store layout:
 * ~/.dsh/sessions/<encoded-workspace>/session-<id>/…
 */
function workspaceKeyFor(sessionId) {
  const raw = String(sessionId ?? '').trim()
  if (raw === '') return ''
  const bare = raw.startsWith('session-') ? raw.slice('session-'.length) : raw
  const candidates = [...new Set([raw, bare, `session-${bare}`])]
  const root = sessionsRoot()
  let entries
  try {
    entries = fs.readdirSync(root)
  } catch {
    return ''
  }
  for (const entry of entries) {
    if (!(entry.startsWith('--') && entry.endsWith('--'))) continue
    for (const candidate of candidates) {
      try {
        fs.accessSync(path.join(root, entry, candidate))
        return entry
      } catch {
        /* not in this workspace */
      }
    }
  }
  return ''
}

function pad2(n) {
  return String(n).padStart(2, '0')
}

/** `YYYY-MM-DD HHmm` — sortable prefix carried by every note file name. */
function dateStamp(ms) {
  const d = new Date(Number(ms))
  if (!Number.isFinite(d.getTime())) return ''
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}${pad2(d.getMinutes())}`
}

const STAMP_TITLE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?( \(\d+\))?$/

function sanitizeFileNamePart(text) {
  return String(text ?? '')
    .replace(/[\0-\x1f/\\:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 60)
    .trim()
}

/** Base file name of a note, without `.md`: `2026-11-16 1747 登录流程`. */
function fileNameBase(title, at) {
  const raw = String(title ?? '').trim()
  if (STAMP_TITLE.test(raw)) {
    // A bare timestamp title becomes `YYYY-MM-DD HHmm` (seconds and suffixes dropped).
    const hit = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/.exec(raw)
    if (hit !== null) return `${hit[1]}-${hit[2]}-${hit[3]} ${hit[4]}${hit[5]}`
  }
  const clean = sanitizeFileNamePart(raw)
  const ms = Number(at) > 946684800000 ? Number(at) : Date.now()
  const stamp = dateStamp(ms)
  return clean === '' ? stamp : `${stamp} ${clean}`
}

/** Title shown in a shelf: the date prefix of our own file names is dropped. */
function titleFromFileName(base) {
  const match = /^\d{4}-\d{2}-\d{2} \d{4} (.+)$/.exec(String(base ?? ''))
  return (match === null ? String(base ?? '') : match[1]).trim()
}

function fileOf(meta) {
  const name = typeof meta?.file === 'string' ? path.basename(meta.file) : ''
  return name !== '' ? name : `${sanitizeFlowId(meta?.id)}.md`
}

function notePath(wsDir, meta) {
  return path.join(wsDir, fileOf(meta))
}

function notePathById(wsDir, id) {
  return path.join(wsDir, `${sanitizeFlowId(id)}.md`)
}

function assetsDir(wsDir, id) {
  return path.join(wsDir, `${sanitizeFlowId(id)}.assets`)
}

function fileExists(target) {
  try {
    fs.accessSync(target)
    return true
  } catch {
    return false
  }
}

async function readBody(wsDir, meta) {
  try {
    return await fsp.readFile(notePath(wsDir, meta), 'utf8')
  } catch {
    return null
  }
}

async function writeBody(wsDir, meta, body) {
  await fsp.mkdir(wsDir, { recursive: true })
  await fsp.writeFile(notePath(wsDir, meta), String(body ?? ''), 'utf8')
}

/** Free `<base>.md` in the shelf; collisions get ` (2)`, ` (3)`… */
async function uniqueNoteFile(wsDir, base, keep) {
  const stem = String(base ?? '').trim() === '' ? dateStamp(Date.now()) : String(base).trim()
  let candidate = `${stem}.md`
  let n = 2
  while (candidate !== keep && fileExists(path.join(wsDir, candidate))) {
    candidate = `${stem} (${n}).md`
    n += 1
  }
  return candidate
}

/**
 * One-time migration: legacy 0.1 notes stored entries as structured JSON.
 * Fold them into a markdown body, write the .md, drop the .json.
 */
async function migrateLegacyJson(wsDir, id, legacy) {
  if (legacy === null || typeof legacy !== 'object' || !Array.isArray(legacy.entries)) return null
  const sections = legacy.entries.map((entry) => {
    if (entry === null || typeof entry !== 'object') return ''
    const at = new Date(Number(entry.at ?? 0))
    const stamp = Number.isFinite(at.getTime())
      ? `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())} ${pad2(at.getHours())}:${pad2(at.getMinutes())}`
      : ''
    const question = String(entry.question ?? '').slice(0, LIMITS.questionMax)
    const answer = String(entry.answer ?? '').slice(0, LIMITS.answerMax)
    const marker = entry.sessionId !== undefined && entry.turn !== undefined
      ? ` <!--bfc s=${String(entry.sessionId).replace(/--/g, '')} t=${Number(entry.turn)}-->`
      : ''
    const quoted = question !== '' ? `> ${question.replace(/\n+/g, '\n> ')}\n\n` : ''
    return `## ${stamp}${marker}\n\n${quoted}${answer}\n`
  })
  const body = sections.filter(Boolean).join('\n')
  await fsp.mkdir(wsDir, { recursive: true })
  await fsp.writeFile(notePathById(wsDir, id), body, 'utf8')
  await fsp.rm(path.join(wsDir, `${sanitizeFlowId(id)}.json`), { force: true })
  return body
}

async function readNote(wsDir, meta) {
  const flowId = sanitizeFlowId(meta?.id)
  if (flowId === '') return null
  let file = fileOf(meta)
  let body = null
  if (file.endsWith('.json')) {
    try {
      const legacy = JSON.parse(await fsp.readFile(path.join(wsDir, file), 'utf8'))
      body = await migrateLegacyJson(wsDir, flowId, legacy)
      if (body !== null) {
        const next = await uniqueNoteFile(wsDir, fileNameBase(meta.title, Number(meta.createdAt)), `${flowId}.md`)
        if (next !== `${flowId}.md`) await fsp.rename(notePathById(wsDir, flowId), path.join(wsDir, next))
        file = next
      }
    } catch {
      body = null
    }
  } else {
    body = await readBody(wsDir, meta)
  }
  if (body === null) return null
  return { ...meta, file, body }
}

async function readIndex(wsDir) {
  for (const name of [INDEX_FILE, 'index.json']) {
    try {
      const raw = await fsp.readFile(path.join(wsDir, name), 'utf8')
      const index = JSON.parse(raw)
      if (index !== null && typeof index === 'object' && Array.isArray(index.flows)) {
        const shaped = {
          workspace: typeof index.workspace === 'string' ? index.workspace : '',
          flows: index.flows,
          runs: index.runs !== null && typeof index.runs === 'object' && !Array.isArray(index.runs) ? index.runs : {},
        }
        if (name !== INDEX_FILE) await writeIndex(wsDir, shaped).catch(() => {})
        return shaped
      }
    } catch {
      /* missing or corrupt → try next / rebuild below */
    }
  }
  return null
}

async function writeIndex(wsDir, index) {
  const shaped = {
    workspace: typeof index?.workspace === 'string' ? index.workspace : '',
    flows: Array.isArray(index?.flows) ? index.flows : [],
    runs: index?.runs !== null && typeof index?.runs === 'object' && !Array.isArray(index?.runs) ? index.runs : {},
  }
  await fsp.mkdir(wsDir, { recursive: true })
  await fsp.writeFile(path.join(wsDir, INDEX_FILE), JSON.stringify(shaped, null, 2), 'utf8')
  await fsp.rm(path.join(wsDir, 'index.json'), { force: true })
  return shaped
}

/** Title/creation time stored inside a 0.1 structured note, if readable. */
async function readLegacyJsonMeta(target) {
  try {
    const legacy = JSON.parse(await fsp.readFile(target, 'utf8'))
    if (legacy === null || typeof legacy !== 'object' || !Array.isArray(legacy.entries)) return null
    const title = typeof legacy.title === 'string' ? legacy.title.trim() : ''
    return { title, createdAt: Number(legacy.createdAt) > 0 ? Number(legacy.createdAt) : 0 }
  } catch {
    return null
  }
}

/** Drop the bookkeeping marker line a template-produced snapshot starts with. */
function stripMarkerLine(body) {
  const text = String(body ?? '')
  const lines = text.split('\n')
  if (lines.length > 0 && SNAP_MARKER.test(lines[0].trim())) return lines.slice(1).join('\n').replace(/^\n/, '')
  return text
}

/** Parse the version marker a template-produced snapshot carries on line 1. */
function parseMarker(body) {
  const first = String(body ?? '').split('\n', 1)[0] ?? ''
  const hit = SNAP_MARKER.exec(first.trim())
  if (hit === null) return null
  return { templateId: hit[1], version: Number(hit[2]), trigger: hit[3], at: hit[4] }
}

/** Notes of one workspace: files on disk are the truth, the index keeps titles. */
async function listFlows(wsDir) {
  let names
  try {
    names = await fsp.readdir(wsDir)
  } catch {
    return []
  }
  const files = names.filter(name => !name.startsWith('.')
    && (name.endsWith('.md') || (name.endsWith('.json') && name !== 'index.json' && name !== INDEX_FILE)))
  const index = await readIndex(wsDir)
  const stored = (index?.flows ?? []).filter(meta => meta !== null && typeof meta === 'object' && sanitizeFlowId(meta.id) !== '')
  const byFile = new Map()
  for (const meta of stored) {
    let key = fileOf(meta)
    if (typeof meta.file !== 'string') {
      if (files.includes(`${meta.id}.md`)) key = `${meta.id}.md`
      else if (files.includes(`${meta.id}.json`)) key = `${meta.id}.json`
    }
    byFile.set(key, meta)
  }
  const metas = []
  for (const name of files) {
    const stat = await fsp.stat(path.join(wsDir, name)).catch(() => null)
    if (stat === null) continue
    let meta = byFile.get(name)
    byFile.delete(name)
    if (meta === undefined) {
      const base = name.slice(0, name.lastIndexOf('.'))
      const id = name.endsWith('.json') ? (sanitizeFlowId(base) || mintFlowId()) : mintFlowId()
      let title = name.endsWith('.json') ? base : titleFromFileName(base)
      let createdAt = stat.birthtimeMs || stat.mtimeMs
      if (name.endsWith('.json')) {
        const legacy = await readLegacyJsonMeta(path.join(wsDir, name))
        if (legacy !== null) {
          if (legacy.title !== '') title = legacy.title
          if (legacy.createdAt > 0) createdAt = legacy.createdAt
        }
      }
      meta = { id, title, createdAt, file: name }
    }
    metas.push({
      id: meta.id,
      title: String(meta.title ?? meta.id),
      createdAt: Number(meta.createdAt) || stat.birthtimeMs || stat.mtimeMs,
      updatedAt: stat.mtimeMs,
      file: name,
    })
  }
  metas.sort((a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0))
  const fingerprint = list => JSON.stringify(list.map(meta => [meta.id, meta.title, meta.file, Math.round(meta.createdAt), Math.round(meta.updatedAt)]))
  if (fingerprint(metas) !== fingerprint(index?.flows ?? [])) {
    await writeIndex(wsDir, { workspace: index?.workspace ?? '', flows: metas, runs: index?.runs ?? {} }).catch(() => {})
  }
  return metas
}

/**
 * Bring one shelf in line with the file-naming scheme: convert 0.1 JSON notes,
 * rename id-named .md files after their titles, and adopt markdown files the
 * user dropped into the folder from Obsidian.
 */
async function normalizeShelf(dir) {
  let names
  try {
    names = await fsp.readdir(dir)
  } catch {
    return
  }
  const index = await readIndex(dir)
  const metas = (index?.flows ?? []).filter(meta => meta !== null && typeof meta === 'object' && sanitizeFlowId(meta.id) !== '')
  let changed = false

  for (const name of names) {
    if (!name.endsWith('.json') || name.startsWith('.') || name === 'index.json' || name === INDEX_FILE) continue
    const id = sanitizeFlowId(name.slice(0, -'.json'.length))
    if (id === '') continue
    try {
      const legacy = JSON.parse(await fsp.readFile(path.join(dir, name), 'utf8'))
      if (await migrateLegacyJson(dir, id, legacy) !== null) {
        if (!metas.some(meta => meta.id === id)) {
          metas.push({
            id,
            title: String(legacy.title ?? '').trim() || id,
            createdAt: Number(legacy.createdAt) > 0 ? Number(legacy.createdAt) : Date.now(),
            file: `${id}.md`,
          })
        }
        changed = true
      }
    } catch {
      /* unreadable legacy file — left untouched */
    }
  }

  names = await fsp.readdir(dir)
  const mdFiles = names.filter(name => name.endsWith('.md') && !name.startsWith('.'))
  const claimed = new Set()

  for (const meta of metas) {
    let file = fileOf(meta)
    if (!fileExists(path.join(dir, file)) && fileExists(path.join(dir, `${meta.id}.md`))) file = `${meta.id}.md`
    if (!fileExists(path.join(dir, file))) continue
    if (file === `${meta.id}.md`) {
      const next = await uniqueNoteFile(dir, fileNameBase(meta.title, Number(meta.createdAt)), file)
      if (next !== file) {
        await fsp.rename(path.join(dir, file), path.join(dir, next))
        file = next
        changed = true
      }
    }
    if (meta.file !== file) {
      meta.file = file
      changed = true
    }
    claimed.add(file)
  }

  for (const name of mdFiles) {
    if (claimed.has(name)) continue
    const stat = await fsp.stat(path.join(dir, name)).catch(() => null)
    if (stat === null) continue
    metas.push({
      id: mintFlowId(),
      title: titleFromFileName(name.slice(0, -'.md'.length)),
      createdAt: stat.birthtimeMs || stat.mtimeMs,
      updatedAt: stat.mtimeMs,
      file: name,
    })
    claimed.add(name)
    changed = true
  }

  if (changed) {
    await writeIndex(dir, { workspace: index?.workspace ?? '', flows: metas, runs: index?.runs ?? {} })
  }
}

// ---------------------------------------------------------------------------
// Templates: one markdown file each, with a tiny frontmatter block.
// ---------------------------------------------------------------------------

function templatePath(id) {
  return path.join(templatesRoot(), `${sanitizeFlowId(id)}.md`)
}

function parseTemplateFile(text, fallbackId) {
  const source = String(text ?? '')
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(source)
  const fields = {}
  let prompt = source
  if (match !== null) {
    prompt = source.slice(match[0].length)
    for (const line of match[1].split(/\r?\n/)) {
      const hit = /^([A-Za-z][A-Za-z0-9]*)\s*:\s*(.*)$/.exec(line)
      if (hit === null) continue
      fields[hit[1]] = hit[2].trim()
    }
  }
  return {
    id: sanitizeFlowId(fields.id) || fallbackId,
    name: sanitizeTitle(fields.name) || '未命名模板',
    createdAt: Number(fields.createdAt) > 0 ? Number(fields.createdAt) : 0,
    updatedAt: Number(fields.updatedAt) > 0 ? Number(fields.updatedAt) : 0,
    source: typeof fields.source === 'string' ? fields.source : '',
    prompt: prompt.replace(/^\r?\n/, ''),
  }
}

function serializeTemplate(template) {
  const at = Date.now()
  const head = [
    '---',
    `id: ${template.id}`,
    `name: ${String(template.name ?? '').replace(/[\r\n]+/g, ' ')}`,
    `createdAt: ${Number(template.createdAt ?? at)}`,
    `updatedAt: ${Number(template.updatedAt ?? at)}`,
    `source: ${String(template.source ?? '').replace(/[\r\n]+/g, ' ')}`,
    '---',
    '',
  ].join('\n')
  return `${head}${String(template.prompt ?? '')}`
}

async function listTemplates() {
  let names
  try {
    names = await fsp.readdir(templatesRoot())
  } catch {
    return []
  }
  const out = []
  for (const name of names) {
    if (!name.endsWith('.md') || name.startsWith('.')) continue
    const id = sanitizeFlowId(name.slice(0, -'.md'.length))
    if (id === '') continue
    try {
      const raw = await fsp.readFile(path.join(templatesRoot(), name), 'utf8')
      const parsed = parseTemplateFile(raw, id)
      const stat = await fsp.stat(path.join(templatesRoot(), name))
      out.push({ ...parsed, updatedAt: parsed.updatedAt || stat.mtimeMs })
    } catch {
      /* unreadable → skipped */
    }
  }
  out.sort((a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0))
  return out
}

async function readTemplate(id) {
  const clean = sanitizeFlowId(id)
  if (clean === '') return null
  try {
    const raw = await fsp.readFile(templatePath(clean), 'utf8')
    return parseTemplateFile(raw, clean)
  } catch {
    return null
  }
}

async function writeTemplate(template) {
  await fsp.mkdir(templatesRoot(), { recursive: true })
  await fsp.writeFile(templatePath(template.id), serializeTemplate(template), 'utf8')
  return template
}

// ---------------------------------------------------------------------------
// Run bookkeeping: per (project × template) versions, schedule, last result.
// ---------------------------------------------------------------------------

function runStateOf(index, templateId) {
  const runs = index?.runs !== null && typeof index?.runs === 'object' ? index.runs : {}
  const entry = runs[templateId]
  if (entry === null || typeof entry !== 'object') return { versions: [], schedule: null, last: null, sessionId: '' }
  return {
    versions: Array.isArray(entry.versions) ? entry.versions.filter(v => v !== null && typeof v === 'object') : [],
    schedule: entry.schedule !== null && typeof entry.schedule === 'object' ? entry.schedule : null,
    last: entry.last !== null && typeof entry.last === 'object' ? entry.last : null,
    sessionId: typeof entry.sessionId === 'string' ? entry.sessionId : '',
    signature: typeof entry.signature === 'string' ? entry.signature : '',
  }
}

/** Serialize mutations per workspace: rapid double-collect must not lose a section. */
const locks = new Map()
function withLock(key, fn) {
  const previous = locks.get(key) ?? Promise.resolve()
  const next = previous.then(fn, fn)
  locks.set(key, next.catch(() => {}))
  return next
}

/**
 * Read-modify-write the per-template run record under the workspace lock: two
 * templates finishing at the same moment must not lose each other's entry.
 */
function patchRun(wsDir, templateId, patch) {
  return withLock(wsDir, async () => {
    const index = (await readIndex(wsDir)) ?? { workspace: '', flows: [], runs: {} }
    const runs = index.runs !== null && typeof index.runs === 'object' ? { ...index.runs } : {}
    const current = runStateOf(index, templateId)
    runs[templateId] = { ...current, ...patch }
    await writeIndex(wsDir, { workspace: index.workspace, flows: index.flows, runs })
    return runs[templateId]
  })
}

// ---------------------------------------------------------------------------
// Git: is there something new to summarise?
// ---------------------------------------------------------------------------

/** `{ head, dirty }` for a git work tree, or null when the path is not one. */
function gitSignature(cwd) {
  if (typeof cwd !== 'string' || cwd === '' || !fs.existsSync(cwd)) return null
  const run = (args) => {
    try {
      return execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    } catch {
      return null
    }
  }
  const inside = run(['rev-parse', '--is-inside-work-tree'])
  if (inside !== 'true') return null
  const head = run(['rev-parse', 'HEAD']) ?? ''
  const status = run(['status', '--porcelain']) ?? ''
  const dirty = status === '' ? 0 : status.split('\n').filter(Boolean).length
  return { head, dirty, signature: `${head}:${dirty}` }
}

// ---------------------------------------------------------------------------
// Cron: the custom timing expression (`分 时 日 月 周`).
// ---------------------------------------------------------------------------

/** Match one cron field (supports `*`, `N`, `a-b`, `a-b/n`, `* /n`, and lists). */
function fieldMatch(field, value) {
  for (const piece of String(field ?? '').split(',')) {
    const token = piece.trim()
    if (token === '') continue
    if (token === '*') return true
    const step = /^\*\/(\d+)$/.exec(token)
    if (step !== null) {
      const by = Number(step[1])
      if (by > 0 && value % by === 0) return true
      continue
    }
    const range = /^(\d+)-(\d+)(?:\/(\d+))?$/.exec(token)
    if (range !== null) {
      const from = Number(range[1])
      const to = Number(range[2])
      const by = Number(range[3] ?? 1) || 1
      if (value >= from && value <= to && (value - from) % by === 0) return true
      continue
    }
    if (/^\d+$/.test(token) && Number(token) === value) return true
  }
  return false
}

/** Whether `expression` (5 space-separated fields) fires at this minute. */
function cronMatches(expression, date) {
  const parts = String(expression ?? '').trim().split(/\s+/)
  if (parts.length !== 5) return false
  return fieldMatch(parts[0], date.getMinutes())
    && fieldMatch(parts[1], date.getHours())
    && fieldMatch(parts[2], date.getDate())
    && fieldMatch(parts[3], date.getMonth() + 1)
    && fieldMatch(parts[4], date.getDay())
}

// ---------------------------------------------------------------------------
// Line diff for the compare view.
// ---------------------------------------------------------------------------

/** Trimmed line list; long bodies are compared on their first 1500 lines. */
function lineList(body) {
  const lines = String(body ?? '').split('\n')
  return lines.length > 1500 ? lines.slice(0, 1500) : lines
}

/**
 * LCS-based line diff producing `[{ kind: 'same'|'add'|'del', text }]`.
 * Bounded: above 600 lines per side it degrades to a coarse comparison.
 */
function lineDiff(before, after) {
  const a = lineList(before)
  const b = lineList(after)
  if (a.length * b.length > 600 * 600) return coarseDiff(a, b)
  const n = a.length
  const m = b.length
  const table = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
    }
  }
  const out = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i] })
      i += 1
      j += 1
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      out.push({ kind: 'del', text: a[i] })
      i += 1
    } else {
      out.push({ kind: 'add', text: b[j] })
      j += 1
    }
  }
  while (i < n) { out.push({ kind: 'del', text: a[i] }); i += 1 }
  while (j < m) { out.push({ kind: 'add', text: b[j] }); j += 1 }
  return out
}

function coarseDiff(a, b) {
  const out = []
  const longest = Math.max(a.length, b.length)
  for (let i = 0; i < longest; i += 1) {
    if (a[i] === b[i]) out.push({ kind: 'same', text: a[i] ?? '' })
    else {
      if (a[i] !== undefined) out.push({ kind: 'del', text: a[i] })
      if (b[i] !== undefined) out.push({ kind: 'add', text: b[i] })
    }
  }
  return out
}

/** One-line human summary of what changed between two versions. */
function deltaSummary(before, after) {
  if (String(before ?? '') === '') return '首版快照'
  const lines = lineDiff(before, after)
  const added = lines.filter(line => line.kind === 'add' && line.text.trim() !== '')
  const removed = lines.filter(line => line.kind === 'del' && line.text.trim() !== '')
  if (added.length === 0 && removed.length === 0) return '与上一版相同'
  const pick = (list) => {
    const heads = list.map(line => /^#{1,6}\s+(.+)$/.exec(line.text)).filter(Boolean).map(hit => hit[1].trim())
    if (heads.length > 0) return heads.slice(0, 2).join('、')
    const plain = list.map(line => line.text.replace(/^[\s>*\-|]+/, '').trim()).filter(Boolean)
    return plain[0]?.slice(0, 24) ?? ''
  }
  const parts = []
  if (added.length > 0) parts.push(`新增 ${added.length} 行${pick(added) === '' ? '' : `（${pick(added)}）`}`)
  if (removed.length > 0) parts.push(`移除 ${removed.length} 行${pick(removed) === '' ? '' : `（${pick(removed)}）`}`)
  return parts.join(' · ')
}

// ---------------------------------------------------------------------------
// Prompt building.
// ---------------------------------------------------------------------------

const RUN_CONTRACT_ZH = [
  '',
  '## 输出要求',
  '1. 先把上面的要求做完（读代码、分析），再写结论。',
  '2. 最终结果用 Markdown 写出来，整段放在下面两行标记之间；标记之外不要写任何内容，也不要加解释。',
  `   ${SNAP_OPEN}`,
  '   （这里写最终 Markdown）',
  `   ${SNAP_CLOSE}`,
  '3. 不要修改、创建或删除项目里的任何文件。',
].join('\n')

/** 设置页里可查看 / 可修改的两条 prompt 模板。占位符用双花括号。 */
const RUN_TEMPLATE = [
  '这是项目管理工具「业务流程」的一次后台运行，目标是产出「{{templateName}}」的第 {{version}} 版快照。',
  '',
  '## 模板指令',
  '{{prompt}}{{previous}}',
  RUN_CONTRACT_ZH,
].join('\n')

const DISTILL_TEMPLATE = [
  '你是「业务流程」插件的模板提炼助手。下面是一条用户已经修改并认可的快照，它来自一次真实对话。',
  '',
  '## 快照内容',
  '{{body}}{{question}}',
  '',
  '## 任务',
  '把这条快照提炼成一份**可重复使用**的指令：以后在任何项目里执行它，不需要再经过多轮对话，就能直接得到同样格式、同样详细程度、同样视角的结果。要求：',
  '- 写清楚要做什么、从什么角度读项目、输出什么结构、颗粒度多大；',
  '- 保留快照里体现出来的格式约定（标题层级、图、表格、步骤数上限等）；',
  '- 用一个 ```markdown 代码块原样附上这条快照作为范例，并在代码块前一句说明「照着范例的格式与详细程度输出」；',
  '- 不要写具体某一次的内容细节，要写成对任何项目都成立的指令；',
  '- 中文书写，400 字以内（范例不计入）。',
  '',
  '## 输出格式',
  '严格按下面格式输出，标记之外不要写任何内容：',
  TPL_OPEN,
  'name: （不超过 20 字的中文名字，能看出这份模板产出什么）',
  '---',
  '（模板指令正文，Markdown）',
  TPL_CLOSE,
].join('\n')

const PROMPT_DEFAULTS = { run: RUN_TEMPLATE, distill: DISTILL_TEMPLATE }
const MAX_PROMPT = 40000

function promptSettingsFile() {
  return path.join(legacyRoot(), 'prompt-settings.json')
}

function readPromptSettings() {
  let stored = {}
  try {
    const parsed = JSON.parse(fs.readFileSync(promptSettingsFile(), 'utf8'))
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) stored = parsed
  } catch { /* missing file is the normal case */ }
  const out = {}
  for (const key of Object.keys(PROMPT_DEFAULTS)) {
    const value = stored[key]
    out[key] = typeof value === 'string' && value.trim() !== '' ? value : PROMPT_DEFAULTS[key]
  }
  return out
}

function writePromptSettings(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new Error('prompts must be an object')
  const next = readPromptSettings()
  for (const key of Object.keys(PROMPT_DEFAULTS)) {
    if (!(key in input)) continue
    if (typeof input[key] !== 'string') throw new Error('prompts.' + key + ' must be a string')
    const text = input[key].trim()
    next[key] = text.length > 0 ? text.slice(0, MAX_PROMPT) : PROMPT_DEFAULTS[key]
  }
  const file = promptSettingsFile()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8')
  fs.renameSync(tmp, file)
  return next
}

function renderPromptTemplate(template, vars) {
  return String(template).replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (all, key) => (
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : all
  ))
}

function buildRunPrompt(options, prompts = readPromptSettings()) {
  let previous = ''
  if (typeof options.previous === 'string' && options.previous.trim() !== '') {
    previous = ['', `## 上一版内容（第 ${options.version - 1} 版）`, '保持结构与上一版一致；内容按当前代码更新，不要保留已经不存在的东西。', '', '````markdown', options.previous.trim(), '````'].join('\n')
  }
  return renderPromptTemplate(prompts.run, {
    templateName: options.templateName,
    version: options.version,
    prompt: options.prompt.trim(),
    previous,
  })
}

function buildDistillPrompt(options, prompts = readPromptSettings()) {
  let question = ''
  if (typeof options.question === 'string' && options.question.trim() !== '') {
    question = `\n\n## 当时的提问\n${options.question.trim().slice(0, LIMITS.questionMax)}`
  }
  return renderPromptTemplate(prompts.distill, {
    body: options.body.trim().slice(0, LIMITS.answerMax),
    question,
  })
}

/** Text between the first open and last close marker, or '' when absent. */
function betweenMarkers(text, open, close) {
  const source = String(text ?? '')
  const start = source.indexOf(open)
  if (start < 0) return ''
  const end = source.lastIndexOf(close)
  if (end <= start) return ''
  return source.slice(start + open.length, end).trim()
}

function textOfContent(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    if (block.type !== 'text' || typeof block.text !== 'string') continue
    if (block.text.trim() === '') continue
    parts.push(block.text)
  }
  return parts.join('\n\n').trim()
}

/**
 * Extract the (question, answer) pair of one turn from session events.
 * The question is the last human prompt before the turn's first assistant
 * message; the answer is the turn's last committed assistant text.
 */
function extractTurn(events, turn) {
  let question = ''
  let answer = ''
  let floorSeq = 0
  let targetFirstSeq = Number.POSITIVE_INFINITY
  for (const event of events) {
    if (event === null || typeof event !== 'object' || typeof event.type !== 'string') continue
    if (event.type === 'assistant/message') {
      const eventTurn = typeof event.data?.turn === 'number' ? event.data.turn : undefined
      if (eventTurn !== undefined && eventTurn < turn) floorSeq = Math.max(floorSeq, Number(event.seq ?? 0))
      if (eventTurn === turn) {
        targetFirstSeq = Math.min(targetFirstSeq, Number(event.seq ?? 0))
        const text = textOfContent(event.data?.message?.content)
        if (text !== '') answer = text
      }
    }
  }
  if (!Number.isFinite(targetFirstSeq)) return null
  for (const event of events) {
    if (event === null || typeof event !== 'object' || event.type !== 'user/message') continue
    const source = event.data?.source
    if (source !== undefined && source !== null && typeof source.kind === 'string' && source.kind !== 'user') continue
    const seq = Number(event.seq ?? 0)
    if (seq <= floorSeq || seq >= targetFirstSeq) continue
    const text = textOfContent(event.data?.content)
    if (text !== '') question = text
  }
  if (answer === '') return null
  return { question: question.slice(0, LIMITS.questionMax), answer: answer.slice(0, LIMITS.answerMax) }
}

/** Resolve a turn number from one assistant message id. */
function turnOfMessage(events, messageId) {
  for (const event of events) {
    if (event === null || typeof event !== 'object' || event.type !== 'assistant/message') continue
    if (String(event.data?.message?.id ?? '') !== messageId) continue
    const turn = Number(event.data?.turn)
    if (Number.isSafeInteger(turn) && turn >= 0) return turn
  }
  return null
}

function stampOf(at) {
  const d = new Date(at)
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

function sectionOf(qa, sessionId, turn, at) {
  const marker = `<!--bfc s=${String(sessionId).replace(/-{2,}/g, '-')} t=${Number(turn)}-->`
  const quoted = qa.question !== '' ? `> ${qa.question.replace(/\n+/g, '\n> ')}\n\n` : ''
  return `## ${stampOf(at)} ${marker}\n\n${quoted}${qa.answer}\n`
}

function contentTypeOf(name) {
  const ext = path.extname(name).slice(1).toLowerCase()
  return ASSET_TYPES[ext] ?? null
}

/** Open a file/URL with the platform default handler (like Obsidian does). Test seam: overridable. */
let openFn = (target) => {
  const platform = process.platform
  if (platform === 'darwin') spawn('open', [target], { detached: true, stdio: 'ignore' }).unref()
  else if (platform === 'win32') spawn('cmd', ['/c', 'start', '', target], { detached: true, stdio: 'ignore' }).unref()
  else spawn('xdg-open', [target], { detached: true, stdio: 'ignore' }).unref()
}
export function _setOpenForTests(fn) {
  openFn = fn
}

/** Manual seam for the one-off data move: run the vault migration and report it. */
export async function _migrateStorageForTests(readCwd) {
  return migrateLegacyShelves(readCwd)
}

/** Test seams for the run/schedule machinery (never used by the UI). */
export const _internal = {
  lineDiff, deltaSummary, buildRunPrompt, buildDistillPrompt, parseMarker, stripMarkerLine, gitSignature, betweenMarkers, cronMatches,
  renderPromptTemplate, readPromptSettings, writePromptSettings, promptDefaults: PROMPT_DEFAULTS,
}

async function servePromptSettings(request) {
  try {
    if (request.method === 'GET') {
      return Response.json({ prompts: readPromptSettings(), defaults: PROMPT_DEFAULTS })
    }
    if (request.method === 'POST') {
      let body
      try { body = await request.json() } catch { return Response.json({ error: 'invalid json' }, { status: 400 }) }
      const prompts = writePromptSettings(body?.prompts ?? body)
      return Response.json({ prompts })
    }
    return Response.json({ error: 'method not allowed' }, { status: 405 })
  } catch (error) {
    return Response.json({ error: String(error?.message ?? error) }, { status: 400 })
  }
}

async function openFor(payload) {
  const raw = String(payload.path ?? '').trim()
  if (/^https?:\/\//i.test(raw)) {
    openFn(raw)
    return { opened: true }
  }
  if (!raw.startsWith('/') || /[\0\r\n]/.test(raw)) throw new Error('only absolute paths or http(s) links can be opened')
  let stat = null
  try {
    stat = await fsp.stat(raw)
  } catch {
    throw new Error('path not found')
  }
  if (!stat.isDirectory() && stat.size > 512 * 1024 * 1024) throw new Error('file too large to open')
  openFn(raw)
  return { opened: true }
}


export function apply(ctx) {
  ctx.inject(['sessionQuery', 'connection'], (child) => {
    child.effect(() => {
      // requestBody is required (DSH 0.3.0-rc.2): without it the bridge hands the
      // route a bodyless Request and serve() answers 400 before reading the envelope.
      const disposables = [
        child.connection.fetch.register({
          path: ROUTE,
          methods: ['POST'],
          requestBody: 'buffered',
          fetch: (request) => serve(request),
        }),
        child.connection.fetch.register({
          path: ASSET_ROUTE,
          methods: ['GET'],
          requestBody: 'buffered',
          fetch: (request) => serveAsset(request),
        }),
        child.connection.fetch.register({
          path: '/api/business-flows/prompts',
          methods: ['GET', 'POST'],
          requestBody: 'buffered',
          fetch: (request) => servePromptSettings(request),
        }),
      ]
      return () => {
        for (const dispose of disposables) dispose()
      }
    }, 'business-flows: rpc + asset routes')
  })

  /** Project path recorded for a session, '' when the store cannot tell. */
  async function sessionCwd(sessionId) {
    try {
      const query = ctx.get('sessionQuery')
      const snapshot = query !== undefined && query !== null && typeof query.readSession === 'function'
        ? await query.readSession(sessionId)
        : null
      const cwd = snapshot?.cwd ?? snapshot?.header?.cwd ?? snapshot?.session?.cwd
      if (typeof cwd === 'string' && cwd.startsWith('/')) return cwd
    } catch {
      /* fallback only */
    }
    return ''
  }

  /** Project path of an already-known workspace key (one lookup per key). */
  const cwdByKey = new Map()
  async function cwdOfWorkspace(key) {
    if (cwdByKey.has(key)) return cwdByKey.get(key)
    let cwd = ''
    let names = []
    try {
      names = await fsp.readdir(path.join(sessionsRoot(), key))
    } catch {
      names = []
    }
    for (const name of names.filter(entry => !entry.startsWith('.') && !entry.endsWith('.lock')).slice(0, 5)) {
      cwd = await sessionCwd(name)
      if (cwd !== '') break
    }
    cwdByKey.set(key, cwd)
    return cwd
  }

  /** Resolve the shelf directory of this session's project inside the vault. */
  async function requireWorkspace(sessionId) {
    let key = workspaceKeyFor(sessionId)
    let cwd = ''
    if (key === '') {
      cwd = await sessionCwd(sessionId)
      if (cwd === '') throw new Error('session does not belong to a known workspace')
      key = `--${cwd.slice(1).replace(/\//g, '-')}--`
    }
    await ensureShelves(cwdOfWorkspace)
    if (cwd === '') cwd = await cwdOfWorkspace(key)
    const dir = shelfDirFor(key, cwd)
    // Remember the real project path so timers can check git without a session.
    if (cwd !== '') {
      const index = await readIndex(dir)
      if (index !== null && index.workspace !== cwd) {
        await writeIndex(dir, { workspace: cwd, flows: index.flows, runs: index.runs }).catch(() => {})
      }
    }
    return { dir, cwd }
  }

  async function createFlow(wsDir, rawTitle) {
    const existing = await listFlows(wsDir)
    if (existing.length >= LIMITS.flowsMax) throw new Error('flow limit reached')
    const now = Date.now()
    const taken = new Set(existing.map(meta => meta.title))
    const title = sanitizeTitle(rawTitle) !== '' ? sanitizeTitle(rawTitle) : defaultTitle(now, taken)
    const flow = { id: mintFlowId(), title, createdAt: now, updatedAt: now }
    flow.file = await uniqueNoteFile(wsDir, fileNameBase(title, now))
    await writeBody(wsDir, flow, '')
    await writeIndex(wsDir, { workspace: (await readIndex(wsDir))?.workspace ?? '', flows: [flow, ...existing], runs: (await readIndex(wsDir))?.runs ?? {} })
    return { ...flow, body: '' }
  }

  async function collectFor(payload) {
    const sessionId = sanitizeSessionId(payload.sessionId)
    if (sessionId === '') throw new Error('sessionId is required')
    const query = ctx.get('sessionQuery')
    if (query === undefined || query === null || typeof query.readSession !== 'function') {
      throw new Error('sessionQuery.readSession is unavailable')
    }
    const snapshot = await query.readSession(sessionId)
    const events = snapshot?.events ?? []
    let turn = Number(payload.turn)
    if (!Number.isSafeInteger(turn) || turn < 0) {
      const messageId = String(payload.messageId ?? '').trim()
      if (messageId === '') throw new Error('turn or messageId is required')
      turn = turnOfMessage(events, messageId)
      if (turn === null) throw new Error('this message is not in the session log')
    }
    const qa = extractTurn(events, turn)
    if (qa === null) throw new Error('this turn has no collectable answer')
    const { dir: wsDir } = await requireWorkspace(sessionId)
    return withLock(wsDir, async () => {
      let target = null
      const flowId = sanitizeFlowId(payload.snapshotId)
      if (flowId !== '') {
        const metas = await listFlows(wsDir)
        target = metas.find(entry => entry.id === flowId) ?? null
        if (target === null) throw new Error('snapshot not found')
      } else {
        target = await createFlow(wsDir, sanitizeTitle(payload.title))
      }
      let body = await readBody(wsDir, target) ?? ''
      const marker = `<!--bfc s=${String(sessionId).replace(/-{2,}/g, '-')} t=${turn}-->`
      if (body.includes(marker)) return { snapshot: { ...target, body }, duplicate: true }
      const at = Date.now()
      body = `${body}${body.endsWith('\n') || body === '' ? '' : '\n'}\n${sectionOf(qa, sessionId, turn, at)}`
      await writeBody(wsDir, target, body.slice(0, LIMITS.bodyMax))
      const metas = await listFlows(wsDir)
      return { snapshot: metas.find(entry => entry.id === target.id) ?? target, appended: true }
    })
  }

  async function uploadFor(payload, wsDir) {
    const id = sanitizeFlowId(payload.id)
    if (id === '') throw new Error('id is required')
    let raw = String(payload.dataBase64 ?? '')
    const comma = raw.indexOf(',')
    if (raw.startsWith('data:') && comma >= 0) raw = raw.slice(comma + 1)
    if (raw === '' || raw.length > LIMITS.uploadMax) throw new Error('image too large or empty')
    const baseName = path.basename(String(payload.name ?? '')).replace(/[^\w\u4e00-\u9fa5.-]+/g, '-').slice(0, 80)
    const ext = path.extname(baseName).slice(1).toLowerCase()
    if (!(ext in ASSET_TYPES)) throw new Error('unsupported image type')
    const dir = assetsDir(wsDir, id)
    await fsp.mkdir(dir, { recursive: true })
    let name = baseName
    try {
      await fsp.access(path.join(dir, name))
      name = `${path.basename(baseName, path.extname(baseName))}-${Date.now().toString(36)}.${ext}`
    } catch {
      /* unique */
    }
    await fsp.writeFile(path.join(dir, name), Buffer.from(raw, 'base64'))
    return { name }
  }

  // -------------------------------------------------------------------------
  // The runner: one background session per run, prompt in, markdown out.
  // -------------------------------------------------------------------------

  /** Runs currently in flight, keyed by `${projectDir}\u0000${templateId}`. */
  const running = new Map()
  const lastByKey = new Map()

  function runKey(wsDir, templateId) {
    return `${wsDir}\u0000${templateId}`
  }

  function runnerServices() {
    const controller = (() => { try { return ctx.get('sessionController') } catch { return undefined } })()
    const agents = (() => { try { return ctx.get('agents') } catch { return undefined } })()
    return { controller, agents }
  }

  /** Wait until `check()` is true, or the deadline passes. */
  async function waitFor(check, timeoutMs, stepMs = 200) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (check()) return true
      await new Promise(resolve => setTimeout(resolve, stepMs))
    }
    return check()
  }

  /**
   * Run one prompt in a throwaway session whose working directory is the
   * project, wait for the turn to finish, and return its last assistant text.
   */
  async function runPrompt(projectCwd, prompt, reuseSessionId = '') {
    const { controller, agents } = runnerServices()
    if (controller === undefined || controller === null || typeof controller.create !== 'function') {
      throw new Error('当前宿主没有会话创建接口，无法执行模板')
    }
    if (agents === undefined || agents === null || typeof agents.get !== 'function') {
      throw new Error('当前宿主没有 agent 注册表，无法执行模板')
    }
    // One session per (project × template) keeps the session list clean: reuse
    // the live handle, otherwise ask the host to reopen that same session, and
    // only start a fresh one when neither works.
    let sessionId = ''
    if (reuseSessionId !== '') {
      if (agents.get(reuseSessionId) !== null && agents.get(reuseSessionId) !== undefined) sessionId = reuseSessionId
      else {
        try {
          const reopened = await controller.create({ cwd: projectCwd, sessionId: reuseSessionId })
          sessionId = String(reopened?.sessionId ?? '')
        } catch {
          sessionId = ''
        }
      }
    }
    if (sessionId === '') {
      const created = await controller.create({ cwd: projectCwd })
      sessionId = String(created?.sessionId ?? '')
    }
    if (sessionId === '') throw new Error('会话创建没有返回 id')
    let agent = null
    for (let i = 0; i < 40 && agent === null; i += 1) {
      agent = agents.get(sessionId) ?? null
      if (agent === null) await new Promise(resolve => setTimeout(resolve, 100))
    }
    if (agent === null) throw new Error('会话已创建但拿不到 agent 句柄')
    if (typeof agent.followup !== 'function') throw new Error('当前宿主没有 agent.followup')

    const message = {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: prompt }],
      source: { kind: 'business-flows' },
    }
    agent.followup(message)

    // Give the loop a moment to pick the message up, then wait for the turn.
    await waitFor(() => agent.status === 'running', 15000)
    const idle = typeof agent.whenIdle === 'function'
      ? agent.whenIdle()
      : waitFor(() => agent.status === 'idle', LIMITS.runTimeoutMs, 500)
    const timedOut = await Promise.race([
      idle.then(() => false),
      new Promise(resolve => setTimeout(() => resolve(true), LIMITS.runTimeoutMs)),
    ])
    if (timedOut) throw new Error(`执行超过 ${Math.round(LIMITS.runTimeoutMs / 60000)} 分钟没有完成`)
    // The answer is appended by the host right after idle; let the log settle.
    await new Promise(resolve => setTimeout(resolve, 400))

    const query = ctx.get('sessionQuery')
    const snapshot = query !== undefined && query !== null && typeof query.readSession === 'function'
      ? await query.readSession(sessionId)
      : null
    const events = snapshot?.events ?? []
    let answer = ''
    for (const event of events) {
      if (event === null || typeof event !== 'object' || event.type !== 'assistant/message') continue
      const text = textOfContent(event.data?.message?.content)
      if (text !== '') answer = text
    }
    if (answer === '') throw new Error('这次执行没有产出任何文字')
    return { sessionId, answer }
  }

  /** Run one template and append the result as the next version. */
  async function executeTemplate(wsDir, projectCwd, templateId, trigger) {
    const key = runKey(wsDir, templateId)
    const template = await readTemplate(templateId)
    if (template === null) throw new Error('模板不存在')
    const index = (await readIndex(wsDir)) ?? { workspace: projectCwd, flows: [], runs: {} }
    const state = runStateOf(index, templateId)
    const previousVersion = state.versions.length > 0
      ? state.versions.reduce((max, item) => Math.max(max, Number(item.version) || 0), 0)
      : 0
    const version = previousVersion + 1
    let previousBody = ''
    if (state.versions.length > 0) {
      const latest = state.versions.reduce((best, item) => (Number(item.version) > Number(best.version) ? item : best), state.versions[0])
      const metas = await listFlows(wsDir)
      const meta = metas.find(entry => entry.file === latest.file) ?? null
      if (meta !== null) previousBody = stripMarkerLine((await readBody(wsDir, meta)) ?? '')
    }

    const startedAt = Date.now()
    running.set(key, { startedAt, version, trigger })
    try {
      const prompt = buildRunPrompt({ templateName: template.name, prompt: template.prompt, version, previous: previousBody })
      const { answer, sessionId } = await runPrompt(projectCwd, prompt, state.sessionId)
      const markdown = betweenMarkers(answer, SNAP_OPEN, SNAP_CLOSE) || answer.trim()
      const at = new Date()
      const stamp = `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}T${pad2(at.getHours())}:${pad2(at.getMinutes())}:${pad2(at.getSeconds())}Z`
      const marker = `<!--bfc tpl=${templateId} ver=${version} trigger=${trigger === 'commit' ? 'commit' : trigger === 'timer' ? 'timer' : 'manual'} at=${stamp} -->`
      const body = `${marker}\n\n${markdown}\n`
      const title = `${template.name} v${version}`
      const file = await uniqueNoteFile(wsDir, fileNameBase(title, at.getTime()))
      await fsp.mkdir(wsDir, { recursive: true })
      await fsp.writeFile(path.join(wsDir, file), body.slice(0, LIMITS.bodyMax), 'utf8')
      const metas = await listFlows(wsDir)
      const meta = metas.find(entry => entry.file === file) ?? null
      const durationMs = Date.now() - startedAt
      const record = {
        version,
        file,
        id: meta?.id ?? '',
        at: at.getTime(),
        trigger,
        durationMs,
        status: 'ok',
        delta: deltaSummary(previousBody, markdown),
        sessionId,
      }
      const versions = [...state.versions, record].slice(-LIMITS.versionsMax)
      const signature = gitSignature(projectCwd)
      await patchRun(wsDir, templateId, {
        versions,
        sessionId,
        signature: signature?.signature ?? state.signature ?? '',
        last: {
          at: record.at,
          status: 'ok',
          durationMs,
          trigger,
          version,
          delta: record.delta,
          error: '',
        },
      })
      lastByKey.set(key, { status: 'ok', at: record.at, durationMs, version, trigger })
      return record
    } catch (error) {
      const durationMs = Date.now() - startedAt
      const message = String(error?.message ?? error)
      const state2 = runStateOf((await readIndex(wsDir)) ?? {}, templateId)
      await patchRun(wsDir, templateId, {
        versions: state2.versions,
        last: { at: Date.now(), status: 'fail', durationMs, trigger, version, delta: '', error: message },
      }).catch(() => {})
      lastByKey.set(key, { status: 'fail', at: Date.now(), durationMs, error: message, trigger })
      throw error
    } finally {
      running.delete(key)
    }
  }

  /** Snapshot body of one template's latest version, '' when absent. */
  async function latestVersionBody(wsDir, templateId) {
    const index = await readIndex(wsDir)
    const state = runStateOf(index, templateId)
    if (state.versions.length === 0) return { version: 0, body: '' }
    const latest = state.versions.reduce((best, item) => (Number(item.version) > Number(best.version) ? item : best), state.versions[0])
    const metas = await listFlows(wsDir)
    const meta = metas.find(entry => entry.file === latest.file) ?? null
    return { version: Number(latest.version) || 0, body: meta === null ? '' : ((await readBody(wsDir, meta)) ?? '') }
  }

  // -------------------------------------------------------------------------
  // Scheduler: a single host-side tick over every marked shelf.
  // -------------------------------------------------------------------------

  const TICK_MS = 30000
  let tickTimer = null
  let ticking = false

  /** Every shelf directory that carries a workspace marker. */
  async function markedShelves() {
    let names
    try {
      names = await fsp.readdir(shelvesRoot(), { withFileTypes: true })
    } catch {
      return []
    }
    const out = []
    for (const entry of names) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === TEMPLATES_DIR) continue
      const dir = path.join(shelvesRoot(), entry.name)
      if (!fileExists(path.join(dir, SHELF_MARKER))) continue
      out.push(dir)
    }
    return out
  }

  /** Whether one schedule entry is due right now. */
  function isDue(schedule, now) {
    if (schedule === null || schedule.enabled === false) return false
    const lastAt = Number(schedule.lastAt) > 0 ? Number(schedule.lastAt) : 0
    if (schedule.mode === 'commit') return lastAt === 0 || now - lastAt >= TICK_MS
    if (schedule.mode === 'every') {
      const every = Math.max(60, Number(schedule.everySeconds) || 1800) * 1000
      return lastAt === 0 || now - lastAt >= every
    }
    if (schedule.mode === 'cron') {
      // One admission per matching minute.
      if (lastAt !== 0 && Math.floor(now / 60000) === Math.floor(lastAt / 60000)) return false
      return cronMatches(schedule.cron, new Date(now))
    }
    return false
  }

  /** Whether the project changed since the last successful run. */
  function changedSince(projectCwd, schedule) {
    if (schedule?.mode === 'commit') {
      const sig = gitSignature(projectCwd)
      if (sig === null) return true
      const last = typeof schedule.lastCommit === 'string' ? schedule.lastCommit : ''
      return last === '' ? true : sig.head !== last
    }
    const sig = gitSignature(projectCwd)
    if (sig === null) return true // not a git repo → every tick counts as new material
    const last = typeof schedule.lastSignature === 'string' ? schedule.lastSignature : ''
    return last === '' ? true : sig.signature !== last
  }

  async function tick() {
    if (ticking) return
    ticking = true
    try {
      const dirs = await markedShelves()
      for (const wsDir of dirs) {
        const index = await readIndex(wsDir)
        if (index === null) continue
        const projectCwd = index.workspace
        if (typeof projectCwd !== 'string' || projectCwd === '' || !fs.existsSync(projectCwd)) continue
        for (const templateId of Object.keys(index.runs ?? {})) {
          const state = runStateOf(index, templateId)
          const schedule = state.schedule
          if (schedule === null || schedule.enabled === false || schedule.mode === 'off') continue
          const now = Date.now()
          if (!isDue(schedule, now)) continue
          const key = runKey(wsDir, templateId)
          if (running.has(key)) continue
          const trigger = schedule.mode === 'commit' ? 'commit' : 'timer'
          if (!changedSince(projectCwd, schedule)) {
            // Record the skip so the panel can say "没有变化".
            const sig = gitSignature(projectCwd)
            await patchRun(wsDir, templateId, {
              versions: state.versions,
              signature: sig?.signature ?? state.signature ?? '',
              schedule: { ...schedule, lastAt: now, lastSignature: sig?.signature ?? schedule.lastSignature ?? '', lastCommit: sig?.head ?? schedule.lastCommit ?? '' },
              last: { at: now, status: 'skip', durationMs: 0, trigger, version: 0, delta: '没有变化', error: '' },
            }).catch(() => {})
            continue
          }
          try {
            await executeTemplate(wsDir, projectCwd, templateId, trigger)
            const sig = gitSignature(projectCwd)
            const after = runStateOf((await readIndex(wsDir)) ?? {}, templateId)
            await patchRun(wsDir, templateId, {
              versions: after.versions,
              signature: sig?.signature ?? after.signature ?? '',
              schedule: { ...schedule, lastAt: Date.now(), lastSignature: sig?.signature ?? schedule.lastSignature ?? '', lastCommit: sig?.head ?? schedule.lastCommit ?? '' },
              last: after.last,
            }).catch(() => {})
          } catch {
            const after = runStateOf((await readIndex(wsDir)) ?? {}, templateId)
            await patchRun(wsDir, templateId, {
              versions: after.versions,
              schedule: { ...schedule, lastAt: Date.now() },
              last: after.last,
            }).catch(() => {})
          }
        }
      }
    } catch {
      /* the next tick retries */
    } finally {
      ticking = false
    }
  }

  // Test seam: run exactly one scheduler pass on demand (never used by the UI).
  _internal.tick = () => tick()

  /** Start the host-side tick once; disposed with the plugin fiber. */
  function startScheduler() {
    if (tickTimer !== null) return
    tickTimer = setInterval(() => { tick().catch(() => {}) }, TICK_MS)
    if (typeof tickTimer.unref === 'function') tickTimer.unref()
    const first = setTimeout(() => { tick().catch(() => {}) }, 8000)
    if (typeof first.unref === 'function') first.unref()
  }

  // -------------------------------------------------------------------------
  // RPC
  // -------------------------------------------------------------------------

  /** One project's panels: snapshots (this project) + templates (global). */
  async function listFor(sessionId) {
    const { dir: wsDir } = await requireWorkspace(sessionId)
    const [metas, templates] = await Promise.all([listFlows(wsDir), listTemplates()])
    const index = await readIndex(wsDir)
    const runs = index?.runs ?? {}
    const snapshots = []
    for (const meta of metas) {
      const body = await readBody(wsDir, meta)
      const marker = parseMarker(body ?? '')
      const state = marker === null ? null : runStateOf(index, marker.templateId)
      const template = marker === null ? null : templates.find(item => item.id === marker.templateId) ?? null
      snapshots.push({
        id: meta.id,
        title: meta.title,
        file: meta.file,
        createdAt: meta.createdAt,
        updatedAt: meta.updatedAt,
        templateId: marker?.templateId ?? '',
        templateName: template?.name ?? (marker === null ? '' : '（模板已删除）'),
        version: marker?.version ?? 0,
        trigger: marker?.trigger ?? '',
        at: marker?.at ?? '',
        versions: marker === null ? [] : state.versions.map(item => ({
          version: item.version,
          file: item.file,
          id: item.id,
          at: item.at,
          trigger: item.trigger,
          delta: item.delta,
        })),
      })
    }
    return {
      snapshots,
      templates: templates.map(item => {
        const state = runStateOf(index, item.id)
        const latest = state.versions.length > 0
          ? state.versions.reduce((best, v) => (Number(v.version) > Number(best.version) ? v : best), state.versions[0])
          : null
        return {
          id: item.id,
          name: item.name,
          prompt: item.prompt,
          createdAt: item.createdAt,
          updatedAt: item.updatedAt,
          versions: state.versions.map(v => ({
            version: v.version, file: v.file, id: v.id, at: v.at, trigger: v.trigger, delta: v.delta, status: v.status,
          })),
          latestVersion: latest === null ? 0 : Number(latest.version) || 0,
          last: state.last,
          schedule: state.schedule,
          running: running.has(runKey(wsDir, item.id)),
        }
      }),
      project: { dir: wsDir, cwd: index?.workspace ?? '', templates: Object.keys(runs).length },
    }
  }

  async function serve(request) {
    let body
    try {
      body = await request.json()
    } catch {
      return new Response('body is not JSON', { status: 400 })
    }
    const rpcId = body?.rpcId
    const respond = (result) => Response.json({ type: 'server-response', rpcId, result })
    try {
      const payload = body?.payload !== null && typeof body?.payload === 'object' ? body.payload : {}
      const action = String(payload.action ?? '')
      const sessionId = sanitizeSessionId(payload.sessionId)
      if (sessionId === '') throw new Error('sessionId is required')
      const { dir: wsDir, cwd: projectCwd } = await requireWorkspace(sessionId)
      let value
      if (action === 'list') {
        value = await listFor(sessionId)
      } else if (action === 'snapshot') {
        const metas = await listFlows(wsDir)
        const meta = metas.find(entry => entry.id === sanitizeFlowId(payload.id))
        const note = meta === undefined ? null : await readNote(wsDir, meta)
        if (note === null) throw new Error('snapshot not found')
        if (note.file !== meta.file) await listFlows(wsDir)
        const marker = parseMarker(note.body)
        const template = marker === null ? null : await readTemplate(marker.templateId)
        const state = marker === null ? null : runStateOf(await readIndex(wsDir), marker.templateId)
        value = {
          snapshot: note,
          marker,
          templateName: template?.name ?? '',
          versions: state === null ? [] : state.versions.map(v => ({ version: v.version, file: v.file, id: v.id, at: v.at, trigger: v.trigger, delta: v.delta })),
        }
      } else if (action === 'create') {
        value = { snapshot: await withLock(wsDir, () => createFlow(wsDir, sanitizeTitle(payload.title))) }
      } else if (action === 'rename' || action === 'remove') {
        const id = sanitizeFlowId(payload.id)
        if (id === '') throw new Error('id is required')
        value = await withLock(wsDir, async () => {
          if (action === 'rename') {
            const title = sanitizeTitle(payload.title)
            if (title === '') throw new Error('title is required')
            const metas = await listFlows(wsDir)
            const meta = metas.find(entry => entry.id === id)
            if (meta === undefined) throw new Error('snapshot not found')
            let file = meta.file
            if (title !== meta.title) {
              const next = await uniqueNoteFile(wsDir, fileNameBase(title, Number(meta.createdAt)), file)
              if (next !== file) {
                await fsp.rename(path.join(wsDir, file), path.join(wsDir, next))
                file = next
              }
            }
            const updated = metas.map(entry => entry.id === id ? { ...entry, title, file } : entry)
            const index = await readIndex(wsDir)
            await writeIndex(wsDir, { workspace: index?.workspace ?? '', flows: updated, runs: index?.runs ?? {} })
            return { snapshot: updated.find(entry => entry.id === id) }
          }
          const before = await listFlows(wsDir)
          const meta = before.find(entry => entry.id === id)
          if (meta !== undefined) await fsp.rm(notePath(wsDir, meta), { force: true })
          await fsp.rm(assetsDir(wsDir, id), { recursive: true, force: true })
          const metas = before.filter(entry => entry.id !== id)
          const index = await readIndex(wsDir)
          // Drop the version record pointing at this file so the version bar stays honest.
          const runs = { ...(index?.runs ?? {}) }
          for (const [templateId, raw] of Object.entries(runs)) {
            const state = runStateOf(index, templateId)
            const kept = state.versions.filter(item => item.file !== meta?.file)
            if (kept.length !== state.versions.length) {
              runs[templateId] = { ...state, versions: kept, last: state.last }
            }
          }
          await writeIndex(wsDir, { workspace: index?.workspace ?? '', flows: metas, runs })
          return { removed: true }
        })
      } else if (action === 'collect') {
        value = await collectFor(payload)
      } else if (action === 'save') {
        const id = sanitizeFlowId(payload.id)
        if (id === '') throw new Error('id is required')
        if (typeof payload.body !== 'string') throw new Error('body must be a string')
        value = await withLock(wsDir, async () => {
          const metas = await listFlows(wsDir)
          const meta = metas.find(entry => entry.id === id)
          if (meta === undefined) throw new Error('snapshot not found')
          await writeBody(wsDir, meta, payload.body.slice(0, LIMITS.bodyMax))
          const next = await listFlows(wsDir)
          return { snapshot: next.find(entry => entry.id === id) ?? null }
        })
      } else if (action === 'upload') {
        value = await withLock(wsDir, () => uploadFor(payload, wsDir))
      } else if (action === 'openPath') {
        value = await openFor(payload)
      } else if (action === 'assets') {
        const id = sanitizeFlowId(payload.id)
        if (id === '') throw new Error('id is required')
        const names = Array.isArray(payload.names) ? payload.names.slice(0, 50).map(name => path.basename(String(name ?? ''))) : []
        const images = {}
        for (const name of names) {
          if (name === '' || contentTypeOf(name) === null) continue
          try {
            const buf = await fsp.readFile(path.join(assetsDir(wsDir, id), name))
            if (buf.length === 0 || buf.length > 8 * 1024 * 1024) continue
            images[name] = `data:${contentTypeOf(name)};base64,${buf.toString('base64')}`
          } catch {
            /* missing asset → omitted */
          }
        }
        value = { images }
      } else if (action === 'template') {
        const template = await readTemplate(payload.id)
        if (template === null) throw new Error('template not found')
        const state = runStateOf(await readIndex(wsDir), template.id)
        value = {
          template,
          versions: state.versions.map(v => ({ version: v.version, file: v.file, id: v.id, at: v.at, trigger: v.trigger, delta: v.delta })),
          last: state.last,
          schedule: state.schedule,
          running: running.has(runKey(wsDir, template.id)),
          projectCwd,
        }
      } else if (action === 'saveTemplate') {
        const id = sanitizeFlowId(payload.id)
        if (id === '') throw new Error('id is required')
        const existing = await readTemplate(id)
        if (existing === null) throw new Error('template not found')
        const next = {
          ...existing,
          name: sanitizeTitle(payload.name) || existing.name,
          prompt: typeof payload.prompt === 'string' ? payload.prompt.slice(0, LIMITS.promptMax) : existing.prompt,
          updatedAt: Date.now(),
        }
        await writeTemplate(next)
        value = { template: next }
      } else if (action === 'removeTemplate') {
        const id = sanitizeFlowId(payload.id)
        if (id === '') throw new Error('id is required')
        const existing = await readTemplate(id)
        if (existing === null) throw new Error('template not found')
        await fsp.rm(templatePath(id), { force: true })
        // Stop its timer in this project but keep every snapshot it produced.
        const index = await readIndex(wsDir)
        const state = runStateOf(index, id)
        await patchRun(wsDir, id, { versions: state.versions, schedule: null, last: state.last, sessionId: state.sessionId })
        value = { removed: true }
      } else if (action === 'distill') {
        const id = sanitizeFlowId(payload.id)
        if (id === '') throw new Error('id is required')
        const metas = await listFlows(wsDir)
        const meta = metas.find(entry => entry.id === id)
        if (meta === undefined) throw new Error('snapshot not found')
        const body = (await readBody(wsDir, meta)) ?? ''
        if (body.trim() === '') throw new Error('这条快照还是空的，没有可提炼的内容')
        const marker = /<!--bfc s=([^ ]+) t=(\d+)-->/.exec(body)
        let question = ''
        if (marker !== null) {
          try {
            const query = ctx.get('sessionQuery')
            const snapshot = query !== undefined && typeof query.readSession === 'function'
              ? await query.readSession(marker[1])
              : null
            const qa = extractTurn(snapshot?.events ?? [], Number(marker[2]))
            if (qa !== null) question = qa.question
          } catch {
            /* no session log → distill from the body alone */
          }
        }
        const prompt = buildDistillPrompt({ body, question })
        const { answer } = await runPrompt(projectCwd, prompt)
        const block = betweenMarkers(answer, TPL_OPEN, TPL_CLOSE) || answer.trim()
        const nameHit = /^\s*name\s*[:：]\s*(.+)$/m.exec(block)
        const name = sanitizeTitle(nameHit?.[1] ?? '') || sanitizeTitle(meta.title) || '未命名模板'
        const promptBody = (nameHit === null ? block : block.slice(block.indexOf('\n') + 1)).replace(/^---\s*\n/, '').trim()
        const now = Date.now()
        const template = await writeTemplate({
          id: mintTemplateId(),
          name,
          prompt: promptBody.slice(0, LIMITS.promptMax),
          createdAt: now,
          updatedAt: now,
          source: id,
        })
        await patchRun(wsDir, template.id, {
          versions: [{
            version: 1,
            file: meta.file,
            id: meta.id,
            at: now,
            trigger: 'manual',
            durationMs: 0,
            status: 'ok',
            delta: '首版快照',
            sessionId: '',
          }],
          last: { at: now, status: 'ok', durationMs: 0, trigger: 'manual', version: 1, delta: '首版快照', error: '' },
        })
        value = { template }
      } else if (action === 'run') {
        const templateId = sanitizeFlowId(payload.templateId)
        if (templateId === '') throw new Error('templateId is required')
        const key = runKey(wsDir, templateId)
        if (running.has(key)) throw new Error('这个模板正在执行')
        if (projectCwd === '' || !fs.existsSync(projectCwd)) throw new Error('拿不到这个工程的项目路径')
        // Fire and forget: the client polls `runState`.
        executeTemplate(wsDir, projectCwd, templateId, 'manual').catch(() => {})
        value = { started: true, templateId }
      } else if (action === 'runState') {
        const runningList = []
        for (const [key, info] of running.entries()) {
          if (!key.startsWith(`${wsDir}\u0000`)) continue
          runningList.push({ templateId: key.slice(wsDir.length + 1), ...info })
        }
        value = { running: runningList, projectCwd }
      } else if (action === 'schedule') {
        const templateId = sanitizeFlowId(payload.templateId)
        if (templateId === '') throw new Error('templateId is required')
        const template = await readTemplate(templateId)
        if (template === null) throw new Error('template not found')
        const mode = String(payload.mode ?? 'off')
        if (!['off', 'every', 'commit', 'cron'].includes(mode)) throw new Error('unknown schedule mode')
        const index = await readIndex(wsDir)
        const state = runStateOf(index, templateId)
        let schedule = null
        if (mode !== 'off') {
          const sig = gitSignature(projectCwd)
          schedule = {
            mode,
            enabled: payload.enabled !== false,
            everySeconds: Math.max(60, Number(payload.everySeconds) || 1800),
            cron: typeof payload.cron === 'string' ? String(payload.cron).trim().slice(0, 120) : '',
            // Re-arming starts a fresh clock: the next tick evaluates it at once
            // (still gated by "did the project change"), instead of inheriting
            // the previous schedule's timestamp.
            lastAt: 0,
            lastSignature: sig?.signature ?? '',
            lastCommit: sig?.head ?? '',
            updatedAt: Date.now(),
          }
        }
        await patchRun(wsDir, templateId, { versions: state.versions, schedule, last: state.last, sessionId: state.sessionId })
        value = { schedule }
      } else if (action === 'diff') {
        const aId = sanitizeFlowId(payload.a)
        const bId = sanitizeFlowId(payload.b)
        if (aId === '' || bId === '') throw new Error('a and b are required')
        const metas = await listFlows(wsDir)
        const a = metas.find(entry => entry.id === aId)
        const b = metas.find(entry => entry.id === bId)
        if (a === undefined || b === undefined) throw new Error('snapshot not found')
        const aBody = (await readBody(wsDir, a)) ?? ''
        const bBody = (await readBody(wsDir, b)) ?? ''
        value = { a: { id: a.id, title: a.title }, b: { id: b.id, title: b.title }, lines: lineDiff(aBody, bBody), delta: deltaSummary(aBody, bBody) }
      } else {
        throw new Error(`unknown action ${JSON.stringify(action)}`)
      }
      return respond({ ok: true, value })
    } catch (error) {
      return respond({
        ok: false,
        error: { code: 'internal', message: String(error?.message ?? error), details: {} },
      })
    }
  }

  async function serveAsset(request) {
    let url
    try {
      url = new URL(request.url)
    } catch {
      return new Response('bad request', { status: 400 })
    }
    const flowId = sanitizeFlowId(url.searchParams.get('flow'))
    const name = path.basename(String(url.searchParams.get('name') ?? ''))
    const type = contentTypeOf(name)
    if (flowId === '' || name === '' || type === null) return new Response('not found', { status: 404 })
    const candidates = []
    let root
    let entries
    try {
      await ensureShelves(cwdOfWorkspace)
      root = shelvesRoot()
      entries = fs.readdirSync(root)
    } catch {
      return new Response('not found', { status: 404 })
    }
    for (const entry of entries) {
      if (entry.startsWith('.')) continue
      candidates.push(path.join(root, entry, `${flowId}.assets`, name))
    }
    for (const file of candidates) {
      try {
        const data = await fsp.readFile(file)
        return new Response(data, {
          headers: { 'content-type': type, 'cache-control': 'private, max-age=2592000, immutable' },
        })
      } catch {
        /* try next workspace */
      }
    }
    return new Response('not found', { status: 404 })
  }

  ctx.effect(() => {
    startScheduler()
    return () => {
      if (tickTimer !== null) clearInterval(tickTimer)
      tickTimer = null
    }
  }, 'business-flows: scheduler')
}
