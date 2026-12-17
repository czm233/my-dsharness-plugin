// Contract gate: loads the real client.js with a minimal module loader and
// checks the slot seat, order and the composer geometry the bar shares with
// the goal / queue strips. Exit code alone decides pass/fail.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const failures = []
const check = (name, ok, detail = '') => {
  if (!ok) failures.push(name + (detail ? ' :: ' + detail : ''))
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok || !detail ? '' : ' :: ' + detail))
}

const styles = []
const document = {
  head: { appendChild: (node) => styles.push(node) },
  createElement: () => ({ id: '', dataset: {}, textContent: '', remove() {} }),
  addEventListener: () => {},
  removeEventListener: () => {},
  body: {},
}
globalThis.document = document
globalThis.window = { __ModuleLoader__: { load: (entry) => { globalThis.__entry = entry } } }

const React = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  Fragment: Symbol('fragment'),
  useState: (value) => [value, () => {}],
  useEffect: () => {},
  useLayoutEffect: () => {},
  useCallback: (fn) => fn,
  useRef: () => ({ current: null }),
}

new Function('window', 'require', readFileSync(path.join(root, 'client.js'), 'utf8'))(
  globalThis.window,
  (id) => {
    if (id === 'react') return React
    if (id === 'react-dom') return { createPortal: (node) => node }
    throw new Error('unexpected require: ' + id)
  },
)

const registrations = []
let registeredLocale = null
const ctx = {
  effect: (fn) => { fn() },
  locale: {
    register: (ns, dicts) => { registeredLocale = { ns, dicts }; return () => {} },
    bind: () => (key) => key,
  },
  slots: {
    inject: (_name, fn) => fn(),
    register: (options, Component) => {
      registrations.push({ options, Component })
      return () => {}
    },
  },
  sessions: { binding: () => undefined },
}

const entry = globalThis.__entry.factory((id) => {
  if (id === 'react') return React
  if (id === 'react-dom') return { createPortal: (node) => node }
  throw new Error('unexpected require: ' + id)
})
check('factory exposes the slots/locale/sessions services', ['slots', 'locale', 'sessions'].every((name) => entry.inject.includes(name)))
entry.apply(ctx)

const dock = registrations.find((item) => item.options.name === 'conversation.input.dock')
check('registers one conversation.input.dock seat', registrations.length === 1 && !!dock)
check('seat id is last-instruction', dock?.options.id === 'last-instruction', String(dock?.options.id))
check('seat sits below the queue strip (order 30)', dock?.options.order === 30, String(dock?.options.order))
check('locale dictionaries are registered', registeredLocale?.ns === 'lastInstruction' && !!registeredLocale.dicts.zh && !!registeredLocale.dicts.en)
check('one stylesheet is injected', styles.length === 1 && styles[0].id === '@local/last-instruction/dock.css')
const css = styles[0]?.textContent ?? ''
check('bar is 36px tall like the goal strip', css.includes('height: 36px'))
check('bar shares the composer card width', css.includes('--dsh-composer-card-max-width') && css.includes('--dsh-composer-side-clearance'))
check('text is one line with an ellipsis', css.includes('text-overflow: ellipsis') && css.includes('white-space: nowrap'))
check('popover is fixed and scrollable', css.includes('position: fixed') && css.includes('overflow: auto'))

console.log(failures.length === 0 ? 'ALL GREEN' : failures.length + ' FAILED')
process.exit(failures.length === 0 ? 0 : 1)
