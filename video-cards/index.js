/**
 * Host half of the Video Cards plugin: two anonymous search adapters (Bilibili, YouTube),
 * per-platform link resolvers (Bilibili / YouTube / Vimeo / Dailymotion) and one route
 * `/api/video-cards/rpc`.
 *
 * The plugin is deliberately split in two layers. Search is optional: cards are driven by
 * the video links that actually appeared in a turn, so a link quoted from a web search or
 * typed by the model gets the same card row as a `video_search` result. No login, no user
 * cookies; Bilibili's anonymous cookie jar exists only to pass its 412 gate.
 */

import { normalizeConfig, readConfig } from './config.js'
import { makeRoutes } from './routes.js'
import { transcribeVideo } from './transcribe.js'

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const TOOL_NAME = 'video_search'
const TRANSCRIPT_TOOL = 'video_transcript'
const ROUTE = '/api/video-cards/rpc'
// Cards follow the source: whatever the search page carries is shown, never a display quota.
// The only ceiling left is a runaway guard for pathological turns (hundreds of links).
const MAX_CARDS_PER_PLATFORM = 100
const COVER_WIDTH = 360
const CACHE_TTL = 30 * 60 * 1000
const CACHE_MAX = 120

/** Cover hosts per platform; anything else is refused before a fetch happens. */
const COVERS = {
  bilibili: { hosts: /(^|\.)hdslb\.com$/i, referer: 'https://www.bilibili.com/' },
  youtube: { hosts: /^(i\.ytimg\.com|img\.youtube\.com|yt3\.ggpht\.com)$/i, referer: 'https://www.youtube.com/' },
  vimeo: { hosts: /(^|\.)vimeocdn\.com$/i, referer: 'https://vimeo.com/' },
  dailymotion: { hosts: /(^|\.)dmcdn\.net$/i, referer: 'https://www.dailymotion.com/' },
  archive: { hosts: /(^|\.)archive\.org$/i, referer: 'https://archive.org/' },
}

// PeerTube is federated: covers live on whichever instance serves the video. An instance is
// trusted only after it showed up in a search result, never straight from a user URL.
const peerTubeHosts = new Set()

/** Remember a PeerTube instance host so its own covers pass the allowlist. */
function allowPeerTubeHost(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl ?? ''))
    if (parsed.protocol !== 'https:') return
    if (!/^[a-z0-9.-]+$/i.test(parsed.hostname)) return
    peerTubeHosts.add(parsed.hostname)
  } catch {
    // Not a URL: nothing to remember.
  }
}

/** Canonical page for a card whose host-side URL was stripped from the model payload. */
export function platformUrl(platform, id) {
  if (platform === 'bilibili') return `https://www.bilibili.com/video/${id}`
  if (platform === 'youtube') return `https://www.youtube.com/watch?v=${id}`
  if (platform === 'vimeo') return `https://vimeo.com/${id}`
  if (platform === 'dailymotion') return `https://www.dailymotion.com/video/${id}`
  if (platform === 'archive') return `https://archive.org/details/${id}`
  return ''
}

