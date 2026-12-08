// Browser half: 把官方提问面板的选项横条换成并排的竖向大卡片。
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
        border: 1px solid var(--dsw-alias-border-l3, #e2e2e8);
        background: var(--dsw-alias-bg-base, #fcfcfe);
        border-radius: 16px;
        padding: 14px 14px 12px;
        box-shadow: 0 6px 20px rgba(20, 20, 40, .05);
      }
      .qc-ask { display: flex; gap: 8px; align-items: baseline; margin: 0 2px 12px; }
      .qc-no { flex: none; color: var(--dsw-alias-link, #4d6bfe); font-weight: 700; font-size: 13px; }
      .qc-q { font-size: 14px; font-weight: 600; line-height: 1.45; }
      .qc-cards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; max-width: 680px; margin-inline: auto; }
      .qc-card {
        display: flex; flex-direction: column; align-items: center; text-align: center;
        aspect-ratio: 63 / 88; height: auto;
        padding: 14px 12px 12px;
        border: 1px solid var(--dsw-alias-border-l3, #dcdee6);
        border-radius: 12px;
        background: var(--dsw-alias-bg-base, #fff);
        color: inherit; font: inherit; cursor: pointer;
        transition: border-color .15s, box-shadow .15s, transform .15s;
      }
      @media (hover: hover) {
        .qc-card:hover { border-color: var(--dsw-alias-link, #4d6bfe); transform: translateY(-2px); }
      }
      .qc-card[aria-pressed="true"] {
        border-color: var(--dsw-alias-link, #4d6bfe);
        box-shadow: inset 0 0 0 1px var(--dsw-alias-link, #4d6bfe);
        background: color-mix(in srgb, var(--dsw-alias-link, #4d6bfe) 7%, transparent);
      }
      .qc-num {
        width: 24px; height: 24px; border-radius: 8px; flex: none;
        display: flex; align-items: center; justify-content: center;
        font-size: 12px; font-weight: 700;
        background: var(--dsw-alias-interactive-bg-hover, #f0f0f4);
        color: var(--dsw-alias-label-secondary, #6f6f7a);
      }
      .qc-card[aria-pressed="true"] .qc-num { background: var(--dsw-alias-link, #4d6bfe); color: #fff; }
      .qc-label { margin: auto 0 6px; font-size: 14px; font-weight: 600; line-height: 1.4; }
      .qc-desc { margin: 0; font-size: 12px; line-height: 1.55; color: var(--dsw-alias-label-secondary, #6f6f7a); }
      .qc-foot { display: flex; align-items: center; gap: 8px; margin-top: 10px; }
      .qc-input {
        flex: 1; min-width: 0; height: 36px; padding: 0 12px;
        border: 1px solid var(--dsw-alias-border-l3, #dcdee6); border-radius: 10px;
        background: var(--dsw-alias-bg-base, #fff);
        color: var(--dsw-alias-label-primary, #1b1b1f);
        font: inherit; font-size: 13px; outline: none;
      }
      .qc-input:focus { border-color: var(--dsw-alias-link, #4d6bfe); }
      .qc-send {
        flex: none; height: 36px; padding: 0 18px; border: none; border-radius: 10px;
        background: var(--dsw-alias-link, #4d6bfe); color: #fff;
        font: inherit; font-size: 13px; font-weight: 500; cursor: pointer;
      }
      .qc-send:disabled { opacity: .45; cursor: default; }
      .qc-err { margin: 8px 2px 0; font-size: 12px; color: var(--dsw-alias-state-warning-primary, #b45309); }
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
          setError('先选一张卡片，或直接打字回答')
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
                key: `${index}:${option.label}`,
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
              h('span', { className: 'qc-num' }, String(index + 1)),
              h('span', { className: 'qc-label' }, option.label),
              option.description ? h('span', { className: 'qc-desc' }, option.description) : null,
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
            placeholder: options.length === 0 ? '直接打字回答…' : '或者直接打字回答…',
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