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
        aspect-ratio: 63 / 88;
        padding: 3px;
        border: none;
        cursor: pointer;
        filter: drop-shadow(0 0 8px rgba(150, 120, 255, .18));
        background: linear-gradient(150deg, #b9a7ff 0%, #f2c6ff 22%, #e9f0ff 40%, #8fe6ff 58%, #c9b8ff 78%, #f0d9a6 100%);
        clip-path: polygon(14px 0, calc(100% - 14px) 0, 100% 14px, 100% calc(100% - 14px), calc(100% - 14px) 100%, 14px 100%, 0 calc(100% - 14px), 0 14px);
        transition: filter .16s, transform .16s;
      }
      .qc-face {
        width: 100%; height: 100%;
        display: flex; flex-direction: column; align-items: center; justify-content: center;
        text-align: center;
        padding: 18px 14px;
        background:
          radial-gradient(70% 42% at 50% 8%, rgba(190, 170, 255, .18) 0%, rgba(190, 170, 255, 0) 70%),
          radial-gradient(80% 50% at 50% 108%, rgba(110, 200, 255, .10) 0%, rgba(110, 200, 255, 0) 70%),
          #050408;
        box-shadow: inset 0 0 0 1px rgba(255, 255, 255, .10);
        clip-path: polygon(11.5px 0, calc(100% - 11.5px) 0, 100% 11.5px, 100% calc(100% - 11.5px), calc(100% - 11.5px) 100%, 11.5px 100%, 0 calc(100% - 11.5px), 0 11.5px);
      }
      .qc-emblem { display: block; width: 52px; height: 52px; margin-bottom: 18px; filter: drop-shadow(0 0 10px rgba(180, 160, 255, .35)); }
      .qc-label { font-size: 16px; font-weight: 700; line-height: 1.4; color: #fbf9ff; letter-spacing: .5px; }
      .qc-desc { margin-top: 10px; font-size: 12px; line-height: 1.65; color: #b9b3c6; }
      @media (hover: hover) {
        .qc-card:hover { filter: brightness(1.12) drop-shadow(0 0 12px rgba(150, 120, 255, .28)); transform: translateY(-2px); }
      }
      .qc-card[aria-pressed="true"] {
        filter: drop-shadow(0 0 14px rgba(200, 170, 110, .45));
        background: linear-gradient(150deg, #f7e3b0 0%, #d8b56d 30%, #a9853f 55%, #f2dfa8 78%, #c9a45c 100%);
      }
      .qc-card[aria-pressed="true"] .qc-face {
        background:
          radial-gradient(70% 42% at 50% 8%, rgba(240, 220, 160, .16) 0%, rgba(240, 220, 160, 0) 70%),
          radial-gradient(80% 50% at 50% 108%, rgba(200, 170, 110, .14) 0%, rgba(200, 170, 110, 0) 70%),
          #070604;
      }
      .qc-card[aria-pressed="true"] .qc-label { color: #f7e9c8; }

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

    /** 牌面装饰：线刻六角水晶，不用游戏原图。 */
    const EMBLEM = h(
      'svg',
      { className: 'qc-emblem', viewBox: '0 0 48 48', 'aria-hidden': 'true' },
      h(
        'defs',
        null,
        h(
          'linearGradient',
          { id: 'qc-iris', x1: '0', y1: '0', x2: '1', y2: '1' },
          h('stop', { offset: '0', stopColor: '#c9b8ff' }),
          h('stop', { offset: '.45', stopColor: '#ffd8f2' }),
          h('stop', { offset: '1', stopColor: '#8fe6ff' }),
        ),
      ),
      h('path', { d: 'M24 3.5 40.5 13v22L24 44.5 7.5 35V13Z', fill: 'none', stroke: 'url(#qc-iris)', strokeWidth: '1.6' }),
      h('path', { d: 'M24 10 34 16.5v15L24 38 14 31.5v-15Z', fill: 'url(#qc-iris)', opacity: '.16' }),
      h('path', { d: 'M24 10v28M14 16.5l20 15M34 16.5l-20 15', stroke: 'url(#qc-iris)', strokeWidth: '1', opacity: '.5' }),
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