/** Strip the search API's <em> highlights and decode the entities it escapes. */
function plainText(raw) {
  return String(raw ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Normalize a protocol-relative Bilibili image URL. */
function httpsImage(pic) {
  const value = String(pic ?? '').trim()
  if (value === '') return ''
  if (value.startsWith('//')) return `https:${value}`
  if (value.startsWith('http://')) return `https://${value.slice(7)}`
  return value
}

/** `1234` → `20:34`; the card badge expects a clock, not a count of seconds. */
function clock(seconds) {
  const total = Number(seconds)
  if (!Number.isFinite(total) || total <= 0) return ''
  const s = Math.round(total)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const rest = s % 60
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m)
  return `${h > 0 ? `${h}:` : ''}${mm}:${String(rest).padStart(2, '0')}`
}

/** One card in the shape the client renders; every field is display-only. */
function card(platform, id, fields) {
  return {
    platform,
    id,
    title: plainText(fields?.title ?? ''),
    author: plainText(fields?.author ?? ''),
    duration: String(fields?.duration ?? ''),
    play: Number.isFinite(Number(fields?.play)) ? Number(fields.play) : 0,
    pic: httpsImage(fields?.pic ?? ''),
    url: typeof fields?.url === 'string' && fields.url !== '' ? fields.url : platformUrl(platform, id),
  }
}

/* ------------------------------------------------------------------ caching */

const cardCache = new Map()
const coverCache = new Map()

function cacheGet(store, key) {
  const hit = store.get(key)
  if (hit === undefined) return undefined
  if (Date.now() - hit.at > CACHE_TTL) { store.delete(key); return undefined }
  return hit.value
}

function cacheSet(store, key, value) {
  store.set(key, { value, at: Date.now() })
  if (store.size > CACHE_MAX) store.delete(store.keys().next().value)
}

/* ----------------------------------------------------------- URL classification */

const URL_RE = /https?:\/\/[^\s<>"'`（）()【】\[\]，。、；：！？“”‘’]+/g

/**
 * Map one user-visible video URL to `{platform, id}`. Unknown hosts return undefined:
 * a generic page is not a video card, and guessing would pull arbitrary links into the row.
 */
export function classifyUrl(raw) {
  let parsed
  try {
    // Text next to a link often ends in punctuation ("看这个 https://youtu.be/xxx，很好").
    parsed = new URL(String(raw ?? '').trim().replace(/[.,;:!?)\]】”。，、；：！？]+$/, ''))
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '')
  const path = parsed.pathname
  let match

  if (host === 'b23.tv') return { platform: 'bilibili', short: parsed.href }
  if (host === 'bilibili.com' || host.endsWith('.bilibili.com')) {
    match = path.match(/\/video\/(BV[0-9A-Za-z]{8,})/)
    if (match) return { platform: 'bilibili', id: match[1] }
    match = path.match(/\/video\/av(\d+)/i)
    if (match) return { platform: 'bilibili', id: match[1] }
    return undefined
  }
  if (host === 'youtu.be') {
    match = path.match(/^\/([A-Za-z0-9_-]{6,})/)
    if (match) return { platform: 'youtube', id: match[1] }
    return undefined
  }
  if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtube-nocookie.com') {
    const v = parsed.searchParams.get('v')
    if (v !== null && /^[A-Za-z0-9_-]{6,}$/.test(v)) return { platform: 'youtube', id: v }
    match = path.match(/^\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{6,})/)
    if (match) return { platform: 'youtube', id: match[1] }
    return undefined
  }
  if (host === 'vimeo.com' || host === 'player.vimeo.com' || host.endsWith('.vimeo.com')) {
    match = path.match(/\/(\d{5,})/)
    if (match) return { platform: 'vimeo', id: match[1] }
    return undefined
  }
  if (host === 'dai.ly') {
    match = path.match(/^\/([A-Za-z0-9_-]+)/)
    if (match) return { platform: 'dailymotion', id: match[1] }
    return undefined
  }
  if (host === 'dailymotion.com' || host.endsWith('.dailymotion.com')) {
    match = path.match(/\/video\/([A-Za-z0-9_-]+)/)
    if (match) return { platform: 'dailymotion', id: match[1] }
    return undefined
  }
  return undefined
}

/* ------------------------------------------------------------------- bilibili */

let cookieJar = { value: '', at: 0 }
const COOKIE_TTL = 10 * 60 * 1000

/** Prime the anonymous cookie jar from the homepage; `force` re-primes after a 412. */
async function anonymousCookies(force = false) {
  if (!force && cookieJar.value !== '' && Date.now() - cookieJar.at < COOKIE_TTL) return cookieJar.value
  const response = await fetch('https://www.bilibili.com/', {
    headers: { 'User-Agent': UA, Accept: 'text/html' },
    signal: AbortSignal.timeout(12_000),
  })
  const list = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : []
  const value = list.map((entry) => entry.split(';')[0]).join('; ')
  cookieJar = { value, at: Date.now() }
  return value
}

/** Anonymous video search; one cookie re-prime retry covers Bilibili's 412 gate. */
async function searchBilibili(query) {
  const url = new URL('https://api.bilibili.com/x/web-interface/search/type')
  url.searchParams.set('search_type', 'video')
  url.searchParams.set('keyword', query)
  url.searchParams.set('page', '1')
  const attempt = async (forceCookies) => {
    const cookie = await anonymousCookies(forceCookies)
    return fetch(url, {
      headers: {
        'User-Agent': UA,
        Referer: 'https://www.bilibili.com/',
        Accept: 'application/json',
        ...(cookie === '' ? {} : { Cookie: cookie }),
      },
      signal: AbortSignal.timeout(15_000),
    })
  }
  let response = await attempt(false)
  if (response.status === 412) response = await attempt(true)
  if (!response.ok) throw new Error(`B站搜索接口返回 HTTP ${response.status}（可能触发了风控）`)
  const body = await response.json()
  if (body?.code !== 0) throw new Error(`B站搜索接口返回 code ${body?.code}：${plainText(body?.message).slice(0, 80)}`)
  const rows = Array.isArray(body?.data?.result) ? body.data.result : []
  const items = []
  for (const row of rows) {
    const bvid = typeof row?.bvid === 'string' ? row.bvid.trim() : ''
    if (bvid === '') continue
    items.push(card('bilibili', bvid, {
      title: row.title,
      author: row.author,
      duration: row.duration,
      play: row.play,
      pic: row.pic,
    }))
  }
  return items
}

