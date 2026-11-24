/**
 * Host half: one `bili_search` tool (anonymous Bilibili站内搜索) plus two routes —
 * `/api/bili-cards/rpc` (fold one turn's search result from the durable session log,
 * and proxy cover images as data URLs) and nothing else. No login, no cookies.
 */

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const REFERER = 'https://www.bilibili.com/'
const SEARCH_API = 'https://api.bilibili.com/x/web-interface/search/type'
const TOOL_NAME = 'bili_search'
const ROUTE = '/api/bili-cards/rpc'
const DEFAULT_LIMIT = 8
const MAX_LIMIT = 20
const COVER_WIDTH = 360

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

/** Turn one search-API entry into the card shape the client renders. */
function toCard(entry) {
  const bvid = typeof entry?.bvid === 'string' ? entry.bvid.trim() : ''
  if (bvid === '') return undefined
  return {
    bvid,
    title: plainText(entry.title),
    author: plainText(entry.author),
    duration: typeof entry.duration === 'string' ? entry.duration : '',
    play: Number.isFinite(Number(entry.play)) ? Number(entry.play) : 0,
    pic: httpsImage(entry.pic),
    url: `https://www.bilibili.com/video/${bvid}`,
  }
}

/** Cached anonymous cookies; Bilibili answers 412 to search calls that carry none. */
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
async function searchBilibili(query, limit) {
  const url = new URL(SEARCH_API)
  url.searchParams.set('search_type', 'video')
  url.searchParams.set('keyword', query)
  url.searchParams.set('page', '1')
  const attempt = async (forceCookies) => {
    const cookie = await anonymousCookies(forceCookies)
    const response = await fetch(url, {
      headers: {
        'User-Agent': UA,
        Referer: REFERER,
        Accept: 'application/json',
        ...(cookie === '' ? {} : { Cookie: cookie }),
      },
      signal: AbortSignal.timeout(15_000),
    })
    return response
  }
  let response = await attempt(false)
  if (response.status === 412) response = await attempt(true)
  if (!response.ok) throw new Error(`B站搜索接口返回 HTTP ${response.status}（可能触发了风控）`)
  const body = await response.json()
  if (body?.code !== 0) throw new Error(`B站搜索接口返回 code ${body?.code}：${plainText(body?.message).slice(0, 80)}`)
  const rows = Array.isArray(body?.data?.result) ? body.data.result : []
  const items = []
  for (const row of rows) {
    const card = toCard(row)
    if (card !== undefined) items.push(card)
    if (items.length >= limit) break
  }
  return items
}

/** Fetch one cover image and hand it back as a data URL, downscaled by Bilibili's own image CDN. */
export async function coverAsDataUrl(rawUrl) {
  let parsed
  try {
    parsed = new URL(String(rawUrl ?? ''))
  } catch {
    throw new Error('cover url is not a URL')
  }
  if (parsed.protocol !== 'https:' || !/\.hdslb\.com$/i.test(parsed.hostname)) {
    throw new Error(`cover host not allowed: ${parsed.hostname}`)
  }
  // The CDN accepts a resize suffix; a small webp keeps the RPC payload short.
  parsed.pathname = `${parsed.pathname.replace(/@.*$/, '')}@${COVER_WIDTH}w.webp`
  const response = await fetch(parsed, {
    headers: { 'User-Agent': UA, Referer: REFERER },
    signal: AbortSignal.timeout(12_000),
  })
  if (!response.ok) throw new Error(`cover HTTP ${response.status}`)
  const type = response.headers.get('content-type') ?? ''
  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.length === 0) throw new Error('cover body is empty')
  const mime = type.startsWith('image/') ? type.split(';')[0] : 'image/webp'
  return `data:${mime};base64,${bytes.toString('base64')}`
}

/** Last `bili_search` result recorded inside one turn, parsed back from its JSON text. */
export function foldTurnCards(events, turn) {
  const callIds = new Set()
  let query = ''
  let payload
  for (const event of events) {
    if (event?.type !== 'tool/call' || event?.data?.turn !== turn) continue
    if (event.data.name !== TOOL_NAME) continue
    callIds.add(event.data.callId)
    try {
      const args = JSON.parse(event.data.arguments ?? '{}')
      if (typeof args.query === 'string') query = args.query
    } catch {
      // A malformed argument list simply leaves the label empty.
    }
  }
  if (callIds.size === 0) return undefined
  for (const event of events) {
    if (event?.type !== 'tool/result' || event?.data?.turn !== turn) continue
    const message = event.data.message
    if (message?.toolCallId === undefined || !callIds.has(message.toolCallId)) continue
    const text = Array.isArray(message.content)
      ? message.content.filter((item) => item?.type === 'text').map((item) => item.text).join('')
      : ''
    const start = text.indexOf('{')
    if (start < 0) continue
    try {
      const value = JSON.parse(text.slice(start))
      if (Array.isArray(value?.items) && value.items.length > 0) {
        payload = value
        if (typeof value.query === 'string' && value.query !== '') query = value.query
      }
    } catch {
      // Ignore non-JSON results (e.g. the error text of a failed call).
    }
  }
  if (payload === undefined) return undefined
  return { query, items: payload.items }
}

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
  const folded = foldTurnCards(snapshot?.events ?? [], turn)
  return folded ?? { query: '', items: [] }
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

export const name = 'bili-cards'
export const inject = ['tools']

export function apply(ctx) {
  ctx.tools.register({
    name: TOOL_NAME,
    description:
      'Search Bilibili (B站) anonymously and return video cards. Use it whenever the user asks for tutorials, '
      + 'courses, learning resources, how-to explanations, or any question where a Chinese video walkthrough would help — '
      + 'especially alongside a web search. The host renders every result as a cover-card row at the END of this turn: '
      + 'title, uploader, duration and a clickable link are all already on screen. Therefore the reply text must NOT repeat '
      + 'the list — no numbered titles, no per-video recap, no URLs. Write only what the cards cannot show (one or two '
      + 'sentences of context, or which card suits which purpose). No login, no cookies. Returns JSON: '
      + '{query, items:[{title, author, duration, play, bvid, pic}]}.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: {
          type: 'string',
          description: 'The Bilibili站内 search keywords, in Chinese when the request is Chinese.',
        },
        limit: {
          type: 'integer',
          description: `How many videos to return (1-${MAX_LIMIT}), defaults to ${DEFAULT_LIMIT}.`,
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
                bvid: { type: 'string' },
                title: { type: 'string' },
                author: { type: 'string' },
                duration: { type: 'string' },
                play: { type: 'integer' },
                pic: { type: 'string' },
                url: { type: 'string' },
              },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: '卡片已在本轮回答末尾展示，正文不要再罗列标题、UP 主或链接。\n'
          + JSON.stringify({
            query: value.query,
            items: value.items.map(({ url, ...rest }) => rest),
          }),
      }],
    },
    async execute(args) {
      const text = String(args?.query ?? '').trim()
      if (text === '') throw new Error('query must be a non-empty string')
      const rawLimit = Number(args?.limit ?? DEFAULT_LIMIT)
      const limit = Number.isSafeInteger(rawLimit) ? Math.min(Math.max(rawLimit, 1), MAX_LIMIT) : DEFAULT_LIMIT
      const items = await searchBilibili(text, limit)
      if (items.length === 0) throw new Error(`B站没有搜到「${text}」的视频`)
      return { query: text, items }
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
    }, 'bili-cards: rpc route')
  })
}