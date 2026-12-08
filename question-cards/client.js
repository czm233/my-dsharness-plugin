// Browser half: 把官方提问面板的选项横条换成并排的竖卡牌。
//
// 牌框与牌面图标不是自己画的：直接从用户给的「海克斯大乱斗」截图里切出来，
// 由宿主半的 /api/question-cards/asset 路由发过来（frame.png + icon1..3.png）。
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
    const ICONS = ['icon1', 'icon2', 'icon3']

    // BEGIN ASSETS
    const ASSETS = {
      "frame": 'data:image/webp;base64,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',
      "icon1": 'data:image/webp;base64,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',
      "icon2": 'data:image/webp;base64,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',
      "icon3": 'data:image/webp;base64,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',
    }
    // END ASSETS
    const ASSET = (name) => ASSETS[name] || ''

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
    log('client-loaded', { version: '0.2.0' })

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
        aspect-ratio: 376 / 619;
        padding: 0;
        border: none;
        background: rgba(6, 5, 11, .92);
        border-radius: 10px;
        cursor: pointer;
        filter: drop-shadow(0 0 10px rgba(150, 120, 255, .25));
        transition: filter .16s, transform .16s;
      }
      .qc-frame { position: absolute; inset: 0; width: 100%; height: 100%; display: block; object-fit: fill; }
      .qc-face { position: absolute; inset: 0; text-align: center; }
      .qc-emblem {
        position: absolute; left: 50%; top: 12.5%;
        width: 48%; height: auto; transform: translateX(-50%);
      }
      .qc-label {
        position: absolute; left: 6%; right: 6%; top: 42.5%;
        font-size: 17px; font-weight: 700; line-height: 1.3;
        color: #fff; letter-spacing: 2px; text-shadow: 0 0 12px rgba(200, 190, 255, .35);
      }
      .qc-desc {
        position: absolute; left: 13%; right: 13%; top: 54.5%;
        margin: 0; font-size: 11.5px; line-height: 1.55; color: #ded9ea;
      }
      @media (hover: hover) {
        .qc-card:hover { filter: brightness(1.1) drop-shadow(0 0 14px rgba(150, 120, 255, .34)); transform: translateY(-2px); }
      }
      .qc-card[aria-pressed="true"] { filter: drop-shadow(0 0 16px rgba(230, 200, 140, .5)); }
      .qc-card[aria-pressed="true"] .qc-label { color: #fff4d6; }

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
          options.map((option, index) =>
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
              h('img', {
                className: 'qc-frame',
                src: ASSET('frame'),
                alt: '',
                draggable: false,
                onLoad: () => log('asset-ok', { name: 'frame' }),
                onError: () => log('asset-failed', { name: 'frame' }),
              }),
              h(
                'span',
                { className: 'qc-face' },
                h('img', {
                  className: 'qc-emblem',
                  src: ASSET(ICONS[index % ICONS.length]),
                  alt: '',
                  draggable: false,
                }),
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