/** One Bilibili video by id (`BV...` or numeric aid), through the public view API. */
async function resolveBilibili(id) {
  const param = /^BV/i.test(id) ? `bvid=${encodeURIComponent(id)}` : `aid=${encodeURIComponent(id)}`
  const cookie = await anonymousCookies()
  const response = await fetch(`https://api.bilibili.com/x/web-interface/view?${param}`, {
    headers: {
      'User-Agent': UA,
      Referer: 'https://www.bilibili.com/',
      Accept: 'application/json',
      ...(cookie === '' ? {} : { Cookie: cookie }),
    },
    signal: AbortSignal.timeout(12_000),
  })
  if (!response.ok) throw new Error(`B站视频接口返回 HTTP ${response.status}`)
  const body = await response.json()
  if (body?.code !== 0 || body?.data === undefined) throw new Error(`B站视频接口返回 code ${body?.code}`)
  const data = body.data
  return card('bilibili', String(data.bvid ?? id), {
    title: data.title,
    author: data.owner?.name,
    duration: clock(data.duration),
    play: data.stat?.view,
    pic: data.pic,
  })
}

/** `b23.tv` share links expand to a normal video page through their redirect. */
async function expandBilibiliShort(href) {
  const response = await fetch(href, { headers: { 'User-Agent': UA }, redirect: 'manual', signal: AbortSignal.timeout(8_000) })
  const location = response.headers.get('location')
  if (location === null) return undefined
  const classified = classifyUrl(new URL(location, href).href)
  return classified?.platform === 'bilibili' ? classified : undefined
}

/* -------------------------------------------------------------------- youtube */

/** Balanced-brace slice starting at `start`, string-aware; YouTube's blob is one huge object. */
function balancedJson(text, start) {
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < text.length; index += 1) {
    const ch = text[index]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return text.slice(start, index + 1)
    }
  }
  throw new Error('YouTube 页面数据不完整')
}

/** Turn one `videoRenderer` into a card; separators and badges stay out of the title. */
function youtubeCard(renderer) {
  const id = typeof renderer?.videoId === 'string' ? renderer.videoId : ''
  if (id === '') return undefined
  const title = renderer?.title?.runs?.[0]?.text ?? renderer?.title?.simpleText ?? ''
  const author = renderer?.ownerText?.runs?.[0]?.text ?? renderer?.longBylineText?.runs?.[0]?.text ?? ''
  const viewText = renderer?.viewCountText?.simpleText ?? renderer?.viewCountText?.runs?.[0]?.text ?? ''
  const thumbs = Array.isArray(renderer?.thumbnail?.thumbnails) ? renderer.thumbnail.thumbnails : []
  const pic = thumbs.length > 0 ? thumbs[thumbs.length - 1]?.url : ''
  return card('youtube', id, {
    title,
    author,
    duration: renderer?.lengthText?.simpleText ?? '',
    play: Number(String(viewText).replace(/[^\d]/g, '')) || 0,
    pic,
  })
}

/** Walk the page model and pick up every video renderer, in display order. */
export function parseYouTubePage(html, limit = Infinity) {
  const marker = html.indexOf('ytInitialData')
  if (marker < 0) throw new Error('YouTube 页面结构变了（没有 ytInitialData）')
  const start = html.indexOf('{', marker)
  if (start < 0) throw new Error('YouTube 页面结构变了（ytInitialData 不是对象）')
  const data = JSON.parse(balancedJson(html, start))
  const items = []
  const seen = new Set()
  const visit = (node) => {
    if (items.length >= limit || node === null || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const child of node) visit(child)
      return
    }
    const renderer = node.videoRenderer
    if (renderer !== undefined) {
      const item = youtubeCard(renderer)
      if (item !== undefined && !seen.has(item.id)) {
        seen.add(item.id)
        items.push(item)
      }
    }
    for (const key of Object.keys(node)) {
      if (key !== 'videoRenderer') visit(node[key])
    }
  }
  visit(data)
  return items
}

/** Anonymous YouTube search: the result page carries everything the card needs. */
async function searchYouTube(query) {
  const url = new URL('https://www.youtube.com/results')
  url.searchParams.set('search_query', query)
  url.searchParams.set('hl', 'en')
  const response = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' },
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new Error(`YouTube 搜索返回 HTTP ${response.status}`)
  return parseYouTubePage(await response.text())
}

/* ------------------------------------------------------ dailymotion / peertube / archive */

/**
 * Dailymotion scores by how many words of the query a title/tag hits, with common words
 * weighing the same as the topic word: feeding it the whole sentence lets 「零基础/教程」
 * fill every slot with unrelated teaching channels (measured 20/20 irrelevant). So this
 * adapter sends only the first word — the topic one — and keeps a title check behind it.
 */
function dailymotionTerm(query) {
  const first = String(query ?? '').trim().split(/\s+/).filter((part) => part !== '')[0]
  return first ?? ''
}

