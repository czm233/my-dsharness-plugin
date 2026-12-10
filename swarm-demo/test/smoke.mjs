// 冒烟：起预览 + 控制服务，验证 /swarm/state 和文件改动后的版本号自增。
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
process.env.SWARM_CONTROL_PORT ||= '10452'
const { startDemo, startControlServer, CONTROL_PORT, sessions } = await import('../index.js')

const dir = await mkdtemp(join(tmpdir(), 'swarm-smoke-'))
await writeFile(join(dir, 'index.html'), '<!doctype html><title>t</title><h1>hello</h1><p>world</p>')
await startControlServer()
const r = await startDemo({ dir, open: false })
const again = await startDemo({ dir, open: false })
console.log('demo url', r.url)

const state = async () => (await fetch(`http://127.0.0.1:${CONTROL_PORT}/swarm/state?sid=${r.sid}`)).json()
const s1 = await state()
console.log('state1', s1)

await new Promise(res => setTimeout(res, 300))
await writeFile(join(dir, 'index.html'), '<!doctype html><title>t</title><h1>hello</h1><p>world 2</p>')
await new Promise(res => setTimeout(res, 900))
const s2 = await state()
console.log('state2', s2)

const page = await fetch(r.url)
console.log('preview http', page.status, (await page.text()).includes('hello'))

const cleanUrl = !String(r.url).includes('?') && !String(r.url).includes('__swarm')
const reusedOk = again.sid === r.sid && again.url === r.url && again.reused === true
const ok = s1.active === true && s1.version === 1 && s2.version >= 2 && page.status === 200 && cleanUrl && reusedOk
console.log('cleanUrl', cleanUrl, 'reused', reusedOk)
for (const s of sessions.values()) { s.watcher?.close(); s.server?.close() }
await rm(dir, { recursive: true, force: true })
console.log(ok ? 'SMOKE PASS' : 'SMOKE FAIL')
process.exit(ok ? 0 : 1)
