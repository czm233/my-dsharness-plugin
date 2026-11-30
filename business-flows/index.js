/**
 * Host half of Business Flows (业务流程).
 *
 * A per-workspace markdown shelf that lives INSIDE the user's Obsidian vault
 * (<vault>/business-flows/<project>/), so notes and their images are never
 * kept under ~/.dsh where an app update/cleanup could wipe them, and Obsidian
 * itself can browse/search them. Every note is a REAL <flowId>.md file;
 * images live in a sibling <flowId>.assets/ folder and are referenced
 * relatively, so links resolve natively in Obsidian. The vault is the one
 * Obsidian has open (read from its obsidian.json), overridable with
 * BUSINESS_FLOWS_VAULT. <workspace-key> is the session-store directory name
 * that encodes the session's cwd; it maps to a readable project folder name,
 * so every session of the same project shares one shelf and other projects
 * see their own. Data written by 0.4.x under ~/.dsh/storages/business-flows
 * is moved into the vault once, on first use.
 *
 * Collecting appends the turn's question + answer as a markdown section
 * (marker comment enables duplicate detection); the note is plain text from
 * then on — the user edits and appends freely in the tab.
 *
 * RPC actions (client → host, /api/business-flows/rpc):
 *   list    { sessionId }                          → { flows }
 *   flow    { sessionId, id }                      → { flow: {id,title,body} }
 *   create  { sessionId, title }                   → { flow }
 *   rename  { sessionId, id, title }               → { flow }
 *   remove  { sessionId, id }                      → { removed: true }
 *   collect { sessionId, turn | messageId, flowId? | title? } → { flow, duplicate? }
 *   save    { sessionId, id, body }                → { flow }
 *   upload  { sessionId, id, name, dataBase64 }    → { name }
 * GET /api/business-flows/asset?flow=<id>&name=<file> serves note images.
 */

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'

const ROUTE = '/api/business-flows/rpc'
const ASSET_ROUTE = '/api/business-flows/asset'
const LIMITS = {
  titleMax: 60,
  questionMax: 20000,
  answerMax: 120000,
  bodyMax: 512 * 1024,
  uploadMax: 12 * 1024 * 1024,
  flowsMax: 200,
}
const ASSET_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }

function dshHome() {
  const raw = process.env.DSH_HOME && process.env.DSH_HOME.trim() !== '' ? process.env.DSH_HOME.trim() : ''
  return raw !== '' ? raw : path.join(os.homedir(), '.dsh')
}

function sessionsRoot() {
  return path.join(dshHome(), 'sessions')
}

const STORAGE_DIR = 'business-flows'
const INDEX_FILE = '.bfc-index.json'
const SHELF_MARKER = '.bfc-workspace'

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
 * into the vault. Idempotent: an absent/empty legacy root is a no-op, and a
 * legacy note created after migration is only ever read, never written, there.
 * readCwd(key) lets each shelf get its real project name instead of the key.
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