/** Latin terms must appear whole; a Chinese term counts when any 2-char slice shows up. */
function titleMentions(title, term) {
  const haystack = String(title ?? '').toLowerCase()
  const needle = String(term ?? '').toLowerCase()
  if (needle === '') return true
  if (/^[\x20-\x7e]+$/.test(needle) || needle.length < 2) return haystack.includes(needle)
  for (let at = 0; at + 2 <= needle.length; at += 1) {
    if (haystack.includes(needle.slice(at, at + 2))) return true
  }
  return false
}

/** Dailymotion's public read API needs no key and no login. */
async function searchDailymotion(query) {
  const term = dailymotionTerm(query)
  const url = new URL('https://api.dailymotion.com/videos')
  url.searchParams.set('search', term === '' ? query : term)
  url.searchParams.set('limit', '20')
  url.searchParams.set('sort', 'relevance')
  url.searchParams.set('fields', 'id,title,owner.screenname,duration,thumbnail_360_url,views_total')
  const response = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new Error(`Dailymotion 搜索返回 HTTP ${response.status}`)
  const body = await response.json()
  const rows = Array.isArray(body?.list) ? body.list : []
  return rows.filter((row) => titleMentions(row?.title, term)).map((row) => card('dailymotion', String(row?.id ?? ''), {
    title: row?.title,
    author: row?.['owner.screenname'],
    duration: clock(row?.duration),
    play: row?.views_total,
    pic: row?.thumbnail_360_url,
  })).filter((item) => item.id !== '')
}

/** PeerTube through SepiaSearch, the federation's own global index: no key, any instance. */
async function searchPeerTube(query) {
  const url = new URL('https://sepiasearch.org/api/v1/search/videos')
  url.searchParams.set('search', query)
  url.searchParams.set('count', '20')
  const response = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new Error(`PeerTube 搜索返回 HTTP ${response.status}`)
  const body = await response.json()
  const rows = Array.isArray(body?.data) ? body.data : []
  const seen = new Set()
  const items = []
  for (const row of rows) {
    const page = typeof row?.url === 'string' ? row.url : ''
    if (page === '' || seen.has(page)) continue
    seen.add(page)
    const item = card('peertube', String(row?.shortUUID ?? row?.uuid ?? page), {
      title: row?.name,
      author: row?.channel?.displayName ?? row?.account?.displayName,
      duration: clock(row?.duration),
      play: row?.views,
      pic: row?.thumbnailUrl,
      url: page,
    })
    allowPeerTubeHost(page)
    allowPeerTubeHost(item.pic)
    items.push(item)
  }
  return items
}

/** Archive.org's advanced search is open: lectures, conference recordings, old media. */
async function searchArchive(query) {
  const url = new URL('https://archive.org/advancedsearch.php')
  url.searchParams.set('q', `${query} AND mediatype:(movies)`)
  for (const field of ['identifier', 'title', 'creator', 'downloads']) url.searchParams.append('fl[]', field)
  url.searchParams.set('sort[]', 'downloads desc')
  url.searchParams.set('rows', '20')
  url.searchParams.set('page', '1')
  url.searchParams.set('output', 'json')
  const response = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new Error(`Archive.org 搜索返回 HTTP ${response.status}`)
  const body = await response.json()
  const rows = Array.isArray(body?.response?.docs) ? body.response.docs : []
  const items = []
  for (const row of rows) {
    const id = String(row?.identifier ?? '')
    if (id === '') continue
    const creator = Array.isArray(row?.creator) ? row.creator[0] : row?.creator
    items.push(card('archive', id, {
      title: row?.title,
      author: creator,
      duration: '',
      play: row?.downloads,
      pic: `https://archive.org/services/img/${encodeURIComponent(id)}`,
    }))
  }
  return items
}

/**
 * 搜索渠道暂时只留 B站 + YouTube（2026-11-25）。Dailymotion 按"命中几个词"计分、中文查询成列跑偏；
 * PeerTube 返回钢琴/葡萄酒；Archive 一半是 B站搬运的翻唱。三个搜索函数与链接解析都保留，恢复时把
 * 对应条目放回下表、并在工具枚举里加回平台名即可。
 */
const SEARCHERS = {
  bilibili: searchBilibili,
  youtube: searchYouTube,
}
const SEARCH_PLATFORMS = Object.keys(SEARCHERS)

