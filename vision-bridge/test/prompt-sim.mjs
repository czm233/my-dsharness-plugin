/**
 * Vision Bridge prompt-settings gate.
 *
 * Covers the editable prompt defaults/normalization, the instruction builder,
 * and the real HTTP routes that read/write the stored prompts.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const firstHome = mkdtempSync(join(tmpdir(), 'vision-bridge-prompt-'))
process.env.HOME = firstHome

const configMod = await import('../lib/config.js')
const { buildInstruction } = await import('../lib/index.js')
const { makeRoutes } = await import('../lib/routes.js')

const { PROMPT_DEFAULTS, PROMPT_KEYS, normalizePrompts, normalizeStored, writeConfig, readConfig } = configMod

assert.equal(PROMPT_KEYS.length, 5, 'all five prompt fields are exposed')
for (const key of PROMPT_KEYS) {
  assert.equal(typeof PROMPT_DEFAULTS[key], 'string', key + ' has a default')
  assert.ok(PROMPT_DEFAULTS[key].trim().length > 0, key + ' default is non-empty')
}

const partial = normalizePrompts({ visionSystem: '  CUSTOM_VISION_SYSTEM  ' })
assert.equal(partial.visionSystem, 'CUSTOM_VISION_SYSTEM', 'a custom prompt keeps its text')
assert.equal(partial.fallback, PROMPT_DEFAULTS.fallback, 'other prompts stay on their defaults')
assert.equal(normalizePrompts({ fallback: '  ' }).fallback, PROMPT_DEFAULTS.fallback, 'a blank prompt falls back to default')
assert.equal(normalizePrompts(null).quiz, undefined, 'unknown output keys are not invented')

assert.equal(buildInstruction('', PROMPT_DEFAULTS), PROMPT_DEFAULTS.fallback, 'no question uses the fallback')
assert.equal(
  buildInstruction('图里有几个按钮？', PROMPT_DEFAULTS),
  PROMPT_DEFAULTS.question.replace('{{question}}', '图里有几个按钮？'),
  'a question is substituted into the template',
)
assert.equal(
  buildInstruction('这张图', { ...PROMPT_DEFAULTS, question: 'Q: {{question}}' }),
  'Q: 这张图',
  'a custom question template drives the instruction',
)

const stored = normalizeStored({ prompts: { question: 'CUSTOM_QUESTION {{question}}' } }, {})
assert.equal(stored.prompts.question, 'CUSTOM_QUESTION {{question}}')
assert.equal(stored.prompts.mainSection, PROMPT_DEFAULTS.mainSection)

const written = writeConfig({ provider: 'p', model: 'm', prompts: normalizePrompts({ visionSystem: 'WRITTEN_SYSTEM' }) }, {})
assert.equal(written.prompts.visionSystem, 'WRITTEN_SYSTEM', 'writeConfig persists custom prompts')
assert.equal(readConfig({}).prompts.visionSystem, 'WRITTEN_SYSTEM', 'readConfig reads custom prompts back')

/* ---- real routes over a temporary loopback server ---- */
process.env.HOME = mkdtempSync(join(tmpdir(), 'vision-bridge-prompt-routes-'))
const llm = {
  listProviders: () => [{ id: 'p' }],
  listModels: async () => [{ id: 'm', name: 'Model M', inputModalities: ['image'] }],
  resolveModelInfo: async () => ({ inputModalities: ['image'] }),
}
const routes = makeRoutes({ llm, base: {}, warn: () => {} })
const server = http.createServer(async (req, res) => {
  const path = new URL(req.url, 'http://127.0.0.1').pathname
  const route = routes.find((entry) => entry.kind === 'exact' && entry.path === path)
  if (!route) {
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{}')
    return
  }
  await route.handler(req, res)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const base = 'http://127.0.0.1:' + port

try {
  const state = await (await fetch(base + '/api/vision-bridge/state')).json()
  assert.equal(state.config.prompts.visionSystem, PROMPT_DEFAULTS.visionSystem, 'state exposes prompt values')
  assert.equal(state.promptDefaults.visionSystem, PROMPT_DEFAULTS.visionSystem, 'state exposes prompt defaults')

  const saved = await (await fetch(base + '/api/vision-bridge/config', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      provider: 'p', model: 'm', strategy: 'always', nativeModels: [],
      prompts: { ...PROMPT_DEFAULTS, visionSystem: 'ROUTE_SYSTEM_PROMPT', question: 'Q {{question}}' },
    }),
  })).json()
  assert.equal(saved.config.prompts.visionSystem, 'ROUTE_SYSTEM_PROMPT', 'route saves a custom prompt')
  assert.equal(saved.config.prompts.question, 'Q {{question}}', 'route saves a custom question template')

  const reread = await (await fetch(base + '/api/vision-bridge/state')).json()
  assert.equal(reread.config.prompts.visionSystem, 'ROUTE_SYSTEM_PROMPT', 'custom prompt persists across reads')

  const reset = await (await fetch(base + '/api/vision-bridge/config', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      provider: 'p', model: 'm', strategy: 'always', nativeModels: [],
      prompts: { ...saved.config.prompts, visionSystem: '' },
    }),
  })).json()
  assert.equal(reset.config.prompts.visionSystem, PROMPT_DEFAULTS.visionSystem, 'blank prompt resets to the default')

  const bad = await fetch(base + '/api/vision-bridge/config', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompts: { visionSystem: 42 } }),
  })
  assert.equal(bad.status, 400, 'non-string prompt is rejected')
} finally {
  await new Promise((resolve) => server.close(resolve))
  rmSync(firstHome, { recursive: true, force: true })
}

console.log('vision-bridge prompt checks passed')
