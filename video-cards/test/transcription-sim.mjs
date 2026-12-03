// 门禁：转写配置、切片、渠道降级、返回解析。
// 纯离线，不碰网络、不需要 API Key。退出码非 0 即失败。

import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'video-cards-test-'))
process.env.HOME = home

const {
  DEFAULT_PROVIDERS, activeProviders, maskKey, normalizeConfig, publicConfig, readConfig, writeConfig,
} = await import('../config.js')
const {
  LIMITS, callProvider, callProviders, parseProviderResponse, planChunks,
} = await import('../transcribe.js')

let passed = 0
function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log('ok', name)
  } catch (error) {
    console.error('FAIL', name)
    throw error
  }
}

check('默认关闭且渠道顺序固定', () => {
  const cfg = readConfig()
  assert.equal(cfg.enabled, false)
  assert.equal(cfg.autoTranscribe, true)
  assert.deepEqual(cfg.providers.map((provider) => provider.id), DEFAULT_PROVIDERS.map((provider) => provider.id))
  assert.equal(cfg.providers[0].apiKey, '')
})

check('默认只自动转写 1 条', () => {
  assert.equal(normalizeConfig({}).maxVideos, 1)
})

check('数值越界回落到合法区间', () => {
  const cfg = normalizeConfig({ maxVideos: 99, maxChars: 10, language: 'xx' })
  assert.equal(cfg.maxVideos, 10)
  assert.equal(cfg.maxChars, 1000)
  assert.equal(cfg.language, 'auto')
})

check('写配置后 Key 落盘，空 Key 不覆盖旧值', () => {
  writeConfig({ enabled: true, providers: [{ id: 'siliconflow', apiKey: 'sk-test-1234' }] })
  let cfg = readConfig()
  assert.equal(cfg.enabled, true)
  assert.equal(cfg.providers[0].apiKey, 'sk-test-1234')
  assert.equal(cfg.providers[0].baseUrl, 'https://api.siliconflow.cn/v1')

  writeConfig({ providers: [{ id: 'siliconflow', model: 'FunAudioLLM/SenseVoiceSmall', apiKey: '' }] })
  cfg = readConfig()
  assert.equal(cfg.providers[0].apiKey, 'sk-test-1234')
  assert.equal(cfg.providers[0].model, 'FunAudioLLM/SenseVoiceSmall')

  const stat = statSync(join(home, '.dsh', 'storages', 'video-cards.json'))
  assert.equal(stat.mode & 0o777, 0o600)
  assert.match(readFileSync(join(home, '.dsh', 'storages', 'video-cards.json'), 'utf8'), /sk-test-1234/)
})

check('局部写渠道不打乱顺序', () => {
  writeConfig({ providers: [
    { id: 'siliconflow', enabled: true },
    { id: 'deepinfra', enabled: true },
    { id: 'custom', enabled: false },
  ] })
  writeConfig({ providers: [{ id: 'custom', enabled: true }] })
  const cfg = readConfig()
  assert.deepEqual(cfg.providers.map((provider) => provider.id), ['siliconflow', 'deepinfra', 'custom'])
  writeConfig({ providers: [{ id: 'custom', enabled: false }] })
})

check('公开配置不泄露明文 Key', () => {
  const pub = publicConfig(readConfig())
  assert.equal(pub.providers[0].apiKey, undefined)
  assert.equal(pub.providers[0].hasKey, true)
  assert.equal(pub.providers[0].keyHint, '••••1234')
  assert.equal(maskKey(''), '')
  assert.equal(maskKey('abcde'), '••••bcde')
})

check('只选启用且配好 Key 的渠道', () => {
  const cfg = normalizeConfig({
    providers: [
      { id: 'siliconflow', enabled: true, apiKey: 'a', baseUrl: 'https://a/v1', model: 'm' },
      { id: 'deepinfra', enabled: true, apiKey: '', baseUrl: 'https://b/v1', model: 'm' },
      { id: 'custom', enabled: false, apiKey: 'c', baseUrl: 'https://c/v1', model: 'm' },
    ],
  })
  assert.deepEqual(activeProviders(cfg).map((provider) => provider.id), ['siliconflow'])
})