/** One YouTube video by id, through the public oEmbed endpoint (title/author/cover). */
async function resolveYouTube(id) {
  const target = `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`
  const response = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(target)}&format=json`, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(12_000),
  })
  if (!response.ok) throw new Error(`YouTube oEmbed 返回 HTTP ${response.status}`)
  const body = await response.json()
  return card('youtube', id, { title: body.title, author: body.author_name, pic: body.thumbnail_url })
}

/* -------------------------------------------------------------- vimeo / dm */

/** Vimeo's public oEmbed carries title, author, cover and duration. */
async function resolveVimeo(id) {
  const target = `https://vimeo.com/${encodeURIComponent(id)}`
  const response = await fetch(`https://vimeo.com/api/oembed.json?url=${encodeURIComponent(target)}`, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(12_000),
  })
  if (!response.ok) throw new Error(`Vimeo oEmbed 返回 HTTP ${response.status}`)
  const body = await response.json()
  return card('vimeo', id, {
    title: body.title,
    author: body.author_name,
    duration: clock(body.duration),
    pic: body.thumbnail_url,
  })
}

/** Dailymotion's public API answers without a key. */
async function resolveDailymotion(id) {
  const fields = 'title,owner.screenname,duration,thumbnail_360_url'
  const response = await fetch(`https://api.dailymotion.com/video/${encodeURIComponent(id)}?fields=${fields}`, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(12_000),
  })
  if (!response.ok) throw new Error(`Dailymotion 接口返回 HTTP ${response.status}`)
  const body = await response.json()
  return card('dailymotion', id, {
    title: body.title,
    author: body['owner.screenname'],
    duration: clock(body.duration),
    pic: body.thumbnail_360_url,
  })
}

const RESOLVERS = {
  bilibili: resolveBilibili,
  youtube: resolveYouTube,
  vimeo: resolveVimeo,
  dailymotion: resolveDailymotion,
}

/** Resolve one `{platform, id}` seed into a full card, memoized for half an hour. */
async function resolveSeed(seed) {
  const resolver = RESOLVERS[seed.platform]
  if (resolver === undefined || seed.id === undefined) return undefined
  if (seed.title !== undefined) return seed
  const key = `${seed.platform}:${seed.id}`
  const cached = cacheGet(cardCache, key)
  if (cached !== undefined) return cached
  try {
    const value = await resolver(seed.id)
    if (value.title === '') return undefined
    cacheSet(cardCache, key, value)
    return value
  } catch {
    return undefined
  }
}

/* ------------------------------------------------------------------ turn fold */

function textOfContent(content) {
  return Array.isArray(content)
    ? content.filter((item) => item?.type === 'text' && typeof item.text === 'string').map((item) => item.text).join('')
    : ''
}

/** JSON payload of a tool result, if the tool rendered one. */
function jsonPayload(text) {
  const start = text.indexOf('{')
  if (start < 0) return undefined
  try {
    return JSON.parse(text.slice(start))
  } catch {
    return undefined
  }
}

/**
 * Everything in one turn that should become a card: the `video_search` results (which the
 * model-facing payload keeps as platform + id) plus every video link quoted in the turn's
 * assistant text. Order follows first appearance; duplicates collapse to one card.
 */
export function collectTurnSeeds(events, turn) {
  const callIds = new Set()
  for (const event of events) {
    if (event?.type !== 'tool/call' || event?.data?.turn !== turn) continue
    if (event.data.name === TOOL_NAME) callIds.add(event.data.callId)
  }
  const seeds = new Map()
  const texts = []
  for (const event of events) {
    if (event?.data?.turn !== turn) continue
    if (event.type === 'tool/result' && callIds.has(event.data?.message?.toolCallId)) {
      const text = textOfContent(event.data.message.content)
      texts.push(text)
      const value = jsonPayload(text)
      for (const item of value?.items ?? []) {
        if (typeof item?.platform !== 'string' || typeof item?.id !== 'string') continue
        seeds.set(`${item.platform}:${item.id}`, { ...item, url: item.url ?? platformUrl(item.platform, item.id) })
      }
      continue
    }
    if (event.type === 'assistant/message') {
      const text = textOfContent(event.data?.message?.content)
      if (text !== '') texts.push(text)
    }
  }
  for (const text of texts) {
    for (const match of text.matchAll(URL_RE)) {
      const classified = classifyUrl(match[0])
      if (classified === undefined) continue
      if (classified.short !== undefined) {
        seeds.set(`short:${classified.short}`, { platform: 'bilibili', short: classified.short })
        continue
      }
      const key = `${classified.platform}:${classified.id}`
      if (!seeds.has(key)) seeds.set(key, classified)
    }
  }
  return [...seeds.values()]
}

/** Keep the first MAX_CARDS_PER_PLATFORM seeds of every platform, in first-appearance order. */
export function capPerPlatform(seeds) {
  const taken = new Map()
  const kept = []
  for (const seed of seeds) {
    const platform = typeof seed?.platform === 'string' ? seed.platform : 'unknown'
    const used = taken.get(platform) ?? 0
    if (used >= MAX_CARDS_PER_PLATFORM) continue
    taken.set(platform, used + 1)
    kept.push(seed)
  }
  return kept
}

