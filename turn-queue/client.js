// Client half of the Turn Queue plugin.
//
// A FIFO queue of sessions that need a look, pinned at the start of
// `conversation.session.header.utilities` (immediately left of the shipped
// Finder / fork / overflow buttons).
//
// The queue stores EVENTS, not sessions:
//   - `waiting`: the session raised a pending interaction (a question, an
//     approval) and is blocked on the user. Enqueued immediately.
//   - `done`: the session stayed idle after a turn settled. Enqueued after a
//     settle window so multi-round goal work is not announced mid-task.
//   - `manual`: the user right-clicked "add to queue". Low priority: automatic
//     rows always sit ahead of hand-queued ones, which keep their own order.
//
// A click opens the session and marks THAT event read. The same event never
// returns, even while the session is still waiting; a later event (the user
// answers and the turn finishes, or a new question) is a new event and shows
// up again. This keeps "state enqueues" and "action dequeues" from fighting.

window.__ModuleLoader__.load({
  id: '@local/turn-queue',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const { IconQueueOutlineRegular: IconQueue, IconWarningTriangleOutlineRegular: IconUrgent } = require('@deepseek-ai/dsh-client-ui-primitives')
    const h = React.createElement

    const LOG = '[turn-queue]'
    const NS = 'turn-queue'
    const DICTS = {
      zh: {
        'menu.queue': '加入队列',
        'menu.urgent': '标为紧急',
        'menu.urgentOff': '取消紧急',
        'inspect.done': '做完',
        'inspect.doing': '在做',
        'menu.areaUrgent': '整个工作区标为紧急',
        'menu.areaUrgentOff': '取消整个工作区的紧急',
        'count.pending': '待处理',
        'count.working': '工作中',
        'count.recover': '待恢复',
        'count.inspect': '巡检',
        'work.minutes': '已工作 {n} 分钟',
        'work.under': '刚开始',
        'inspect.score': '{n} 分',
        'inspect.judged': '上次巡检 {ago}',
        'inspect.times': '已巡检 {n} 次',
        'inspect.nextSeconds': '下次 {n} 秒后',
        'inspect.nextMinutes': '下次 {n} 分钟后',
        'inspect.nextNow': '正在巡检…',
        'inspect.agoNow': '刚刚',
        'inspect.agoMinutes': '{n} 分钟前',
        'inspect.agoHours': '{n} 小时前',
        'inspect.agoDays': '{n} 天前',
        'count.empty': '没有',
        'settings.nav': '巡检',
        'settings.enabled': '启用巡检',
        'settings.start': '开始时间（分钟）',
        'settings.interval': '间隔（分钟）',
        'settings.low': '低效线（低于即低效）',
        'settings.suspect': '可疑线（低于即可疑）',
        'settings.provider': '渠道',
        'settings.model': '模型',
        'settings.save': '保存',
        'settings.saved': '已保存',
        'settings.loading': '读取中…',
        'settings.promptSystem': '巡检角色提示词',
        'settings.promptScoring': '评分与输出提示词',
        'settings.reset': '恢复默认',
      },
      en: {
        'menu.queue': 'Add to queue',
        'menu.urgent': 'Mark urgent',
        'menu.urgentOff': 'Clear urgent',
        'inspect.done': 'Done',
        'inspect.doing': 'Doing',
        'menu.areaUrgent': 'Mark the whole workspace urgent',
        'menu.areaUrgentOff': 'Clear the workspace urgent mark',
        'count.pending': 'Pending',
        'count.working': 'Working',
        'count.recover': 'Recover',
        'count.inspect': 'Inspector',
        'work.minutes': 'Working {n}m',
        'work.under': 'Just started',
        'inspect.score': '{n} pts',
        'inspect.judged': 'Inspected {ago}',
        'inspect.times': '{n} inspections',
        'inspect.nextSeconds': 'Next in {n}s',
        'inspect.nextMinutes': 'Next in {n}m',
        'inspect.nextNow': 'Inspecting…',
        'inspect.agoNow': 'just now',
        'inspect.agoMinutes': '{n}m ago',
        'inspect.agoHours': '{n}h ago',
        'inspect.agoDays': '{n}d ago',
        'count.empty': 'None',
        'settings.nav': 'Inspector',
        'settings.enabled': 'Enable inspector',
        'settings.start': 'Start after (minutes)',
        'settings.interval': 'Interval (minutes)',
        'settings.low': 'Low below',
        'settings.suspect': 'Suspect below',
        'settings.provider': 'Provider',
        'settings.model': 'Model',
        'settings.save': 'Save',
        'settings.saved': 'Saved',
        'settings.loading': 'Loading…',
        'settings.promptSystem': 'Inspector role prompt',
        'settings.promptScoring': 'Scoring and output prompt',
        'settings.reset': 'Reset to default',
      },
    }
    const STORAGE_KEY = 'turn-queue.entries.v1'
    const READ_KEY = 'turn-queue.read.v1'
    // Sessions whose turn was in flight when the page last ran. One that is no
    // longer running on the next start was interrupted by the app closing.
    const RUNNING_KEY = 'turn-queue.running.v1'
    // Interrupted sessions still waiting for the user to pick them back up.
    const INTERRUPTED_KEY = 'turn-queue.interrupted.v1'
    // Sessions the user marked urgent: they stay pinned at the top of the
    // queue until the user handles them (sends a message in that session or
    // takes the row out) — normal queue rules do not touch them.
    const URGENT_KEY = 'turn-queue.urgent.v1'
    const URGENT_AREAS_KEY = 'turn-queue.urgent-areas.v1'
    const MUTED_KEY = 'turn-queue.muted.v1'
    // A small ring of what the queue did, mirrored to a Host file so it can be
    // read after the fact (the desktop client has no console).
    const LOG_KEY = 'turn-queue.log.v1'
    const LOG_URL = '/api/turn-queue/log'
    const INSPECT_URL = '/api/turn-queue/inspect'
    const INSPECT_POLL_MS = 5_000
    const EMPTY_INSPECT = { now: 0, counts: { low: 0, suspect: 0 }, running: [], sessions: [] }

    /** Fill `{name}` placeholders without pulling in a formatter. */
    const fill = (text, vars) => String(text ?? '').replace(/\{(\w+)\}/gu, (_, key) => String(vars[key] ?? ''))

    /** Shared poller for the inspector verdicts: one timer for every header. */
    const alarmStore = {
      snapshot: EMPTY_INSPECT,
      listeners: new Set(),
      timer: 0,
      subscribe: (listener) => {
        alarmStore.listeners.add(listener)
        if (alarmStore.timer === 0) {
          void alarmStore.poll()
          alarmStore.timer = setInterval(() => { void alarmStore.poll() }, INSPECT_POLL_MS)
        }
        return () => {
          alarmStore.listeners.delete(listener)
          if (alarmStore.listeners.size === 0 && alarmStore.timer !== 0) {
            clearInterval(alarmStore.timer)
            alarmStore.timer = 0
          }
        }
      },
      get: () => alarmStore.snapshot,
      poll: async () => {
        try {
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
          const response = await fetch(INSPECT_URL, { headers: { accept: 'application/json' } })
          if (!response.ok) return
          const body = await response.json()
          const sessions = Array.isArray(body?.sessions) ? body.sessions : []
          const next = {
            now: typeof body?.now === 'number' ? body.now : Date.now(),
            counts: {
              low: Number(body?.counts?.low) || 0,
              suspect: Number(body?.counts?.suspect) || 0,
            },
            // Run lengths live beside the verdicts, not inside them: a session
            // that has not been judged yet still needs its elapsed time.
            running: Array.isArray(body?.running) ? body.running : [],
            sessions,
          }
          alarmStore.snapshot = next
          for (const listener of alarmStore.listeners) {
            try { listener() } catch { /* one listener must not stop the rest */ }
          }
        } catch { /* the header simply keeps its last verdicts */ }
      },
    }
    const MAX_LOG = 200
    const MAX_ENTRIES = 50
    const MAX_READ = 300
    const VISIBLE = 5

    const CSS = `
      .tqFrame {
        display: flex;
        align-items: center;
        gap: 6px;
        height: 28px;
        padding: 0 5px;
        box-sizing: border-box;
        border: 1px dashed var(--dsw-alias-border-l3, rgba(127, 127, 127, 0.5));
        border-radius: 9px;
      }
      /* Standing counters to the right of the strip: how many rows still need
         a look, and how many sessions are running a turn right now. Each one
         wears its own state colour, and fades to grey while the number is 0. */
      .tqCountWrap {
        display: inline-flex;
      }
      .tqCounts {
        display: flex;
        align-items: center;
        gap: 0;
        height: 28px;
        padding: 0 2px;
        box-sizing: border-box;
        font-size: 12px;
        line-height: 28px;
        white-space: nowrap;
        user-select: none;
        --tq-pending: #22c55e;
        --tq-working: #0ea5e9;
        --tq-recover: #f43f5e;
        --tq-inspect: #cbd5e1;
        --tq-suspect: #f59e0b;
        --tq-ink: #0b1220;
      }
      body[data-ds-dark-theme] .tqCounts {
        --tq-pending: #4ade80;
        --tq-working: #38bdf8;
        --tq-recover: #fb7185;
        --tq-suspect: #fbbf24;
      }
      .tqCount {
        display: inline-flex;
        align-items: baseline;
        height: 20px;
        padding: 0 7px;
        box-sizing: border-box;
        border: none;
        border-radius: 6px;
        font-family: inherit;
        font-size: 12px;
        line-height: 20px;
        color: var(--tq-ink);
        background: var(--tq-tone, var(--tq-pending));
        cursor: pointer;
      }
      /* The counters sit flush: square the corners that touch so the row reads
         as one block instead of three lozenges. */
      .tqCountWrap + .tqCountWrap .tqCount {
        border-top-left-radius: 0;
        border-bottom-left-radius: 0;
      }
      .tqCountWrap:not(:last-child) .tqCount {
        border-top-right-radius: 0;
        border-bottom-right-radius: 0;
      }
      @media (hover: hover) {
        .tqCount:hover {
          filter: brightness(1.1) saturate(1.05);
        }
      }
      .tqCount[data-open="true"] {
        filter: brightness(0.92) saturate(1.05);
        box-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.25);
      }
      /* Dropdown under a counter: fixed so the header never clips it. */
      .tqMenu {
        position: fixed;
        z-index: 80;
        min-width: 180px;
        max-width: min(440px, calc(100vw - 16px));
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 8px;
        box-sizing: border-box;
        border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28));
        border-radius: 0 0 10px 10px;
        background: var(--dsw-alias-bg-layer-2, #262626);
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
      }
      .tqMenuItem {
        display: block;
        width: 100%;
        height: 40px;
        padding: 0 12px;
        box-sizing: border-box;
        border: none;
        border-radius: 7px;
        background: transparent;
        color: var(--dsw-alias-label-primary, inherit);
        font-family: inherit;
        font-size: 16px;
        line-height: 40px;
        text-align: left;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        cursor: pointer;
      }
      @media (hover: hover) {
        .tqMenuItem:hover {
          background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.16));
        }
      }
      .tqMenuItem[data-empty="true"] {
        color: var(--dsw-alias-label-secondary, rgba(127, 127, 127, 0.9));
        cursor: default;
      }
      .tqCount[data-count="pending"] {
        --tq-tone: var(--tq-pending);
        cursor: default;
        pointer-events: none;
      }
      .tqCount[data-count="working"] {
        --tq-tone: var(--tq-working);
      }
      .tqCount[data-count="recover"] {
        --tq-tone: var(--tq-recover);
      }
      .tqCount[data-count="inspect"] {
        --tq-tone: var(--tq-inspect);
      }
      .tqCountWrap[data-band="suspect"] .tqCount[data-count="inspect"] {
        --tq-tone: var(--tq-suspect);
      }
      .tqCountWrap[data-band="low"] .tqCount[data-count="inspect"] {
        --tq-tone: var(--tq-recover);
      }
      .tqAlarmItem {
        display: flex;
        flex-direction: column;
        gap: 5px;
        width: 100%;
        padding: 10px 12px;
        box-sizing: border-box;
        border: none;
        border-radius: 7px;
        background: transparent;
        font-family: inherit;
        text-align: left;
        cursor: pointer;
      }
      @media (hover: hover) {
        .tqAlarmItem:hover {
          background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.16));
        }
      }
      .tqMenuItemStacked {
        display: flex;
        height: auto;
        min-height: 40px;
        padding-top: 8px;
        padding-bottom: 8px;
        align-items: flex-start;
        flex-direction: column;
        gap: 4px;
        line-height: normal;
      }
      .tqMenuItemTitle {
        font-size: 16px;
        line-height: 22px;
        color: var(--dsw-alias-label-primary, inherit);
      }
      .tqMenuItemSub {
        font-size: 14px;
        line-height: 20px;
        color: var(--dsw-alias-label-secondary, rgba(127, 127, 127, 0.9));
      }
      .tqAlarmMeta {
        font-size: 14px;
        line-height: 20px;
        color: var(--dsw-alias-label-secondary, rgba(127, 127, 127, 0.9));
        opacity: 0.75;
      }
      .tqAlarmHead {
        display: flex;
        align-items: baseline;
        gap: 8px;
      }
      .tqAlarmTitle {
        flex: 1 1 auto;
        min-width: 0;
        font-size: 16px;
        line-height: 22px;
        font-weight: 600;
        color: var(--dsw-alias-label-primary, inherit);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .tqAlarmScore {
        flex: none;
        font-size: 14px;
        line-height: 22px;
        font-variant-numeric: tabular-nums;
        color: var(--dsw-alias-state-success-primary, #3fb950);
      }
      .tqAlarmItem[data-band="low"] .tqAlarmTitle,
      .tqAlarmItem[data-band="low"] .tqAlarmScore {
        color: var(--dsw-alias-state-error-primary, #e5484d);
      }
      .tqAlarmItem[data-band="suspect"] .tqAlarmTitle,
      .tqAlarmItem[data-band="suspect"] .tqAlarmScore {
        color: var(--dsw-alias-state-warn-primary, #f59e0b);
      }
      .tqAlarmSummary {
        font-size: 15px;
        line-height: 22px;
        white-space: normal;
        color: var(--dsw-alias-label-secondary, rgba(127, 127, 127, 0.9));
      }
      .tqAlarmLine {
        display: flex;
        gap: 8px;
        font-size: 15px;
        line-height: 22px;
        white-space: normal;
      }
      .tqAlarmKey {
        flex: none;
        color: var(--dsw-alias-label-secondary, rgba(127, 127, 127, 0.9));
        opacity: 0.75;
      }
      .tqAlarmText {
        flex: 1;
        min-width: 0;
        color: var(--dsw-alias-label-primary, inherit);
      }
      .tqSet {
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding: 4px 0;
        font-size: 13px;
      }
      .tqSetRow {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }
      .tqSetLabel {
        color: var(--dsw-alias-label-primary, inherit);
      }
      .tqSetInput {
        width: 180px;
        height: 28px;
        padding: 0 8px;
        box-sizing: border-box;
        border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28));
        border-radius: 6px;
        background: var(--dsw-alias-bg-layer-2, transparent);
        color: var(--dsw-alias-label-primary, inherit);
        font-family: inherit;
        font-size: 12px;
      }
      .tqSetSelect {
        width: 180px;
        height: 28px;
        padding: 0 6px;
        box-sizing: border-box;
        border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28));
        border-radius: 6px;
        background: var(--dsw-alias-bg-layer-2, transparent);
        color: var(--dsw-alias-label-primary, inherit);
        font-family: inherit;
        font-size: 12px;
      }
      .tqSetActions {
        display: flex;
        align-items: center;
        gap: 10px;
      }
      .tqSetSave {
        height: 28px;
        padding: 0 14px;
        border: none;
        border-radius: 6px;
        background: var(--dsw-alias-link, #4d6bfe);
        color: #fff;
        font-family: inherit;
        font-size: 12px;
        cursor: pointer;
      }
      .tqSetSave:disabled {
        opacity: 0.6;
        cursor: default;
      }
      .tqSetNote {
        font-size: 12px;
        color: var(--dsw-alias-label-secondary, rgba(127, 127, 127, 0.9));
      }
      .tqSetPromptHead {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }
      .tqSetPromptLabel {
        font-size: 12px;
        color: var(--dsw-alias-label-secondary, rgba(127, 127, 127, 0.9));
      }
      .tqSetReset {
        border: none;
        background: transparent;
        padding: 0;
        font-family: inherit;
        font-size: 12px;
        cursor: pointer;
        color: var(--dsw-alias-link, #4d6bfe);
      }
      .tqSetPrompt {
        width: 100%;
        min-height: 170px;
        box-sizing: border-box;
        resize: vertical;
        border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28));
        border-radius: 6px;
        padding: 8px 10px;
        background: var(--dsw-alias-bg-layer-2, transparent);
        color: var(--dsw-alias-label-primary, inherit);
        font-family: inherit;
        font-size: 12px;
        line-height: 1.6;
        outline: none;
      }
      .tqNum {
        margin-left: 4px;
        font-weight: 600;
        color: inherit;
        font-variant-numeric: tabular-nums;
      }
      .tqCard {
        display: flex;
        align-items: center;
        max-width: 180px;
        height: 20px;
        padding: 0 8px;
        box-sizing: border-box;
        border: none;
        border-radius: 6px;
        background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.14));
        color: var(--dsw-alias-label-secondary, inherit);
        font-family: inherit;
        font-size: 12px;
        line-height: 20px;
        text-align: left;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        cursor: pointer;
      }
      @media (hover: hover) {
        .tqCard:hover {
          background: var(--dsw-alias-interactive-bg-pressed, rgba(127, 127, 127, 0.26));
          color: var(--dsw-alias-label-primary, inherit);
        }
      }
      .tqCard[data-waiting="true"] {
        background: var(--dsw-alias-state-warn-secondary, #f7ad31);
        color: #3b2a00;
      }
      @media (hover: hover) {
        .tqCard[data-waiting="true"]:hover {
          background: var(--dsw-alias-state-warn-primary, #f59e0b);
          color: #3b2a00;
        }
      }
      .tqCard[data-kind="done"] {
        background: var(--dsw-alias-state-success-secondary, #4ed17e);
        color: #062b17;
      }
      @media (hover: hover) {
        .tqCard[data-kind="done"]:hover {
          background: var(--dsw-alias-state-success-primary, #22c55e);
          color: #062b17;
        }
      }

      /* The row of the session on screen reads as a pressed button: the same
         hue as its own state, one step darker, with an inset shadow. */
      .tqCard[data-current="true"] {
        background: var(--dsw-alias-interactive-bg-pressed, rgba(127, 127, 127, 0.3));
        color: var(--dsw-alias-label-primary, inherit);
        box-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.3), inset 0 0 0 1px rgba(0, 0, 0, 0.16);
      }
      .tqCard[data-current="true"][data-waiting="true"] {
        background: #b45309;
        color: #fff4e0;
      }
      .tqCard[data-current="true"][data-kind="done"] {
        background: #15803d;
        color: #eafff3;
      }
      @media (hover: hover) {
        .tqCard[data-current="true"]:hover {
          background: var(--dsw-alias-interactive-bg-pressed, rgba(127, 127, 127, 0.3));
        }
        .tqCard[data-current="true"][data-waiting="true"]:hover {
          background: #b45309;
          color: #fff4e0;
        }
        .tqCard[data-current="true"][data-kind="done"]:hover {
          background: #15803d;
          color: #eafff3;
        }
      }
      /* Marked urgent: stays at the head of the strip and wears the alarm
         colour, so it can never be mistaken for one more finished row. */
      .tqCard[data-urgent="true"],
      .tqCard[data-urgent="true"][data-kind="done"],
      .tqCard[data-urgent="true"][data-waiting="true"] {
        background: var(--dsw-alias-state-error-primary, #e5484d);
        color: #fff;
        font-weight: 600;
      }
      @media (hover: hover) {
        .tqCard[data-urgent="true"]:hover {
          background: var(--dsw-alias-state-error-primary, #e5484d);
          color: #fff;
        }
      }
      .tqCard[data-urgent="true"][data-current="true"] {
        background: #b91c1c;
        color: #fff;
        box-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.3);
      }
    `

    const entryKey = (id, token) => `${id}|${token}`

    // ---- diagnostics -------------------------------------------------------
    // Keep a bounded trail in localStorage (survives a restart) and forward it
    // to the Host half, which appends it to a file nobody has to open a
    // console to read.
    let logRing = []
    let logPending = []
    let logTimer
    try {
      const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(LOG_KEY)
      const parsed = raw === null ? null : JSON.parse(raw)
      if (Array.isArray(parsed)) logRing = parsed.slice(-MAX_LOG)
    } catch { /* a broken trail must never break the queue */ }

    const flushLog = () => {
      if (logTimer !== undefined) return
      logTimer = setTimeout(() => {
        logTimer = undefined
        if (logPending.length === 0) return
        const lines = logPending.splice(0, logPending.length)
        try {
          fetch(LOG_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ lines }),
          }).catch(() => {})
        } catch { /* diagnostics stay silent */ }
      }, 1200)
    }

    /** One trail entry; `ev` is the verb, `id` the session, `k` free detail. */
    const trace = (ev, id, k) => {
      try {
        const line = { t: Date.now(), ev }
        if (typeof id === 'string' && id !== '') line.id = id
        if (k !== undefined && k !== null) line.k = String(k)
        logRing.push(line)
        if (logRing.length > MAX_LOG) logRing = logRing.slice(logRing.length - MAX_LOG)
        if (typeof localStorage !== 'undefined') localStorage.setItem(LOG_KEY, JSON.stringify(logRing))
        logPending.push(line)
        if (logPending.length > 500) logPending = logPending.slice(logPending.length - 500)
        flushLog()
      } catch { /* diagnostics stay silent */ }
    }

    function readEntries() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY)
        if (raw === null) return []
        const parsed = JSON.parse(raw)
        if (!Array.isArray(parsed)) return []
        return parsed.filter((entry) => entry !== null && typeof entry === 'object'
          && typeof entry.id === 'string' && entry.id !== '')
          .map((entry) => ({
            id: entry.id,
            kind: entry.kind === 'waiting' ? 'waiting' : entry.kind === 'manual' ? 'manual' : 'done',
            token: typeof entry.token === 'string' && entry.token !== '' ? entry.token : `legacy:${String(entry.at ?? 0)}`,
            at: typeof entry.at === 'number' ? entry.at : 0,
            parked: entry.parked === true,
            // A row that exists only because the session is marked urgent:
            // taking the mark off removes it instead of leaving a stray row.
            seed: entry.seed === 'urgent' ? 'urgent' : undefined,
          }))
      } catch {
        return []
      }
    }

    function readReads() {
      try {
        const raw = localStorage.getItem(READ_KEY)
        if (raw === null) return new Map()
        const parsed = JSON.parse(raw)
        if (!Array.isArray(parsed)) return new Map()
        const map = new Map()
        for (const item of parsed) {
          if (Array.isArray(item) && typeof item[0] === 'string' && typeof item[1] === 'number') map.set(item[0], item[1])
        }
        return map
      } catch {
        return new Map()
      }
    }

    function readRunning() {
      try {
        const raw = localStorage.getItem(RUNNING_KEY)
        const parsed = raw === null ? null : JSON.parse(raw)
        return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
      } catch {
        return {}
      }
    }

    function writeRunning(map) {
      try {
        localStorage.setItem(RUNNING_KEY, JSON.stringify(map))
      } catch { /* storage unavailable */ }
    }

    function readInterrupted() {
      try {
        const raw = localStorage.getItem(INTERRUPTED_KEY)
        const parsed = raw === null ? null : JSON.parse(raw)
        if (!Array.isArray(parsed)) return []
        return parsed.filter((item) => item !== null && typeof item === 'object' && typeof item.id === 'string')
          .map((item) => ({ id: item.id, at: typeof item.at === 'number' ? item.at : 0 }))
      } catch {
        return []
      }
    }

    /** Urgent marks: sessionId -> the moment the user marked it. */
    function readMuted() {
      try {
        const raw = localStorage.getItem(MUTED_KEY)
        const parsed = raw === null ? null : JSON.parse(raw)
        if (!Array.isArray(parsed)) return new Map()
        const map = new Map()
        for (const item of parsed) {
          if (!Array.isArray(item)) continue
          if (typeof item[0] === 'string' && item[0] !== '') map.set(item[0], typeof item[1] === 'number' ? item[1] : 0)
        }
        return map
      } catch {
        return new Map()
      }
    }

    function readUrgentAreas() {
      try {
        const raw = localStorage.getItem(URGENT_AREAS_KEY)
        const parsed = raw === null ? null : JSON.parse(raw)
        if (!Array.isArray(parsed)) return new Map()
        const map = new Map()
        for (const item of parsed) {
          if (!Array.isArray(item)) continue
          if (typeof item[0] === 'string' && item[0] !== '' && typeof item[1] === 'number') map.set(item[0], item[1])
        }
        return map
      } catch {
        return new Map()
      }
    }

    function readUrgent() {
      try {
        const raw = localStorage.getItem(URGENT_KEY)
        const parsed = raw === null ? null : JSON.parse(raw)
        if (!Array.isArray(parsed)) return new Map()
        const map = new Map()
        for (const item of parsed) {
          if (!Array.isArray(item)) continue
          if (typeof item[0] === 'string' && item[0] !== '' && typeof item[1] === 'number') map.set(item[0], item[1])
        }
        return map
      } catch {
        return new Map()
      }
    }

    /** Queue state shared by the header slot and the plugin lifetime. */
    function createQueueStore(ctx) {
      let entries = []
      let snapshot = { entries: [], interrupted: [] }
      let unreadState = new Map()
      let tokenSeq = 0
      const deferred = new Map()
      let baseline = true
      let read = new Map()
      let lastOnScreen
      let interrupted = readInterrupted()
      let runningMap = readRunning()
      let urgent = readUrgent()
      let urgentAreas = readUrgentAreas()
      // Sessions the user took off the strip while the mark stayed on. A mark
      // is cleared by hand only, so "remove this row" must not mean "unmark".
      let muted = readMuted()
      let recovered = false
      const bootAt = Date.now()
      const persistInterrupted = () => {
        try {
          localStorage.setItem(INTERRUPTED_KEY, JSON.stringify(interrupted))
        } catch { /* storage unavailable */ }
      }
      const persistUrgent = () => {
        try {
          localStorage.setItem(URGENT_KEY, JSON.stringify([...urgent.entries()]))
          localStorage.setItem(URGENT_AREAS_KEY, JSON.stringify([...urgentAreas.entries()]))
        } catch { /* storage unavailable */ }
        projectUrgent()
      }
      /**
       * 把「哪些会话算紧急」的结论投影给宿主：bark 只读这份结果，不碰队列的
       * 原始标记，也不自己实现工作区继承。只有 true 的会话会出现；宿主读不到
       * 就当没有紧急。
       */
      let lastProjection = ''
      let projectionTimer
      const projectUrgent = () => {
        if (projectionTimer !== undefined) return
        projectionTimer = setTimeout(() => {
          projectionTimer = undefined
          try {
            if (!listReady()) return
            const ids = new Set(urgent.keys())
            const roster = ctx.sessions.list.getSnapshot()?.byId ?? {}
            for (const id of Object.keys(roster)) ids.add(id)
            const sessions = {}
            for (const id of ids) {
              if (typeof id !== 'string' || id === '') continue
              if (!exists(id) || isArchived(id) || isSubagent(id)) continue
              if (isUrgent(id)) sessions[id] = true
            }
            const signature = JSON.stringify(sessions)
            if (signature === lastProjection) return
            lastProjection = signature
            fetch('/api/turn-queue/urgent', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ updatedAt: Date.now(), sessions }),
            }).catch(() => { /* 宿主没接这条路由时静默 */ })
          } catch { /* 投影是尽力而为，绝不能影响队列本身 */ }
        }, 200)
      }
      const listeners = new Set()

      const sessionRow = (id) => {
        try {
          return ctx.sessions.list.getSnapshot().byId[id]
        } catch {
          return undefined
        }
      }
      /** The roster is only trustworthy once the list store leaves its pending phase. */
      const listReady = () => {
        try {
          return ctx.sessions.list.getSnapshot().phase === 'ready'
        } catch {
          return false
        }
      }
      const isSubagent = (id) => {
        const row = sessionRow(id)
        if (row === undefined || row === null) return false
        // The roster marks delegated work as `origin: 'subagent'`; only a
        // continuable child also carries a `subagent` address. Checking just
        // the address let ordinary subagents through into the queue.
        if (row.origin === 'subagent') return true
        return row.subagent !== undefined && row.subagent !== null
      }
      const isArchived = (id) => {
        try {
          const archived = ctx.workspaces?.list?.getSnapshot?.()?.archivedSessionIds
          return Array.isArray(archived) && archived.includes(id)
        } catch {
          return false
        }
      }
      /** Rows the user picked in the sidebar by hand. */
      const isPinned = (entry) => entry.kind === 'manual'
      const exists = (id) => !listReady() || sessionRow(id) !== undefined
      /** The session currently shown in the main view, if any. */
      const currentId = () => {
        try {
          return ctx.uiSession.current?.getSnapshot?.()?.key
        } catch {
          return undefined
        }
      }
      const statusRow = (id) => {
        try {
          return ctx.uiSession.sessionStatus.getSnapshot().get(id)
        } catch {
          return undefined
        }
      }
      /** A turn in flight with nobody waiting on the user: the queue shows nothing for it. */
      const isWorking = (id) => {
        const row = statusRow(id)
        if (row === undefined || row === null || row.running !== true) return false
        const interaction = row.pendingInteraction
        return interaction === undefined || interaction === null
      }
      /** Workspace items, with the sessions each one owns. */
      const workspaceItems = () => {
        try {
          const items = ctx.workspaces?.list?.getSnapshot?.()?.items
          return Array.isArray(items) ? items : []
        } catch {
          return []
        }
      }
      const workspaceOf = (id) => {
        for (const item of workspaceItems()) {
          if (Array.isArray(item?.sessionIds) && item.sessionIds.includes(id)) return String(item.workspaceId ?? '')
        }
        const row = sessionRow(id)
        const cwd = typeof row?.cwd === 'string' ? row.cwd : ''
        if (cwd.length > 0) {
          for (const item of workspaceItems()) {
            const base = typeof item?.cwd === 'string' ? item.cwd : ''
            if (base.length > 0 && (cwd === base || cwd.startsWith(base + '/'))) return String(item.workspaceId ?? '')
          }
        }
        return ''
      }
      const membersOfArea = (workspaceId) => {
        for (const item of workspaceItems()) {
          if (String(item?.workspaceId ?? '') === workspaceId && Array.isArray(item.sessionIds)) return item.sessionIds.slice()
        }
        return []
      }
      /** Urgent through its workspace: the whole folder is marked, not the row. */
      const isAreaUrgent = (id) => {
        const area = workspaceOf(id)
        return area !== '' && urgentAreas.has(area)
      }
      const isUrgent = (id) => urgent.has(id) || isAreaUrgent(id)
      const isAreaMarked = (workspaceId) => urgentAreas.has(String(workspaceId ?? ''))
      /** Urgent rows come first, oldest mark on top; everything else keeps its order. */
      const urgentRank = (entry) => {
        if (urgent.has(entry.id)) return urgent.get(entry.id)
        const area = workspaceOf(entry.id)
        if (area !== '' && urgentAreas.has(area)) return urgentAreas.get(area)
        return Number.MAX_SAFE_INTEGER
      }
      const orderUrgent = () => {
        if (urgent.size === 0 && urgentAreas.size === 0) return false
        const before = entries.map((entry) => entry.id).join('|')
        entries = entries.slice().sort((left, right) => urgentRank(left) - urgentRank(right))
        return entries.map((entry) => entry.id).join('|') !== before
      }
      /** A row that exists only because the session is marked urgent. */
      const ensureUrgentEntry = (id) => {
        if (muted.has(id)) return false
        if (entries.some((entry) => entry.id === id)) return false
        tokenSeq += 1
        entries.push({ id, kind: 'manual', token: `u:${Date.now()}:${tokenSeq}`, at: Date.now(), seed: 'urgent' })
        return true
      }
      /**
       * A goal that has not reached `complete` means the task is still owned by
       * the session: active rounds continue by themselves, and paused or blocked
       * rounds are waiting on the user rather than finishing work.
       */
      // Only an armed goal keeps working on its own: paused, blocked and
      // complete all mean the session is really waiting for the user. Treating
      // a paused goal as unfinished silently ate its completion row.
      const hasUnfinishedGoal = (id) => {
        try {
          const binding = typeof ctx.sessions.binding === 'function' ? ctx.sessions.binding(id) : undefined
          const phase = binding?.session?.projections?.faceOf?.('goal')?.getSnapshot?.()?.goal?.phase
          return phase === 'active'
        } catch {
          return false
        }
      }

      const publish = () => {
        snapshot = { entries: entries.slice(), interrupted: interrupted.slice() }
        for (const listener of listeners) listener()
      }
      const persist = () => {
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(entries))
          localStorage.setItem(READ_KEY, JSON.stringify([...read.entries()]))
        } catch {
          /* storage unavailable: keep the in-memory queue */
        }
      }
      const persistMuted = () => {
        try {
          localStorage.setItem(MUTED_KEY, JSON.stringify([...muted.entries()]))
        } catch { /* storage unavailable */ }
      }

      const commit = () => {
        persist()
        persistMuted()
        publish()
      }

      /** Drop entries whose session disappeared or was archived. */
      const pruneMissing = () => {
        const before = entries.length
        entries = entries.filter((entry) => {
          if (exists(entry.id) && !isArchived(entry.id) && !isSubagent(entry.id)) return true
          trace('drop', entry.id, isArchived(entry.id) ? 'archived' : isSubagent(entry.id) ? 'subagent' : 'missing')
          return false
        })
        return entries.length !== before
      }

      /** Forget read marks of sessions that no longer exist, and cap the set. */
      const pruneRead = () => {
        let changed = false
        if (listReady()) {
          for (const key of [...read.keys()]) {
            const id = key.slice(0, key.lastIndexOf('|'))
            if (id !== '' && !exists(id)) {
              read.delete(key)
              changed = true
            }
          }
        }
        if (read.size > MAX_READ) {
          const sorted = [...read.entries()].sort((a, b) => a[1] - b[1])
          for (const [key] of sorted.slice(0, read.size - MAX_READ)) read.delete(key)
          changed = true
        }
        return changed
      }

      /** Enqueue one event unless it was already read or is already queued. */
      const enqueue = (id, kind, token) => {
        const key = entryKey(id, token)
        if (read.has(key)) return false
        // One row per session: a newer event replaces the older one inside that
        // row instead of moving it to the end.
        return merge(id, kind, token)
      }

      const sync = () => {
        let changed = false
        let status
        try {
          status = ctx.uiSession.sessionStatus.getSnapshot()
        } catch {
          return
        }
        const now = Date.now()
        const onScreen = currentId()
        // Looking at a row does not move it: it stays exactly where it is
        // while the session is on screen. Leaving that session is what drops
        // it to the tail, so clicking a card never reorders the list under the
        // cursor; the row only settles once the user looks away.
        if (lastOnScreen !== undefined && lastOnScreen !== onScreen) {
          // An urgent row is pinned: walking away from it must not drop it to
          // the tail like an ordinary glance.
          const left = entries.find((entry) => entry.id === lastOnScreen && entry.parked !== true && !isUrgent(entry.id))
          // Leaving only parks the row: opening a row and walking away must
          // never lose it. A session that went busy while it was on screen has
          // already had its row retired by the working rule below.
          if (left !== undefined && markParked(left)) changed = true
        }
        lastOnScreen = onScreen
        const runningNow = new Set()
        const nextUnread = new Map()
        for (const [id, row] of status) {
          // An archived session is out of sight for good: no row, and no new
          // event may bring one back.
          if (isArchived(id)) continue
          const unread = row !== undefined && row !== null && row.completionUnread === true
          nextUnread.set(id, unread)
          const interaction = row?.pendingInteraction
          const working = row?.running === true
          // A session with a turn in flight has nothing left for the queue to
          // say - not even while the user is looking at it: the moment they
          // send, the row is out. A hand-queued row nobody opened is the one
          // exception; that pin is still wanted.
          if (working && (interaction === undefined || interaction === null)) {
            runningNow.add(id)
            const before = entries.length
            entries = entries.filter((entry) => !(entry.id === id
              && (isUrgent(id) || entry.kind !== 'manual' || entry.parked === true)))
            if (entries.length !== before) {
              changed = true
              trace('drop', id, 'working')
            }
          }
          if (interaction !== undefined && interaction !== null) {
            // A session blocked on the user is worth surfacing immediately, even
            // while its turn is still open - unless the user is already looking
            // at it, in which case the question is right there in front of them.
            if (!isSubagent(id) && id !== onScreen) {
              const token = `w:${String(interaction.key ?? 'pending')}`
              if (enqueue(id, 'waiting', token)) changed = true
            }
            continue
          }
          if (isSubagent(id)) continue
          // The platform raises this flag at the exact moment a background turn
          // settles, so it is the notification edge we forward - no settling
          // timer. The first pass only records the baseline so sessions that
          // finished before the plugin loaded stay quiet.
          if (unread && unreadState.get(id) !== true && !baseline && id !== onScreen) {
            muted.delete(id)
            tokenSeq += 1
            const token = `c:${now}:${tokenSeq}`
            if (hasUnfinishedGoal(id)) deferred.set(id, token)
            else if (enqueue(id, 'done', token)) changed = true
          }
        }
        // A deferred completion belongs to a goal that later settles.
        for (const [id, token] of [...deferred.entries()]) {
          if (!nextUnread.has(id) && !isSubagent(id)) { deferred.delete(id); continue }
          if (hasUnfinishedGoal(id)) continue
          deferred.delete(id)
          if (enqueue(id, 'done', token)) changed = true
        }
        unreadState = nextUnread
        baseline = false
        // Drop entries whose task turned out to still belong to a live goal.
        const beforeGoalFilter = entries.length
        entries = entries.filter((entry) => {
          if (entry.kind !== 'done' || isUrgent(entry.id) || !hasUnfinishedGoal(entry.id)) return true
          trace('drop', entry.id, 'goal')
          return false
        })
        if (entries.length !== beforeGoalFilter) changed = true

        // Urgent rows ignore every normal rule: they come back whenever the
        // session is not working (a turn in flight shows nothing), always sit
        // at the head, and are never parked or dropped by the filters above.
        const urgentIds = new Set(urgent.keys())
        // Rows of a marked workspace follow the same rule, so a folder marked
        // urgent behaves exactly like marking each of its sessions by hand.
        for (const entry of entries) if (isAreaUrgent(entry.id)) urgentIds.add(entry.id)
        for (const item of workspaceItems()) {
          const key = String(item?.workspaceId ?? '')
          if (!urgentAreas.has(key) || !Array.isArray(item.sessionIds)) continue
          for (const id of item.sessionIds) urgentIds.add(id)
        }
        for (const id of [...muted.keys()]) if (!exists(id) || isArchived(id)) muted.delete(id)
        for (const id of [...urgentIds]) {
          if (!exists(id) || isArchived(id) || isSubagent(id)) {
            if (!urgent.has(id)) continue
            urgent.delete(id)
            entries = entries.filter((entry) => entry.id !== id)
            persistUrgent()
            trace('urgent-off', id, 'gone')
            changed = true
            continue
          }
          if (isWorking(id)) {
            const before = entries.length
            entries = entries.filter((entry) => entry.id !== id)
            if (entries.length !== before) {
              changed = true
              trace('drop', id, 'urgent-working')
            }
            continue
          }
          if (ensureUrgentEntry(id)) changed = true
        }
        if (orderUrgent()) changed = true

        if (pruneMissing()) changed = true
        if (pruneRead()) changed = true

        // A session that was mid-turn when the app closed is not running now:
        // it never left a row behind, so it is remembered as interrupted and
        // offered back as "待恢复" instead of silently vanishing.
        let stateChanged = false
        if (!recovered && (listReady() || now - bootAt > 3000)) {
          recovered = true
          const left = []
          for (const id of Object.keys(runningMap)) {
            if (runningNow.has(id)) continue
            if (!exists(id) || isArchived(id) || isSubagent(id)) {
              delete runningMap[id]
              stateChanged = true
              continue
            }
            delete runningMap[id]
            stateChanged = true
            if (interrupted.some((item) => item.id === id)) continue
            interrupted.push({ id, at: now })
            trace('interrupted', id, 'restart')
          }
          if (stateChanged) writeRunning(runningMap)
        }
        if (recovered) {
          let mapChanged = false
          for (const id of runningNow) {
            if (!(id in runningMap)) { runningMap[id] = now; mapChanged = true }
          }
          for (const id of Object.keys(runningMap)) {
            if (runningNow.has(id)) continue
            delete runningMap[id]
            mapChanged = true
          }
          if (mapChanged) { writeRunning(runningMap); stateChanged = true }
          const before = interrupted.length
          interrupted = interrupted.filter((item) => !runningNow.has(item.id)
            && exists(item.id) && !isArchived(item.id) && !isSubagent(item.id))
          if (interrupted.length !== before) stateChanged = true
          if (stateChanged) persistInterrupted()
        }
        if (entries.length > MAX_ENTRIES) {
          // The cap only ever eats ordinary rows: an urgent mark outlives it.
          const pinnedRows = entries.filter((entry) => isUrgent(entry.id))
          const rest = entries.filter((entry) => !isUrgent(entry.id))
          entries = [...pinnedRows, ...rest.slice(Math.max(0, rest.length - (MAX_ENTRIES - pinnedRows.length)))]
          changed = true
        }
        if (changed) commit()
        else if (stateChanged) publish()
        projectUrgent()
      }

      /** Mark one event read so it can never come back, and drop it from the row. */
      const dismiss = (entry) => {
        trace('dismiss', entry.id, entry.kind)
        read.set(entryKey(entry.id, entry.token), Date.now())
        entries = entries.filter((item) => !(item.id === entry.id && item.token === entry.token))
        // The mark outlives the row: taking a row out says "I have seen this
        // one", not "this project stopped mattering". It comes back on the
        // session's next completion, still urgent.
        if (isUrgent(entry.id)) muted.set(entry.id, Date.now())
        commit()
      }

      /**
       * Three priority lanes, highest first: a live event, a row queued by
       * hand, and a row the user only glanced at. A glance keeps the row on
       * the list at the very tail instead of clearing it.
       */
      const laneOf = (entry) => (entry.parked === true ? 2 : entry.kind === 'manual' ? 1 : 0)

      /** Insert at the end of the entry's lane, behind every higher lane. */
      const insertInLane = (entry) => {
        const lane = laneOf(entry)
        const rest = entries.slice()
        let index = rest.length
        for (let cursor = 0; cursor < rest.length; cursor += 1) {
          if (laneOf(rest[cursor]) > lane) {
            index = cursor
            break
          }
        }
        rest.splice(index, 0, entry)
        entries = rest
      }

      /** Drop a row to the tail without reading it: nothing is marked read. */
      const markParked = (entry) => {
        if (isUrgent(entry.id)) return false
        const index = entries.findIndex((item) => item.id === entry.id && item.token === entry.token)
        if (index === -1 || entries[index].parked === true) return false
        trace('park', entry.id)
        const next = { ...entries[index], parked: true }
        entries = entries.filter((_item, cursor) => cursor !== index)
        insertInLane(next)
        return true
      }

      /**
       * Fold a new event into its session's row. An automatic row updates in
       * place; a hand-queued row is only a placeholder for that session, so a
       * real event takes the row over and moves it ahead of the hand-queued
       * rows.
       */
      const merge = (id, kind, token) => {
        const index = entries.findIndex((entry) => entry.id === id)
        if (index === -1) {
          trace('enqueue', id, kind)
          insertInLane({ id, kind, token, at: Date.now() })
          return true
        }
        const current = entries[index]
        const next = { id, kind, token, at: Date.now() }
        // A real event outranks both a hand-queued placeholder and a parked
        // glance, so either one hands the row back to the front of its lane.
        if (current.kind === 'manual' || current.parked === true) {
          entries = entries.filter((entry) => entry.id !== id)
          insertInLane(next)
          return true
        }
        if (current.token === token) return false
        const rest = entries.slice()
        rest.splice(index, 1, next)
        entries = rest
        return true
      }

      /**
       * Put a session in the queue by hand. It joins as `manual` at the tail
       * of the queue; an automatic row of the same session becomes that same
       * row moved to the tail, so a session only ever occupies one slot.
       */
      const queue = (id) => {
        if (typeof id !== 'string' || id === '') return false
        // An urgent row is already at the head; the sidebar hand-off has
        // nothing to add.
        if (urgent.has(id)) return false
        if (entries.some((entry) => entry.id === id && entry.kind === 'manual' && entry.parked !== true)) return false
        tokenSeq += 1
        const existing = entries.find((entry) => entry.id === id)
        entries = entries.filter((entry) => entry.id !== id)
        insertInLane({
          id,
          kind: 'manual',
          token: existing?.token ?? `m:${Date.now()}:${tokenSeq}`,
          at: Date.now(),
        })
        commit()
        return true
      }

      /** Mark a session urgent: pinned at the head until the user handles it. */
      const markUrgent = (id) => {
        if (typeof id !== 'string' || id === '') return false
        if (!exists(id) || isArchived(id) || isSubagent(id)) return false
        if (urgent.has(id)) return false
        urgent.set(id, Date.now())
        trace('urgent', id)
        // A turn in flight shows nothing in the strip; the row appears the
        // moment the turn settles and sync runs.
        if (!isWorking(id)) {
          ensureUrgentEntry(id)
          orderUrgent()
        }
        persistUrgent()
        commit()
        return true
      }

      /** Take the mark off. A row that was only there for the mark goes too. */
      const unmarkUrgent = (id) => {
        if (!urgent.has(id)) return false
        urgent.delete(id)
        muted.delete(id)
        trace('urgent-off', id, 'unmark')
        const entry = entries.find((item) => item.id === id)
        if (entry !== undefined) {
          entries = entries.filter((item) => item.id !== id)
          // A row with a real event goes back to its ordinary lane; one that
          // only existed for the mark is simply gone.
          if (entry.seed !== 'urgent') insertInLane(entry)
        }
        persistUrgent()
        commit()
        return true
      }

      const toggleUrgent = (id) => (urgent.has(id) ? unmarkUrgent(id) : markUrgent(id))

      /** Mark every session of one workspace urgent, now and as they arrive. */
      const markArea = (workspaceId) => {
        const key = String(workspaceId ?? '')
        if (key === '' || urgentAreas.has(key)) return false
        urgentAreas.set(key, Date.now())
        trace('urgent-area', key)
        for (const id of membersOfArea(key)) {
          if (typeof id !== 'string' || !exists(id) || isArchived(id) || isSubagent(id)) continue
          if (isWorking(id)) continue
          ensureUrgentEntry(id)
        }
        orderUrgent()
        persistUrgent()
        commit()
        return true
      }

      const unmarkArea = (workspaceId) => {
        const key = String(workspaceId ?? '')
        if (!urgentAreas.has(key)) return false
        urgentAreas.delete(key)
        trace('urgent-area-off', key)
        // Clearing the mark brings hidden rows back; nothing is left to hide.
        for (const id of membersOfArea(key)) if (!urgent.has(id)) muted.delete(id)
        for (const id of membersOfArea(key)) {
          if (urgent.has(id)) continue
          const entry = entries.find((item) => item.id === id)
          if (entry === undefined || entry.seed !== 'urgent') continue
          entries = entries.filter((item) => item.id !== id)
        }
        persistUrgent()
        commit()
        return true
      }

      const toggleArea = (workspaceId) => (isAreaMarked(workspaceId) ? unmarkArea(workspaceId) : markArea(workspaceId))

      const start = () => {
        read = readReads()
        urgent = readUrgent()
        const stored = readEntries().slice(-MAX_ENTRIES)
        entries = stored.filter((entry) => exists(entry.id) && !(isPinned(entry) && isArchived(entry.id)))
        if (entries.length !== stored.length) persist()
        trace('boot', undefined, `rows=${entries.length} urgent=${urgent.size}`)
        publish()
        const disposers = []
        try {
          disposers.push(ctx.uiSession.sessionStatus.subscribe(sync))
        } catch (error) {
          console.error(LOG, 'session status subscribe failed', error)
        }
        try {
          disposers.push(ctx.sessions.list.subscribe(sync))
        } catch (error) {
          console.error(LOG, 'session list subscribe failed', error)
        }
        // Archiving happens in the sidebar and pushes no session event, so the
        // archive set has to be watched on its own or the row would sit in the
        // queue until something unrelated redrew it.
        try {
          const workspaceList = ctx.workspaces?.list
          if (typeof workspaceList?.subscribe === 'function') disposers.push(workspaceList.subscribe(sync))
        } catch (error) {
          console.error(LOG, 'workspace subscribe failed', error)
        }
        // Following the visible session keeps the "row settles when the user
        // looks away" rule exact: the hand-off is recorded the moment the view
        // switches, not whenever the next poll happens to land.
        try {
          const current = ctx.uiSession?.current
          if (typeof current?.subscribe === 'function') disposers.push(current.subscribe(() => sync()))
        } catch (error) {
          console.error(LOG, 'current session subscribe failed', error)
        }
        sync()
        // Status pushes are the primary source; the poll only guarantees the
        // queue still converges if a push is dropped or the subscription lands
        // after the edge it was meant to observe.
        const poll = setInterval(sync, 1500)
        return () => {
          clearInterval(poll)
          for (const dispose of disposers) dispose()
        }
      }

      /** Forget one interrupted session (the user opened it or resumed it). */
      const clearInterrupted = (id) => {
        const before = interrupted.length
        interrupted = interrupted.filter((item) => item.id !== id)
        if (interrupted.length === before) return false
        persistInterrupted()
        publish()
        return true
      }

      return {
        start,
        dismiss,
        queue,
        markUrgent,
        unmarkUrgent,
        toggleUrgent,
        isUrgent,
        isAreaUrgent,
        isAreaMarked,
        toggleArea,
        clearInterrupted,
        getInterrupted: () => snapshot.interrupted,
        isQueued: (id) => entries.some((entry) => entry.id === id && entry.kind === 'manual'),
        subscribe: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        getSnapshot: () => snapshot,
      }
    }

    function titleOf(snapshot, id) {
      const row = snapshot.byId[id]
      const title = row?.displayTitle ?? row?.title
      return typeof title === 'string' && title !== '' ? title : id
    }

    const EMPTY_STATUS = new Map()

    function createQueueArea(store, sessions, uiSession, t) {
      return function QueueArea() {
        const subscribeQueue = React.useCallback(
          (listener) => store.subscribe(listener),
          [],
        )
        const state = React.useSyncExternalStore(subscribeQueue, store.getSnapshot)
        const entries = state.entries ?? []
        const subscribeList = React.useCallback(
          (listener) => sessions.list.subscribe(listener),
          [],
        )
        const snapshot = React.useSyncExternalStore(
          subscribeList,
          () => sessions.list.getSnapshot(),
        )
        // The row of the session on screen is marked, so the queue shows where
        // the user currently is instead of hiding it.
        const subscribeCurrent = React.useCallback((listener) => {
          const subscribe = uiSession?.current?.subscribe
          return typeof subscribe === 'function' ? subscribe(listener) : () => {}
        }, [])
        const currentKey = React.useSyncExternalStore(
          subscribeCurrent,
          () => uiSession?.current?.getSnapshot?.()?.key,
        )

        // Each counter drops its list open on hover; a short grace period lets
        // the pointer travel from the counter down into the panel.
        const [menu, setMenu] = React.useState(null)
        const [anchor, setAnchor] = React.useState({ right: 0, top: 0 })
        // The header sits inside a containment box, so a panel rendered there
        // is painted below the tab strip and the transcript: the pointer would
        // hit those instead. The list goes into a portal on <body> instead.
        const pillNodes = React.useRef({})
        // The list is portalled to <body>, so it is not a descendant of this
        // component: keep our own handle on it instead of querying the
        // document, which would also find another view's list.
        const panelNode = React.useRef(null)
        // Mirrors `menu` synchronously: pointer events arrive in bursts, and a
        // state that only settles on the next render would let the same move
        // open or close the list many times over.
        const menuRef = React.useRef(null)
        // Set only by a deliberate dismissal (Esc, picking a row). Leaving the
        // pill must never latch: coming straight back has to reopen.
        const latched = React.useRef(null)
        // Live values, so a hover can be refused before anything is drawn.
        const values = React.useRef({})
        // Hit testing is generous vertically (the counter's own box is only
        // 20px tall inside a 28px row, so the few pixels above and below it
        // must count as "on the counter") and exact horizontally, so moving
        // across the pair never grabs the neighbour by accident.
        const covers = (node, x, y, padX, padY) => {
          if (node === null || node === undefined || typeof node.getBoundingClientRect !== 'function') return false
          const rect = node.getBoundingClientRect()
          if (rect.width === 0 && rect.height === 0) return false
          return x >= rect.left - padX && x <= rect.right + padX
            && y >= rect.top - padY && y <= rect.bottom + padY
        }
        // The list hangs below its counter: it may claim slack on three sides,
        // but never above itself, or it would swallow the header row and stop
        // the pointer from ever reaching the neighbouring counter.
        const onPanel = (x, y) => {
          const node = panelNode.current
          if (node === null || node === undefined || typeof node.getBoundingClientRect !== 'function') return false
          const rect = node.getBoundingClientRect()
          if (rect.width === 0 && rect.height === 0) return false
          return x >= rect.left - 10 && x <= rect.right + 10
            && y >= rect.top - 1 && y <= rect.bottom + 12
        }
        const insidePanel = (node) => {
          const panel = panelNode.current
          if (panel === null || node === null || node === undefined) return false
          return typeof panel.contains === 'function' && panel.contains(node)
        }
        const openAt = (kind) => {
          // 待处理 is a plain readout: those sessions are already on the
          // header's standing row, so its counter has no list to open.
          if (kind === 'pending') return
          // A counter reading 0 has nothing to list: hovering it stays inert.
          if ((values.current[kind] ?? 0) <= 0) return
          const node = pillNodes.current[kind]
          if (node === null || node === undefined || typeof node.getBoundingClientRect !== 'function') return
          const rect = node.getBoundingClientRect()
          if (rect.width === 0 && rect.height === 0) return
          // A hair of overlap keeps the pointer from ever crossing bare space
          // on its way from the pill into the list.
          // Anchored by the right edge: the counters live near the window's
          // right side, so a left-aligned menu would be clipped there.
          setAnchor({ right: Math.max(8, Math.round(window.innerWidth - rect.right)), top: Math.round(rect.bottom) - 1 })
          if (menuRef.current === kind) return
          menuRef.current = kind
          trace('menu', kind, 'open')
          setMenu(kind)
        }
        const closeMenu = (reason) => {
          const closing = menuRef.current
          if (closing === null) return
          menuRef.current = null
          if (reason !== 'pointer-out') latched.current = closing
          trace('menu', closing, `close:${reason}`)
          setMenu(null)
        }
        // Openness follows one thing only: where the pointer is. Hovering a
        // pill opens its list, the list keeps itself open while the pointer is
        // on it, and moving to another pill hands over in the same frame —
        // enter/leave edges are never trusted, because the very act of closing
        // one list can swallow the edge that would have opened the next.
        React.useEffect(() => {
          const onMove = (event) => {
            const x = event?.clientX
            const y = event?.clientY
            if (typeof x !== 'number' || typeof y !== 'number') return
            const hovered = ['working', 'recover', 'inspect'].find((kind) => covers(pillNodes.current[kind], x, y, 0, 6))
            if (menuRef.current !== null) {
              // Wider margin on the way out than on the way in: a pointer
              // grazing the border must not chatter the list open and shut.
              if (onPanel(x, y)) return
              if (covers(pillNodes.current[menuRef.current], x, y, 6, 10)) return
              if (hovered === undefined) { closeMenu('pointer-out'); return }
              latched.current = null
              openAt(hovered)
              return
            }
            if (hovered === undefined) { latched.current = null; return }
            if (latched.current === hovered) return
            latched.current = null
            openAt(hovered)
          }
          const onKey = (event) => { if (event?.key === 'Escape') closeMenu('escape') }
          const onResize = () => closeMenu('resize')
          const onBlur = () => closeMenu('window-blur')
          // No scroll listener on purpose: the transcript scrolls on its own
          // while a turn streams, and scrolling inside the list would count
          // too. Anything that fires a scroll event would slam a panel the
          // pointer is still sitting on. The panel is repositioned from the
          // pill's live rectangle on every render, so it cannot drift off.
          window.addEventListener('mousemove', onMove, true)
          window.addEventListener('keydown', onKey)
          window.addEventListener('resize', onResize)
          window.addEventListener('blur', onBlur)
          return () => {
            window.removeEventListener('mousemove', onMove, true)
            window.removeEventListener('keydown', onKey)
            window.removeEventListener('resize', onResize)
            window.removeEventListener('blur', onBlur)
          }
        }, [])

        // Live status feeds the standing counters, so the pair of numbers is
        // current even while the queue itself is empty.
        const subscribeStatus = React.useCallback((listener) => {
          const subscribe = uiSession?.sessionStatus?.subscribe
          return typeof subscribe === 'function' ? subscribe(listener) : () => {}
        }, [])
        const status = React.useSyncExternalStore(
          subscribeStatus,
          () => uiSession?.sessionStatus?.getSnapshot?.() ?? EMPTY_STATUS,
        )
        const inspect = React.useSyncExternalStore(alarmStore.subscribe, alarmStore.get)
        const inspectItems = (inspect.sessions ?? []).filter(item => item !== null && typeof item.id === 'string')
        // The list refreshes every few seconds; without a freeze a row being
        // read would jump or vanish. Order and membership are captured when the
        // menu opens, while the text itself keeps updating.
        const frozenInspect = React.useRef(null)
        React.useEffect(() => {
          if (menu !== 'inspect') {
            frozenInspect.current = null
            return
          }
          if (frozenInspect.current !== null) return
          const byId = new Map()
          for (const item of inspectItems) byId.set(item.id, item)
          frozenInspect.current = { order: inspectItems.map((item) => item.id), byId }
        }, [menu, inspectItems])
        const [, bumpClock] = React.useState(0)
        const clockOn = menu === 'inspect'
        React.useEffect(() => {
          if (!clockOn) return undefined
          const timer = setInterval(() => bumpClock((count) => count + 1), 1000)
          return () => clearInterval(timer)
        }, [clockOn])
        const shownInspect = frozenInspect.current === null
          ? inspectItems
          : frozenInspect.current.order
            .map((id) => inspectItems.find((item) => item.id === id) ?? frozenInspect.current.byId.get(id))
            .filter((item) => item !== undefined)
        // The counter is the only proof the sweep is alive, so it shows every
        // judged session; colour is reserved for the ones that look wrong.
        const inspectBand = inspectItems.some(item => item.band === 'low') ? 'low'
          : inspectItems.some(item => item.band === 'suspect') ? 'suspect' : null
        const runningById = new Map()
        for (const item of inspect.running ?? []) {
          if (item !== null && typeof item?.id === 'string') runningById.set(item.id, item)
        }
        const workingItems = []
        for (const [id, row] of status) {
          if (row?.running !== true) continue
          const listed = snapshot.byId[id]
          if (listed !== undefined && listed.subagent !== null && listed.subagent !== undefined) continue
          const run = runningById.get(id)
          const minutes = typeof run?.minutes === 'number' ? run.minutes : null
          workingItems.push({
            id,
            title: titleOf(snapshot, id),
            minutes,
            subtitle: minutes === null
              ? undefined
              : minutes >= 1
                ? fill(t('work.minutes'), { n: minutes })
                : t('work.under'),
          })
        }
        const pendingItems = entries.map((entry) => ({
          id: entry.id,
          title: titleOf(snapshot, entry.id),
        }))
        // Sessions whose turn was cut off by the app closing: they belong to
        // nobody's "working" list any more, but they still need a look.
        const recoverItems = (state.interrupted ?? []).map((item) => ({
          id: item.id,
          title: titleOf(snapshot, item.id),
        }))
        const itemsOf = (kind) => (kind === 'working'
          ? workingItems
          : kind === 'recover' ? recoverItems
            : kind === 'inspect' ? shownInspect : pendingItems)

        // Relative time for the last judging round; the host clock is the
        // reference so a skewed client clock cannot say "in 3 minutes".
        const agoText = (at) => {
          const now = typeof inspect.now === 'number' ? inspect.now : Date.now()
          const seconds = Math.max(0, Math.round((now - at) / 1000))
          if (seconds < 60) return t('inspect.agoNow')
          const minutes = Math.round(seconds / 60)
          if (minutes < 60) return fill(t('inspect.agoMinutes'), { n: minutes })
          const hours = Math.round(minutes / 60)
          if (hours < 24) return fill(t('inspect.agoHours'), { n: hours })
          return fill(t('inspect.agoDays'), { n: Math.round(hours / 24) })
        }

        const listOf = (kind) => {
          const items = itemsOf(kind)
          if (items.length === 0) {
            return h('div', { className: 'tqMenuItem', 'data-empty': 'true' }, t('count.empty'))
          }
          if (kind === 'inspect') {
            return items.map((item) => h('button', {
              key: item.id,
              type: 'button',
              className: 'tqAlarmItem',
              role: 'menuitem',
              'data-session': item.id,
              'data-band': item.band,
              title: [item.summary, item.evidence].filter(Boolean).join('\n'),
              onClick: () => {
                closeMenu('row')
                void store.open({ id: item.id })
              },
            },
            h('span', { className: 'tqAlarmHead' },
              h('span', { className: 'tqAlarmTitle' }, titleOf(snapshot, item.id) || item.title || item.id),
              Number.isFinite(item.score)
                ? h('span', { className: 'tqAlarmScore' }, fill(t('inspect.score'), { n: item.score }))
                : null),
            item.summary ? h('span', { className: 'tqAlarmSummary' }, item.summary) : null,
            item.done ? h('span', { className: 'tqAlarmLine' },
              h('span', { className: 'tqAlarmKey' }, t('inspect.done')),
              h('span', { className: 'tqAlarmText' }, item.done)) : null,
            item.doing ? h('span', { className: 'tqAlarmLine' },
              h('span', { className: 'tqAlarmKey' }, t('inspect.doing')),
              h('span', { className: 'tqAlarmText' }, item.doing)) : null,
            (() => {
              const parts = []
              if (item.judgedAt > 0) parts.push(fill(t('inspect.judged'), { ago: agoText(item.judgedAt) }))
              if (item.judgements > 0) parts.push(fill(t('inspect.times'), { n: item.judgements }))
              if (typeof item.nextAt === 'number') {
                const remain = item.nextAt - Date.now()
                parts.push(remain <= 0
                  ? t('inspect.nextNow')
                  : remain < 60_000
                    ? fill(t('inspect.nextSeconds'), { n: Math.max(1, Math.ceil(remain / 1000)) })
                    : fill(t('inspect.nextMinutes'), { n: Math.ceil(remain / 60_000) }))
              }
              return parts.length > 0 ? h('span', { className: 'tqAlarmMeta' }, parts.join(' · ')) : null
            })()))
          }
          if (items.some((item) => item.subtitle !== undefined)) {
            return items.map((item) => h('button', {
              key: item.id,
              type: 'button',
              className: 'tqMenuItem tqMenuItemStacked',
              role: 'menuitem',
              'data-session': item.id,
              title: item.title,
              onClick: () => {
                closeMenu('row')
                void store.open({ id: item.id })
              },
            },
            h('span', { className: 'tqMenuItemTitle' }, item.title),
            item.subtitle ? h('span', { className: 'tqMenuItemSub' }, item.subtitle) : null))
          }
          return items.map((item) => h('button', {
            key: item.id,
            type: 'button',
            className: 'tqMenuItem',
            role: 'menuitem',
            title: item.title,
            'data-session': item.id,
            onClick: () => {
              closeMenu('row')
              void store.open({ id: item.id })
            },
          }, item.title))
        }

        // Leaving the pill for the list is not leaving: the list closes the
        // instant the pointer goes anywhere else.
        const counter = (kind, label, value, band) => {
          const readout = kind === 'pending'
          return h('span', {
          key: kind,
          className: 'tqCountWrap',
          'data-band': band,
          onBlur: (event) => {
            const next = event?.relatedTarget
            // Focusing a row in the list is not leaving the counter; closing
            // here would unmount the row before its click could land.
            if (insidePanel(next)) return
            if (next !== null && next !== undefined && event.currentTarget.contains?.(next) !== false) return
            closeMenu('blur')
          },
        }, readout ? h('span', {
          className: 'tqCount',
          ref: (node) => { pillNodes.current[kind] = node },
          'data-count': kind,
        }, label, h('span', { className: 'tqNum' }, String(value))) : h('button', {
          type: 'button',
          className: 'tqCount',
          ref: (node) => { pillNodes.current[kind] = node },
          'data-count': kind,
          'data-open': menu === kind ? 'true' : undefined,
          'aria-haspopup': 'menu',
          'aria-expanded': menu === kind ? 'true' : 'false',
          onFocus: () => openAt(kind),
        }, label, h('span', { className: 'tqNum' }, String(value))))
        }

        values.current = {
          pending: pendingItems.length,
          working: workingItems.length,
          recover: recoverItems.length,
          inspect: inspectItems.length,
        }
        // A list whose counter just dropped to zero is taken away too.
        React.useEffect(() => {
          if (menu === null) return
          if ((values.current[menu] ?? 0) > 0) return
          closeMenu('zero')
        })
        const counts = h('span', {
          className: 'tqCounts',
          'data-turn-queue-counts': '',
        },
        counter('pending', t('count.pending'), pendingItems.length),
        counter('working', t('count.working'), workingItems.length),
        recoverItems.length > 0 ? counter('recover', t('count.recover'), recoverItems.length) : null,
        inspectItems.length > 0 ? counter('inspect', t('count.inspect'), inspectItems.length, inspectBand) : null)

        // Keep the list glued to its pill even if the counters shift while the
        // list is up (a digit appears in the queue, the title grows, ...).
        let spot = anchor
        if (menu !== null) {
          const pill = pillNodes.current[menu]
          if (pill !== null && pill !== undefined && typeof pill.getBoundingClientRect === 'function') {
            const rect = pill.getBoundingClientRect()
            if (rect.width !== 0 || rect.height !== 0) {
              spot = { right: Math.max(8, Math.round(window.innerWidth - rect.right)), top: Math.round(rect.bottom) - 1 }
            }
          }
        }
        const menuNode = menu === null ? null : ReactDOM.createPortal(h('div', {
          className: 'tqMenu',
          'data-turn-queue-menu': '',
          ref: (node) => { panelNode.current = node },
          role: 'menu',
          style: {
            right: `${spot.right}px`,
            top: `${spot.top}px`,
            // Use whatever room is left below the pill; only scroll once the
            // list genuinely runs past the bottom of the window.
            maxHeight: `${Math.max(200, Math.round((Number(window.innerHeight) || 800) - spot.top - 12))}px`,
          },
        }, listOf(menu)), document.body)

        // Nothing queued means no strip: the counters stay on their own.
        if (entries.length === 0) return [null, counts, menuNode]
        const cells = []
        // Urgent rows are pinned above the strip and do not use up the five
        // ordinary slots; the rest keep the usual cap.
        const pinnedCount = entries.filter((entry) => store.isUrgent(entry.id)).length
        const count = pinnedCount + Math.min(VISIBLE, entries.length - pinnedCount)
        for (let index = 0; index < count; index += 1) {
          const entry = entries[index]
          const label = titleOf(snapshot, entry.id)
          cells.push(h('button', {
            key: entryKey(entry.id, entry.token),
            type: 'button',
            className: 'tqCard',
            title: label,
            'data-session': entry.id,
            'data-kind': entry.kind,
            'data-waiting': entry.kind === 'waiting' ? 'true' : undefined,
            'data-manual': entry.kind === 'manual' ? 'true' : undefined,
            'data-urgent': store.isUrgent(entry.id) ? 'true' : undefined,
            'data-parked': entry.parked === true ? 'true' : undefined,
            'data-current': entry.id === currentKey ? 'true' : undefined,
            // A left click opens the session; a right click opens it AND
            // takes the row out, so the sidebar marks it as read (no green
            // dot) the same way a visit would.
            onClick: () => { void store.open(entry) },
            onContextMenu: (event) => {
              event.preventDefault()
              store.open(entry)
              store.dismiss(entry)
            },
          }, label))
        }
        return [h('div', { className: 'tqFrame', 'data-turn-queue': '' }, cells), counts, menuNode]
      }
    }

    return {
      // 'uiSession.sessionStatus' is its own service in DSH 0.3: injecting the
      // parent 'uiSession' alone makes every read throw "cannot get property
      // without inject", which takes the whole header strip down.
      inject: ['slots', 'sessions', 'uiSession', 'uiSession.sessionStatus', 'contextMenus', 'locale', 'workspaces'],
      apply(ctx) {
        const t = typeof ctx.locale?.bind === 'function'
          ? ctx.locale.bind(NS)
          : (key) => DICTS.zh[key] ?? key
        ctx.effect(() => ctx.locale?.register?.(NS, DICTS), 'turn-queue: dictionaries')
        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.plugin = '@local/turn-queue'
          style.textContent = CSS
          document.head.appendChild(style)
          return () => { style.remove() }
        }, 'turn-queue: stylesheet')

        /** Scroll the sidebar roster to the row of the session that just opened. */
        const revealInSidebar = (id) => {
          if (typeof document === 'undefined') return
          const selector = `[data-row-key="session:${id}"]`
          const attempt = (tries) => {
            const row = document.querySelector(selector)
            if (row !== null) {
              row.scrollIntoView({ block: 'center' })
              return
            }
            if (tries > 0) setTimeout(() => attempt(tries - 1), 150)
          }
          attempt(10)
        }

        const store = createQueueStore(ctx)
        store.open = (entry) => {
          // Opening only switches the view: the row keeps its place while the
          // user is in that session and moves to the tail when they leave it.
          try {
            const workspace = ctx.get('uiWorkspace')
            workspace?.openSession?.(entry.id)
          } catch (error) {
            console.error(LOG, 'openSession failed', error)
          }
          revealInSidebar(entry.id)
          if (store.clearInterrupted(entry.id)) trace('resume', entry.id, 'opened')
        }
        ctx.effect(() => store.start(), 'turn-queue: queue syncing')

        ctx.slots.inject('contextMenu.icon', function* () {
          yield ctx.slots.register({
            name: 'contextMenu.icon',
            key: 'workspace.queue',
          }, IconQueue)
          // The urgent action must not wear the queue icon. A pin would read
          // as "pinned to the top", so it takes the warning triangle instead:
          // the mark is about importance, not about where the row sits.
          yield ctx.slots.register({
            name: 'contextMenu.icon',
            key: 'workspace.urgent',
          }, IconUrgent)
        })

        // Sidebar right-click: queue a session by hand, or take it back out.
        // The action resolves live, so the label flips with the current state.
        ctx.effect(() => {
          const service = ctx.get?.('contextMenus') ?? ctx.contextMenus
          if (service === undefined || service === null || typeof service.register !== 'function') {
            console.error(LOG, 'context menu service unavailable; right-click action off')
            return undefined
          }
          return service.register({
            id: 'turn-queue.queue-session',
            target: 'session',
            order: 50,
            resolve: ({ sessionId }) => [...(store.isAreaUrgent(sessionId) ? [] : [{
              id: 'urgent',
              label: store.isUrgent(sessionId) ? t('menu.urgentOff') : t('menu.urgent'),
              icon: { key: 'workspace.urgent' },
              run: () => { store.toggleUrgent(sessionId) },
            }]), {
              id: 'queue',
              label: t('menu.queue'),
              icon: { key: 'workspace.queue' },
              run: () => { store.queue(sessionId) },
            }],
          })
        }, 'turn-queue: sidebar menu action')

        // Folder-level shortcut: marking a whole workspace urgent beats doing
        // it session by session for a project the user already knows matters.
        ctx.effect(() => {
          const service = ctx.get?.('contextMenus') ?? ctx.contextMenus
          if (service === undefined || service === null || typeof service.register !== 'function') return undefined
          return service.register({
            id: 'turn-queue.urgent-workspace',
            target: 'workspace',
            order: 50,
            resolve: ({ workspaceId }) => (String(workspaceId ?? '') === '' ? [] : [{
              id: 'urgent-area',
              label: store.isAreaMarked(workspaceId) ? t('menu.areaUrgentOff') : t('menu.areaUrgent'),
              icon: { key: 'workspace.urgent' },
              run: () => { store.toggleArea(workspaceId) },
            }]),
          })
        }, 'turn-queue: workspace menu action')

        ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: '@local/turn-queue',
          order: -1000,
        }, createQueueArea(store, ctx.sessions, ctx.uiSession, t)))


        const INSPECT_SETTINGS_URL = '/api/turn-queue/inspect-settings'
        const EMPTY_CATALOG = { status: 'idle', value: null, error: null }
        const minutesOf = (value) => Math.round((Number(value) || 0) / 6_000) / 10
        const wireOf = (form) => ({
          enabled: form.enabled === true,
          startAfterMs: Math.max(0, Math.round((Number(form.startMinutes) || 0) * 60_000)),
          // A zero would mean "judge on every tick"; one minute is the floor.
          intervalMs: Math.max(60_000, Math.round((Number(form.intervalMinutes) || 0) * 60_000)),
          lowBelow: Math.max(0, Math.min(100, Math.round(Number(form.lowBelow) || 0))),
          suspectBelow: Math.max(0, Math.min(100, Math.round(Number(form.suspectBelow) || 0))),
          provider: String(form.provider || ''),
          model: String(form.model || ''),
          promptSystem: String(form.promptSystem || ''),
          promptScoring: String(form.promptScoring || ''),
        })

        function InspectorSection({ catalog }) {
          const [form, setForm] = React.useState(null)
          const [promptDefaults, setPromptDefaults] = React.useState({})
          const [note, setNote] = React.useState('')
          const [busy, setBusy] = React.useState(false)
          const store = catalog?.store
          const subscribeCatalog = React.useCallback(
            (listener) => (store ? store.subscribe(listener) : () => {}),
            [store],
          )
          const readCatalog = React.useCallback(
            () => (store ? store.getSnapshot() : EMPTY_CATALOG),
            [store],
          )
          const catalogState = React.useSyncExternalStore(subscribeCatalog, readCatalog, readCatalog)

          React.useEffect(() => {
            let alive = true
            fetch(INSPECT_SETTINGS_URL, { headers: { accept: 'application/json' } })
              .then((res) => (res.ok ? res.json() : Promise.reject(new Error('HTTP ' + res.status))))
              .then((data) => {
                if (!alive) return
                setForm({
                  enabled: data.enabled !== false,
                  startMinutes: minutesOf(data.startAfterMs),
                  intervalMinutes: minutesOf(data.intervalMs),
                  lowBelow: data.lowBelow,
                  suspectBelow: data.suspectBelow,
                  provider: data.provider,
                  model: data.model,
                  promptSystem: data.promptSystem ?? '',
                  promptScoring: data.promptScoring ?? '',
                })
                setPromptDefaults(data.promptDefaults ?? {})
              })
              .catch((error) => { if (alive) setNote(String(error?.message ?? error)) })
            return () => { alive = false }
          }, [])

          React.useEffect(() => {
            try { void catalog?.load?.() } catch { /* the catalog may be offline */ }
          }, [catalog])

          const groups = Array.isArray(catalogState?.value?.groups) ? catalogState.value.groups : []
          const providers = groups.map((group) => ({ id: group.id, name: group.name ?? group.id }))
          const provider = form?.provider ?? ''
          const models = (groups.find((group) => group.id === provider)?.models) ?? []

          // Switching channel leaves the old model behind; once the new list
          // arrives, fall back to its first entry instead of saving an empty id.
          React.useEffect(() => {
            if (form === null || models.length === 0) return
            if (models.some((model) => model.id === form.model)) return
            setForm((prev) => (prev === null ? prev : { ...prev, model: models[0].id }))
          }, [models, form?.model])

          const patch = (fields) => setForm((prev) => ({ ...prev, ...fields }))
          const save = async () => {
            if (form === null || busy) return
            setBusy(true)
            setNote('')
            try {
              const res = await fetch(INSPECT_SETTINGS_URL, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(wireOf(form)),
              })
              if (!res.ok) throw new Error('HTTP ' + res.status)
              setNote(t('settings.saved'))
            } catch (error) {
              setNote(String(error?.message ?? error))
            } finally {
              setBusy(false)
            }
          }

          if (form === null) {
            return h('div', { className: 'tqSet' }, note.length > 0 ? note : t('settings.loading'))
          }

          const number = (key, step) => h('input', {
            className: 'tqSetInput',
            type: 'number',
            step,
            value: form[key],
            onChange: (event) => patch({ [key]: event.target.value }),
          })
          const optionsOf = (list, current) => {
            const seen = new Set()
            const options = []
            for (const item of list) {
              const id = String(item?.id ?? '')
              if (id.length === 0 || seen.has(id)) continue
              seen.add(id)
              options.push({ value: id, label: String(item?.name ?? item?.id ?? id) })
            }
            if (current.length > 0 && !seen.has(current)) options.unshift({ value: current, label: current })
            return options
          }
          const picker = (key, list, onPick) => h('select', {
            className: 'tqSetSelect',
            value: form[key] ?? '',
            onChange: (event) => onPick(event.target.value),
          }, optionsOf(list, String(form[key] ?? '')).map((option) =>
            h('option', { key: option.value, value: option.value }, option.label)))
          const row = (label, control) => h('div', { className: 'tqSetRow' },
            h('span', { className: 'tqSetLabel' }, label), control)

          return h('div', { className: 'tqSet' },
            h('div', { className: 'tqSetRow' },
              h('label', {
                className: 'tqSetLabel',
                htmlFor: 'tq-inspector-enabled',
              }, t('settings.enabled')),
              h('input', {
                id: 'tq-inspector-enabled',
                type: 'checkbox',
                checked: form.enabled === true,
                onChange: (event) => patch({ enabled: event.target.checked }),
              })),
            row(t('settings.start'), number('startMinutes', '1')),
            row(t('settings.interval'), number('intervalMinutes', '1')),
            row(t('settings.low'), number('lowBelow', '1')),
            row(t('settings.suspect'), number('suspectBelow', '1')),
            row(t('settings.provider'), picker('provider', providers, (value) => patch({ provider: value, model: '' }))),
            row(t('settings.model'), picker('model', models, (value) => patch({ model: value }))),
            h('div', { className: 'tqSetPromptHead' },
              h('span', { className: 'tqSetPromptLabel' }, t('settings.promptSystem')),
              h('button', {
                type: 'button',
                className: 'tqSetReset',
                onClick: () => patch({ promptSystem: promptDefaults.system ?? '' }),
              }, t('settings.reset'))),
            h('textarea', {
              className: 'tqSetPrompt',
              value: form.promptSystem ?? '',
              onChange: (event) => patch({ promptSystem: event.target.value }),
            }),
            h('div', { className: 'tqSetPromptHead' },
              h('span', { className: 'tqSetPromptLabel' }, t('settings.promptScoring')),
              h('button', {
                type: 'button',
                className: 'tqSetReset',
                onClick: () => patch({ promptScoring: promptDefaults.scoring ?? '' }),
              }, t('settings.reset'))),
            h('textarea', {
              className: 'tqSetPrompt',
              value: form.promptScoring ?? '',
              onChange: (event) => patch({ promptScoring: event.target.value }),
            }),
            h('div', { className: 'tqSetActions' },
              h('button', {
                type: 'button',
                className: 'tqSetSave',
                disabled: busy,
                onClick: () => { void save() },
              }, t('settings.save')),
              note.length > 0 ? h('span', { className: 'tqSetNote' }, note) : null))
        }

        try {
          ctx.inject(['modelDirectories'], (scope) => {
            const catalog = scope.modelDirectories?.catalog ?? null
            scope.slots.inject('settings.section', () => scope.slots.register({
              name: 'settings.section',
              id: 'turn-queue-inspector',
              order: 62,
              label: () => t('settings.nav'),
              locale: NS,
            }, (props) => h(InspectorSection, { ...props, catalog })))
          })
        } catch (error) {
          console.error(LOG, 'inspector settings section failed to register', error)
        }

        console.log(LOG, 'queue slot registered')
      },
    }
  },
})