check('platform + id 能拼出视频页链接', async () => {
  const { platformUrl } = await import('../index.js')
  assert.equal(platformUrl('bilibili', 'BV1iHHL6fEbd'), 'https://www.bilibili.com/video/BV1iHHL6fEbd')
  assert.equal(platformUrl('youtube', '3rlc2IUiSk0'), 'https://www.youtube.com/watch?v=3rlc2IUiSk0')
  assert.equal(platformUrl('unknown', 'x'), '')
})

check('切片数量按时长与体积取大者', () => {
  assert.equal(planChunks(0, 0), 1)
  assert.equal(planChunks(30 * 60, 10 * 1024 * 1024), 1)
  assert.equal(planChunks(LIMITS.chunkSec + 1, 0), 2)
  assert.equal(planChunks(0, LIMITS.chunkBytes + 1), 2)
  assert.equal(planChunks(3 * 3600, 0), 4)
})

check('返回解析兼容 text / transcript / Deepgram', () => {
  assert.equal(parseProviderResponse({ text: ' 你好 ' }), '你好')
  assert.equal(parseProviderResponse({ transcript: 'hi' }), 'hi')
  assert.equal(parseProviderResponse({ results: { channels: [{ alternatives: [{ transcript: 'yo' }] }] } }), 'yo')
  assert.equal(parseProviderResponse({}), '')
  assert.equal(parseProviderResponse(null), '')
})

check('渠道失败自动降级到下一个', async () => {
  const seen = []
  const fakeFetch = async (url) => {
    seen.push(url)
    if (url.includes('bad.example')) {
      return new Response(JSON.stringify({ error: 'nope' }), { status: 500 })
    }
    return new Response(JSON.stringify({ text: '转写结果' }), { status: 200 })
  }
  const providers = [
    { id: 'a', label: 'A', baseUrl: 'https://bad.example/v1', model: 'm', apiKey: 'k', timeoutSec: 30, sendLanguage: false },
    { id: 'b', label: 'B', baseUrl: 'https://good.example/v1', model: 'm', apiKey: 'k2', timeoutSec: 30, sendLanguage: false },
  ]
  const result = await callProviders([Buffer.from('fake')], providers, { language: 'auto', fetchImpl: fakeFetch })
  assert.equal(result.text, '转写结果')
  assert.equal(result.provider, 'b')
  assert.equal(seen.length, 2)
  assert.equal(result.attempts.length, 1)
})

check('全部渠道失败时报聚合错误', async () => {
  const fakeFetch = async () => new Response(JSON.stringify({ error: 'bad key' }), { status: 401 })
  await assert.rejects(
    () => callProviders([Buffer.from('x')], [{
      id: 'a', label: 'A', baseUrl: 'https://a.example/v1', model: 'm', apiKey: 'k', timeoutSec: 30,
    }], { fetchImpl: fakeFetch }),
    /全部转写渠道失败.*401/,
  )
})

check('单个渠道：HTTP 错误带响应片段，鉴权头正确', async () => {
  let auth = ''
  const fakeFetch = async (_url, init) => {
    auth = init.headers.authorization
    return new Response(JSON.stringify({ error: 'invalid key' }), { status: 401 })
  }
  await assert.rejects(
    () => callProvider({ baseUrl: 'https://a.example/v1', model: 'm', apiKey: 'sk-x', timeoutSec: 30 }, Buffer.from('x'), 'auto', { fetchImpl: fakeFetch }),
    /HTTP 401.*invalid key/,
  )
  assert.equal(auth, 'Bearer sk-x')
})

check('空文本视为失败，触发降级', async () => {
  const fakeFetch = async () => new Response(JSON.stringify({ text: '   ' }), { status: 200 })
  await assert.rejects(
    () => callProvider({ baseUrl: 'https://a.example/v1', model: 'm', apiKey: 'k', timeoutSec: 30 }, Buffer.from('x'), 'auto', { fetchImpl: fakeFetch }),
    /返回文本为空/,
  )
})

check('连接测试允许静音样本返回空文本', async () => {
  const fakeFetch = async () => new Response(JSON.stringify({ text: '' }), { status: 200 })
  const text = await callProvider(
    { baseUrl: 'https://a.example/v1', model: 'm', apiKey: 'k', timeoutSec: 30 },
    Buffer.from('x'), 'auto', { fetchImpl: fakeFetch, allowEmpty: true },
  )
  assert.equal(text, '')
})

rmSync(home, { recursive: true, force: true })
console.log(`\n${passed} checks passed`)