/** Resolve every seed, expand share links, drop what cannot be identified. */
export async function resolveTurnSeeds(seeds) {
  const expanded = await Promise.all(seeds.map(async (seed) => {
    if (seed.short === undefined) return seed
    try {
      const classified = await expandBilibiliShort(seed.short)
      return classified ?? undefined
    } catch {
      return undefined
    }
  }))
  const resolved = await Promise.all(expanded.map((seed) => (seed === undefined ? undefined : resolveSeed(seed))))
  const seen = new Set()
  const items = []
  for (const item of resolved) {
    if (item === undefined) continue
    const key = `${item.platform}:${item.id}`
    if (seen.has(key)) continue
    seen.add(key)
    items.push(item)
  }
  return items
}

/** Search results already in the turn, without touching the network. */
export function foldTurnCards(events, turn) {
  const items = capPerPlatform(collectTurnSeeds(events, turn))
    .filter((seed) => seed.title !== undefined && seed.short === undefined)
  return items.length > 0 ? items : undefined
}

/* --------------------------------------------------------------------- covers */

/** Fetch one cover and hand it back as a data URL; only known image CDNs are allowed. */
export async function coverAsDataUrl(rawUrl) {
  let parsed
  try {
    parsed = new URL(String(rawUrl ?? ''))
  } catch {
    throw new Error('cover url is not a URL')
  }
  if (parsed.protocol !== 'https:') throw new Error('cover url must be https')
  const platform = Object.keys(COVERS).find((name) => COVERS[name].hosts.test(parsed.hostname))
    ?? (peerTubeHosts.has(parsed.hostname) ? 'peertube' : undefined)
  if (platform === undefined) throw new Error(`cover host not allowed: ${parsed.hostname}`)
  const cached = cacheGet(coverCache, parsed.href)
  if (cached !== undefined) return cached
  // Bilibili's CDN accepts a resize suffix; a small webp keeps the RPC payload short.
  if (platform === 'bilibili') parsed.pathname = `${parsed.pathname.replace(/@.*$/, '')}@${COVER_WIDTH}w.webp`
  const response = await fetch(parsed, {
    headers: { 'User-Agent': UA, Referer: COVERS[platform]?.referer ?? `https://${parsed.hostname}/` },
    signal: AbortSignal.timeout(12_000),
  })
  if (!response.ok) throw new Error(`cover HTTP ${response.status}`)
  const type = response.headers.get('content-type') ?? ''
  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.length === 0) throw new Error('cover body is empty')
  const mime = type.startsWith('image/') ? type.split(';')[0] : 'image/webp'
  const dataUrl = `data:${mime};base64,${bytes.toString('base64')}`
  cacheSet(coverCache, parsed.href, dataUrl)
  return dataUrl
}

/* ------------------------------------------------------------------------ rpc */

async function rpcTurn(ctx, payload) {
  const sessionId = String(payload.sessionId ?? '')
  const turn = Number(payload.turn)
  if (sessionId === '') throw new Error('sessionId is required')
  if (!Number.isSafeInteger(turn) || turn < 0) throw new Error('turn must be a non-negative integer')
  const query = ctx.get('sessionQuery')
  if (query === undefined || query === null || typeof query.readSession !== 'function') {
    throw new Error('sessionQuery.readSession is unavailable')
  }
  const snapshot = await query.readSession(sessionId)
  const seeds = capPerPlatform(collectTurnSeeds(snapshot?.events ?? [], turn))
  return { items: await resolveTurnSeeds(seeds) }
}

/** Serve one carrier RPC request (`action` discriminates the two operations). */
function serve(ctx) {
  return async (request) => {
    let body
    try {
      body = await request.json()
    } catch {
      return new Response('body is not JSON', { status: 400 })
    }
    const rpcId = body?.rpcId
    const respond = (result) => Response.json({ type: 'server-response', rpcId, result })
    try {
      const payload = body?.payload ?? {}
      const action = String(payload.action ?? '')
      let value
      if (action === 'turn') value = await rpcTurn(ctx, payload)
      else if (action === 'cover') value = { dataUrl: await coverAsDataUrl(payload.url) }
      else throw new Error(`unknown action ${JSON.stringify(action)}`)
      return respond({ ok: true, value })
    } catch (error) {
      return respond({
        ok: false,
        error: { code: 'internal', message: String(error?.message ?? error), details: {} },
      })
    }
  }
}

/* ---------------------------------------------------------------------- tool */

/** 截断长文，保留可读的结尾提示。 */
function clip(text, maxChars) {
  const value = String(text ?? '').trim()
  if (value.length <= maxChars) return value
  return value.slice(0, maxChars) + `\n…（已截断，全文 ${value.length} 字）`
}

/**
 * 搜索命中后按设置补上转写。默认关闭；任何失败只写进该条目的 transcriptError，
 * 绝不能把搜索结果整体变成失败。
 */
