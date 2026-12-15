// 在「模拟 DSH 宿主」的环境里加载插件的 lib/index.js，确认它不会整条 import 失败。
// DSH 把 @deepseek-ai/* 内联进 app.asar，磁盘插件运行时用 require(esm) 从 asar 里取；
// 本脚本把整个 @deepseek-ai 作用域从 asar 抽成真目录（保留原结构），把插件的
// node_modules 软链到旁边，再以该目录为 cwd 加载 index.js。
//
// 用法：node scripts/verify-host-load.mjs [--keep]
// 只读 DSH 安装包，不修改任何 DSH 文件；临时目录用完即删，--keep 保留以便排查。
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const pluginRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const asar = '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar'
const keep = process.argv.includes('--keep')
const entry = join(pluginRoot, 'lib/index.js')

if (!existsSync(asar)) {
  console.log(`skip: ${asar} not found (not a desktop install?)`)
  process.exit(0)
}

const work = mkdtempSync(join(process.env.TMPDIR || '/tmp', 'dsh-host-load-'))
const out = join(work, 'node_modules')
let failed = false

try {
  mkdirSync(out, { recursive: true })
  const pnm = join(pluginRoot, 'node_modules')
  const hasDeps = ['pngjs', 'undici', 'playwright-core'].every((name) => existsSync(join(pnm, name)))
  if (hasDeps) {
    for (const name of ['pngjs', 'undici', 'playwright-core']) symlinkSync(join(pnm, name), join(out, name))
  }

  // 从 app.asar 抽出 @deepseek-ai 作用域（保留原目录结构）
  const extractor = join(work, 'extract.cjs')
  writeFileSync(
    extractor,
    [
      'const fs = require("node:fs"), path = require("node:path")',
      `const fd = fs.openSync(${JSON.stringify(asar)}, "r")`,
      'const b = Buffer.alloc(16); fs.readSync(fd, b, 0, 16, 0)',
      'const jsonSize = b.readUInt32LE(12); const base = 16 + jsonSize',
      'const js = Buffer.alloc(jsonSize); fs.readSync(fd, js, 0, jsonSize, 16)',
      'const idx = JSON.parse(js.toString("utf8"))',
      'const get = (p) => p.split("/").filter(Boolean).reduce((n, s) => n.files[s], idx)',
      `const out = ${JSON.stringify(out)}`,
      '// 逐级建目录：上层可能是软链，不能用 recursive',
      'function mkdirs(dir) {',
      '  const parent = path.dirname(dir)',
      '  if (parent !== dir && !fs.existsSync(parent)) mkdirs(parent)',
      '  if (!fs.existsSync(dir)) fs.mkdirSync(dir)',
      '}',
      'function walk(node, rel) {',
      '  for (const [k, v] of Object.entries(node.files || {})) {',
      '    const rp = rel ? rel + "/" + k : k',
      '    if (v.files) { mkdirs(path.join(out, rp)); walk(v, rp); continue }',
      '    if (v.link || typeof v.offset !== "string") continue',
      '    mkdirs(path.dirname(path.join(out, rp)))',
      '    const buf = Buffer.alloc(v.size + 64); fs.readSync(fd, buf, 0, buf.length, base + parseInt(v.offset))',
      '    fs.writeFileSync(path.join(out, rp), buf.subarray(0, v.size))',
      '  }',
      '}',
      'walk(get("/dsh/node_modules/@deepseek-ai"), "@deepseek-ai")',
    ].join('\n'),
  )
  execFileSync(process.execPath, ['--no-warnings', extractor], { stdio: ['ignore', 'ignore', 'inherit'] })

  const probe = hasDeps ? join(work, 'probe.mjs') : join(work, 'resolve-only.mjs')
  writeFileSync(
    probe,
    hasDeps
      ? [
          'import { createRequire } from "node:module"',
          'const require = createRequire(import.meta.url)',
          '// 模拟宿主的 require(esm)：defineTool 必须来自 asar 内联的 dsh-tools',
          'const dshTools = require(require.resolve("@deepseek-ai/dsh-tools"))',
          'globalThis.__probeDefineTool = dshTools.defineTool',
          `await import(${JSON.stringify(entry)})`,
          'console.log("loaded: defineTool =", typeof globalThis.__probeDefineTool)',
        ].join('\n')
      : [
          'import { createRequire } from "node:module"',
          'const require = createRequire(import.meta.url)',
          'const p = require.resolve("@deepseek-ai/dsh-tools")',
          'console.log("dsh-tools resolves to:", p.includes("app.asar") ? "app.asar (内联)" : p)',
          'console.log("note: plugin node_modules missing, only checked dsh-tools resolution")',
        ].join('\n'),
  )
  console.log(execFileSync(process.execPath, ['--no-warnings', probe], { cwd: work, encoding: 'utf8' }).trim())
} catch (error) {
  failed = true
  const text = String(error.stderr || error.stdout || error.message)
  console.log('FAIL:', text.split('\n').find((line) => line.trim()) || '')
  console.log('  → 插件会整条 import 失败，DSH 里表现为该插件不激活')
} finally {
  if (keep) console.log('kept:', work)
  else rmSync(work, { recursive: true, force: true })
}

process.exitCode = failed ? 1 : 0