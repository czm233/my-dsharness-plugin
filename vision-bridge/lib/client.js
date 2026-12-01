// vision-bridge 设置页（浏览器半边）。
//
// 在「设置」左侧导航里注册一个「视觉桥」分区：选视觉模型、定启用策略。
// 配置写回宿主（/api/vision-bridge/config），宿主每次用到配置时现读，改完即时生效。
// 只有一个分区、三个控件；不写说明性文字。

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

    function baseUrl(path) {
      try {
        return new URL(path, document.baseURI).toString()
      } catch {
        return path
      }
    }

    const zh = {
      nav: '视觉桥',
      model: '视觉模型',
      strategy: '启用策略',
      always: '全部走桥',
      auto: '仅主模型不支持图片时',
      off: '关闭',
      save: '保存',
      saved: '已保存',
      failed: '保存失败',
      loadFailed: '加载失败',
      timeout: '加载超时',
      loading: '加载中',
      empty: '没有声明图片输入的模型',
    }
    const en = {
      nav: 'Vision Bridge',
      model: 'Vision model',
      strategy: 'When to use',
      always: 'Always',
      auto: 'Only when the main model cannot see images',
      off: 'Off',
      save: 'Save',
      saved: 'Saved',
      failed: 'Save failed',
      loadFailed: 'Load failed',
      timeout: 'Load timed out',
      loading: 'Loading',
      empty: 'No model declares image input',
    }

    const CSS = [
      '.vb-sec{display:flex;flex-direction:column;gap:18px;padding:4px 0 24px}',
      '.vb-title{margin:0;font-size:16px;font-weight:600;color:var(--dsw-alias-label-primary,#1f2329)}',
      '.vb-field{display:flex;flex-direction:column;gap:8px}',
      '.vb-label{font-size:13px;color:var(--dsw-alias-label-secondary,#5c6068)}',
      '.vb-select{height:34px;padding:0 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));background:var(--dsw-alias-bg-layer-2,transparent);color:var(--dsw-alias-label-primary,inherit);font-size:14px;color-scheme:dark}',
      '.vb-select option{background:var(--dsw-alias-bg-layer-2,#2b2d31);color:var(--dsw-alias-label-primary,#e6e6e6)}',
      '.vb-radios{display:flex;flex-wrap:wrap;gap:14px}',
      '.vb-radio{display:flex;align-items:center;gap:6px;font-size:14px;color:var(--dsw-alias-label-primary,#1f2329);cursor:pointer}',
      '.vb-row{display:flex;align-items:center;gap:12px}',
      '.vb-btn{height:34px;padding:0 18px;border-radius:8px;border:none;background:var(--dsw-alias-brand-primary-new-colorprimary-new-color,#4d6bfe);color:#fff;font-size:14px;cursor:pointer}',
      '.vb-btn:disabled{opacity:.5;cursor:default}',
      '.vb-note{font-size:12px;color:var(--dsw-alias-label-secondary,#5c6068)}',
    ].join('\n')

    function loadState() {
      return fetch(baseUrl(STATE_URL), { headers: { accept: 'application/json' } }).then((res) => {
        if (!res.ok) throw new Error('HTTP ' + res.status)
        return res.json()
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
        }, 6000)
        try {
          loadState()
            .then((data) => {
              if (!alive) return
              report('state-ok', { models: Array.isArray(data.models) ? data.models.length : -1 })
              const list = Array.isArray(data.models) ? data.models : []
              setModels(list)
              const cfg = data.config || {}
              const current = cfg.provider && cfg.model ? cfg.provider + '\u0000' + cfg.model : ''
              const has = list.some((m) => m.provider + '\u0000' + m.model === current)
              setSelected(has ? current : list.length > 0 ? list[0].provider + '\u0000' + list[0].model : '')
              setStrategy(['always', 'auto', 'off'].includes(cfg.strategy) ? cfg.strategy : 'always')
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

      const onSave = () => {
        const [provider, model] = selected.split('\u0000')
        setNote('')
        saveConfig({ provider, model, strategy })
          .then(() => setNote(t('saved')))
          .catch(() => setNote(t('failed')))
      }

      return h('div', { className: 'vb-sec' },
        h('h2', { className: 'vb-title' }, t('nav')),
        h('label', { className: 'vb-field' },
          h('span', { className: 'vb-label' }, t('model')),
          loading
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
                }, m.label + ' · ' + m.provider)))),
        h('div', { className: 'vb-field' },
          h('span', { className: 'vb-label' }, t('strategy')),
          h('div', { className: 'vb-radios' },
            ['always', 'auto', 'off'].map((value) => h('label', { key: value, className: 'vb-radio' },
              h('input', {
                type: 'radio',
                name: 'vb-strategy',
                value,
                checked: strategy === value,
                onChange: () => setStrategy(value),
              }),
              t(value))))),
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