async function enrichTranscripts(items, args, exec) {
  const config = readConfig()
  if (!config.enabled) return
  const wanted = typeof args?.transcribe === 'boolean' ? args.transcribe : config.autoTranscribe
  if (!wanted) return
  const limit = Math.min(config.maxVideos, items.length)
  for (let index = 0; index < limit; index += 1) {
    const item = items[index]
    try {
      const result = await transcribeVideo({
        url: item.url,
        platform: item.platform,
        id: item.id,
        title: item.title,
      }, config, { language: config.language, signal: exec?.signal })
      item.transcriptChars = result.text.length
      item.transcriptProvider = result.provider
      if (config.returnText) item.transcript = clip(result.text, config.maxChars)
    } catch (error) {
      item.transcriptError = String(error?.message ?? error).slice(0, 300)
    }
  }
}

const TOOL_DESCRIPTION = 'Search Chinese and global video sites anonymously and return video cards. '
  + 'Platforms: bilibili (B站, best for Chinese tutorials) and youtube (best for English talks and courses), '
  + 'or all (both, interleaved). Use it whenever the '
  + 'user asks for tutorials, courses, learning resources, ' + 'walkthroughs, or any question where a video explanation would help — especially alongside a web search. '
  + 'When transcription is enabled in Settings › 视频转写, the first result also carries `transcript`: its spoken '
  + 'content, so you can extract the knowledge directly instead of sending the user off to watch. If that one '
  + 'video is not enough, call video_transcript with platform + id for any other item. '
  + 'The host renders every result, plus any video link in your reply, as a cover-card row at the END of this '
  + 'turn: title, author, duration and a clickable link are already on screen. Therefore the reply text must NOT '
  + 'repeat the list — no numbered titles, no per-video recap, no URLs. Write only what the cards cannot show '
  + '(one or two sentences of context, or which card suits which purpose). Links you paste are also supported: '
  + 'bilibili.com/video, b23.tv, youtube.com/watch, youtu.be, vimeo.com, dailymotion.com, dai.ly. No login, no cookies. '
  + 'Returns JSON: {query, items:[{platform, id, title, author, duration, play, pic, transcript?, transcriptError?}]}.'

export const name = 'video-cards'
export const inject = ['tools', 'webServer']

