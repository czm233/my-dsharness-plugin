// Browser half: keep the live reply's reasoning ("思考") expanded, and fold the
// previous reply's rows back closed when the next reply starts.
//
// DOM contract this module reads from @deepseek-ai/dsh-client-ui-chat:
//
// - every reasoning block renders `div[data-variant="think"]`; its `data-state`
//   is `running` only while that block is the streaming tail of the reply
//   (`streaming && i === last`), and `ok` once the block is settled. This is
//   the only signal that follows the live turn: 1.5.x located turns through
//   `[data-turn-tail]`, but the live turn's tail is only mounted near/after the
//   turn closes, so for most of a reply the newest tail still belonged to the
//   previous turn — the scan then skipped the running rows and re-opened the
//   previous turn's, which remounted its reasoning body and made the official
//   cot-translation translate it again (the "thinking refreshed" glitch).
// - the reasoning body slot (`conversation.chat.reasoning.body`, where the
//   official translation mounts) only renders while the disclosure is open, so
//   expanding a row is what makes its translation run.
// - `[data-chat-running]` is the shipped RunningStatus flag: mounted while a
//   reply is in progress (also while holding), unmounted once the turn closes.
// - `[data-turn-tail]` still carries per-turn numbers; this module keeps the
//   highest one seen while a reply is closed as a seal, so folded work-step
//   groups of the finished turn are never opened at the next send.
// - `[data-conversation-session]` is the conversation shell body carrying the
//   session id; per-session state is dropped when that element disconnects.
//
// Behaviour (1.6.0):
// - while a reply runs, every collapsed reasoning row that is currently
//   streaming is clicked open (one click, remembered);
// - rows stay open when the reply finishes, so the reader keeps the translated
//   thinking text;
// - when the next reply starts, the rows this module opened for the previous
//   reply are clicked closed again, and the new reply's rows open as their
//   blocks start streaming;
// - rows the reader closed, rows this module never opened, and rows that
//   unmounted with their group are never toggled by the fold-back.
//
// Diagnostics: the desktop client has no console, so scans POST a
// signature-gated breadcrumb to the host route, which appends it to
// ~/.dsh/storages/auto-expand-thinking/client.log (same pattern as
// edit-restart). Logging failures are swallowed; they never affect behavior.

