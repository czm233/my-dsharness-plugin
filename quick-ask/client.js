// Browser half of Quick Ask (临时提问).
//
// Two surfaces live here, both inside the frame-wide click-through overlay:
//
// - A companion pill that follows the official selection bar
//   (`[data-text-interaction-surface]`). The official quote bar is a keyed,
//   single-entry slot, so a second slot contribution cannot join it; instead
//   this pill sits beside it and reads the same DOM selection.
// - A draggable, resizable card in the right gutter. It holds one disposable
//   thread per session: the quote, the questions, and the streamed answer.
// - A session-row context-menu entry ("临时提问") that opens the same card with
//   no quote: the host reads the session's whole transcript for that thread.
//
// No Session is created. The card calls the host route, which runs one
// `llm.stream` with the quote as system context and the card's own messages.
// Switching sessions hides the card; switching back restores it; closing
// discards it.

window.__ModuleLoader__.load({
  id: '@local/quick-ask',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } = React
    const h = React.createElement

    const NS = 'quickAsk'
    const LOG = '[quick-ask]'
    const SURFACE = '[data-text-interaction-surface]'
    const LAYER = '[data-shell-overlay]'
    const CONV = '[data-conversation-session]'
    const ASK_URL = '/api/quick-ask/ask'
    const SUGGEST_URL = '/api/quick-ask/suggest'
    const SETTINGS_URL = '/api/quick-ask/settings'
    const TRAIL_URL = '/api/quick-ask/log'
    const POS_KEY = 'quickAsk.pos.v1'
    const SIZE_KEY = 'quickAsk.size.v1'
    const ICON_KEY = 'quick-ask.ask'

    const DEFAULT_SIZE = { w: 320, h: 360 }
    const MIN_W = 260
    const MIN_H = 220
    const MAX_W = 560
    const MAX_H = 760

    const zh = {
      'ask.trigger': '临时提问',
      'ask.placeholder': '问点什么',
      'ask.send': '发送',
      'ask.stop': '停止',
      'ask.close': '关闭',
      'ask.title': '临时会话',
      'ask.retry': '重试',
      'ask.empty': '引用已移除',
      'ask.context': '上下文',
      'ask.openFailed': '这个会话打不开（已归档的会话不能提问）',
      'suggest.title': '继续推进',
      'suggest.check': '你可能漏了这一环',
      'suggest.extend': '下一步怎么做',
      'suggest.loading': '出题中…',
      'quiz.title': '你知道吗',
      'wonder.title': '我想知道',
      'quiz.card': '自测',
      'settings.nav': '临时提问',
      'settings.provider': '渠道',
      'settings.model': '模型',
      'settings.follow': '跟随当前会话',
      'settings.save': '保存',
      'settings.saved': '已保存',
      'settings.loading': '读取中…',
      'settings.suggest': '回复下方给追问建议',
      'settings.promptAnswer': '引用问答提示词',
      'settings.promptSession': '会话速览提示词',
      'settings.promptSuggest': '追问建议提示词',
      'settings.promptQuiz': '判卷提示词',
      'settings.reset': '恢复默认',
    }
    const en = {
      'ask.trigger': 'Ask',
      'ask.placeholder': 'Ask something',
      'ask.send': 'Send',
      'ask.stop': 'Stop',
      'ask.close': 'Close',
      'ask.title': 'Quick session',
      'ask.retry': 'Retry',
      'ask.empty': 'Quote removed',
      'ask.context': 'Context',
      'ask.openFailed': 'This session cannot be opened (archived sessions cannot be asked)',
      'suggest.title': 'Move forward',
      'suggest.check': 'You may have missed this',
      'suggest.extend': 'Next step',
      'suggest.loading': 'Writing questions…',
      'quiz.title': 'Do you know',
      'wonder.title': 'I wonder',
      'quiz.card': 'Self-check',
      'settings.nav': 'Quick ask',
      'settings.provider': 'Provider',
      'settings.model': 'Model',
      'settings.follow': 'Follow current session',
      'settings.save': 'Save',
      'settings.saved': 'Saved',
      'settings.loading': 'Loading…',
      'settings.suggest': 'Suggest follow-ups under answers',
      'settings.promptAnswer': 'Quote answer prompt',
      'settings.promptSession': 'Session overview prompt',
      'settings.promptSuggest': 'Follow-up suggestion prompt',
      'settings.promptQuiz': 'Quiz grading prompt',
      'settings.reset': 'Reset to default',
    }

    const CSS = `
.qa_pill{position:absolute;z-index:2;corner-shape:round;background:var(--dsw-alias-button-floating-fill);
  --dsw-elevation-stroke-color:var(--dsw-alias-border-l3);box-shadow:var(--dsw-elevation-panel);
  color:var(--dsw-alias-label-primary);font:var(--dsw-font-xs-13);cursor:pointer;border:none;
  border-radius:999px;padding:5px 10px;white-space:nowrap;pointer-events:auto}
.qa_pill:hover{background:var(--dsw-alias-button-floating-hover)}
.qa_card{position:absolute;z-index:3;display:flex;flex-direction:column;box-sizing:border-box;
  min-width:${MIN_W}px;min-height:${MIN_H}px;border-radius:14px;overflow:hidden;resize:both;
  border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-2,#fff);
  box-shadow:0 16px 40px rgba(0,0,0,.18);pointer-events:auto;color:var(--dsw-alias-label-primary)}
.qa_head{flex:none;height:34px;display:flex;align-items:center;gap:6px;padding:0 0 0 12px;
  cursor:grab;user-select:none;-webkit-user-select:none;border-bottom:1px solid var(--dsw-alias-border-l1,#0000000d)}
.qa_head[data-dragging]{cursor:grabbing}
.qa_title{flex:1;min-width:0;font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.qa_x{flex:none;width:34px;height:34px;border:0;border-radius:10px;background:transparent;padding:0;margin:0;
  color:var(--dsw-alias-label-tertiary,#888);font:500 16px/34px -apple-system,BlinkMacSystemFont,sans-serif;cursor:pointer}
.qa_x:hover{background:var(--dsw-alias-fill-tsp-secondary,rgba(0,0,0,.06));color:var(--dsw-alias-label-primary)}
.qa_quote[data-context-open]{border-bottom-left-radius:0;border-bottom-right-radius:0}
.qa_contextText{flex:none;max-height:120px;overflow:auto;margin:0 10px;padding:0 8px 6px;
  background:var(--dsw-alias-fill-tsp-secondary,rgba(0,0,0,.04));border-radius:0 0 8px 8px;
  color:var(--dsw-alias-label-tertiary,#777);font:var(--dsw-font-xs-12,12px/1.5 -apple-system,sans-serif);
  white-space:pre-wrap;word-break:break-word;user-select:text;-webkit-user-select:text}
.qa_quote{flex:none;display:flex;align-items:flex-start;gap:6px;margin:8px 10px 0;padding:6px 8px;
  border-radius:8px;background:var(--dsw-alias-fill-tsp-secondary,rgba(0,0,0,.04));cursor:pointer}
.qa_qtext{flex:1;min-width:0;font-size:12px;line-height:1.45;color:var(--dsw-alias-label-secondary);
  white-space:pre-wrap;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2}
.qa_card[data-expanded] .qa_qtext{-webkit-line-clamp:8;max-height:160px;overflow:auto}
.qa_thread{flex:1;min-height:0;overflow:auto;padding:8px 12px 4px;display:flex;flex-direction:column;gap:8px}
.qa_u{align-self:flex-end;max-width:88%;padding:5px 9px;border-radius:10px;font-size:12.5px;line-height:1.5;
  background:var(--dsw-alias-state-business-primary,#4d6bfe);color:#fff;white-space:pre-wrap;word-break:break-word}
.qa_uGroup{align-self:flex-end;display:flex;flex-direction:column;align-items:flex-end;gap:4px;max-width:100%}
.qa_uRich{max-width:100%;background:var(--dsw-alias-state-business-primary,#4d6bfe);
  color:#fff;padding:5px 9px;border-radius:10px}
.qa_uQuote{font-size:12px;line-height:1.45;color:rgba(255,255,255,.82);cursor:pointer;word-break:break-word}
.qa_uCtx{width:240px;max-width:100%;max-height:120px;overflow:auto;padding:4px 6px;border-radius:4px;
  border-left:2px solid rgba(255,255,255,.45);background:rgba(0,0,0,.18);
  color:rgba(255,255,255,.93);font:var(--dsw-font-xs-12,12px/1.5 -apple-system,sans-serif);
  white-space:pre-wrap;word-break:break-word;user-select:text;-webkit-user-select:text}
.qa_uText{margin-top:4px;white-space:pre-wrap;word-break:break-word}
.qa_a{align-self:stretch;font-size:12.5px;line-height:1.55;color:var(--dsw-alias-label-primary);word-break:break-word}
.qa_a p{margin:0 0 6px}
.qa_a p:last-child{margin-bottom:0}
.qa_a ul,.qa_a ol{margin:0 0 6px;padding-left:18px}
.qa_a li{margin:1px 0}
.qa_a pre{margin:6px 0;padding:8px;border-radius:8px;overflow:auto;font-size:11.5px;line-height:1.5;
  background:var(--dsw-alias-fill-tsp-secondary,rgba(0,0,0,.05))}
.qa_a code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px}
.qa_a :not(pre)>code{padding:1px 4px;border-radius:4px;background:var(--dsw-alias-fill-tsp-secondary,rgba(0,0,0,.06))}
.qa_a a{color:var(--dsw-alias-state-business-primary,#4d6bfe);text-decoration:none}
.qa_a a:hover{text-decoration:underline}
.qa_wait{align-self:flex-start;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-business-primary,#4d6bfe);
  animation:qa_pulse 1s ease-in-out infinite}
@keyframes qa_pulse{0%,100%{opacity:.25}50%{opacity:1}}
.qa_err{flex:none;margin:0 12px;padding:6px 0;font-size:11.5px;line-height:1.45;
  color:var(--dsw-alias-state-error-primary,#d33);display:flex;gap:8px;align-items:center}
.qa_retry{flex:none;border:0;background:transparent;color:var(--dsw-alias-state-business-primary,#4d6bfe);
  font-size:11.5px;cursor:pointer;padding:0}
.qa_compose{flex:none;display:flex;flex-direction:column;gap:6px;padding:8px 10px 10px;
  border-top:1px solid var(--dsw-alias-border-l1,#0000000d)}
.qa_composeRow{display:flex;align-items:flex-end;gap:6px}
.qa_pending{display:flex;flex-direction:column}
.qa_pending .qa_quote{margin:0}
.qa_pending .qa_contextText{margin:0}
.qa_input{flex:1;min-width:0;box-sizing:border-box;resize:none;border:1px solid var(--dsw-alias-border-l2,#0000001a);
  border-radius:9px;padding:6px 8px;font-size:12.5px;line-height:1.5;max-height:120px;overflow:auto;
  background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary);outline:none;font-family:inherit}
.qa_input:focus{border-color:var(--dsw-alias-state-business-primary,#4d6bfe)}
.qa_send{flex:none;width:28px;height:28px;border:0;border-radius:8px;padding:0;cursor:pointer;
  background:var(--dsw-alias-state-business-primary,#4d6bfe);color:#fff;font:600 13px/28px -apple-system,BlinkMacSystemFont,sans-serif}
.qa_send:disabled{opacity:.35;cursor:default}
.qa_send[data-stop]{background:var(--dsw-alias-fill-tsp-secondary,rgba(0,0,0,.08));color:var(--dsw-alias-label-primary)}
.qa_set{display:flex;flex-direction:column;gap:10px}
.qa_setRow{display:flex;align-items:center;gap:10px;min-height:28px}
.qa_setLabel{flex:none;width:88px;font-size:13px;color:var(--dsw-alias-label-secondary)}
.qa_setSelect{flex:1;min-width:0;max-width:360px;height:28px;border-radius:8px;font-size:13px;
  border:1px solid var(--dsw-alias-border-l2,#0000001a);background:var(--dsw-alias-bg-layer-1,#fff);
  color:var(--dsw-alias-label-primary);padding:0 6px}
.qa_setActions{display:flex;align-items:center;gap:10px}
.qa_setSave{height:28px;padding:0 14px;border:0;border-radius:8px;cursor:pointer;font-size:13px;
  background:var(--dsw-alias-state-business-primary,#4d6bfe);color:#fff}
.qa_setSave:disabled{opacity:.4;cursor:default}
.qa_setNote{font-size:12px;color:var(--dsw-alias-label-tertiary,#888)}
.qa_setPromptField{display:flex;flex-direction:column;gap:6px;margin-top:4px}
.qa_setPromptHead{display:flex;align-items:center;justify-content:space-between;gap:10px}
.qa_setPromptLabel{font-size:13px;color:var(--dsw-alias-label-secondary)}
.qa_setReset{border:0;background:transparent;padding:0;font-size:12px;cursor:pointer;
  color:var(--dsw-alias-state-business-primary,#4d6bfe)}
.qa_setPrompt{box-sizing:border-box;width:100%;min-height:180px;resize:vertical;border-radius:8px;
  border:1px solid var(--dsw-alias-border-l2,#0000001a);padding:8px 10px;font:12.5px/1.6 inherit;
  background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary);outline:none}
.qa_setPrompt:focus{border-color:var(--dsw-alias-state-business-primary,#4d6bfe)}
.qa_sgRow{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:6px 0 2px}
.qa_sgHint{flex:none;font-size:12px;line-height:1.4;color:var(--dsw-alias-label-tertiary,#888);margin-right:2px}
.qa_sgChip{flex:0 1 auto;max-width:100%;min-width:0;text-align:left;cursor:pointer;
  border:1px solid var(--dsw-alias-border-l2,#0000001a);border-radius:999px;
  background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-secondary);
  font-size:12.5px;line-height:1.4;padding:4px 10px;white-space:nowrap;overflow:hidden;
  text-overflow:ellipsis;transition:border-color .15s ease,color .15s ease}
.qa_sgChip:hover{border-color:var(--dsw-alias-state-business-primary,#4d6bfe);color:var(--dsw-alias-label-primary)}
.qa_sgChip[data-kind="check"]{border-style:dashed}
.qa_sgBox{display:flex;flex-direction:column;gap:2px}
.qa_sgLoading{opacity:.7;font-size:12px}
.qa_sgQuiz{border-style:dashed;font-weight:500;max-width:100%}
`

    // ---- diagnostics -------------------------------------------------------

    function trail(event, extra = {}) {
      try {
        void fetch(TRAIL_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ lines: [{ event, ...extra }] }),
          keepalive: true,
        }).catch(() => {})
      } catch { /* diagnostics only */ }
    }

    // ---- disposable card threads ------------------------------------------

    const listeners = new Set()
    const controllers = new Map()
    let state = { cards: new Map(), version: 0 }

    function emit() {
      state = { ...state, version: state.version + 1 }
      for (const listener of listeners) listener()
    }

    function subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }

    function snapshot() {
      return state
    }

    function cardOf(sessionId) {
      return state.cards.get(sessionId) ?? null
    }

    function putCard(sessionId, card) {
      state.cards.set(sessionId, card)
      state = { ...state, version: state.version + 1 }
      for (const listener of listeners) listener()
    }

    function patchCard(sessionId, patch) {
      const card = state.cards.get(sessionId)
      if (card === undefined) return
      state.cards.set(sessionId, { ...card, ...patch })
      emit()
    }

    function resolveSessionModel(ctx, sessionId) {
      try {
        const binding = ctx.sessions?.binding?.(sessionId)
        const selection = binding?.session?.projections?.faceOf?.('modelSelection')?.getSnapshot?.()
        const chosen = selection?.next ?? selection?.lastUsed
        if (typeof chosen?.provider === 'string' && typeof chosen?.model === 'string') {
          return { provider: chosen.provider, model: chosen.model }
        }
      } catch { /* an unretained or blank session has no selection */ }
      return null
    }

    function openCard(ctx, sessionId, quote, context = '', scope = 'quote', hideQuote = false) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) return
      const previous = cardOf(sessionId)
      if (previous !== null) abortAsk(sessionId)
      putCard(sessionId, {
        scope,
        quote,
        context,
        hideQuote,
        question: '',
        model: resolveSessionModel(ctx, sessionId),
        thread: [],
        contextOpen: false,
        draft: '',
        busy: false,
        error: null,
        expanded: false,
      })
      trail('card-open', { scope, chars: quote.length, contextChars: context.length })
    }

    /** Whether this session's conversation is on screen right now. */
    function conversationOnScreen(sessionId) {
      for (const element of document.querySelectorAll(CONV)) {
        if (element.getAttribute('data-conversation-session') !== sessionId) continue
        const rect = element.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) return true
      }
      return false
    }

    /** Menu entry: reveal the session, then put the card over its whole transcript. */
    function openSessionCard(ctx, sessionId, notify) {
      if (cardOf(sessionId) !== null) return
      openCard(ctx, sessionId, '', '', 'session')
      trail('menu-open', { sessionId })
      if (conversationOnScreen(sessionId)) return
      try { ctx.get?.('uiWorkspace')?.openSession?.(sessionId) } catch { /* archived or declined */ }
      // A session that refuses to open (archived) would otherwise leave an invisible card behind.
      let tries = 0
      const watch = () => {
        if (cardOf(sessionId) === null) return
        if (conversationOnScreen(sessionId)) return
        tries += 1
        if (tries < 15) { window.setTimeout(watch, 100); return }
        closeCard(sessionId)
        if (typeof notify === 'function') notify(t('ask.openFailed'))
        trail('menu-open-failed', { sessionId })
      }
      window.setTimeout(watch, 100)
    }

    /** 判卷模式：题目作为第一颗消息挂在卡里，等用户作答。 */
    function openQuiz(ctx, sessionId, quote, question) {
      if (typeof question !== 'string' || question.length === 0) return
      openCard(ctx, sessionId, quote, '', 'quiz')
      patchCard(sessionId, {
        question,
        thread: [{ role: 'assistant', text: question, quiz: true }],
      })
      trail('quiz-open', { chars: question.length })
    }

    function closeCard(sessionId) {
      abortAsk(sessionId)
      state.cards.delete(sessionId)
      emit()
      trail('card-close', {})
    }

    function abortAsk(sessionId) {
      const controller = controllers.get(sessionId)
      if (controller === undefined) return
      controllers.delete(sessionId)
      try { controller.abort() } catch { /* already settled */ }
    }

    function pushMessage(sessionId, message) {
      const card = cardOf(sessionId)
      if (card === null) return
      patchCard(sessionId, { thread: [...card.thread, message] })
    }

    function appendDelta(sessionId, text) {
      const card = cardOf(sessionId)
      if (card === null) return
      const thread = card.thread.slice()
      const last = thread[thread.length - 1]
      if (last === undefined || last.role !== 'assistant') return
      thread[thread.length - 1] = { role: 'assistant', text: last.text + text }
      patchCard(sessionId, { thread })
    }

    function finishAsk(sessionId, error) {
      controllers.delete(sessionId)
      const card = cardOf(sessionId)
      if (card === null) return
      patchCard(sessionId, { busy: false, error: error ?? null })
      trail(error === null ? 'ask-done' : 'ask-error', error === null ? {} : { message: error.slice(0, 300) })
    }

    async function stream(sessionId) {
      const card = cardOf(sessionId)
      if (card === null || card.busy) return
      if (card.scope !== 'session' && card.quote.length === 0) {
        patchCard(sessionId, { error: null })
        return
      }
      const messages = card.thread
        .filter((message) => message.text.length > 0 && message.quiz !== true)
        .map((message) => ({ role: message.role, text: message.text }))
      if (messages.length === 0 || messages[messages.length - 1].role !== 'user') return

      const controller = new AbortController()
      controllers.set(sessionId, controller)
      patchCard(sessionId, {
        busy: true,
        error: null,
        thread: [...card.thread, { role: 'assistant', text: '' }],
      })
      trail('ask-send', { messages: messages.length, scope: card.scope, chars: card.quote.length })

      try {
        const response = await fetch(ASK_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            sessionId,
            scope: card.scope,
            session: card.model,
            quote: card.quote,
            context: card.context,
            question: card.question,
            messages,
          }),
          signal: controller.signal,
        })
        if (!response.ok) {
          let detail = `HTTP ${response.status}`
          try {
            const body = await response.json()
            if (typeof body?.error === 'string') detail = body.error
          } catch { /* non-JSON error body */ }
          throw new Error(detail)
        }
        if (response.body === null) throw new Error('empty response')
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        let failed = null
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          for (;;) {
            const index = buffer.indexOf('\n')
            if (index < 0) break
            const line = buffer.slice(0, index).trim()
            buffer = buffer.slice(index + 1)
            if (line.length === 0) continue
            let event
            try { event = JSON.parse(line) } catch { continue }
            if (event?.type === 'delta' && typeof event.text === 'string') appendDelta(sessionId, event.text)
            else if (event?.type === 'error' && typeof event.message === 'string') failed = event.message
          }
        }
        if (failed !== null) throw new Error(failed)
        // Drop a trailing empty assistant bubble when the model streamed nothing.
        const after = cardOf(sessionId)
        if (after !== null) {
          const thread = after.thread.filter((message, index) => !(index === after.thread.length - 1 && message.role === 'assistant' && message.text.length === 0))
          patchCard(sessionId, { thread })
        }
        finishAsk(sessionId, null)
      } catch (error) {
        if (error?.name === 'AbortError') {
          const after = cardOf(sessionId)
          if (after !== null) {
            const thread = after.thread.filter((message, index) => !(index === after.thread.length - 1 && message.role === 'assistant' && message.text.length === 0))
            patchCard(sessionId, { thread })
          }
          finishAsk(sessionId, null)
          return
        }
        finishAsk(sessionId, String(error?.message ?? error))
      }
    }

    /** 「我想知道」：引用上一轮回答当上下文，但界面上只显示用户问的那一句。 */
    function askSuggestion(ctx, sessionId, answer, text) {
      openCard(ctx, sessionId, answer, '', 'quote', true)
      patchCard(sessionId, { draft: text })
      return send(sessionId)
    }

    /** 「继续推进」：把问句放进主输入框，不发送；已有草稿就接在后面。 */
    function suggestionDraft(current, text) {
      const base = typeof current === 'string' ? current.replace(/\s+$/u, '') : ''
      return base.length === 0 ? text : `${base}\n${text}`
    }

    function pasteSuggestion(inputActions, current, text) {
      if (inputActions === undefined || inputActions === null || typeof inputActions.setDraft !== 'function') return false
      inputActions.setDraft(suggestionDraft(current, text))
      return true
    }

    /** The quote row itself is the control: click anywhere but × to fold the context out. */
    function toggleContext(sessionId) {
      const card = cardOf(sessionId)
      if (card === null) return
      if (card.context.length === 0) {
        patchCard(sessionId, { expanded: !card.expanded })
        return
      }
      patchCard(sessionId, { contextOpen: !card.contextOpen, expanded: !card.contextOpen })
    }

    function send(sessionId) {
      const card = cardOf(sessionId)
      if (card === null) return
      const text = card.draft.trim()
      if (text.length === 0 || card.busy) return
      if (card.scope !== 'session' && card.quote.length === 0) return
      pushMessage(sessionId, card.thread.length === 0 && card.quote.length > 0
        ? { role: 'user', text, quote: card.quote, context: card.context }
        : { role: 'user', text })
      patchCard(sessionId, { draft: '' })
      return stream(sessionId)
    }

    function retry(sessionId) {
      const card = cardOf(sessionId)
      if (card === null || card.busy) return
      const thread = card.thread.slice()
      while (thread.length > 0 && thread[thread.length - 1].role === 'assistant') thread.pop()
      patchCard(sessionId, { thread, error: null })
      void stream(sessionId)
    }

    // ---- selection pill ----------------------------------------------------

    function activeSurface() {
      let best = null
      for (const element of document.querySelectorAll(SURFACE)) {
        if (element.getAttribute('aria-hidden') !== 'false') continue
        if (element.childElementCount === 0) continue
        const style = window.getComputedStyle(element)
        if (style.visibility === 'hidden' || style.display === 'none') continue
        const rect = element.getBoundingClientRect()
        if (rect.width < 1 || rect.height < 1) continue
        if (rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) continue
        if (best === null || rect.top > best.rect.top) best = { element, rect }
      }
      return best
    }

    function triggerContext(anchor) {
      const selection = window.getSelection()
      const text = selection === null ? '' : selection.toString().trim()
      if (text.length === 0) return null
      let source = null
      try {
        const range = selection.rangeCount > 0 ? selection.getRangeAt(0) : null
        const node = range === null ? null : range.startContainer
        const start = node === null ? null : node.nodeType === 1 ? node : node.parentElement
        source = start?.closest?.('[data-text-interaction-source]') ?? null
      } catch { /* a selection without a range */ }
      const root = source?.closest?.(CONV) ?? anchor.closest(CONV)
      const sessionId = root?.getAttribute('data-conversation-session') ?? ''
      if (sessionId.length === 0) return null
      return { text, sessionId, context: messageContext(source, root, text) }
    }

    /** The quoted message plus a little of what came before it, so the model knows what the words refer to. */
    function messageContext(source, root, quote) {
      if (source === null || root === null) return ''
      const sources = Array.from(root.querySelectorAll('[data-text-interaction-source]'))
      const index = sources.indexOf(source)
      if (index < 0) return ''
      const read = (element) => (element.innerText ?? element.textContent ?? '').trim()
      const parts = []
      for (let cursor = Math.max(0, index - 2); cursor <= index; cursor += 1) {
        const text = read(sources[cursor])
        if (text.length === 0) continue
        parts.push(cursor === index ? `[被引用的原消息]\n${clipText(text, 3000)}` : clipText(text, 700))
      }
      const context = parts.join('\n\n')
      return context.replace(/\s+/g, '') === quote.replace(/\s+/g, '') ? '' : clipText(context, 4000)
    }

    function clipText(text, max) {
      return text.length <= max ? text : `${text.slice(0, max)}…`
    }

    /** Place the pill beside the quote bar, or under it when the right edge is full. */
    function pillPlacement(frame, rect, pillWidth, pillHeight) {
      const gap = 6
      const rightRoom = frame.width - 8 - (rect.right - frame.left + gap)
      const sideBySide = rightRoom >= pillWidth
      if (!sideBySide && rect.bottom - frame.top + gap + pillHeight > frame.height - 8) return null
      const left = sideBySide
        ? rect.right - frame.left + gap
        : Math.max(8, rect.left - frame.left)
      const top = sideBySide
        ? Math.min(Math.max(8, rect.top - frame.top), frame.height - pillHeight - 8)
        : Math.min(rect.bottom - frame.top + gap, frame.height - pillHeight - 8)
      return { left, top }
    }

    function CompanionPill({ ctx, t }) {
      const [place, setPlace] = useState(null)
      const [width, setWidth] = useState(84)
      const pillRef = useRef(null)
      const pressedAt = useRef(null)
      const surfaceRef = useRef(null)
      const shownRef = useRef(false)

      useEffect(() => {
        let alive = true
        let lastKey = ''
        const tick = () => {
          if (!alive) return
          const layer = document.querySelector(LAYER)
          const surface = activeSurface()
          surfaceRef.current = surface === null ? null : surface.element
          if (layer === null || surface === null) {
            if (lastKey !== '') { lastKey = ''; setPlace(null) }
            if (shownRef.current) { shownRef.current = false; trail('pill-hidden', {}) }
            return
          }
          if (!shownRef.current) {
            shownRef.current = true
            const session = surface.element.closest(CONV)?.getAttribute('data-conversation-session') ?? ''
            trail('pill-shown', { session })
          }
          const frame = layer.getBoundingClientRect()
          const placed = pillPlacement(frame, surface.rect, pillRef.current?.offsetWidth || width, pillRef.current?.offsetHeight || 27)
          if (placed === null) {
            if (lastKey !== '') { lastKey = ''; setPlace(null) }
            return
          }
          const key = `${Math.round(placed.left)}:${Math.round(placed.top)}`
          if (key === lastKey) return
          lastKey = key
          setPlace(placed)
        }
        tick()
        const timer = window.setInterval(tick, 120)
        window.addEventListener('resize', tick)
        window.addEventListener('scroll', tick, true)
        return () => {
          alive = false
          window.clearInterval(timer)
          window.removeEventListener('resize', tick)
          window.removeEventListener('scroll', tick, true)
        }
      }, [width])

      useEffect(() => {
        if (pillRef.current !== null) {
          const measured = pillRef.current.offsetWidth
          if (measured > 0 && Math.abs(measured - width) > 1) setWidth(measured)
        }
      }, [place, width])

      if (place === null) return null
      return h('button', {
        ref: pillRef,
        type: 'button',
        className: 'qa_pill',
        style: { left: `${Math.round(place.left)}px`, top: `${Math.round(place.top)}px` },
        title: t('ask.trigger'),
        onPointerDown: (event) => {
          if (event.button !== 0) return
          // The official bar dismisses on this very pointerdown and the pill
          // unmounts with it, so waiting for `click` would swallow the press.
          event.preventDefault()
          event.stopPropagation()
          const surface = surfaceRef.current
          if (surface === null) return
          const context = triggerContext(surface)
          if (context === null) return
          pressedAt.current = Date.now()
          trail('pill-press', { chars: context.text.length, contextChars: context.context.length })
          openCard(ctx, context.sessionId, context.text, context.context)
          try { window.getSelection()?.removeAllRanges() } catch { /* no selection */ }
        },
        onClick: () => {
          if (pressedAt.current !== null && Date.now() - pressedAt.current < 600) return
          const surface = surfaceRef.current
          if (surface === null) return
          const context = triggerContext(surface)
          if (context === null) return
          openCard(ctx, context.sessionId, context.text, context.context)
          try { window.getSelection()?.removeAllRanges() } catch { /* no selection */ }
        },
      }, t('ask.trigger'))
    }

    // ---- markdown-lite -----------------------------------------------------

    function renderInline(text, keyPrefix) {
      const nodes = []
      const pattern = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(\[[^\]\n]+\]\([^)\n]+\))/g
      let cursor = 0
      let index = 0
      let match
      while ((match = pattern.exec(text)) !== null) {
        if (match.index > cursor) nodes.push(text.slice(cursor, match.index))
        const token = match[0]
        if (token.startsWith('`')) {
          nodes.push(h('code', { key: `${keyPrefix}i${index}` }, token.slice(1, -1)))
        } else if (token.startsWith('**')) {
          nodes.push(h('strong', { key: `${keyPrefix}i${index}` }, token.slice(2, -2)))
        } else if (token.startsWith('*')) {
          nodes.push(h('em', { key: `${keyPrefix}i${index}` }, token.slice(1, -1)))
        } else {
          const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token)
          if (link === null) nodes.push(token)
          else nodes.push(h('a', {
            key: `${keyPrefix}i${index}`,
            href: link[2],
            title: link[2],
            onClick: (event) => {
              event.preventDefault()
              try { window.open(link[2], '_blank', 'noopener') } catch { /* blocked */ }
            },
          }, link[1]))
        }
        cursor = match.index + token.length
        index += 1
      }
      if (cursor < text.length) nodes.push(text.slice(cursor))
      return nodes
    }

    function renderProse(text, keyPrefix) {
      const lines = text.split('\n')
      const nodes = []
      let index = 0
      let paragraph = []
      let list = null
      const flushParagraph = () => {
        if (paragraph.length === 0) return
        nodes.push(h('p', { key: `${keyPrefix}p${index}` }, renderInline(paragraph.join(' '), `${keyPrefix}p${index}-`)))
        index += 1
        paragraph = []
      }
      const flushList = () => {
        if (list === null) return
        nodes.push(h(list.ordered ? 'ol' : 'ul', { key: `${keyPrefix}l${index}` },
          list.items.map((item, itemIndex) => h('li', { key: `${keyPrefix}l${index}-${itemIndex}` }, renderInline(item, `${keyPrefix}l${index}-${itemIndex}-`)))))
        index += 1
        list = null
      }
      for (const line of lines) {
        const heading = /^(#{1,4})\s+(.+)$/.exec(line)
        const bullet = /^\s*([-*]|\d+\.)\s+(.+)$/.exec(line)
        if (heading !== null) {
          flushParagraph(); flushList()
          nodes.push(h('p', { key: `${keyPrefix}h${index}`, style: { fontWeight: 600 } }, renderInline(heading[2], `${keyPrefix}h${index}-`)))
          index += 1
        } else if (bullet !== null) {
          flushParagraph()
          const ordered = /\d/.test(bullet[1])
          if (list === null || list.ordered !== ordered) { flushList(); list = { ordered, items: [] } }
          list.items.push(bullet[2])
        } else if (line.trim().length === 0) {
          flushParagraph(); flushList()
        } else {
          flushList()
          paragraph.push(line.trim())
        }
      }
      flushParagraph(); flushList()
      return nodes
    }

    function renderMarkdown(text) {
      const nodes = []
      const parts = text.split('```')
      for (let index = 0; index < parts.length; index += 1) {
        const part = parts[index]
        if (index % 2 === 1) {
          const body = part.replace(/^[^\n]*\n?/, '')
          nodes.push(h('pre', { key: `c${index}` }, h('code', null, body.replace(/\n$/, ''))))
        } else if (part.trim().length > 0) {
          nodes.push(...renderProse(part, `t${index}-`))
        }
      }
      return nodes
    }

    // ---- card --------------------------------------------------------------

    function readJson(key, fallback) {
      try {
        const raw = window.localStorage.getItem(key)
        if (raw === null) return fallback
        const parsed = JSON.parse(raw)
        return parsed !== null && typeof parsed === 'object' ? parsed : fallback
      } catch {
        return fallback
      }
    }

    function writeJson(key, value) {
      try { window.localStorage.setItem(key, JSON.stringify(value)) } catch { /* storage off */ }
    }

    function readSize() {
      const size = readJson(SIZE_KEY, null)
      if (size === null || typeof size.w !== 'number' || typeof size.h !== 'number') return { ...DEFAULT_SIZE }
      return {
        w: Math.min(MAX_W, Math.max(MIN_W, Math.round(size.w))),
        h: Math.min(MAX_H, Math.max(MIN_H, Math.round(size.h))),
      }
    }

    function readPosition() {
      const position = readJson(POS_KEY, null)
      if (position === null || typeof position.dx !== 'number' || typeof position.dy !== 'number') return { dx: 0, dy: 0 }
      return { dx: position.dx, dy: position.dy }
    }

    function sessionElement(sessionId) {
      let fallback = null
      for (const element of document.querySelectorAll(CONV)) {
        if (element.getAttribute('data-conversation-session') !== sessionId) continue
        const rect = element.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) return element
        fallback ??= element
      }
      return fallback
    }

    function bandOf(sessionId) {
      const root = sessionElement(sessionId)
      if (root === null) return null
      const scroll = root.closest('[data-conversation-scroll]') ?? root.querySelector('[data-conversation-scroll]')
      if (scroll === null) return null
      const rect = scroll.getBoundingClientRect()
      if (rect.width < 200 || rect.height < 160) return null
      const layer = document.querySelector(LAYER)
      if (layer === null) return null
      const frame = layer.getBoundingClientRect()
      return {
        left: rect.left - frame.left,
        top: rect.top - frame.top,
        right: rect.right - frame.left,
        bottom: rect.bottom - frame.top,
        width: rect.width,
        height: rect.height,
        frameW: frame.width,
        frameH: frame.height,
      }
    }

    function clamp(value, low, high) {
      if (high < low) return low
      return Math.min(Math.max(value, low), high)
    }

    /** The one card whose conversation is actually on screen right now. */
    function visibleCardSession(cards) {
      for (const element of document.querySelectorAll(CONV)) {
        const id = element.getAttribute('data-conversation-session')
        if (id === null || !cards.has(id)) continue
        const rect = element.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) return id
      }
      return null
    }

    /** 回复下方的三组问题：继续推进 / 你知道吗 / 我想知道。 */
    function SuggestionTail(props) {
      const location = props.turn
      const turnNo = typeof location?.turn === 'number' ? location.turn : undefined
      const sessionId = typeof props.sessionId === 'string' && props.sessionId.length > 0
        ? props.sessionId
        : (typeof location?.sessionId === 'string' ? location.sessionId : undefined)
      const ctx = props.ctx
      const t = props.t
      const inputDraft = typeof props.useInput === 'function'
        ? props.useInput((snapshot) => (typeof snapshot?.draft === 'string' ? snapshot.draft : ''))
        : ''
      // 只有最后一轮才显示追问：其它轮次不请求，也免得开个老会话像一群东西在加载。
      const lastTurn = typeof props.useChat === 'function'
        ? props.useChat((snapshot) => {
            // 正在跑的那一轮也在 turnOrder 里，要跳过它找最后一个已结束的轮次。
            const timeline = snapshot?.timeline
            const order = timeline?.turnOrder
            if (!Array.isArray(order) || order.length === 0) return null
            for (let index = order.length - 1; index >= 0; index -= 1) {
              const number = order[index]
              const where = timeline?.turns?.get?.(number)
              if (where !== undefined && where.status === 'open') continue
              return number
            }
            return null
          })
        : null
      // 拿到 Chat 快照时才敢按「最后一轮」过滤；快照还没来（turnOrder 空）就先不显示占位。
      const isLatest = typeof props.useChat === 'function' ? lastTurn === turnNo : true
      // 最后一轮的初值就是「出题中」：第一帧就有占位，命中缓存也只会闪一下。
      const [state, setState] = useState({ kind: 'loading' })

      useEffect(() => {
        if (!isLatest) {
          setState((previous) => (previous.kind === 'idle' ? previous : { kind: 'idle' }))
          return undefined
        }
        if (typeof sessionId !== 'string' || sessionId === '' || turnNo === undefined) return undefined
        let cancelled = false
        setState({ kind: 'loading' })
        fetch(SUGGEST_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            sessionId,
            turn: turnNo,
            session: resolveSessionModel(ctx, sessionId) ?? undefined,
          }),
        })
          .then((response) => (response.ok ? response.json() : { items: [] }))
          .then((value) => {
            if (cancelled) return
            const items = Array.isArray(value?.items) ? value.items : []
            const quizzes = Array.isArray(value?.quizzes)
              ? value.quizzes.filter((quiz) => typeof quiz === 'string' && quiz.length > 0)
              : []
            const wonders = Array.isArray(value?.wonders)
              ? value.wonders.filter((wonder) => typeof wonder === 'string' && wonder.length > 0)
              : []
            trail('suggest-ready', { turn: turnNo, count: items.length, quizzes: quizzes.length, wonders: wonders.length })
            if (items.length === 0 && quizzes.length === 0 && wonders.length === 0) { setState({ kind: 'empty' }); return }
            setState({
              kind: 'ready',
              items,
              quizzes,
              wonders,
              answer: typeof value?.answer === 'string' ? value.answer : '',
            })
          })
          .catch(() => { if (!cancelled) setState({ kind: 'empty' }) })
        return () => { cancelled = true }
      }, [sessionId, turnNo, isLatest])

      if (turnNo === undefined || !isLatest) return null
      if (state.kind === 'loading') {
        return h('div', { className: 'qa_sgRow', 'data-quick-ask-suggest': String(turnNo), 'data-loading': '' },
          h('span', { className: 'qa_sgHint qa_sgLoading' }, t('suggest.loading')))
      }
      if (state.kind !== 'ready' || state.answer.length === 0) return null
      const ask = (text) => { void askSuggestion(ctx, sessionId, state.answer, text) }
      const paste = (text) => {
        if (pasteSuggestion(props.inputActions, inputDraft, text)) trail('suggest-paste', { chars: text.length })
      }
      return h('div', { className: 'qa_sgBox', 'data-quick-ask-suggest': String(turnNo) },
        state.items.length === 0 ? null : h('div', { className: 'qa_sgRow' },
          h('span', { className: 'qa_sgHint' }, t('suggest.title')),
          state.items.map((item, index) => h('button', {
            key: `s${index}`,
            type: 'button',
            className: 'qa_sgChip',
            'data-kind': item.kind,
            title: item.kind === 'check' ? t('suggest.check') : t('suggest.extend'),
            onClick: () => { paste(item.text) },
          }, item.text))),
        state.quizzes.length === 0 ? null : h('div', { className: 'qa_sgRow' },
          h('span', { className: 'qa_sgHint' }, t('quiz.title')),
          state.quizzes.map((quiz, index) => h('button', {
            key: `q${index}`,
            type: 'button',
            className: 'qa_sgChip qa_sgQuiz',
            title: quiz,
            onClick: () => { openQuiz(ctx, sessionId, state.answer, quiz) },
          }, quiz))),
        state.wonders.length === 0 ? null : h('div', { className: 'qa_sgRow' },
          h('span', { className: 'qa_sgHint' }, t('wonder.title')),
          state.wonders.map((wonder, index) => h('button', {
            key: `w${index}`,
            type: 'button',
            className: 'qa_sgChip qa_sgWonder',
            title: wonder,
            onClick: () => { ask(wonder) },
          }, wonder))))
    }

    function QuickAskCard({ ctx, t }) {
      const snap = useSyncExternalStore(subscribe, snapshot, snapshot)
      const sessionId = visibleCardSession(snap.cards)
      const card = sessionId === null ? null : snap.cards.get(sessionId) ?? null
      const lastThreadText = card !== null && card.thread.length > 0 ? card.thread[card.thread.length - 1].text : ''
      const [tick, setTick] = useState(0)
      const [size, setSize] = useState(readSize)
      const [position, setPosition] = useState(readPosition)
      const [dragging, setDragging] = useState(false)
      const cardRef = useRef(null)
      const threadRef = useRef(null)
      const inputRef = useRef(null)
      const dragRef = useRef(null)
      const sizeRef = useRef(size)
      const positionRef = useRef(position)
      sizeRef.current = size
      positionRef.current = position

      useEffect(() => {
        const timer = window.setInterval(() => setTick((value) => value + 1), 300)
        const onResize = () => setTick((value) => value + 1)
        window.addEventListener('resize', onResize)
        return () => {
          window.clearInterval(timer)
          window.removeEventListener('resize', onResize)
        }
      }, [])

      useEffect(() => {
        if (card === null || card.busy) return
        const timer = window.setTimeout(() => { inputRef.current?.focus() }, 30)
        return () => window.clearTimeout(timer)
      }, [sessionId, card === null])

      useEffect(() => {
        const node = threadRef.current
        if (node === null) return
        node.scrollTop = node.scrollHeight
      }, [card?.thread.length, lastThreadText, card?.busy])

      useEffect(() => {
        const node = cardRef.current
        if (node === null) return
        const observer = new ResizeObserver(() => {
          const width = Math.round(node.offsetWidth)
          const height = Math.round(node.offsetHeight)
          if (width < MIN_W || height < MIN_H) return
          const next = { w: clamp(width, MIN_W, MAX_W), h: clamp(height, MIN_H, MAX_H) }
          if (next.w !== sizeRef.current.w || next.h !== sizeRef.current.h) {
            setSize(next)
            writeJson(SIZE_KEY, next)
          }
        })
        observer.observe(node)
        return () => observer.disconnect()
      }, [sessionId, card === null])

      if (sessionId === null || card === null) return null
      const band = bandOf(sessionId)
      if (band === null) return null

      const width = Math.min(size.w, Math.max(MIN_W, band.frameW - 24))
      const height = Math.min(size.h, Math.max(MIN_H, band.frameH - 24))
      const baseLeft = band.right - width - 12
      const baseTop = band.top + 92
      const left = clamp(baseLeft + position.dx, 8, band.frameW - width - 8)
      const top = clamp(baseTop + position.dy, 8, band.frameH - height - 8)

      const onHeaderPointerDown = (event) => {
        if (event.button !== 0) return
        if (event.target.closest?.('button, a, textarea, input')) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        dragRef.current = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          dx: positionRef.current.dx,
          dy: positionRef.current.dy,
        }
        setDragging(true)
      }
      const onHeaderPointerMove = (event) => {
        const drag = dragRef.current
        if (drag === null || drag.id !== event.pointerId) return
        const dx = clamp(drag.dx + (event.clientX - drag.x), 8 - baseLeft, band.frameW - width - 8 - baseLeft)
        const dy = clamp(drag.dy + (event.clientY - drag.y), 8 - baseTop, band.frameH - height - 8 - baseTop)
        setPosition({ dx, dy })
      }
      const onHeaderPointerUp = (event) => {
        const drag = dragRef.current
        if (drag === null || drag.id !== event.pointerId) return
        dragRef.current = null
        setDragging(false)
        if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
        setPosition((value) => { writeJson(POS_KEY, value); return value })
      }

      const thread = card.thread
      const lastMessage = thread[thread.length - 1]
      const showWaiting = card.busy && (lastMessage === undefined || lastMessage.role !== 'assistant' || lastMessage.text.length === 0)

      return h('div', {
        ref: cardRef,
        className: 'qa_card',
        style: { left: `${Math.round(left)}px`, top: `${Math.round(top)}px`, width: `${width}px`, height: `${height}px` },
        role: 'dialog',
        'aria-label': t('ask.trigger'),
        'data-quick-ask': '',
        'data-expanded': card.expanded ? '' : undefined,
        onKeyDown: (event) => {
          if (event.key !== 'Escape') return
          event.stopPropagation()
          closeCard(sessionId)
        },
      },
      h('div', {
        className: 'qa_head',
        'data-dragging': dragging ? '' : undefined,
        onPointerDown: onHeaderPointerDown,
        onPointerMove: onHeaderPointerMove,
        onPointerUp: onHeaderPointerUp,
        onPointerCancel: onHeaderPointerUp,
      },
      h('span', { className: 'qa_title' }, card.scope === 'quiz' ? t('quiz.card') : t('ask.title')),
      h('button', {
        type: 'button',
        className: 'qa_x',
        'aria-label': t('ask.close'),
        title: t('ask.close'),
        onClick: () => closeCard(sessionId),
      }, '×')),
      h('div', { className: 'qa_thread', ref: threadRef },
        thread.map((message, index) => {
          if (message.role === 'user' && message.quote !== undefined) {
            if (card.hideQuote) return h('div', { key: `u${index}`, className: 'qa_u' }, message.text)
            return h('div', { key: `u${index}`, className: 'qa_uGroup' },
              h('div', {
                className: 'qa_u qa_uRich',
                'data-context-open': card.contextOpen ? '' : undefined,
                title: message.context.length > 0 ? t('ask.context') : undefined,
                onClick: () => toggleContext(sessionId),
              },
              h('span', { className: 'qa_uQuote' }, `“${message.quote}”`),
              h('div', { className: 'qa_uText' }, message.text)),
              card.contextOpen && message.context.length > 0 ? h('div', { className: 'qa_uCtx' }, message.context) : null)
          }
          if (message.role === 'user') return h('div', { key: `u${index}`, className: 'qa_u' }, message.text)
          if (message.text.length === 0) return null
          return h('div', { key: `a${index}`, className: 'qa_a' }, renderMarkdown(message.text))
        }),
        showWaiting ? h('div', { className: 'qa_wait', 'aria-hidden': 'true' }) : null),
      card.error !== null ? h('div', { className: 'qa_err' },
        h('span', null, card.error),
        h('button', { type: 'button', className: 'qa_retry', onClick: () => retry(sessionId) }, t('ask.retry'))) : null,
      h('div', { className: 'qa_compose' },
        card.thread.length === 0 && card.quote.length > 0 && !card.hideQuote ? h('div', { className: 'qa_pending' },
          h('div', {
            className: 'qa_quote',
            'data-context-open': card.contextOpen ? '' : undefined,
            title: card.context.length > 0 ? t('ask.context') : undefined,
            onClick: () => toggleContext(sessionId),
          },
          h('span', { className: 'qa_qtext', title: card.quote }, `“${card.quote}”`)),
          card.contextOpen && card.context.length > 0 ? h('div', { className: 'qa_contextText' }, card.context) : null) : null,
        h('div', { className: 'qa_composeRow' },
        h('textarea', {
          ref: inputRef,
          className: 'qa_input',
          rows: 1,
          placeholder: card.scope === 'quiz' ? '' : t('ask.placeholder'),
          value: card.draft,
          onChange: (event) => {
            const value = event.target.value
            patchCard(sessionId, { draft: value })
            const node = event.target
            node.style.height = 'auto'
            node.style.height = value.length === 0 ? 'auto' : `${Math.min(120, node.scrollHeight)}px`
          },
          onKeyDown: (event) => {
            if (event.key !== 'Enter' || event.shiftKey) return
            if (event.nativeEvent?.isComposing === true || event.nativeEvent?.keyCode === 229) return
            event.preventDefault()
            send(sessionId)
          },
        }),
        card.busy
          ? h('button', {
            type: 'button',
            className: 'qa_send',
            'data-stop': '',
            'aria-label': t('ask.stop'),
            title: t('ask.stop'),
            onClick: () => abortAsk(sessionId),
          }, '■')
          : h('button', {
            type: 'button',
            className: 'qa_send',
            'aria-label': t('ask.send'),
            title: t('ask.send'),
            disabled: card.draft.trim().length === 0,
            onClick: () => send(sessionId),
          }, '↑'))))
    }

    // ---- settings ----------------------------------------------------------

    function QuickAskSettings({ ctx, t, catalog }) {
      const [form, setForm] = useState(null)
      const [defaults, setDefaults] = useState({})
      const [note, setNote] = useState('')
      const [busy, setBusy] = useState(false)

      const store = catalog?.store ?? null
      const subscribeCatalog = useCallback((listener) => (store === null ? () => {} : store.subscribe(listener)), [store])
      const readCatalog = useCallback(() => (store === null ? { status: 'idle', value: null } : store.getSnapshot()), [store])
      const catalogState = useSyncExternalStore(subscribeCatalog, readCatalog, readCatalog)

      useEffect(() => {
        let alive = true
        fetch(SETTINGS_URL, { headers: { accept: 'application/json' } })
          .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
          .then((data) => {
            if (!alive) return
            setForm({
              provider: data.provider ?? '',
              model: data.model ?? '',
              suggestions: data.suggestions !== false,
              prompts: data.prompts ?? {},
            })
            setDefaults(data.promptDefaults ?? {})
          })
          .catch(() => { if (alive) setNote('') })
        try { void catalog?.load?.() } catch { /* catalog offline */ }
        return () => { alive = false }
      }, [catalog])

      const groups = Array.isArray(catalogState?.value?.groups) ? catalogState.value.groups : []
      const provider = form?.provider ?? ''
      const models = groups.find((group) => group.id === provider)?.models ?? []

      const save = async () => {
        if (form === null || busy) return
        setBusy(true)
        setNote('')
        try {
          const response = await fetch(SETTINGS_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              provider: form.provider,
              model: form.model,
              suggestions: form.suggestions !== false,
              prompts: form.prompts ?? {},
            }),
          })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          setNote(t('settings.saved'))
          trail('settings-save', { provider: form.provider })
        } catch (error) {
          setNote(String(error?.message ?? error))
        } finally {
          setBusy(false)
        }
      }

      if (form === null) return h('div', { className: 'qa_set' }, h('span', { className: 'qa_setNote' }, t('settings.loading')))
      const option = (value, label) => h('option', { key: value, value }, label)
      const promptFields = [
        ['answer', 'settings.promptAnswer'],
        ['session', 'settings.promptSession'],
        ['suggest', 'settings.promptSuggest'],
        ['quiz', 'settings.promptQuiz'],
      ]
      return h('div', { className: 'qa_set' },
        h('div', { className: 'qa_setRow' },
          h('span', { className: 'qa_setLabel' }, t('settings.provider')),
          h('select', {
            className: 'qa_setSelect',
            value: form.provider,
            onChange: (event) => setForm({ ...form, provider: event.target.value, model: '' }),
          },
          option('', t('settings.follow')),
          groups.map((group) => option(group.id, group.name ?? group.id)))),
        h('div', { className: 'qa_setRow' },
          h('span', { className: 'qa_setLabel' }, t('settings.model')),
          h('select', {
            className: 'qa_setSelect',
            value: form.model,
            disabled: form.provider.length === 0,
            onChange: (event) => setForm({ ...form, model: event.target.value }),
          },
          option('', ''),
          models.map((model) => option(model.id, model.name ?? model.id)))),
        h('div', { className: 'qa_setRow' },
          h('span', { className: 'qa_setLabel' }, t('settings.suggest')),
          h('input', {
            type: 'checkbox',
            checked: form.suggestions !== false,
            onChange: (event) => setForm({ ...form, suggestions: event.target.checked }),
          })),
        promptFields.map(([key, label]) => h('div', { key, className: 'qa_setPromptField' },
          h('div', { className: 'qa_setPromptHead' },
            h('span', { className: 'qa_setPromptLabel' }, t(label)),
            h('button', {
              type: 'button',
              className: 'qa_setReset',
              onClick: () => setForm({ ...form, prompts: { ...(form.prompts ?? {}), [key]: defaults[key] ?? '' } }),
            }, t('settings.reset'))),
          h('textarea', {
            className: 'qa_setPrompt',
            value: form.prompts?.[key] ?? '',
            onChange: (event) => setForm({ ...form, prompts: { ...(form.prompts ?? {}), [key]: event.target.value } }),
          }))),
        h('div', { className: 'qa_setActions' },
          h('button', { type: 'button', className: 'qa_setSave', disabled: busy, onClick: () => { void save() } }, t('settings.save')),
          note.length > 0 ? h('span', { className: 'qa_setNote' }, note) : null))
    }

    const api = {
      inject: ['slots', 'locale', 'sessions'],
      apply(ctx) {
        const t = typeof ctx.locale?.bind === 'function'
          ? ctx.locale.bind(NS)
          : (key) => zh[key] ?? key
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'quick-ask: dictionaries')

        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.plugin = '@local/quick-ask'
          style.textContent = CSS
          document.head.appendChild(style)
          return () => { style.remove() }
        }, 'quick-ask: stylesheet')

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: '@local/quick-ask/pill',
          order: 890,
          locale: NS,
          inject: () => ({}),
        }, (props) => h(CompanionPill, { ctx, t: props.t })))

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: '@local/quick-ask/card',
          order: 891,
          locale: NS,
          inject: () => ({}),
        }, (props) => h(QuickAskCard, { ctx, t: props.t })))

        ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
          name: 'conversation.chat.turnTail',
          id: '@local/quick-ask/suggest',
          order: 60,
          locale: NS,
          inject: () => ({}),
        }, (props) => h(SuggestionTail, { ctx, t: props.t, turn: props.turn, sessionId: props.sessionId, useChat: props.useChat, useInput: props.useInput, inputActions: props.inputActions })))

        try {
          ctx.inject(['contextMenus'], (scope) => {
            const menus = scope.contextMenus
            if (menus === undefined || typeof menus.register !== 'function') {
              trail('menu-unavailable', {})
              return
            }
            const primitives = (() => {
              try { return require('@deepseek-ai/dsh-client-ui-primitives') } catch { return null }
            })()
            const Icon = primitives?.IconQuestionOutlineRegular ?? null
            if (Icon !== null) {
              ctx.slots.inject('contextMenu.icon', function* () {
                yield ctx.slots.register({ name: 'contextMenu.icon', key: ICON_KEY }, Icon)
              })
            }
            const effect = typeof scope.effect === 'function' ? scope.effect : ctx.effect
            effect(() => menus.register({
              id: 'quick-ask.ask',
              target: 'session',
              order: 350,
              resolve: (target) => {
                const sessionId = target?.sessionId
                if (typeof sessionId !== 'string' || sessionId.length === 0) return []
                return [{
                  id: 'ask',
                  label: t('ask.trigger'),
                  ...(Icon === null ? {} : { icon: { key: ICON_KEY } }),
                  run: () => { openSessionCard(ctx, sessionId, menus.notify) },
                }]
              },
            }), 'quick-ask: session menu')
            trail('menu-registered', { order: 350 })
          })
        } catch (error) {
          console.error(LOG, 'session menu failed', error)
        }

        try {
          ctx.inject(['modelDirectories'], (scope) => {
            const catalog = scope.modelDirectories?.catalog ?? null
            scope.slots.inject('settings.section', () => scope.slots.register({
              name: 'settings.section',
              id: 'quick-ask',
              order: 63,
              label: () => t('settings.nav'),
              locale: NS,
            }, (props) => h(QuickAskSettings, { ctx: scope, t: props.t, catalog })))
          })
        } catch (error) {
          console.error(LOG, 'settings section failed', error)
        }

        trail('client-loaded', {})
        console.log(LOG, 'registered')
      },
    }
    api.__test = { openCard, closeCard, openSessionCard, openQuiz, askSuggestion, suggestionDraft, pasteSuggestion, conversationOnScreen, send, patchCard, snapshot, renderMarkdown, resolveSessionModel, pillPlacement, triggerContext, messageContext }
    return api
  },
})
