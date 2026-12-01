#!/usr/bin/env node
/**
 * Offline checks for the Session Highlight client half.
 *
 * Part 1 runs the real client.js inside a vm sandbox with a stubbed module
 * loader and a minimal DOM (createElement / head.appendChild), then asserts the
 * stylesheet it appends carries the three rules and is taken out on teardown.
 *
 * Part 2 is a contract check against the shipped sidebar bundle inside the
 * desktop app.asar. The selectors only keep working while
 * @deepseek-ai/dsh-client-ui-workspace emits `data-row-key="session:<id>"` and
 * `aria-selected` on the row it renders; if a DSH update drops either, this
 * fails instead of silently leaving the sidebar unhighlighted. Skipped with a
 * notice when the app is not at the default path.
 */
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'client.js'), 'utf8')
const PLUGIN_ID = '@local/session-highlight'
const ROW_SELECTOR = '[role="treeitem"][data-row-key^="session:"][aria-selected="true"]'
const APP_ASAR = '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar'
const SIDEBAR_BUNDLE = '/dsh/node_modules/@deepseek-ai/dsh-client-ui-workspace/lib/client.js'

let failures = 0
function check(name, condition, detail) {
  if (condition) {
    console.log(`ok   ${name}`)
    return
  }
  failures += 1
  console.log(`FAIL ${name}${detail === undefined ? '' : `\n     ${detail}`}`)
}

function makeDocument() {
  const head = {
    children: [],
    appendChild(node) {
      head.children.push(node)
      node.parentNode = head
    },
    removeChild(node) {
      const index = head.children.indexOf(node)
      if (index >= 0) head.children.splice(index, 1)
      node.parentNode = undefined
    },
  }
  return {
    head,
    createElement(tag) {
      return {
        tag,
        dataset: {},
        textContent: '',
        remove() {
          if (this.parentNode) this.parentNode.removeChild(this)
        },
      }
    },
  }
}

function loadClientHalf() {
  let definition
  const document = makeDocument()
  const sandbox = {
    window: { __ModuleLoader__: { load(value) { definition = value } } },
    document,
  }
  vm.runInNewContext(SOURCE, sandbox, { filename: 'client.js' })
  return { definition, document }
}

function runApply(definition) {
  const disposers = []
  const ctx = {
    effect(fn, label) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
  }
  const half = definition.factory()
  half.apply(ctx)
  return { half, disposers }
}

// ---------------------------------------------------------------- part 1
const { definition, document } = loadClientHalf()
check('client half registers itself', definition !== undefined)
check('module id', definition?.id === PLUGIN_ID, definition?.id)

const { half, disposers } = runApply(definition)
check('no service dependencies', Array.isArray(half.inject) && half.inject.length === 0)

const styles = document.head.children.filter((node) => node.tag === 'style')
check('one stylesheet appended', styles.length === 1, `got ${styles.length}`)
const style = styles[0]
check('stylesheet is tagged as ours', style?.dataset.plugin === PLUGIN_ID, style?.dataset.plugin)

const css = style?.textContent ?? ''
check('selected row selector present', css.includes(ROW_SELECTOR))
check('plate falls back to rgba before color-mix', /rgba\(65, 118, 230, 0\.18\)[\s\S]*color-mix\(/.test(css))
check('plate uses the theme accent', css.includes('var(--dsw-alias-link)'))
check('accent bar on the left edge', css.includes('box-shadow: inset 3px 0 0 0 var(--dsw-alias-link)'))
check('selected row reacts to hover', css.includes(`${ROW_SELECTOR}:hover`))
check('title takes the accent colour', css.includes(`${ROW_SELECTOR} > span:nth-child(2)`))
check('title is emphasised', css.includes('font-weight: 600'))
check('nothing but a stylesheet is injected', document.head.children.length === 1)

disposers.forEach((dispose) => dispose())
check('teardown removes the stylesheet', document.head.children.length === 0)

// ---------------------------------------------------------------- part 2
function readAsarFile(asarPath, entryPath) {
  const fd = fs.openSync(asarPath, 'r')
  try {
    const head = Buffer.alloc(16)
    fs.readSync(fd, head, 0, 16, 0)
    const headerSize = head.readUInt32LE(4)
    const jsonSize = head.readUInt32LE(12)
    const json = Buffer.alloc(jsonSize)
    fs.readSync(fd, json, 0, jsonSize, 16)
    const header = JSON.parse(json.toString('utf8'))
    let node = { files: header.files }
    for (const part of entryPath.split('/').filter(Boolean)) {
      if (!node.files || !node.files[part]) return undefined
      node = node.files[part]
    }
    if (!node.offset) return undefined
    const size = Number(node.size)
    const out = Buffer.alloc(size)
    fs.readSync(fd, out, 0, size, 8 + headerSize + Number(node.offset))
    return out.toString('utf8')
  } finally {
    fs.closeSync(fd)
  }
}

if (!fs.existsSync(APP_ASAR)) {
  console.log(`skip sidebar contract: app.asar not at ${APP_ASAR}`)
} else {
  const bundle = readAsarFile(APP_ASAR, SIDEBAR_BUNDLE)
  if (bundle === undefined) {
    console.log('skip sidebar contract: sidebar bundle not found in app.asar')
  } else {
    check('row still carries aria-selected', bundle.includes('"aria-selected": selected'))
    check('session rows still keyed as session:<id>', bundle.includes('"data-row-key": `session:${'))
    // The title colour rule reaches the title through `> span:nth-child(2)`, so
    // the row must keep rendering the leading slot span before the title span.
    const rowStart = bundle.indexOf('"data-row-key": `session:${')
    const rowBlock = rowStart < 0 ? '' : bundle.slice(rowStart, rowStart + 9000)
    const slotAt = rowBlock.indexOf('Rows_module_css_default.slot')
    const titleAt = rowBlock.indexOf('Rows_module_css_default.title')
    // Only the title span itself may sit between the two class references, so
    // the slot span is first and the title span second.
    const spansBetween = (rowBlock.slice(slotAt, titleAt).match(/jsx\)\("span"/g) || []).length
    check(
      'title is still the second span of the row',
      slotAt >= 0 && titleAt > slotAt && spansBetween === 1,
      `slot@${slotAt} title@${titleAt} spansBetween=${spansBetween}`,
    )
    check(
      'shipped selected state still reuses the hover colour',
      /sessionRow\.JoiKIa_selected\{background-color:var\(--dsw-alias-interactive-bg-hover\)\}/.test(bundle)
        || /\.JoiKIa_sessionRow\.JoiKIa_selected\{background-color:var\(--dsw-alias-interactive-bg-hover\)\}/.test(bundle),
    )
  }
}

console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)