let shelvesReady = null
/** Memoized: every storage call first makes sure legacy data moved. */
function ensureShelves(readCwd) {
  if (shelvesReady === null) {
    shelvesReady = migrateLegacyShelves(readCwd).catch((error) => {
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
 * ~/.dsh/sessions/<encoded-workspace>/session-<id>/… — the encoded directory
 * name is itself filesystem-safe, so it doubles as the storage folder name.
 * The client-prop session id may arrive with or without the canonical
 * `session-` prefix; try every shape. @returns {string} encoded workspace
 * directory name, or '' when unknown.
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

function notePath(wsDir, id) {
  return path.join(wsDir, `${sanitizeFlowId(id)}.md`)
}

function assetsDir(wsDir, id) {
  return path.join(wsDir, `${sanitizeFlowId(id)}.assets`)
}

async function readBody(wsDir, id) {
  try {
    return await fsp.readFile(notePath(wsDir, id), 'utf8')
  } catch {
    return null
  }
}

async function writeBody(wsDir, id, body) {
  await fsp.mkdir(wsDir, { recursive: true })
  await fsp.writeFile(notePath(wsDir, id), String(body ?? ''), 'utf8')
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
    const pad = (n) => String(n).padStart(2, '0')
    const stamp = Number.isFinite(at.getTime())
      ? `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`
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
  await writeBody(wsDir, id, body)
  await fsp.rm(path.join(wsDir, `${sanitizeFlowId(id)}.json`), { force: true })
  return body
}

async function readNote(wsDir, id, titleFallback) {
  const flowId = sanitizeFlowId(id)
  if (flowId === '') return null
  let body = await readBody(wsDir, flowId)
  if (body === null) {
    // legacy structured note → fold into markdown on first touch
    try {
      const raw = await fsp.readFile(path.join(wsDir, `${flowId}.json`), 'utf8')
      body = await migrateLegacyJson(wsDir, flowId, JSON.parse(raw))
    } catch {
      body = null
    }
  }
  if (body === null) return null
  return { id: flowId, title: titleFallback ?? flowId, body }
}

async function readIndex(wsDir) {
  for (const name of [INDEX_FILE, 'index.json']) {
    try {
      const raw = await fsp.readFile(path.join(wsDir, name), 'utf8')
      const index = JSON.parse(raw)
      if (index !== null && typeof index === 'object' && Array.isArray(index.flows)) {
        if (name !== INDEX_FILE) await writeIndex(wsDir, index.flows).catch(() => {})
        return index
      }
    } catch {
      /* missing or corrupt → try next / rebuild below */
    }
  }
  return null
}

async function writeIndex(wsDir, flows) {
  await fsp.mkdir(wsDir, { recursive: true })
  await fsp.writeFile(path.join(wsDir, INDEX_FILE), JSON.stringify({ flows }, null, 2), 'utf8')
  await fsp.rm(path.join(wsDir, 'index.json'), { force: true })
}

/** Notes of one workspace: scan the real .md files, merge stored titles, newest first. */
async function listFlows(wsDir) {
  let names
  try {
    names = await fsp.readdir(wsDir)
  } catch {
    return []
  }
  const index = await readIndex(wsDir)
  const titleById = new Map((index?.flows ?? []).map(meta => [meta.id, meta]))
  // scan real .md notes plus legacy 0.1 structured .json notes (migrated on open)
  const ids = names
    .filter(name => !name.startsWith('.'))
    .filter(name => name.endsWith('.md') || (name.endsWith('.json') && name !== 'index.json'))
    .map(name => name.slice(0, name.lastIndexOf('.')))
  const metas = []
  for (const id of ids) {
    const stored = titleById.get(id)
    let createdAt = stored?.createdAt ?? 0
    let stat = null
    try {
      stat = await fsp.stat(notePath(wsDir, id))
    } catch {
      try {
        stat = await fsp.stat(path.join(wsDir, `${id}.json`))
      } catch {
        continue
      }
    }
    const updatedAt = stat.mtimeMs
    if (!createdAt) createdAt = updatedAt
    metas.push({ id, title: stored?.title ?? id, createdAt, updatedAt })
  }
  metas.sort((a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0))
  const same = JSON.stringify(metas.map(m => [m.id, m.title, Math.round(m.createdAt), Math.round(m.updatedAt)]))
    === JSON.stringify((index?.flows ?? []).map(m => [m.id, m.title, Math.round(m.createdAt), Math.round(m.updatedAt)]))
  if (!same) await writeIndex(wsDir, metas).catch(() => {})
  return metas
}

/** Serialize mutations per workspace: rapid double-collect must not lose a section. */
const locks = new Map()
function withLock(key, fn) {
  const previous = locks.get(key) ?? Promise.resolve()
  const next = previous.then(fn, fn)
  locks.set(key, next.catch(() => {}))
  return next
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
 * message (and after the previous turn's last one); the answer is the turn's
 * last committed assistant text. Returns null when the turn has no answer.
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

/** Resolve a turn number from one assistant message id (the actions row knows only the message). */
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
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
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
      const disposables = [
        child.connection.fetch.register({
          path: ROUTE,
          methods: ['POST'],
          fetch: (request) => serve(request),
        }),
        child.connection.fetch.register({
          path: ASSET_ROUTE,
          methods: ['GET'],
          fetch: (request) => serveAsset(request),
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
    return shelfDirFor(key, cwd)
  }

  async function createFlow(wsDir, rawTitle) {
    const existing = await listFlows(wsDir)
    if (existing.length >= LIMITS.flowsMax) throw new Error('flow limit reached')
    const now = Date.now()
    const taken = new Set(existing.map(meta => meta.title))
    const title = sanitizeTitle(rawTitle) !== '' ? sanitizeTitle(rawTitle) : defaultTitle(now, taken)
    const flow = { id: mintFlowId(), title, createdAt: now, updatedAt: now }
    await writeBody(wsDir, flow.id, '')
    await writeIndex(wsDir, [flow, ...existing])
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
    const wsDir = await requireWorkspace(sessionId)
    return withLock(wsDir, async () => {
      let flow = null
      let title = ''
      const flowId = sanitizeFlowId(payload.flowId)
      if (flowId !== '') {
        const metas = await listFlows(wsDir)
        const meta = metas.find(entry => entry.id === flowId)
        if (meta === undefined) throw new Error('flow not found')
        title = meta.title
        flow = { id: flowId }
      } else {
        const created = await createFlow(wsDir, sanitizeTitle(payload.title))
        flow = { id: created.id }
        title = created.title
      }
      let body = await readBody(wsDir, flow.id) ?? ''
      const marker = `<!--bfc s=${String(sessionId).replace(/-{2,}/g, '-')} t=${turn}-->`
      if (body.includes(marker)) return { flow: { ...flow, title, body }, duplicate: true }
      const at = Date.now()
      body = `${body}${body.endsWith('\n') || body === '' ? '' : '\n'}\n${sectionOf(qa, sessionId, turn, at)}`
      await writeBody(wsDir, flow.id, body.slice(0, LIMITS.bodyMax))
      const metas = await listFlows(wsDir)
      return { flow: metas.find(entry => entry.id === flow.id) ?? { ...flow, title }, appended: true }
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
      const wsDir = await requireWorkspace(sessionId)
      let value
      if (action === 'list') {
        value = { flows: await listFlows(wsDir) }
      } else if (action === 'search') {
        const query = String(payload.query ?? '').trim().toLowerCase()
        const metas = await listFlows(wsDir)
        if (query === '') {
          value = { flows: metas }
        } else {
          const hits = []
          for (const meta of metas) {
            if (meta.title.toLowerCase().includes(query)) {
              hits.push(meta)
              continue
            }
            const body = await readBody(wsDir, meta.id)
            if (body !== null && body.toLowerCase().includes(query)) hits.push(meta)
          }
          value = { flows: hits }
        }
      } else if (action === 'flow') {
        const metas = await listFlows(wsDir)
        const meta = metas.find(entry => entry.id === sanitizeFlowId(payload.id))
        const note = meta === undefined ? null : await readNote(wsDir, meta.id, meta.title)
        if (note === null) throw new Error('flow not found')
        value = { flow: { ...meta, body: note.body } }
      } else if (action === 'create') {
        value = { flow: await withLock(wsDir, () => createFlow(wsDir, sanitizeTitle(payload.title))) }
      } else if (action === 'rename' || action === 'remove') {
        const id = sanitizeFlowId(payload.id)
        if (id === '') throw new Error('id is required')
        value = await withLock(wsDir, async () => {
          if (action === 'rename') {
            const title = sanitizeTitle(payload.title)
            if (title === '') throw new Error('title is required')
            const metas = await listFlows(wsDir)
            if (!metas.some(entry => entry.id === id)) throw new Error('flow not found')
            const updated = metas.map(meta => meta.id === id ? { ...meta, title } : meta)
            await writeIndex(wsDir, updated)
            return { flow: updated.find(meta => meta.id === id) }
          }
          await fsp.rm(notePath(wsDir, id), { force: true })
          await fsp.rm(assetsDir(wsDir, id), { recursive: true, force: true })
          const metas = (await listFlows(wsDir)).filter(entry => entry.id !== id)
          await writeIndex(wsDir, metas)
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
          if (!metas.some(entry => entry.id === id)) throw new Error('flow not found')
          await writeBody(wsDir, id, payload.body.slice(0, LIMITS.bodyMax))
          const next = await listFlows(wsDir)
          return { flow: next.find(entry => entry.id === id) ?? null }
        })
      } else if (action === 'upload') {
        value = await withLock(wsDir, () => uploadFor(payload, wsDir))
      } else if (action === 'openPath') {
        value = await openFor(payload)
      } else if (action === 'assets') {
        // Note images travel through the authorized RPC channel as data URLs:
        // a plain <img> GET cannot authenticate against connection routes.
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
}
