// Browser half: 把官方提问面板的选项横条换成并排的竖卡牌（海克斯「炫彩卡」牌面）。
//
// 做法：接管输入区的链式槽位 `conversation.composer`（官方声明为 chain，
// 多个条目各自用 select 认领，第一个返回非 null 的条目获胜）。插件条目带
// `priority: -1` 排在官方之前，只认领「单题、无多选、不是计划确认」的提问；
// 其余情况 select 返回 null，原样交回官方面板。
//
// 提交仍走官方待答对象自己的 `answer()`：它内部有 foreground claim 与
// waterfall，答案回到工具调用的路径不变。

window.__ModuleLoader__.load({
  id: '@local/question-cards',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const RPC = '/api/question-cards/rpc'
    const log = (event, data) => {
      try {
        fetch(RPC, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'log', event, data }),
        }).catch(() => {})
      } catch {
        /* 探针失败不影响功能 */
      }
    }
    log('client-loaded', { version: '0.1.0' })

    const CSS = `
      .qc-panel {
        width: 100%;
        max-width: var(--dsh-composer-card-max-width, 760px);
        margin-inline: auto;
        padding: 16px 16px 14px;
        border-radius: 16px;
        border: 1px solid #23202e;
        background:
          radial-gradient(120% 90% at 50% 120%, rgba(120, 90, 220, .16) 0%, rgba(120, 90, 220, 0) 62%),
          linear-gradient(180deg, #0b0a12 0%, #07060c 60%, #050409 100%);
        box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .04), 0 10px 30px rgba(0, 0, 0, .32);
      }
      .qc-ask { display: flex; gap: 8px; align-items: baseline; margin: 0 2px 12px; }
      .qc-no { flex: none; color: #b9a7ff; font-weight: 700; font-size: 13px; }
      .qc-q { color: #f2eefc; font-size: 14.5px; font-weight: 600; line-height: 1.45; letter-spacing: .2px; }
      .qc-cards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }

      .qc-card {
        position: relative;
        aspect-ratio: 3 / 5;
        padding: 0;
        border: none;
        background: none;
        cursor: pointer;
        filter: drop-shadow(0 0 10px rgba(150, 120, 255, .22));
        transition: filter .16s, transform .16s;
      }
      .qc-frame { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
      .qc-face {
        position: absolute; inset: 0;
        display: flex; flex-direction: column; align-items: center; justify-content: center;
        text-align: center;
        padding: 26px 16px;
      }
      .qc-emblem { display: block; width: 84px; height: 84px; margin-bottom: 26px; }
      .qc-label { font-size: 17px; font-weight: 700; line-height: 1.4; color: #fff; letter-spacing: 2px; text-shadow: 0 0 12px rgba(200, 190, 255, .35); }
      .qc-desc { margin-top: 12px; font-size: 12.5px; line-height: 1.7; color: #e2ddec; }
      @media (hover: hover) {
        .qc-card:hover { filter: brightness(1.12) drop-shadow(0 0 14px rgba(150, 120, 255, .32)); transform: translateY(-2px); }
      }
      .qc-card[aria-pressed="true"] { filter: drop-shadow(0 0 16px rgba(220, 190, 120, .5)); }
      .qc-card[aria-pressed="true"] .qc-band { fill: url(#qc-band-gold); }
      .qc-card[aria-pressed="true"] .qc-label { color: #fff6dd; }

      .qc-foot { display: flex; align-items: center; gap: 8px; margin-top: 12px; }
      .qc-input {
        flex: 1; min-width: 0; height: 36px; padding: 0 12px;
        border: 1px solid #2a2634; border-radius: 8px;
        background: #08070d;
        color: #f2eefc;
        font: inherit; font-size: 13px; outline: none;
      }
      .qc-input::placeholder { color: #6b6779; }
      .qc-input:focus { border-color: #b9a7ff; }
      .qc-send {
        flex: none; height: 36px; padding: 0 20px;
        border: none; border-radius: 8px;
        background: linear-gradient(180deg, #e6d9b4 0%, #b99a5c 100%);
        color: #17110a;
        font: inherit; font-size: 13px; font-weight: 700; cursor: pointer;
      }
      .qc-send:disabled { opacity: .5; cursor: default; }
      .qc-err { margin: 8px 2px 0; font-size: 12px; color: #e0916a; }
    `

    /** 牌框的渐变定义只放一份，三张卡共用。 */
    const FRAME_DEFS = h(
      'svg',
      { className: 'qc-defs', width: '0', height: '0', 'aria-hidden': 'true', style: { position: 'absolute' } },
      h(
        'defs',
        null,
        h(
          'linearGradient',
          { id: 'qc-band', x1: '0', y1: '0', x2: '1', y2: '1' },
          h('stop', { offset: '0', stopColor: '#f7f3ff' }),
          h('stop', { offset: '.18', stopColor: '#c4b4f5' }),
          h('stop', { offset: '.36', stopColor: '#8d78c8' }),
          h('stop', { offset: '.55', stopColor: '#7f8fc4' }),
          h('stop', { offset: '.72', stopColor: '#9fe6c3' }),
          h('stop', { offset: '.88', stopColor: '#d6c9ff' }),
          h('stop', { offset: '1', stopColor: '#fbf6ff' }),
        ),
        h(
          'linearGradient',
          { id: 'qc-band-gold', x1: '0', y1: '0', x2: '1', y2: '1' },
          h('stop', { offset: '0', stopColor: '#fff6d8' }),
          h('stop', { offset: '.25', stopColor: '#e2c383' }),
          h('stop', { offset: '.5', stopColor: '#b28d43' }),
          h('stop', { offset: '.75', stopColor: '#f3e0ac' }),
          h('stop', { offset: '1', stopColor: '#fff9e6' }),
        ),
        h(
          'linearGradient',
          { id: 'qc-holo', x1: '0', y1: '0', x2: '1', y2: '1' },
          h('stop', { offset: '0', stopColor: '#ffe9a8' }),
          h('stop', { offset: '.28', stopColor: '#ff9ae0' }),
          h('stop', { offset: '.55', stopColor: '#b9a7ff' }),
          h('stop', { offset: '.78', stopColor: '#8fe6ff' }),
          h('stop', { offset: '1', stopColor: '#9affd0' }),
        ),
      ),
    )

    /** 一块带顶/底凸台的牌框：厚紫色镶边 + 内侧浅色刻线 + 纯黑面。 */
    const FRAME = h(
      'svg',
      { className: 'qc-frame', viewBox: '0 0 220 366', preserveAspectRatio: 'none', 'aria-hidden': 'true' },
      h('rect', { className: 'qc-band', x: '1', y: '1', width: '218', height: '364', rx: '15', fill: 'url(#qc-band)', stroke: 'rgba(255,255,255,.55)', strokeWidth: '1.4' }),
      h('rect', { x: '10', y: '10', width: '200', height: '346', rx: '9', fill: '#030304' }),
      h('path', {
        d: 'M14 60 V20 Q14 14 20 14 H88 L96 22 H126 L134 14 H200 Q206 14 206 20 V60 M206 306 V346 Q206 352 200 352 H134 L126 344 H96 L88 352 H20 Q14 352 14 346 V306',
        fill: 'none',
        stroke: 'rgba(214, 201, 255, .85)',
        strokeWidth: '2',
        strokeLinejoin: 'round',
      }),
    )

    /** 牌面装饰：一颗棱面水晶，不用游戏原图。 */
    const EMBLEM = h(
      'svg',
      { className: 'qc-emblem', viewBox: '0 0 64 64', 'aria-hidden': 'true' },
      h('path', { d: 'M32 3 40 21 58 29 40 37 32 55 24 37 6 29 24 21Z', fill: 'url(#qc-holo)' }),
      h('path', { d: 'M32 18 38 29 32 40 26 29Z', fill: '#07070c' }),
      h('path', { d: 'M32 6 36 20 32 24 28 20Z', fill: '#fff', opacity: '.75' }),
    )

    /** 官方待答对象：有 questions 数组和 answer()，其余一律不认领。 */
    function isCarrier(value) {
      return !!value && typeof value === 'object' && Array.isArray(value.questions) && typeof value.answer === 'function'
    }

    /** 官方「计划确认」走同一模块的特例分支，这里放行。 */
    function isPlanReview(question) {
      return !!question && !!question.intent && question.intent.kind === 'plan-review'
    }

    function select(owner) {
      try {
        const pending = owner && owner.pendingInteraction
        if (!isCarrier(pending)) return null
        if (pending.review !== undefined) return null // 已答只读卡留给官方
        const questions = pending.questions
        if (questions.length !== 1) return null // 多题翻页先交给官方
        const question = questions[0]
        if (!question || isPlanReview(question) || question.multiSelect === true) return null
        return pending
      } catch (error) {
        log('select-error', { message: String((error && error.message) || error) })
        return null
      }
    }

    function CardComposer(props) {
      const pending = props.matched
      const question = pending.questions[0]
      const options = Array.isArray(question.options) ? question.options : []
      const [choice, setChoice] = React.useState(null)
      const [text, setText] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')

      React.useEffect(() => {
        log('composer-mounted', { key: pending.key, options: options.length })
        try {
          if (typeof pending.engage === 'function') pending.engage()
        } catch {
          /* 冻结倒计时失败不影响作答 */
        }
      }, [pending])

      const submit = () => {
        const custom = text.trim()
        const selected = custom === '' && choice !== null ? [choice] : []
        if (custom === '' && selected.length === 0) {
          setError('先选一张卡，或直接打字回答')
          return
        }
        setBusy(true)
        setError('')
        const answer = {
          answers: [
            {
              id: question.id,
              selected,
              ...(custom === '' ? {} : { custom }),
            },
          ],
        }
        Promise.resolve()
          .then(() => pending.answer(answer))
          .then(() => log('submitted', { key: pending.key, mode: custom === '' ? 'option' : 'custom' }))
          .catch((cause) => {
            setBusy(false)
            const message = String((cause && cause.message) || cause)
            setError(message)
            log('submit-failed', { message })
          })
      }

      return h(
        'div',
        { className: 'qc-panel', 'data-question-cards': pending.key },
        FRAME_DEFS,
        h(
          'div',
          { className: 'qc-ask' },
          h('span', { className: 'qc-no' }, question.header ? question.header : '问'),
          h('span', { className: 'qc-q' }, question.question || ''),
        ),
        h(
          'div',
          { className: 'qc-cards' },
          options.map((option) =>
            h(
              'button',
              {
                key: option.label,
                type: 'button',
                className: 'qc-card',
                'aria-pressed': choice === option.label,
                disabled: busy,
                onClick: () => {
                  setChoice((current) => (current === option.label ? null : option.label))
                  setText('')
                  setError('')
                },
              },
              FRAME,
              h(
                'span',
                { className: 'qc-face' },
                EMBLEM,
                h('span', { className: 'qc-label' }, option.label),
                option.description ? h('span', { className: 'qc-desc' }, option.description) : null,
              ),
            ),
          ),
        ),
        h(
          'div',
          { className: 'qc-foot' },
          h('input', {
            className: 'qc-input',
            value: text,
            disabled: busy,
            placeholder: '或者直接打字回答…',
            onChange: (event) => {
              setText(event.target.value)
              if (event.target.value !== '') setChoice(null)
              setError('')
            },
            onKeyDown: (event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
                event.preventDefault()
                submit()
              }
            },
          }),
          h(
            'button',
            { type: 'button', className: 'qc-send', disabled: busy, onClick: submit },
            busy ? '提交中…' : '发送',
          ),
        ),
        error === '' ? null : h('div', { className: 'qc-err', role: 'status' }, error),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.plugin = '@local/question-cards'
          style.textContent = CSS
          document.head.appendChild(style)
          return () => {
            style.remove()
          }
        }, 'question-cards: stylesheet')

        ctx.slots.inject('conversation.composer', () =>
          ctx.slots.register(
            {
              name: 'conversation.composer',
              priority: -1,
              select,
            },
            CardComposer,
          ),
        )
        log('slot-registered', {})
      },
    }
  },
})