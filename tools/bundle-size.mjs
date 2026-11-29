#!/usr/bin/env node
/**
 * 前端产物体积归因：把 dist/client.js 的每个字节还原到「它来自哪个源文件」。
 *
 * 为什么需要它：单文件 IIFE 只剩 70 kB 余量时，「加 UI 之前先知道哪块最胖」比凭感觉删代码有用。
 * 做法：用 sourcemap 的 mappings 把生成代码切成片段，每个片段归属到 sources 里的一项，
 * 再按来源聚合（包 / 仓库目录 / 具体文件），按字节降序打印。
 *
 *   node tools/bundle-size.mjs                 # 现构建一份带 sourcemap 的产物再分析（不动 dist/）
 *   node tools/bundle-size.mjs --map <file>    # 直接分析已有的 .map
 *   node tools/bundle-size.mjs --top 30        # 只看前 30 行
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..')
const WEB = join(REPO, 'web')

const argv = process.argv.slice(2)
const flag = name => {
  const at = argv.indexOf('--' + name)
  return at < 0 ? null : argv[at + 1] ?? ''
}
const TOP = Number(flag('top') ?? 25) || 25

// trace-mapping 只在 pnpm store 里，直接按 .pnpm 路径动态 import
const loadTrace = async () => {
  try { return await import("@jridgewell/trace-mapping") } catch { /* 走 pnpm store */ }
  const store = join(WEB, 'node_modules', '.pnpm')
  if (!existsSync(store)) return null
  const versions = readdirSync(store).filter(name => name.startsWith('@jridgewell+trace-mapping@'))
  if (versions.length === 0) return null
  const entry = join(store, versions[versions.length - 1], 'node_modules', '@jridgewell', 'trace-mapping', 'dist', 'trace-mapping.mjs')
  return existsSync(entry) ? await import(pathToFileURL(entry).href) : null
}

const trace = await loadTrace()
if (trace === null || trace === undefined) throw new Error('找不到 @jridgewell/trace-mapping（pnpm store 里没有？）')
let mapPath = flag('map')
let bundlePath = null
let tempDir = null
if (mapPath === null || mapPath === '') {
  tempDir = mkdtempSync(join(tmpdir(), 'studio-size-'))
  console.log('构建带 sourcemap 的产物（输出到临时目录，不动 dist/）…')
  execFileSync(process.execPath, [
    join(WEB, 'node_modules', 'vite', 'bin', 'vite.js'), 'build',
    '--sourcemap', '--outDir', tempDir, '--emptyOutDir',
  ], { cwd: WEB, stdio: 'inherit' })
  mapPath = join(tempDir, 'client.js.map')
  bundlePath = join(tempDir, 'client.js')
} else {
  bundlePath = mapPath.replace(/\.map$/, '')
}

const map = JSON.parse(readFileSync(mapPath, 'utf8'))
const generated = readFileSync(bundlePath, 'utf8')
const lineStarts = [0]
for (let index = 0; index < generated.length; index += 1) if (generated[index] === '\n') lineStarts.push(index + 1)
const offsetOf = (line, column) => (lineStarts[line] ?? generated.length) + column

/* decodedMappings 返回的是「按生成行分组」的片段：[genCol, srcIdx, srcLine, srcCol]，
   外层下标才是生成行号。按生成位置排序后再用相邻位置差算这一段的字节数。 */
const traceMap = new trace.TraceMap(map)
const decoded = trace.decodedMappings(traceMap)
const rows = []
for (let line = 0; line < decoded.length; line += 1) {
  for (const segment of decoded[line] ?? []) {
    const [genCol, srcIdx] = segment
    if (srcIdx === undefined || srcIdx === null) continue
    rows.push({ offset: offsetOf(line, genCol), srcIdx })
  }
}
rows.sort((a, b) => a.offset - b.offset)

const bySource = new Map()
for (let index = 0; index < rows.length; index += 1) {
  const current = rows[index]
  const follower = rows[index + 1]
  /* 按**字节**算：generated 是字符串，中文是 1 个 UTF-16 单元但 3 字节，用 length 会低估。 */
  const size = Buffer.byteLength(generated.slice(current.offset, follower === undefined ? generated.length : follower.offset))
  bySource.set(current.srcIdx, (bySource.get(current.srcIdx) ?? 0) + size)
}

const sources = (traceMap.sources ?? map.sources ?? []).map(source => String(source ?? "").replace(/^file:\/\/\//, ""))
const pretty = path => {
  if (typeof path !== "string" || path.length === 0) return "(未映射)"
  const insideRepo = relative(REPO, path)
  if (!insideRepo.startsWith('..')) return insideRepo.split('\\').join('/')
  const pnpm = path.indexOf('node_modules/')
  if (pnpm >= 0) {
    const tail = path.slice(pnpm + 'node_modules/'.length)
    const parts = tail.split('/')
    if (parts[0].startsWith('@')) return 'node_modules/' + parts.slice(0, 2).join('/')
    return 'node_modules/' + parts[0]
  }
  return path
}

const total = Buffer.byteLength(generated)
const grouped = new Map()
for (const [srcIdx, size] of bySource) {
  const name = pretty(sources[srcIdx])
  grouped.set(name, (grouped.get(name) ?? 0) + size)
}
const sorted = [...grouped].sort((a, b) => b[1] - a[1])
const kb = value => (value / 1024).toFixed(1) + ' kB'

console.log(`\n产物 ${bundlePath}: ${total} B（${kb(total)}）· 可归因 ${kb([...bySource.values()].reduce((a, b) => a + b, 0))}`)
console.log(`\n=== 按来源（前 ${TOP}）===`)
for (const [name, size] of sorted.slice(0, TOP)) {
  console.log(`${kb(size).padStart(10)}  ${(size / total * 100).toFixed(1).padStart(5)}%  ${name}`)
}

const buckets = { '仓库源码 web/src': 0, '仓库源码其它': 0, 'react/radix 等运行时': 0, '其它 npm 包': 0 }
for (const [name, size] of sorted) {
  if (name.startsWith('web/src')) buckets['仓库源码 web/src'] += size
  else if (name.startsWith('client.src.js') || name.startsWith('src/')) buckets['仓库源码其它'] += size
  else if (/^(node_modules\/(react|react-dom|scheduler)|node_modules\/@radix-ui)/.test(name)) buckets['react/radix 等运行时'] += size
  else buckets['其它 npm 包'] += size
}
console.log('\n=== 分桶 ===')
for (const [name, size] of Object.entries(buckets)) console.log(`${kb(size).padStart(10)}  ${(size / total * 100).toFixed(1).padStart(5)}%  ${name}`)

if (tempDir !== null) rmSync(tempDir, { recursive: true, force: true })
