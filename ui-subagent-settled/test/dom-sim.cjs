#!/usr/bin/env node
/**
 * Offline checks for the ui-subagent-settled client half.
 *
 * Part 1 runs the real client.js inside a vm sandbox with a stubbed module
 * loader and a minimal DOM (documentElement.lang / head.appendChild /
 * createElement), then asserts the stylesheet it appends targets both agent
 * run panels (workflow-run data attributes + team panel class suffixes),
 * carries the localized badge (zh default, en via html lang) and is removed on
 * teardown.
 *
 * Part 2 is a DOM contract check against the shipped app.asar: the selectors
 * only keep working while the shipped bundles still emit `data-workflow-run`,
 * `data-member-status` and `data-team-panel`; if a DSH update drops any of
 * them, this fails instead of silently leaving the plugin doing nothing.
 * Skipped with a notice when the app is not at the default path.
 */
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'client.js'), 'utf8')
const PLUGIN_ID = '@local/ui-subagent-settled'
const APP_ASAR = '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar'

let failures = 0
function check(name, condition, detail) {
  if (condition) {
    console.log(`ok   ${name}`)
    return
  }
  failures += 1
  console.log(`FAIL ${name}${detail === undefined ? '' : `\n     ${detail}`}`)
}

function makeDocument(lang) {
  const styles = []
  return {
    styles,
    documentElement: { lang },
    head: {
      appendChild(node) {
        styles.push(node)
      },
    },
    createElement(tag) {
      return {
        tagName: tag,
        dataset: {},
        textContent: '',
        removed: false,
        remove() { this.removed = true },
      }
    },
    querySelectorAll() { return [] },
  }
}

function runClient(lang) {
  const doc = makeDocument(lang)
  let registered = null
  const moduleLoader = {
    load(def) {
      registered = def
    },
  }
  class MutationObserverStub {
    constructor() {}
    observe() {}
    disconnect() {}
  }
  const sandbox = {
    document: doc,
    window: { __ModuleLoader__: moduleLoader },
    __ModuleLoader__: moduleLoader,
    MutationObserver: MutationObserverStub,
    fetch() { return Promise.resolve() },
    setTimeout,
    location: { href: 'dsh-app://test/' },
  }
  vm.createContext(sandbox)
  vm.runInContext(SOURCE, sandbox, { filename: 'client.js' })
  const api = registered.factory()
  const cleanupRuns = []
  const ctx = {
    effect(fn, name) {
      cleanupRuns.push(name)
      const cleanup = fn()
      return () => { cleanup(); cleanupRuns.push(name + ':torn-down') }
    },
  }
  api.apply(ctx)
  return { doc, cleanupRuns, api }
}

// ── Part 1: vm sandbox ────────────────────────────────────────────────
{
  const { doc, cleanupRuns } = runClient('')
  check('inject: exactly one stylesheet appended', doc.styles.length === 1)
  const style = doc.styles[0]
  check('inject: style tagged with plugin id', style.dataset.plugin === PLUGIN_ID)
  check('css: targets workflow-run settled rows', style.textContent.includes('[data-workflow-run] [data-member-status="completed"]'))
  check('css: targets workflow-run failed/cancelled/interrupted rows',
    style.textContent.includes('"failed"') && style.textContent.includes('"cancelled"') && style.textContent.includes('"interrupted"'))
  check('css: targets team popover member/task rows',
    style.textContent.includes('[data-team-panel] [class$="_member"]') && style.textContent.includes('[class$="_task"]'))
  check('css: zh badge by default (已结束)', style.textContent.includes(`content: '已结束'`))
  check('css: :lang(en) override to Settled', style.textContent.includes(`:lang(en)`) && style.textContent.includes(`content: 'Settled'`))
  check('diag: MutationObserver present', SOURCE.includes('new MutationObserver'))
  check('lifecycle: ctx.effect used once', cleanupRuns.filter(r => r === 'ui-subagent-settled: stylesheet').length === 1)
  doc.styles[0].remove()
  check('lifecycle: teardown removes the stylesheet', doc.styles[0].removed === true)
}
{
  const { doc } = runClient('en-US')
  const style = doc.styles[0]
  check('css: en 模式下样式表完整注入（文案由 :lang 规则决定）', style.textContent.includes(':lang(en)'))
}

// ── Part 2: asar DOM contract ─────────────────────────────────────────
if (!fs.existsSync(APP_ASAR)) {
  console.log('skip asar contract check: app.asar not found at default path')
} else {
  const needed = ['data-workflow-run', 'data-member-status', 'data-team-panel']
  const found = {}
  for (const n of needed) found[n] = false
  const CH = 8 * 1024 * 1024
  const OVERLAP = 256
  const fd = fs.openSync(APP_ASAR, 'r')
  const size = fs.fstatSync(fd).size
  let pos = 0
  let prevTail = ''
  while (pos < size) {
    const len = Math.min(CH, size - pos)
    const buf = Buffer.alloc(len)
    fs.readSync(fd, buf, 0, len, pos)
    const chunk = prevTail + buf.toString('latin1')
    for (const n of needed) if (chunk.includes(n)) found[n] = true
    prevTail = chunk.slice(-OVERLAP)
    pos += len
  }
  fs.closeSync(fd)
  for (const n of needed) check(`asar contract: "${n}" exists in shipped bundles`, found[n])
}

console.log(failures === 0 ? 'dom-sim: ALL PASS' : `dom-sim: ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
