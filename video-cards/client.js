// Browser half of the Video Cards plugin: renders the videos a turn actually mentions —
// `video_search` results and any Bilibili / YouTube / Vimeo / Dailymotion link quoted in the
// reply — as horizontal cover-card rows in the turn tail (one row per platform), plus one
// muted line where the search tool ran. Titles, covers and platform ids all come from the host route; nothing
// here holds a token, a cookie, or a model request.

window.__ModuleLoader__.load({
  id: '@local/video-cards',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useMemo, useRef } = React

    const NS = 'videoCards'
    const LOG = '[video-cards]'
    const RPC_CHANNEL = '/api'
    const RPC_METHOD = 'video-cards/rpc'
    const TOOL_NAME = 'video_search'

    const zh = {
      'search': '视频搜索',
      'count': '{count} 条',
      'empty': '没有搜到视频',
      'bilibili': 'B站',
      'youtube': 'YouTube',
      'vimeo': 'Vimeo',
      'dailymotion': 'Dailymotion',
      'peertube': 'PeerTube',
      'archive': 'Archive.org',
      'nav': '视频转写',
      'loading': '加载中',
      'loadFailed': '加载失败',
      'save': '保存',
      'saved': '已保存',
      'failed': '保存失败',
      'enabled': '启用',
      'auto': '搜索后自动转写',
      'maxVideos': '每轮最多转写',
      'language': '语言',
      'autoLang': '自动',
      'maxChars': '返回字数上限',
      'returnText': '把全文返回给模型',
      'model': '模型',
      'baseUrl': 'Base URL',
      'apiKey': 'API Key',
      'savedKey': '已保存',
      'noKey': '未设置',
      'test': '测试',
      'testing': '测试中…',
      'testOk': '连接正常',
      'testFail': '连接失败',
      'up': '上移',
      'down': '下移',
      'depsMissing': '缺少依赖：',
      'timeout': '加载超时',
    }
    const en = {
      'search': 'Video search',
      'count': '{count} videos',
      'empty': 'No videos found',
      'bilibili': 'Bilibili',
      'youtube': 'YouTube',
      'vimeo': 'Vimeo',
      'dailymotion': 'Dailymotion',
      'peertube': 'PeerTube',
      'archive': 'Archive.org',
      'nav': 'Video transcription',
      'loading': 'Loading',
      'loadFailed': 'Load failed',
      'save': 'Save',
      'saved': 'Saved',
      'failed': 'Save failed',
      'enabled': 'Enabled',
      'auto': 'Transcribe after search',
      'maxVideos': 'Videos per search',
      'language': 'Language',
      'autoLang': 'Auto',
      'maxChars': 'Transcript character cap',
      'returnText': 'Return full text to the model',
      'model': 'Model',
      'baseUrl': 'Base URL',
      'apiKey': 'API Key',
      'savedKey': 'Saved',
      'noKey': 'Not set',
      'test': 'Test',
      'testing': 'Testing…',
      'testOk': 'Connected',
      'testFail': 'Connection failed',
      'up': 'Move up',
      'down': 'Move down',
      'depsMissing': 'Missing dependencies: ',
      'timeout': 'Load timed out',
    }

    /** Fill `{name}` placeholders without shipping a formatter dependency. */
    function fmt(template, values) {
      return String(template).replace(/\{(\w+)\}/g, (match, key) => (
        Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match
      ))
    }

    const CSS = `
      .vdc-rows{display:flex;flex-direction:column;gap:2px}
      .vdc-row{display:flex;gap:10px;overflow-x:auto;overscroll-behavior-x:contain;padding:2px 0 6px;scrollbar-width:thin}
      .vdc-row::-webkit-scrollbar{height:6px}
      .vdc-card{flex:none;width:172px;min-width:0;display:flex;flex-direction:column;gap:6px;text-decoration:none;color:inherit;border-radius:10px;outline:none}
      .vdc-card:focus-visible{box-shadow:0 0 0 2px var(--dsw-alias-state-info-primary,rgba(59,130,246,.6))}
      .vdc-cover{position:relative;width:100%;aspect-ratio:16/10;border-radius:8px;overflow:hidden;background:var(--dsw-alias-bg-secondary,rgba(127,127,127,.12))}
      .vdc-cover img{width:100%;height:100%;object-fit:cover;display:block}
      .vdc-badge{position:absolute;left:6px;top:6px;padding:0 5px;border-radius:4px;background:rgba(0,0,0,.66);color:#fff;font-size:10px;line-height:16px;letter-spacing:.2px}
      .vdc-duration{position:absolute;right:6px;bottom:6px;padding:0 4px;border-radius:4px;background:rgba(0,0,0,.72);color:#fff;font-size:11px;line-height:16px;letter-spacing:.2px}
      .vdc-title{font-size:13px;line-height:18px;color:var(--dsw-alias-label-primary);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}
      .vdc-author{font-size:12px;line-height:16px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .vdc-tool{display:flex;align-items:center;gap:6px;font-size:12px;line-height:20px;color:var(--dsw-alias-label-tertiary);padding:1px 0}
      .vdc-tool-dot{width:5px;height:5px;border-radius:50%;background:currentColor;opacity:.55;flex:none}
      .vdc-tool-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    `


    const SETTINGS_CSS = `
      .vct-sec{display:flex;flex-direction:column;gap:14px;padding:4px 0 24px;max-width:760px}
      .vct-title{margin:0;font-size:16px;font-weight:600;color:var(--dsw-alias-label-primary,#1f2329)}
      .vct-row{display:flex;flex-wrap:wrap;align-items:center;gap:14px}
      .vct-check{display:flex;align-items:center;gap:6px;font-size:14px;color:var(--dsw-alias-label-primary,#1f2329);cursor:pointer}
      .vct-field{display:flex;flex-direction:column;gap:6px}
      .vct-label{font-size:12px;color:var(--dsw-alias-label-secondary,#5c6068)}
      .vct-input{height:32px;padding:0 9px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));background:var(--dsw-alias-bg-layer-2,transparent);color:var(--dsw-alias-label-primary,inherit);font-size:13px;min-width:0;color-scheme:dark}
      .vct-num{width:88px}
      .vct-provider{border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.22));border-radius:10px;padding:12px;display:flex;flex-direction:column;gap:10px}
      .vct-phead{display:flex;align-items:center;gap:8px}
      .vct-spacer{flex:1}
      .vct-mini{height:24px;min-width:24px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));background:transparent;color:var(--dsw-alias-label-secondary,#5c6068);font-size:12px;cursor:pointer}
      .vct-mini:disabled{opacity:.35;cursor:default}
      .vct-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px}
      .vct-test{height:28px;padding:0 12px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));background:transparent;color:var(--dsw-alias-label-primary,inherit);font-size:13px;cursor:pointer}
      .vct-btn{height:34px;padding:0 18px;border-radius:8px;border:none;background:var(--dsw-alias-brand-primary-new-colorprimary-new-color,#4d6bfe);color:#fff;font-size:14px;cursor:pointer}
      .vct-btn:disabled{opacity:.5;cursor:default}
      .vct-note{font-size:12px;color:var(--dsw-alias-label-secondary,#5c6068)}
      .vct-ok{color:#2ea043}
      .vct-bad{color:#d14343}
      .vct-warn{font-size:12px;color:#b7791f}
    `

    /** One carrier RPC round trip; every failure becomes a readable Error. */
    function makeRpc(ctx) {
      return async function callRpc(action, args) {
        const service = ctx.get('connection')
        if (service === undefined || service === null || typeof service.rpc?.call !== 'function') {
          throw new Error('connection service is unavailable')
        }
        const result = await service.rpc.call(RPC_CHANNEL, RPC_METHOD, { action, ...args })
        if (result === null || typeof result !== 'object' || result.ok !== true) {
          throw new Error(String(result?.error?.message ?? 'rpc returned no payload'))
        }
        return result.value
      }
    }

    /** Read the arguments of a tool call in either lifecycle phase. */
    function readArgs(block) {
      const raw = ('kind' in block ? block.call?.argsRaw : block.argsRaw) ?? ''
      try {
        return JSON.parse(raw)
      } catch {
        return {}
      }
    }

    /** Cards keyed by cover URL so a turn re-render does not refetch every thumbnail. */
    const coverCache = new Map()
    /** In-flight cover requests, so the same thumbnail is requested once. */
    const coverInflight = new Map()

    function loadCover(fetchCover, pic) {
      if (pic === '' || pic === undefined) return Promise.resolve(null)
      if (coverCache.has(pic)) return Promise.resolve(coverCache.get(pic))
      if (coverInflight.has(pic)) return coverInflight.get(pic)
      const pending = fetchCover(pic)
        .then((value) => {
          const dataUrl = typeof value?.dataUrl === 'string' && value.dataUrl !== '' ? value.dataUrl : null
          if (dataUrl !== null) coverCache.set(pic, dataUrl)
          return dataUrl
        })
        .catch(() => null)
        .finally(() => { coverInflight.delete(pic) })
      coverInflight.set(pic, pending)
      return pending
    }

    /** Cover thumbnail with a quiet placeholder until (or unless) the proxy answers. */
    function Cover({ item, fetchCover, t }) {
      const cached = coverCache.get(item.pic)
      const [src, setSrc] = useState(cached ?? null)
      const fetchRef = useRef(fetchCover)
      fetchRef.current = fetchCover
      useEffect(() => {
        let alive = true
        if (item.pic === undefined || item.pic === '') return undefined
        loadCover(fetchRef.current, item.pic).then((dataUrl) => {
          if (alive && dataUrl !== null) setSrc(dataUrl)
        })
        return () => { alive = false }
      }, [item.pic])
      return h('div', { className: 'vdc-cover' },
        src === null ? null : h('img', { src, alt: '', loading: 'lazy', draggable: false }),
        h('span', { className: 'vdc-badge' }, t(item.platform)),
        item.duration !== '' ? h('span', { className: 'vdc-duration' }, item.duration) : null)
    }

    /** Video page for a card; the host keeps URLs out of the model-facing payload. */
    function videoUrl(item) {
      if (typeof item.url === 'string' && item.url !== '') return item.url
      if (item.platform === 'bilibili') return `https://www.bilibili.com/video/${item.id}`
      if (item.platform === 'youtube') return `https://www.youtube.com/watch?v=${item.id}`
      if (item.platform === 'vimeo') return `https://vimeo.com/${item.id}`
      if (item.platform === 'dailymotion') return `https://www.dailymotion.com/video/${item.id}`
      if (item.platform === 'archive') return `https://archive.org/details/${item.id}`
      return ''
    }

    /** One cover card; clicking it opens the video page in the browser. */
    function Card({ item, fetchCover, t }) {
      return h('a', {
        className: 'vdc-card',
        href: videoUrl(item),
        target: '_blank',
        rel: 'noreferrer',
        title: `${item.title} — ${item.author}`,
      },
        h(Cover, { item, fetchCover, t }),
        h('div', { className: 'vdc-title' }, item.title),
        h('div', { className: 'vdc-author' }, item.author))
    }

    /** The turn-tail block: one horizontally scrolling row per platform, absent when nothing matched. */
    function VideoTail(props) {
      const location = props.turn
      const turnNo = typeof location?.turn === 'number' ? location.turn : undefined
      const sessionId = typeof props.sessionId === 'string' ? props.sessionId
        : (typeof location?.sessionId === 'string' ? location.sessionId : undefined)
      const status = location?.status
      const t = props.t
      const fetchCards = props.fetchCards
      const fetchCover = props.fetchCover
      const [state, setState] = useState({ kind: 'idle' })
      const fetchRef = useRef({ fetchCards })
      fetchRef.current = { fetchCards }

      useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId === '' || turnNo === undefined) {
          setState({ kind: 'idle' })
          return undefined
        }
        let cancelled = false
        // The durable log flushes tool results a moment after the turn closes.
        const RETRIES = 3
        const RETRY_DELAY = 500
        const run = (triesLeft) => {
          fetchRef.current.fetchCards(sessionId, turnNo).then((value) => {
            if (cancelled) return
            const items = Array.isArray(value?.items) ? value.items : []
            if (items.length > 0) setState({ kind: 'ready', items })
            else if (triesLeft > 0) setTimeout(() => { if (!cancelled) run(triesLeft - 1) }, RETRY_DELAY)
            else setState({ kind: 'empty' })
          }).catch(() => {
            if (!cancelled) setState({ kind: 'empty' })
          })
        }
        run(RETRIES)
        return () => { cancelled = true }
      }, [sessionId, turnNo, status])

      if (state.kind !== 'ready') return null
      // One row per platform, rows stacked: a mixed search never merges two sources into one line.
      const rows = []
      const byPlatform = new Map()
      for (const item of state.items) {
        const platform = typeof item.platform === 'string' && item.platform !== '' ? item.platform : 'other'
        if (!byPlatform.has(platform)) {
          byPlatform.set(platform, [])
          rows.push(platform)
        }
        byPlatform.get(platform).push(item)
      }
      return h('div', { className: 'vdc-rows', 'data-video-cards': String(turnNo) },
        rows.map((platform) => h('div', { className: 'vdc-row', 'data-platform': platform, key: platform },
          byPlatform.get(platform).map((item) => h(Card, {
            key: `${item.platform}:${item.id}`,
            item,
            fetchCover,
            t,
          })))))
    }

    /** Where the tool ran: one muted line, so the row does not compete with the cards. */
    function VideoToolRow(props) {
      const t = props.t
      const args = useMemo(() => readArgs(props.block), [props.block])
      const query = typeof args.query === 'string' ? args.query : ''
      const settled = 'kind' in props.block
      const items = useMemo(() => {
        if (!settled) return undefined
        const text = Array.isArray(props.block.content)
          ? props.block.content.filter((item) => item?.type === 'text').map((item) => item.text).join('')
          : ''
        const start = text.indexOf('{')
        if (start < 0) return undefined
        try {
          const value = JSON.parse(text.slice(start))
          return Array.isArray(value?.items) ? value.items.length : undefined
        } catch {
          return undefined
        }
      }, [settled, props.block])
      const failed = settled && (props.block.isError === true || props.block.error !== undefined)
      const summary = failed
        ? t('empty')
        : (items === undefined ? t('search') : `${t('search')} · ${fmt(t('count'), { count: items })}`)
      return h('div', { className: 'vdc-tool', 'data-tool': TOOL_NAME },
        h('span', { className: 'vdc-tool-dot' }),
        h('span', { className: 'vdc-tool-text' }, query === '' ? summary : `${summary} · ${query}`))
    }


    const TSTATE = 'api/video-cards/transcription/state'
    const TCONFIG = 'api/video-cards/transcription/config'
    const TTEST = 'api/video-cards/transcription/test'

    function settingsUrl(path) {
      try {
        return new URL(path, document.baseURI).toString()
      } catch {
        return path
      }
    }

    /** 设置 › 视频转写：开关、返回策略、渠道与降级顺序。 */
    function TranscriptionSection({ t }) {
      const [config, setConfig] = useState(null)
      const [deps, setDeps] = useState({ ytdlp: true, ffmpeg: true })
      const [keys, setKeys] = useState({})
      const [tests, setTests] = useState({})
      const [loading, setLoading] = useState(true)
      const [busy, setBusy] = useState(false)
      const [note, setNote] = useState('')

      useEffect(() => {
        let alive = true
        let timer = 0
        const fail = (message) => {
          if (!alive) return
          clearTimeout(timer)
          setNote(message)
          setLoading(false)
        }
        timer = setTimeout(() => fail(t('timeout')), 8000)
        fetch(settingsUrl(TSTATE), { headers: { accept: 'application/json' } })
          .then((res) => {
            if (!res.ok) throw new Error('HTTP ' + res.status)
            return res.json()
          })
          .then((data) => {
            if (!alive) return
            clearTimeout(timer)
            setConfig(data.config)
            setDeps(data.deps || { ytdlp: true, ffmpeg: true })
            setLoading(false)
          })
          .catch((error) => fail(t('loadFailed') + '：' + String((error && error.message) || error)))
        return () => { alive = false; clearTimeout(timer) }
      }, [])

      const patch = (fields) => setConfig((prev) => (prev === null ? prev : { ...prev, ...fields }))
      const patchProvider = (id, fields) => setConfig((prev) => (prev === null ? prev : {
        ...prev,
        providers: prev.providers.map((provider) => (provider.id === id ? { ...provider, ...fields } : provider)),
      }))
      const move = (index, delta) => setConfig((prev) => {
        if (prev === null) return prev
        const next = prev.providers.slice()
        const target = index + delta
        if (target < 0 || target >= next.length) return prev
        const [item] = next.splice(index, 1)
        next.splice(target, 0, item)
        return { ...prev, providers: next }
      })

      const save = () => {
        setBusy(true)
        setNote('')
        const body = {
          enabled: config.enabled,
          autoTranscribe: config.autoTranscribe,
          maxVideos: config.maxVideos,
          maxChars: config.maxChars,
          language: config.language,
          returnText: config.returnText,
          providers: config.providers.map((provider) => ({
            id: provider.id,
            enabled: provider.enabled,
            baseUrl: provider.baseUrl,
            model: provider.model,
            timeoutSec: provider.timeoutSec,
            apiKey: keys[provider.id] || '',
          })),
        }
        fetch(settingsUrl(TCONFIG), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }).then(async (res) => {
          const data = await res.json().catch(() => ({}))
          if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status)
          setConfig(data.config)
          setKeys({})
          setNote(t('saved'))
        }).catch((error) => setNote(t('failed') + '：' + String((error && error.message) || error)))
          .finally(() => setBusy(false))
      }

      const runTest = (provider) => {
        setTests((prev) => ({ ...prev, [provider.id]: { kind: 'busy', text: t('testing') } }))
        fetch(settingsUrl(TTEST), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            providerId: provider.id,
            baseUrl: provider.baseUrl,
            model: provider.model,
            apiKey: keys[provider.id] || '',
          }),
        }).then(async (res) => {
          const data = await res.json().catch(() => ({}))
          setTests((prev) => ({
            ...prev,
            [provider.id]: data.ok
              ? {
                  kind: 'ok',
                  text: t('testOk') + ' · ' + String(data.ms || 0) + 'ms'
                    + (Number(data.chars) > 0 ? ' · ' + String(data.chars) + ' 字' : ''),
                }
              : { kind: 'bad', text: String(data.error || t('testFail')) },
          }))
        }).catch((error) => setTests((prev) => ({
          ...prev,
          [provider.id]: { kind: 'bad', text: String((error && error.message) || error) },
        })))
      }

      const heading = h('h2', { className: 'vct-title' }, t('nav'))
      if (loading) return h('div', { className: 'vct-sec' }, heading, h('span', { className: 'vct-note' }, t('loading')))
      if (config === null) return h('div', { className: 'vct-sec' }, heading, h('span', { className: 'vct-note' }, note || t('loadFailed')))

      const missing = []
      if (deps.ytdlp === false) missing.push('yt-dlp')
      if (deps.ffmpeg === false) missing.push('ffmpeg')

      return h('div', { className: 'vct-sec' },
        heading,
        missing.length > 0
          ? h('span', { className: 'vct-warn' }, t('depsMissing') + missing.join(' / '))
          : null,
        h('div', { className: 'vct-row' },
          h('label', { className: 'vct-check' },
            h('input', {
              type: 'checkbox',
              checked: config.enabled === true,
              onChange: (event) => patch({ enabled: event.target.checked }),
            }),
            t('enabled')),
          h('label', { className: 'vct-check' },
            h('input', {
              type: 'checkbox',
              checked: config.autoTranscribe === true,
              onChange: (event) => patch({ autoTranscribe: event.target.checked }),
            }),
            t('auto')),
          h('label', { className: 'vct-check' },
            h('input', {
              type: 'checkbox',
              checked: config.returnText === true,
              onChange: (event) => patch({ returnText: event.target.checked }),
            }),
            t('returnText'))),
        h('div', { className: 'vct-row' },
          h('label', { className: 'vct-field' },
            h('span', { className: 'vct-label' }, t('maxVideos')),
            h('input', {
              className: 'vct-input vct-num',
              type: 'number', min: 0, max: 10,
              value: config.maxVideos,
              onChange: (event) => patch({ maxVideos: Number(event.target.value) }),
            })),
          h('label', { className: 'vct-field' },
            h('span', { className: 'vct-label' }, t('language')),
            h('select', {
              className: 'vct-input',
              value: config.language,
              onChange: (event) => patch({ language: event.target.value }),
            }, ['auto', 'zh', 'en'].map((value) => h('option', { key: value, value }, value === 'auto' ? t('autoLang') : value)))),
          h('label', { className: 'vct-field' },
            h('span', { className: 'vct-label' }, t('maxChars')),
            h('input', {
              className: 'vct-input vct-num',
              type: 'number', min: 1000, max: 40000, step: 1000,
              value: config.maxChars,
              onChange: (event) => patch({ maxChars: Number(event.target.value) }),
            }))),
        config.providers.map((provider, index) => h('div', { className: 'vct-provider', key: provider.id },
          h('div', { className: 'vct-phead' },
            h('label', { className: 'vct-check' },
              h('input', {
                type: 'checkbox',
                checked: provider.enabled === true,
                onChange: (event) => patchProvider(provider.id, { enabled: event.target.checked }),
              }),
              provider.label),
            h('span', { className: 'vct-spacer' }),
            h('button', {
              type: 'button', className: 'vct-mini', title: t('up'), 'aria-label': t('up'),
              disabled: index === 0,
              onClick: () => move(index, -1),
            }, '↑'),
            h('button', {
              type: 'button', className: 'vct-mini', title: t('down'), 'aria-label': t('down'),
              disabled: index === config.providers.length - 1,
              onClick: () => move(index, 1),
            }, '↓')),
          h('div', { className: 'vct-grid' },
            h('label', { className: 'vct-field' },
              h('span', { className: 'vct-label' }, t('baseUrl')),
              h('input', {
                className: 'vct-input',
                value: provider.baseUrl,
                onChange: (event) => patchProvider(provider.id, { baseUrl: event.target.value }),
              })),
            h('label', { className: 'vct-field' },
              h('span', { className: 'vct-label' }, t('model')),
              h('input', {
                className: 'vct-input',
                value: provider.model,
                onChange: (event) => patchProvider(provider.id, { model: event.target.value }),
              })),
            h('label', { className: 'vct-field' },
              h('span', { className: 'vct-label' }, t('apiKey')),
              h('input', {
                className: 'vct-input',
                type: 'password',
                autoComplete: 'off',
                placeholder: provider.hasKey ? t('savedKey') + ' ' + (provider.keyHint || '') : t('noKey'),
                value: keys[provider.id] || '',
                onChange: (event) => setKeys((prev) => ({ ...prev, [provider.id]: event.target.value })),
              }))),
          h('div', { className: 'vct-row' },
            h('button', {
              type: 'button', className: 'vct-test',
              onClick: () => runTest(provider),
            }, t('test')),
            tests[provider.id]
              ? h('span', {
                  className: 'vct-note ' + (tests[provider.id].kind === 'ok' ? 'vct-ok' : tests[provider.id].kind === 'bad' ? 'vct-bad' : ''),
                }, tests[provider.id].text)
              : null))),
        h('div', { className: 'vct-row' },
          h('button', { type: 'button', className: 'vct-btn', onClick: save, disabled: busy }, t('save')),
          note ? h('span', { className: 'vct-note' }, note) : null))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        console.log(LOG, 'apply')

        const t = ctx.locale.bind(NS)

        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'video-cards: dictionaries')

        ctx.effect(() => {
          const tag = document.createElement('style')
          tag.dataset.plugin = '@local/video-cards'
          tag.textContent = CSS
          document.head.appendChild(tag)
          return () => { tag.remove() }
        }, 'video-cards: stylesheet')

        ctx.effect(() => {
          const tag = document.createElement('style')
          tag.dataset.plugin = '@local/video-cards-transcription'
          tag.textContent = SETTINGS_CSS
          document.head.appendChild(tag)
          return () => { tag.remove() }
        }, 'video-cards: transcription stylesheet')

        try {
          ctx.slots.inject('settings.section', () => ctx.slots.register({
            name: 'settings.section',
            id: 'video-cards-transcription',
            order: 61,
            label: () => t('nav'),
            locale: NS,
          }, TranscriptionSection))
        } catch (error) {
          console.error('[video-cards] settings section failed to register', error)
        }

        const callRpc = makeRpc(ctx)

        ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
          name: 'tool.call.toolview',
          key: TOOL_NAME,
          locale: NS,
        }, VideoToolRow))

        ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
          name: 'conversation.chat.turnTail',
          id: '@local/video-cards',
          order: 70,
          locale: NS,
          inject: () => ({
            fetchCards: (sessionId, turn) => callRpc('turn', { sessionId: String(sessionId), turn }),
            fetchCover: (url) => callRpc('cover', { url }),
          }),
        }, VideoTail))
      },
    }
  },
})