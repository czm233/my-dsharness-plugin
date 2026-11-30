import test from 'node:test'
import assert from 'node:assert/strict'

/** Browser stubs: the module registers itself through window.__ModuleLoader__ at import time. */
const loaded = []
globalThis.window = { __ModuleLoader__: { load: (definition) => { loaded.push(definition) } } }
globalThis.document = {
  createElement: () => ({ dataset: {}, textContent: '', remove() {} }),
  head: { appendChild() {} },
}

await import('../client.js')

const React = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
  useEffect: () => {},
  useRef: (value) => ({ current: value }),
}

test('client registers one turn-tail row under the plugin id', () => {
  assert.equal(loaded.length, 1)
  assert.equal(loaded[0].id, '@local/mistake-note')
  const plugin = loaded[0].factory(() => React)
  const slots = []
  const ctx = {
    get: () => undefined,
    effect: (run) => run(),
    locale: { register() {} },
    slots: {
      inject: (_name, run) => run(),
      register: (spec, component) => { slots.push({ spec, component }); return {} },
    },
  }
  plugin.apply(ctx)
  assert.deepEqual(plugin.inject, ['slots', 'locale'])
  assert.equal(slots.length, 1)
  assert.equal(slots[0].spec.name, 'conversation.chat.turnTail')
  assert.equal(slots[0].spec.id, '@local/mistake-note')
  assert.equal(typeof slots[0].component, 'function')
})