export function apply(ctx) {
  const webServer = ctx.get('webServer')
  if (webServer !== undefined && webServer !== null) {
    ctx.effect(() => {
      const warn = (error) => {
        try {
          if (ctx.logger && typeof ctx.logger.warn === 'function') ctx.logger.warn(error)
        } catch {
          /* 日志失败不影响功能 */
        }
      }
      const disposers = makeRoutes({ warn }).map((route) => webServer.register(route))
      return () => {
        for (const dispose of disposers) dispose()
      }
    }, 'video-cards: transcription routes')
  }

  ctx.tools.register({
    name: TOOL_NAME,
    description: TOOL_DESCRIPTION,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: {
          type: 'string',
          description: 'The search keywords, in the language the videos should be in.',
        },
        platform: {
          type: 'string',
          enum: ['all', 'bilibili', 'youtube'],
          description: 'Where to search; defaults to all (bilibili, youtube, interleaved).',
        },
        transcribe: {
          type: 'boolean',
          description: 'Force transcription on/off for this search; omit to follow Settings › 视频转写.',
        },
      },
      required: ['query'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          query: { type: 'string' },
          items: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                platform: { type: 'string' },
                id: { type: 'string' },
                title: { type: 'string' },
                author: { type: 'string' },
                duration: { type: 'string' },
                play: { type: 'integer' },
                pic: { type: 'string' },
                url: { type: 'string' },
                transcript: { type: 'string' },
                transcriptProvider: { type: 'string' },
                transcriptChars: { type: 'integer' },
                transcriptError: { type: 'string' },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        const transcribed = value.items.filter((item) => typeof item.transcript === 'string' && item.transcript !== '').length
        const hasFailure = value.items.some((item) => typeof item.transcriptError === 'string')
        const hint = '卡片已在本轮回答末尾展示，正文不要再罗列标题、作者或链接。\n'
          + (transcribed > 0
            ? 'transcript 是该视频的语音转写全文：直接依据它提炼知识、步骤和结论回答，不要让用户自己去看视频；不要把转写全文整段贴回给用户。\n'
            : '')
          + (transcribed > 0 && transcribed < value.items.length
            ? `本轮只自动转写了 ${transcribed} 条；若回答需要更多视频的内容，对 items 里其他条目调用 video_transcript（传 platform 和 id，例如 {"platform":"bilibili","id":"BV..."}），不要直接让用户自己去看。\n`
            : '')
          + (hasFailure ? 'transcriptError 表示该视频转写失败：回答里一句话说明原因即可，不要反复重试。\n' : '')
        return [{
          type: 'text',
          text: hint + JSON.stringify({
            query: value.query,
            items: value.items.map(({ url, ...rest }) => rest),
          }),
        }]
      },
    },
    async execute(args, exec) {
      const text = String(args?.query ?? '').trim()
      if (text === '') throw new Error('query must be a non-empty string')
      const requested = String(args?.platform ?? 'all')
      const platform = SEARCH_PLATFORMS.includes(requested) ? requested : 'all'
      const targets = platform === 'all' ? SEARCH_PLATFORMS : [platform]
      const settled = await Promise.allSettled(targets.map((target) => SEARCHERS[target](text)))
      const lists = settled.map((result) => (result.status === 'fulfilled' ? result.value : []))
      const failures = settled
        .map((result, at) => (result.status === 'rejected' ? `${targets[at]}：${String(result.reason?.message ?? result.reason).slice(0, 80)}` : ''))
        .filter((message) => message !== '')
      const items = []
      const longest = Math.max(0, ...lists.map((list) => list.length))
      for (let index = 0; index < longest; index += 1) {
        for (const list of lists) if (list[index] !== undefined) items.push(list[index])
      }
      if (items.length === 0) {
        throw new Error(`没有搜到「${text}」的视频${failures.length > 0 ? `（${failures.join('；')}）` : ''}`)
      }
      await enrichTranscripts(items, args, exec)
      return { query: text, items }
    },
  })

  ctx.tools.register({
    name: TRANSCRIPT_TOOL,
    description: '把单个视频的语音转写成文字（本机 yt-dlp 取音频 + 设置里的语音识别渠道，失败自动降级）。'
      + '当用户给出一个视频链接、或需要读某个视频里讲的内容时使用；结果按设置里的字数上限截断。'
      + '不返回时间戳，也不需要登录视频网站。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        url: { type: 'string', description: '视频页链接（bilibili.com/video、b23.tv、youtube.com/watch、youtu.be 等）' },
        platform: {
          type: 'string',
          enum: ['bilibili', 'youtube', 'vimeo', 'dailymotion', 'archive'],
          description: '配合 id 使用：直接指定搜索结果里的视频，不必拼链接',
        },
        id: { type: 'string', description: '配合 platform 使用：BV 号 / YouTube video id 等' },
        language: {
          type: 'string',
          enum: ['auto', 'zh', 'en'],
          description: '音频语言提示；缺省跟随设置。对硅基流动 SenseVoice 无效。',
        },
        refresh: { type: 'boolean', description: '忽略缓存重新转写' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          url: { type: 'string' },
          platform: { type: 'string' },
          id: { type: 'string' },
          title: { type: 'string' },
          durationSec: { type: 'integer' },
          provider: { type: 'string' },
          cached: { type: 'boolean' },
          truncated: { type: 'boolean' },
          text: { type: 'string' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `<video-transcript provider="${value.provider}" cached="${value.cached}">\n`
          + String(value.text)
          + '\n</video-transcript>\n直接依据上面这段转写内容回答，不要让用户自己去看视频；不要把全文整段贴回给用户。',
      }],
    },
    timeoutMs: 20 * 60 * 1000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const raw = String(args?.url ?? '').trim()
      let target = raw
      if (target === '') {
        const platform = String(args?.platform ?? '').trim()
        const id = String(args?.id ?? '').trim()
        if (platform === '' || id === '') throw new Error('给 url，或同时给 platform 和 id')
        target = platformUrl(platform, id)
        if (target === '') throw new Error('不支持的 platform：' + platform)
      }
      let classified = classifyUrl(target)
      if (classified === undefined) throw new Error('不是可识别的视频页链接（支持 B站 / YouTube / Vimeo / Dailymotion）')
      if (classified.short !== undefined) {
        classified = await expandBilibiliShort(classified.short)
      }
      if (classified === undefined) throw new Error('短链展开失败，请换成视频页链接再试')
      const config = normalizeConfig(readConfig())
      if (!config.enabled) throw new Error('转写未启用：请先在 设置 › 视频转写 打开开关并填好渠道')
      const result = await transcribeVideo({
        url: target,
        platform: classified.platform,
        id: classified.id,
      }, config, {
        language: ['auto', 'zh', 'en'].includes(args?.language) ? args.language : config.language,
        refresh: args?.refresh === true,
        signal: exec?.signal,
      })
      const text = clip(result.text, config.maxChars)
      return {
        url: target,
        platform: classified.platform,
        id: classified.id,
        title: result.title,
        durationSec: result.durationSec,
        provider: result.provider,
        cached: result.cached,
        truncated: text.length < result.text.length,
        text,
      }
    },
  })

  ctx.inject(['sessionQuery', 'connection'], (child) => {
    child.effect(() => {
      const dispose = child.connection.fetch.register({
        path: ROUTE,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: serve(ctx),
      })
      return () => { dispose() }
    }, 'video-cards: rpc route')
  })
}
