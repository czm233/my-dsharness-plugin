// vision-bridge 设置页（浏览器半边）。
//
// 在「设置」左侧导航里注册一个「视觉桥」分区：选视觉模型、定启用策略、
// 勾选"自己能看图"的白名单模型。配置写回宿主，宿主每次用到时现读，改完即时生效。
// 只放控件，不写说明性文字。

window.__ModuleLoader__.load({
  id: '@local/vision-bridge',
  factory(require) {
    const React = require('react')
    const { useState, useEffect } = React
    const h = React.createElement

    const NS = 'visionBridge'
    const STATE_URL = 'api/vision-bridge/state'
    const SAVE_URL = 'api/vision-bridge/config'
    const LOG_URL = 'api/vision-bridge/log'

    const zh = {
      nav: '视觉桥',
      model: '视觉模型',
      strategy: '启用策略',
      always: '全部走桥',
      listed: '白名单外的模型走桥',
      off: '关闭',
      native: '自己能看图的模型',
      save: '保存',
      saved: '已保存',
      failed: '保存失败',
      loadFailed: '加载失败',
      timeout: '加载超时',
      loading: '加载中',
      empty: '没有声明图片输入的模型',
      'prompt.visionSystem': '图片识别系统提示词',
      'prompt.fallback': '默认识别指令',
      'prompt.question': '提问指令（{{question}}）',
      'prompt.multiFallback': '多图默认指令（{{count}}）',
      'prompt.mainSection': '主模型系统提示',
      reset: '恢复默认',
    }
    const en = {
      nav: 'Vision Bridge',
      model: 'Vision model',
      strategy: 'When to use',
      always: 'Always',
      listed: 'Bridge everything except the listed models',
      off: 'Off',
      native: 'Models that read images themselves',
      save: 'Save',
      saved: 'Saved',
      failed: 'Save failed',
      loadFailed: 'Load failed',
      timeout: 'Load timed out',
      loading: 'Loading',
      empty: 'No model declares image input',
      'prompt.visionSystem': 'Image recognition system prompt',
      'prompt.fallback': 'Default recognition instruction',
      'prompt.question': 'Question instruction ({{question}})',
      'prompt.multiFallback': 'Multi-image default instruction ({{count}})',
      'prompt.mainSection': 'Main model system prompt',
      reset: 'Reset to default',
    }

    const CSS = [
      '.vb-sec{display:flex;flex-direction:column;gap:18px;padding:4px 0 24px}',
      '.vb-title{margin:0;font-size:16px;font-weight:600;color:var(--dsw-alias-label-primary,inherit)}',
      '.vb-field{display:flex;flex-direction:column;gap:8px}',
      '.vb-label{font-size:13px;color:var(--dsw-alias-label-secondary,#8b8f96)}',
      '.vb-select{height:34px;padding:0 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));background:var(--dsw-alias-bg-layer-2,transparent);color:var(--dsw-alias-label-primary,inherit);font-size:14px;color-scheme:dark}',
      '.vb-select option{background:var(--dsw-alias-bg-layer-2,#2b2d31);color:var(--dsw-alias-label-primary,#e6e6e6)}',
      '.vb-radios{display:flex;flex-wrap:wrap;gap:14px}',
      '.vb-radio{display:flex;align-items:center;gap:6px;font-size:14px;color:var(--dsw-alias-label-primary,inherit);cursor:pointer}',
      '.vb-models{display:flex;flex-direction:column;gap:6px;max-height:260px;overflow:auto}',
      '.vb-check{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--dsw-alias-label-primary,inherit);cursor:pointer}',
      '.vb-check span{color:var(--dsw-alias-label-tertiary,#8b8f96)}',
      '.vb-row{display:flex;align-items:center;gap:12px}',
      '.vb-btn{height:34px;padding:0 18px;border-radius:8px;border:none;background:var(--dsw-alias-brand-primary-new-colorprimary-new-color,#4d6bfe);color:#fff;font-size:14px;cursor:pointer}',
      '.vb-btn:disabled{opacity:.5;cursor:default}',
      '.vb-note{font-size:12px;color:var(--dsw-alias-label-secondary,#8b8f96)}',
      '.vb-promptHead{display:flex;align-items:center;justify-content:space-between;gap:10px}',
      '.vb-promptLabel{font-size:13px;color:var(--dsw-alias-label-secondary,#8b8f96)}',
      '.vb-reset{border:none;background:transparent;padding:0;font-size:12px;cursor:pointer;color:var(--dsw-alias-link,#4d6bfe)}',
      '.vb-prompt{box-sizing:border-box;width:100%;min-height:150px;resize:vertical;border-radius:8px;' +
        'border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));padding:8px 10px;' +
        'background:var(--dsw-alias-bg-layer-2,transparent);color:var(--dsw-alias-label-primary,inherit);' +
        'font-family:inherit;font-size:12.5px;line-height:1.6;outline:none}',
    ].join('\n')

    function baseUrl(path) {
      try {
        return new URL(path, document.baseURI).toString()
      } catch {
        return path
      }
    }

    /** 桌面端没有控制台：把关键节点 POST 到宿主落盘，便于排查。 */
    function report(event, detail) {
      try {
        fetch(baseUrl(LOG_URL), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ event, detail }),
          keepalive: true,
        }).catch(() => {})
      } catch {
        /* 诊断失败不影响功能 */
      }
    }

    function loadState() {
      return fetch(baseUrl(STATE_URL), { headers: { accept: 'application/json' } }).then(async (res) => {
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status)
        return data
      })
    }

    function saveConfig(body) {
      return fetch(baseUrl(SAVE_URL), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }).then(async (res) => {
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status)
        return data
      })
    }

    function Section({ t }) {
      const [models, setModels] = useState([])
      const [selected, setSelected] = useState('')
      const [strategy, setStrategy] = useState('always')
      const [native, setNative] = useState([])
      const [prompts, setPrompts] = useState({})
      const [promptDefaults, setPromptDefaults] = useState({})
      const [loading, setLoading] = useState(true)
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
        report('mount', { base: document.baseURI, stateUrl: baseUrl(STATE_URL) })
        timer = setTimeout(() => {
          report('timeout', {})
          fail(t('timeout'))
        }, 15000)
        try {
          loadState()
            .then((data) => {
              if (!alive) return
              const list = Array.isArray(data.models) ? data.models : []
              report('state-ok', { models: list.length })
              setModels(list)
              const cfg = data.config || {}
              const current = cfg.provider && cfg.model ? cfg.provider + '\u0000' + cfg.model : ''
              const has = list.some((m) => m.provider + '\u0000' + m.model === current)
              setSelected(has ? current : list.length > 0 ? list[0].provider + '\u0000' + list[0].model : '')
              setStrategy(['always', 'listed', 'off'].includes(cfg.strategy) ? cfg.strategy : 'always')
              setNative(Array.isArray(cfg.nativeModels) ? cfg.nativeModels : [])
              setPrompts(cfg.prompts || data.promptDefaults || {})
              setPromptDefaults(data.promptDefaults || {})
              clearTimeout(timer)
              setLoading(false)
            })
            .catch((error) => {
              report('state-error', { message: String((error && error.message) || error) })
              fail(t('loadFailed') + '：' + String((error && error.message) || error))
            })
        } catch (error) {
          report('effect-throw', { message: String((error && error.message) || error) })
          fail(t('loadFailed') + '：' + String((error && error.message) || error))
        }
        return () => { alive = false; clearTimeout(timer) }
      }, [])

      const toggleNative = (id) => {
        setNative((current) => current.includes(id) ? current.filter((x) => x !== id) : current.concat(id))
      }

      const onSave = () => {
        const [provider, model] = selected.split('\u0000')
        setNote('')
        saveConfig({ provider, model, strategy, nativeModels: native, prompts })
          .then(() => setNote(t('saved')))
          .catch((error) => setNote(t('failed') + '：' + String((error && error.message) || error)))
      }

      const modelField = loading
        ? h('span', { className: 'vb-note' }, t('loading'))
        : models.length === 0
          ? h('span', { className: 'vb-note' }, t('empty'))
          : h('select', {
              className: 'vb-select',
              value: selected,
              onChange: (event) => setSelected(event.target.value),
            }, models.map((m) => h('option', {
              key: m.provider + '\u0000' + m.model,
              value: m.provider + '\u0000' + m.model,
            }, m.label + ' · ' + m.provider)))

      const promptFields = [
        ['visionSystem', 'prompt.visionSystem'],
        ['fallback', 'prompt.fallback'],
        ['question', 'prompt.question'],
        ['multiFallback', 'prompt.multiFallback'],
        ['mainSection', 'prompt.mainSection'],
      ]

      return h('div', { className: 'vb-sec' },
        h('h2', { className: 'vb-title' }, t('nav')),
        h('label', { className: 'vb-field' },
          h('span', { className: 'vb-label' }, t('model')),
          modelField),
        h('div', { className: 'vb-field' },
          h('span', { className: 'vb-label' }, t('strategy')),
          h('div', { className: 'vb-radios' },
            ['always', 'listed', 'off'].map((value) => h('label', { key: value, className: 'vb-radio' },
              h('input', {
                type: 'radio',
                name: 'vb-strategy',
                value,
                checked: strategy === value,
                onChange: () => setStrategy(value),
              }),
              t(value))))),
        strategy === 'listed' && models.length > 0
          ? h('div', { className: 'vb-field' },
              h('span', { className: 'vb-label' }, t('native')),
              h('div', { className: 'vb-models' }, models.map((m) => h('label', {
                key: m.provider + '\u0000' + m.model,
                className: 'vb-check',
              },
                h('input', {
                  type: 'checkbox',
                  checked: native.includes(m.model),
                  onChange: () => toggleNative(m.model),
                }),
                m.model,
                h('span', null, m.provider)))))
          : null,
        ...promptFields.map(([key, label]) => h('div', { key, className: 'vb-field' },
          h('div', { className: 'vb-promptHead' },
            h('span', { className: 'vb-promptLabel' }, t(label)),
            h('button', {
              type: 'button',
              className: 'vb-reset',
              onClick: () => setPrompts((current) => ({ ...current, [key]: promptDefaults[key] ?? '' })),
            }, t('reset'))),
          h('textarea', {
            className: 'vb-prompt',
            value: prompts[key] ?? '',
            onChange: (event) => setPrompts((current) => ({ ...current, [key]: event.target.value })),
          }))),
        h('div', { className: 'vb-row' },
          h('button', { className: 'vb-btn', type: 'button', onClick: onSave, disabled: loading || models.length === 0 }, t('save')),
          note ? h('span', { className: 'vb-note' }, note) : null))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        // 外层兜底：设置页出问题也不能把整个 GUI 的启动带崩。
        try {
          const t = ctx.locale.bind(NS)
          ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'vision-bridge: dictionaries')
          ctx.effect(() => {
            const tag = document.createElement('style')
            tag.dataset.plugin = '@local/vision-bridge'
            tag.textContent = CSS
            document.head.appendChild(tag)
            return () => { tag.remove() }
          }, 'vision-bridge: stylesheet')

          ctx.slots.inject('settings.section', () => ctx.slots.register({
            name: 'settings.section',
            id: 'vision-bridge',
            order: 60,
            label: () => t('nav'),
            locale: NS,
          }, Section))
        } catch (error) {
          console.error('[vision-bridge] settings section failed to register', error)
        }
      },
    }
  },
})
