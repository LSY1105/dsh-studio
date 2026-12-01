/* 扫描「只写不读」的配置项：defaultConfig() 里声明的每个叶子键，
 * 在宿主代码里到底有没有人读它（domain.js 的默认值/清洗、web 面板的表单、index.js 的 applyConfig/publicConfig 不算）。
 *
 * 用法：node tools/config-read-audit.mjs [--json]
 * 输出：按「读点数量」升序，读点 0 的就是摆设开关。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
const { defaultConfig } = await import(new URL('../src/host/domain.js', import.meta.url))

const walk = (object, prefix = [], out = []) => {
  for (const [key, value] of Object.entries(object ?? {})) {
    const path = [...prefix, key]
    const isPlain = value !== null && typeof value === 'object' && !Array.isArray(value)
    if (isPlain) walk(value, path, out)
    else out.push(path.join('.'))
  }
  return out
}

const collect = (dir, filter, out = []) => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      if (name === 'node_modules' || name === 'dist' || name === '.git') continue
      collect(full, filter, out)
    } else if (filter(name)) out.push(full)
  }
  return out
}

/* 参与判定的源码：宿主半边 + 浏览器侧手写模块。生成物（legacy.js / client.js / dist）不算。 */
const files = [
  join(ROOT, 'index.js'),
  ...collect(join(ROOT, 'src', 'host'), name => name.endsWith('.js')),
  ...collect(join(ROOT, 'web', 'src', 'studio'), name => name.endsWith('.js') && name !== 'legacy.js'),
]
const texts = new Map(files.map(file => [relative(ROOT, file), readFileSync(file, 'utf8')]))

/* 「写」的地方：默认值/清洗/合并与面板表单 —— 出现在这些文件里的键名不算读点。 */
const WRITERS = new Set(['src\\host\\domain.js', 'src\\host\\store.js', 'index.js'])
const isWriteLine = (file, line) => {
  // 只认「写配置」的那几个形态；别再拿单词 DEFAULT 一刀切（会把 defaultEnv 这种读点也过滤掉）
  if (/applyConfig|publicConfig|defaultConfig\(|mergeConfig|sanitize[A-Z]/.test(line)) return true
  if (file.includes('panels') || file.includes('legacy.js')) return true
  return false
}

const rows = []
for (const path of walk(defaultConfig())) {
  const leaf = path.split('.').pop()
  const dotted = path.replace(/\./g, '\\.')
  const patterns = [new RegExp(`\.${leaf}\\b`), new RegExp(`${dotted}\\b`)]
  const reads = []
  for (const [file, text] of texts) {
    const lines = text.split(/\r?\n/)
    for (const [index, line] of lines.entries()) {
      if (!patterns.some(pattern => pattern.test(line))) continue
      if (isWriteLine(file.replace(/\\/g, '\\'), line)) continue
      if (/^\s*(\/\/|\*)/.test(line)) continue
      reads.push(`${file}:${index + 1}`)
    }
  }
  rows.push({ path, leaf, reads })
}

rows.sort((a, b) => a.reads.length - b.reads.length || a.path.localeCompare(b.path))
if (process.argv.includes('--json')) {
  console.log(JSON.stringify(rows, null, 1))
} else {
  const dead = rows.filter(row => row.reads.length === 0)
  console.log(`配置叶子键 ${rows.length} 个，其中「只写不读」${dead.length} 个：`)
  for (const row of dead) console.log('  · ' + row.path)
  console.log('\n读点最少的前 20 个：')
  for (const row of rows.slice(0, 20)) console.log(`  ${String(row.reads.length).padStart(3)}  ${row.path}${row.reads.length === 0 ? '' : '  ← ' + row.reads.slice(0, 2).join(', ')}`)
}
