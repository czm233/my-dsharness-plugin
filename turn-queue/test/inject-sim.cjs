#!/usr/bin/env node
// Guard against the 0.3 regression: `uiSession.sessionStatus` is a service of
// its own, so reading it while only `uiSession` is injected throws
// `cannot get property "sessionStatus" without inject` and takes the whole
// header strip down. The runtime never gets a chance to run, so this is a
// source-level check.
const fs = require('fs')
const path = require('path')

const source = fs.readFileSync(path.join(__dirname, '..', 'client.js'), 'utf8')

/** The plugin's own inject list: the last `inject: [...]` before `apply(ctx)`. */
function declaredInject() {
  const found = /return \{\s*(?:\/\/[^\n]*\n\s*)*inject: \[([^\]]*)\]/.exec(source)
  if (found === null) throw new Error('inject list not found')
  return found[1]
}

const inject = declaredInject()
const failures = []

/** Services a parent service does not hand out: each must be listed by full name. */
const nested = ['uiSession.sessionStatus']
for (const name of nested) {
  const [parent, child] = name.split('.')
  const read = new RegExp(`ctx\\.${parent}\\.${child}\\b`).test(source)
  if (!read) continue
  if (!inject.includes(`'${name}'`)) {
    failures.push(`reads ctx.${name} but inject lacks '${name}'`)
  }
}

if (failures.length > 0) {
  console.error('inject-sim: FAIL')
  for (const line of failures) console.error('  ' + line)
  process.exit(1)
}
console.log('inject-sim: ok')