/**
 * 补丁·空发送继续 — client half.
 *
 * The harness ships a "Continue generating" retry only for a whitelist of
 * turn/end error codes. After any other stopped turn (blocked, aborted,
 * UNKNOWN_MODEL, …) the composer is empty and its Send button is disabled,
 * even when the last visible message is the user's, so a retry costs typing
 * something into the composer first.
 *
 * This patch keeps everything the harness already does and only flips the
 * shipped submit button's disabled state in that situation. A click asks the
 * Host to deliver the same zero-content `retry` user message the shipped
 * retry delivers (a turn-trigger, not a user bubble). The shipped composer
 * submission cannot be used: its prompt command accepts an empty prompt only
 * after one of the whitelisted failed attempts and answers
 * `session/agent-busy` ("generation continuation is unavailable") otherwise.
 *
 * Kernel gap this bridges: a continuation offer not limited to whitelisted
 * error codes (or a native empty-send continuation). Uninstall once the
 * harness can do this itself.
 */
window.__ModuleLoader__.load({
  id: '@local/empty-send-continue',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const SLOT = 'conversation.input.right';
    const SLOT_ID = 'empty-send-continue';
    const MARK = 'data-empty-send-continue';
    const ANCHOR = 'data-empty-send-continue-anchor';
    const CARD = '[data-composer-card]';
    const PROBE = '/api/empty-send-continue/probe';
    const CONTINUE = '/api/empty-send-continue/continue';

    /** Fire-and-forget diagnostic; never kept in the UI or allowed to throw. */
    function note(event, data) {
      try {
        if (typeof fetch !== 'function') return;
        void fetch(PROBE, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ event, data }),
        }).catch(() => {});
      } catch (_error) {
        /* diagnostics are best-effort */
      }
    }

    /**
     * The last visible message in the Chat snapshot. `order` holds visible
     * Nodes only; non-message rows (turn errors, process groups, notices…)
     * are skipped, so an error row after the user's bubble still counts as
     * "the last message is the user's".
     * @param chat - ChatSnapshot from ConversationSnapshot.views.get('chat').
     * @returns whether that last message is a user message.
     */
    function lastVisibleMessageIsUser(chat) {
      if (chat === null || chat === undefined || chat.nodes === undefined || !Array.isArray(chat.order)) {
        return false;
      }
      for (let i = chat.order.length - 1; i >= 0; i -= 1) {
        const node = chat.nodes.get(chat.order[i]);
        if (node === null || node === undefined) continue;
        if (node.visibility !== undefined && node.visibility !== 'visible') continue;
        if (node.kind === 'user' || node.kind === 'steering') return true;
        if (node.kind === 'assistant-step') return false;
      }
      return false;
    }

    /**
     * Whether the last visible message is an assistant step the harness marked
     * as interrupted — the partial answer left when a turn is stopped while it
     * is streaming (assistant/message interrupted, or the synthetic closed-step
     * boundary). A settled assistant answer is not a continuation state.
     * @param chat - ChatSnapshot from ConversationSnapshot.views.get('chat').
     * @returns whether that last message is an interrupted assistant step.
     */
    function lastVisibleAssistantInterrupted(chat) {
      if (chat === null || chat === undefined || chat.nodes === undefined || !Array.isArray(chat.order)) {
        return false;
      }
      for (let i = chat.order.length - 1; i >= 0; i -= 1) {
        const node = chat.nodes.get(chat.order[i]);
        if (node === null || node === undefined) continue;
        if (node.visibility !== undefined && node.visibility !== 'visible') continue;
        if (node.kind === 'user' || node.kind === 'steering') return false;
        if (node.kind === 'assistant-step') {
          return node.data !== undefined && node.data !== null && node.data.status === 'interrupted';
        }
      }
      return false;
    }

    /** Whether an inbox next-step claim still holds a human message. */
    function hasPendingNextStepUser(inbox) {
      if (inbox === null || inbox === undefined || !Array.isArray(inbox['next-step'])) return false;
      return inbox['next-step'].some((message) => message !== null && message !== undefined
        && message.source !== null && message.source !== undefined
        && message.source.kind === 'user');
    }

    /**
     * The shipped Send button may be turned on only when the composer is idle,
     * empty, and the last visible message is the user's or an interrupted
     * assistant reply, and the shipped continuation is not already offered
     * (it owns that case).
     * @param state - collected snapshot facts.
     * @returns whether this patch should enable the Send button.
     */
    function shouldOfferEmptyContinue(state) {
      return state.open === true
        && state.running === false
        && state.removed === false
        && state.subagent === null
        && state.pendingSubmissions === 0
        && state.phase === 'plain'
        && state.empty === true
        && state.queue === 0
        && state.nextStepHuman === false
        && (state.continuation === null || state.continuation === undefined)
        && (state.lastMessageIsUser === true || state.lastMessageInterrupted === true)
        && state.accessDenied === false
        && state.block === undefined;
    }

    /** The shipped submit action is the last button inside the composer card. */
    function primaryButtonIn(card) {
      if (card === null || card === undefined || typeof card.querySelectorAll !== 'function') return null;
      const buttons = card.querySelectorAll('button');
      if (buttons === null || buttons === undefined || buttons.length === 0) return null;
      return buttons[buttons.length - 1];
    }

    /**
     * Read the `disabled` React itself rendered for this button. React only
     * writes changed props on update, so its last rendered value is what the
     * button should fall back to when this patch stops claiming it.
     * @returns true/false when the Fiber props are readable, otherwise undefined.
     */
    function reactDisabledOf(button) {
      try {
        for (const key of Object.keys(button)) {
          if (!key.startsWith('__reactProps$')) continue;
          const props = button[key];
          if (props !== null && typeof props === 'object' && 'disabled' in props) return props.disabled === true;
        }
      } catch (_error) {
        /* fall through to the DOM property */
      }
      return undefined;
    }

    /**
     * Make the shipped Send button clickable for an empty continuation — or
     * give it back to React. The marker means this patch owns the enabled
     * state; a button React already enabled on its own is never claimed.
     * @param card - the composer card.
     * @param enabled - whether the empty-continuation condition holds.
     */
    function syncPrimaryButton(card, enabled) {
      const button = primaryButtonIn(card);
      if (button === null) return;
      if (enabled) {
        const marked = button.hasAttribute(MARK);
        if (!marked) {
          const wanted = reactDisabledOf(button);
          const disabledNow = wanted === undefined ? button.disabled === true : wanted;
          if (!disabledNow) return;
          button.setAttribute(MARK, '1');
        }
        if (button.disabled) button.disabled = false;
        return;
      }
      if (!button.hasAttribute(MARK)) return;
      button.removeAttribute(MARK);
      const wanted = reactDisabledOf(button);
      button.disabled = wanted === undefined ? true : wanted;
    }

    /** Subscribe to the composer block the shipped InputBar also honours. */
    function useComposerBlock(ctx, sessionId) {
      let store = null;
      try {
        store = ctx !== undefined && ctx !== null && ctx.conversation !== undefined
          && ctx.conversation.blocks !== undefined
          ? ctx.conversation.blocks.storeFor(sessionId)
          : null;
      } catch (_error) {
        store = null;
      }
      return React.useSyncExternalStore(
        (listener) => (store !== null && typeof store.subscribe === 'function' ? store.subscribe(listener) : () => {}),
        () => (store !== null && typeof store.getSnapshot === 'function' ? store.getSnapshot() : undefined),
      );
    }

    /**
     * Ask the Host to deliver the same empty retry message the shipped retry
     * does. The shipped prompt command accepts an empty prompt only after a
     * whitelisted failed attempt (its continuation projection), so submitting
     * through the ordinary composer rejects every other stopped turn with
     * `session/agent-busy`. The Host's own `agent.followup` path has no such
     * gate: an empty user message whose source is `retry` becomes a
     * turn-trigger (not a visible user bubble) and starts the next turn.
     * @param sessionId - the session whose empty send was clicked.
     * @returns whether the Host accepted the continuation.
     */
    async function requestContinue(sessionId) {
      try {
        const response = await fetch(CONTINUE, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId }),
        });
        if (!response.ok) return false;
        const body = await response.json();
        return body !== null && typeof body === 'object' && body.ok === true;
      } catch (_error) {
        return false;
      }
    }

    function EmptySendContinue(props) {
      const ctx = props.ctx;
      const sessionId = props.sessionId;
      const useSession = props.useSession;
      const useInput = props.useInput;
      const useConversation = props.useConversation;
      const useProjection = props.useProjection;
      const useAccess = props.useAccess;

      const running = useSession((s) => s !== undefined && s !== null && s.running === true);
      const removed = useSession((s) => s !== undefined && s !== null && s.removed === true);
      const subagent = useSession((s) => (s === undefined || s === null ? null : s.subagent ?? null));
      const pendingSubmissions = useSession((s) => (s === undefined || s === null ? 0 : s.pendingSubmissions.length));
      const openState = useSession((s) => (s === undefined || s === null ? undefined : s.openState));

      const phase = useInput((s) => (s === undefined || s === null ? undefined : s.phase));
      const empty = useInput((s) => (s === undefined || s === null ? false
        : s.draft.trim() === '' && s.attachmentIds.length === 0));
      const queue = useInput((s) => (s === undefined || s === null ? 0 : s.queue.length));

      const lastMessageIsUser = useConversation((s) => (s === undefined || s === null
        ? false
        : lastVisibleMessageIsUser(s.views.get('chat'))));
      const lastMessageInterrupted = useConversation((s) => (s === undefined || s === null
        ? false
        : lastVisibleAssistantInterrupted(s.views.get('chat'))));
      const continuation = useProjection('conversationContinuation');
      const nextStepHuman = useProjection('inbox', hasPendingNextStepUser);
      const promptDenied = typeof useAccess === 'function' && useAccess('session/prompt') === false;
      const block = useComposerBlock(ctx, sessionId);

      const shouldEnable = shouldOfferEmptyContinue({
        open: openState === 'open',
        running,
        removed,
        subagent,
        pendingSubmissions,
        phase,
        empty,
        queue,
        nextStepHuman: nextStepHuman === true,
        continuation,
        lastMessageIsUser,
        lastMessageInterrupted,
        accessDenied: promptDenied,
        block,
      });

      const anchorRef = React.useRef(null);
      const stateRef = React.useRef(null);
      const busyRef = React.useRef(false);
      stateRef.current = { shouldEnable, sessionId };
      if (!shouldEnable) busyRef.current = false;

      // Enable / release the shipped Send button for this render's state.
      React.useLayoutEffect(() => {
        const anchor = anchorRef.current;
        const card = anchor !== null && anchor !== undefined && typeof anchor.closest === 'function'
          ? anchor.closest(CARD)
          : null;
        if (card === null || card === undefined) return undefined;
        syncPrimaryButton(card, shouldEnable);
        return () => { syncPrimaryButton(card, false); };
      }, [shouldEnable, sessionId]);

      // If React ever rewrites the disabled state while we still own it,
      // claim it again. Also catches a recreated button.
      React.useEffect(() => {
        if (typeof MutationObserver !== 'function') return undefined;
        const anchor = anchorRef.current;
        const card = anchor !== null && anchor !== undefined && typeof anchor.closest === 'function'
          ? anchor.closest(CARD)
          : null;
        if (card === null || card === undefined) return undefined;
        const observer = new MutationObserver(() => {
          const current = stateRef.current;
          if (current !== null && current.shouldEnable) syncPrimaryButton(card, true);
        });
        observer.observe(card, { attributes: true, attributeFilter: ['disabled'], childList: true, subtree: true });
        return () => observer.disconnect();
      }, [sessionId]);

      // A click on the button this patch enabled: ask the Host to deliver the
      // same empty retry message the shipped retry would. Capture phase, so
      // the button's own click handler does not also run (it is a no-op on an
      // empty draft).
      React.useEffect(() => {
        function onClick(event) {
          const target = event.target;
          if (target === null || target === undefined || typeof target.closest !== 'function') return;
          const button = target.closest('button[' + MARK + ']');
          if (button === null || button === undefined) return;
          const current = stateRef.current;
          if (current === null || !current.shouldEnable || busyRef.current) return;
          event.preventDefault();
          event.stopPropagation();
          busyRef.current = true;
          const requestSessionId = current.sessionId;
          note('click', { sessionId: requestSessionId });
          void requestContinue(requestSessionId).then((ok) => {
            note('continue', { sessionId: requestSessionId, ok });
            if (!ok) busyRef.current = false;
          });
        }
        document.addEventListener('click', onClick, true);
        return () => document.removeEventListener('click', onClick, true);
      }, []);

      // One line each time the offer flips (and at first mount): the only
      // runtime evidence outside the window that the module loaded.
      React.useEffect(() => {
        note('state', {
          sessionId,
          offer: shouldEnable,
          lastMessageIsUser,
          lastMessageInterrupted,
          empty,
          phase: phase === undefined ? null : phase,
          running,
          removed,
          subagent: subagent !== null,
          pendingSubmissions,
          queue,
          nextStepHuman: nextStepHuman === true,
          continuation: continuation === null || continuation === undefined ? null : String(continuation).slice(0, 64),
          accessDenied: promptDenied,
          blocked: block !== undefined,
        });
      }, [shouldEnable, sessionId]);

      return h('span', {
        ref: anchorRef,
        [ANCHOR]: '',
        'aria-hidden': 'true',
        style: { display: 'none' },
      });
    }

    function apply(ctx) {
      note('client-loaded');
      ctx.slots.inject(SLOT, () => ctx.slots.register(
        { name: SLOT, id: SLOT_ID, order: 90 },
        (props) => h(EmptySendContinue, Object.assign({}, props, { ctx })),
      ));
    }

    return {
      inject: ['slots', 'sessions', 'conversation'],
      apply,
      __test: {
        lastVisibleMessageIsUser,
        lastVisibleAssistantInterrupted,
        hasPendingNextStepUser,
        shouldOfferEmptyContinue,
        primaryButtonIn,
        reactDisabledOf,
        syncPrimaryButton,
        requestContinue,
        EmptySendContinue,
      },
    };
  },
});
