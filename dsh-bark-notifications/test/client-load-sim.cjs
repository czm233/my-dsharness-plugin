#!/usr/bin/env node
/**
 * Client-half check for the Bark bundle.
 *
 * 桌面客户端没有控制台，唯一能离线验证的是「这个 bundle 会不会被页面装起来、
 * 装进哪个槽、键对不对」。这里用真实的 client.js 跑一遍 loader，再拿假 ctx
 * 调 apply：槽位名或 key 写错时这一步就会红，不用等界面。
 */
const fs = require('node:fs')
const path = require('node:path')

let failures = 0
function check(name, condition) {
  if (condition) { console.log(`  ok   ${name}`); return }
  failures += 1
  console.log(`  FAIL ${name}`)
}

const loaded = []
global.window = {
  __ModuleLoader__: {
    load(entry) { loaded.push(entry) },
  },
}

// 只用到 createElement；组件本身不在这里渲染，hooks 不会被调用。
const React = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  useState: () => [false, () => {}],
  useEffect: () => {},
}

// 样式表 effect 在 apply 时就会跑，document 必须先在。
const styleNodes = []
global.document = {
  head: { appendChild(node) { styleNodes.push(node) } },
  createElement: () => ({ dataset: {}, textContent: '', remove() { this.removed = true } }),
}

const file = path.join(__dirname, '..', 'client.js')
require(file)

check('the bundle registers itself with the page loader', loaded.length === 1)
const entry = loaded[0] ?? {}
check('the module id is the package name', entry.id === 'dsh-bark-notifications')

const moduleExports = typeof entry.factory === 'function' ? entry.factory(() => React) : null
check('the factory returns the module', moduleExports !== null && typeof moduleExports === 'object')
check('the module declares its services', Array.isArray(moduleExports?.inject)
  && moduleExports.inject.includes('slots') && moduleExports.inject.includes('locale'))

const registrations = []
const effects = []
const dictionaries = []
const ctx = {
  effect(run, label) { const dispose = run(); effects.push({ label, dispose }); return dispose },
  locale: {
    bind: () => (key) => key,
    register(ns, dicts) { dictionaries.push({ ns, dicts }); return () => {} },
  },
  slots: {
    inject(name, factory) { check('the config slot exists under the expected name', name === 'plugins.row.config'); factory() },
    register(options, component) { registrations.push({ options, component }); return () => {} },
  },
}
moduleExports.apply(ctx)

check('one form is registered', registrations.length === 1)
const { options, component } = registrations[0] ?? {}
check('it hangs on the bark row', options?.name === 'plugins.row.config'
  && options?.key === 'dsh-bark-notifications#dsh-bark-notifications')
check('it carries its own locale namespace', options?.locale === 'bark')
check('the summary view stays empty', component({ view: 'summary', t: (k) => k }) === null)
check('the stylesheet is injected and cleaned up', effects.length === 2 && typeof effects[0].dispose === 'function')

check('the stylesheet node is attached to the page', styleNodes.length === 1
  && styleNodes[0].dataset.plugin === 'dsh-bark-notifications')
check('dictionaries are registered for zh and en', dictionaries.length === 1
  && Object.keys(dictionaries[0].dicts).join(',') === 'zh,en')

// 卸载必须把样式表摘掉，否则关掉插件后样式还留在页面上。
for (const dispose of effects.map((item) => item.dispose)) {
  try { dispose() } catch { /* one broken disposer must not hide the rest */ }
}
check('disposing removes the stylesheet', styleNodes[0].removed === true)

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall client checks passed')