window.__ModuleLoader__.load({
  id: '@local/auto-expand-thinking',
  factory() {
    const ROOT_SELECTOR = 'div[data-variant="think"]'
    const STATE_ATTR = 'data-state'
    const RUNNING_STATE = 'running'
    const ROW_SELECTOR = '[data-disclosure-row][data-expandable]'
    const TAIL_SELECTOR = '[data-turn-tail]'
    const TURN_ATTR = 'data-chat-turn'
    const TURN_ANCESTOR = `[${TURN_ATTR}]`
    // Conversation shell body carrying the session id as attribute value.
    const SCOPE_SELECTOR = '[data-conversation-session]'
    const SCOPE_ATTR = 'data-conversation-session'
    // Folded work-step group: the shipped ChatGroupSeat collapses to its
    // header button whenever the presentation policy groups completed steps.
    // Reasoning rows inside a folded group are not mounted at all; a group of
    // a turn newer than the seal is opened so its rows can mount.
    const GROUP_SELECTOR = '[data-step-process]'
    const GROUP_FOLDED_ATTR = 'data-chat-paging-anchor'
    const GROUP_HEADER_SELECTOR = 'button[aria-expanded="false"]'
    // RunningStatus flag: mounted per flow while the reply is in progress,
    // unmounted once the turn closes.
    const RUNNING_SELECTOR = '[data-chat-running]'

    const processed = new WeakSet()
    const processedGroups = new WeakSet()
    /** scope key → { el, ours, gateOpen, sealedTurn }; el only guards staleness. */
    const trackedScopes = new Map()
    let frame = 0
    let lastSig = ''

    /** Scope element a chat node renders in, or null outside any shell. */
    function scopeOf(element) {
      return element.closest(SCOPE_SELECTOR)
    }

    function scopeKeyOf(scopeEl) {
      return scopeEl === null ? '' : scopeEl.getAttribute(SCOPE_ATTR) ?? ''
    }

    /** Highest turn number rendered in a scope, or null. */
    function highestTailTurnIn(scopeEl) {
      const tails = (scopeEl ?? document).querySelectorAll(TAIL_SELECTOR)
      if (tails.length === 0) return null
      let highest = null
      for (const tail of tails) {
        const value = Number(tail.getAttribute('data-turn-tail'))
        if (Number.isSafeInteger(value) && value >= 0 && (highest === null || value > highest)) highest = value
      }
      return highest
    }

    /** Per-session state: rows opened for the current reply + seal, reset when
     * the scope left the document. */
    function trackScope(scopeEl, key) {
      let entry = trackedScopes.get(key)
      if (entry !== undefined && entry.el !== null && !entry.el.isConnected) entry = undefined
      if (entry === undefined) {
        entry = { el: scopeEl, ours: new Set(), gateOpen: false, sealedTurn: -1 }
        trackedScopes.set(key, entry)
      }
      return entry
    }

    function diag(line) {
      try {
        fetch('/api/auto-expand-thinking/rpc', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'log', lines: [line] }),
        }).catch(() => {})
      } catch (_offline) {
        /* 离线时不留痕 */
      }
    }

    /** Owner turn number of an element, or null when untagged. */
    function ownerTurnOf(element) {
      const owner = element.closest(TURN_ANCESTOR)
      if (owner === null) return null
      const value = Number(owner.getAttribute(TURN_ATTR))
      return Number.isSafeInteger(value) ? value : null
    }

    /** Toggle closed the rows this module opened for the previous reply. */
    function foldRows(entry) {
      let folded = 0
      for (const root of entry.ours) {
        if (!root.isConnected || !root.hasAttribute('data-expanded')) continue
        const row = root.querySelector(ROW_SELECTOR)
        if (row === null) continue
        row.click()
        folded += 1
      }
      entry.ours.clear()
      return folded
    }

    function scan() {
      frame = 0
      let opened = 0
      let folded = 0
      let idle = 0
      let waiting = 0
      let skipped = 0
      let groupsClicked = 0
      const samples = []
      const scopeLabels = []
      try {
        // Bucket reasoning roots and folded groups by conversation scope first,
        // then run the per-session passes.
        const buckets = new Map()
        const roots = document.querySelectorAll(ROOT_SELECTOR)
        for (const root of roots) {
          const scopeEl = scopeOf(root)
          let bucket = buckets.get(scopeEl)
          if (bucket === undefined) {
            bucket = { key: scopeKeyOf(scopeEl), roots: [], groups: [] }
            buckets.set(scopeEl, bucket)
          }
          bucket.roots.push(root)
        }
        for (const group of document.querySelectorAll(GROUP_SELECTOR)) {
          if (processedGroups.has(group) || !group.hasAttribute(GROUP_FOLDED_ATTR)) continue
          const scopeEl = scopeOf(group)
          const bucket = buckets.get(scopeEl)
          if (bucket === undefined) continue
          bucket.groups.push(group)
        }
        for (const [scopeEl, bucket] of buckets) {
          if (scopeEl === null) {
            skipped += 1
            continue
          }
          if (scopeLabels.length < 3) scopeLabels.push(bucket.key.slice(0, 24) || '(none)')
          const entry = trackScope(scopeEl, bucket.key)
          // Gate closed: no live reply. Remember the finished turn as a seal,
          // and leave every row alone — the reader keeps the translated text
          // until the next reply starts.
          if (scopeEl.querySelector(RUNNING_SELECTOR) === null) {
            const turn = highestTailTurnIn(scopeEl)
            if (turn !== null && turn > entry.sealedTurn) entry.sealedTurn = turn
            entry.gateOpen = false
            idle += 1
            if (samples.length < 3) samples.push('idle')
            continue
          }
          // First scan of a new reply: fold back what the previous reply left
          // open, so the transcript does not keep two replies expanded.
          if (!entry.gateOpen) {
            entry.gateOpen = true
            const closed = foldRows(entry)
            if (closed > 0) {
              folded += closed
              if (samples.length < 3) samples.push(`folded(${closed})`)
            }
          }
          for (const root of bucket.roots) {
            if (processed.has(root)) continue
            if (root.getAttribute(STATE_ATTR) !== RUNNING_STATE) {
              waiting += 1
              continue
            }
            if (root.hasAttribute('data-expanded')) {
              processed.add(root)
              continue
            }
            const row = root.querySelector(ROW_SELECTOR)
            if (row === null) {
              if (samples.length < 3) samples.push('norow')
              continue
            }
            processed.add(root)
            row.click()
            entry.ours.add(root)
            opened += 1
          }
          // A folded group of a turn newer than the seal hides rows of the
          // live reply; open it so they mount and expand on the next scan.
          for (const group of bucket.groups) {
            if (processedGroups.has(group)) continue
            const groupTurn = ownerTurnOf(group)
            if (groupTurn === null || groupTurn <= entry.sealedTurn) continue
            const header = group.querySelector(GROUP_HEADER_SELECTOR)
            if (header === null) continue
            processedGroups.add(group)
            header.click()
            groupsClicked += 1
          }
        }
        // Drop scopes whose shell left the document so their state cannot leak
        // into a later remount of the same session.
        for (const [key, entry] of trackedScopes) {
          if (!entry.el.isConnected) trackedScopes.delete(key)
        }
        const tailValues = [...document.querySelectorAll(TAIL_SELECTOR)].map((tail) => tail.getAttribute('data-turn-tail')).slice(-12).join(',')
        const seals = [...trackedScopes.values()].map((entry) => entry.sealedTurn).slice(0, 4).join(',')
        const sig = `${opened}|${folded}|${idle}|${waiting}|${skipped}|${groupsClicked}|${samples.join(',')}|${tailValues}|${seals}`
        if (sig !== lastSig) {
          lastSig = sig
          diag(`scan scopes=[${scopeLabels.join(',')}] tails=[${tailValues}] roots=${roots.length} opened=${opened} folded=${folded} waiting=${waiting} idle=${idle} skipped=${skipped} groupsClicked=${groupsClicked} seals=[${seals}]${samples.length > 0 ? ` samples=${samples.join(',')}` : ''}`)
        }
      } catch (error) {
        diag(`scan-error ${String(error?.stack ?? error)}`)
      }
    }

    function schedule() {
      if (frame === 0) frame = requestAnimationFrame(scan)
    }

    return {
      inject: [],
      apply(ctx) {
        diag('client applied')
        const observer = new MutationObserver(schedule)
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['data-expanded', 'data-state'],
        })
        schedule()
        ctx.effect(() => () => {
          observer.disconnect()
          if (frame !== 0) {
            cancelAnimationFrame(frame)
            frame = 0
          }
        }, 'auto-expand-thinking: observer teardown')
      },
    }
  },
})