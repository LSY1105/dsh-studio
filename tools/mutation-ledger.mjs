// 变异负控：把 F1/F2 的修法改坏，看新测试会不会变红。
// 用法：node docs/REQ-2026-002/evidence/mutation-ledger.mjs
// 做法：备份 → 改坏 → 跑测试 → 还原 → 再跑一次确认绿。
import { readFileSync, writeFileSync, copyFileSync, rmSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
/** 仓库根：从脚本所在目录往上找带 package.json + src/host 的那层（脚本放哪儿都能跑）。 */
function findRoot(start) {
  let dir = start
  for (let i = 0; i < 8; i += 1) {
    if (existsSync(resolve(dir, 'package.json')) && existsSync(resolve(dir, 'src', 'host'))) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  throw new Error(`没找到仓库根（从 ${start} 往上找 package.json + src/host）`)
}
const root = findRoot(here)
const files = {
  ledger: resolve(root, 'src/host/dispatch-deadlock.js'),
  observability: resolve(root, 'src/host/dispatch-observability.js'),
}
const backups = {}
for (const [key, path] of Object.entries(files)) {
  backups[key] = `${path}.mutbak`
  copyFileSync(path, backups[key])
}

function runTests() {
  try {
    execFileSync(
      process.execPath,
      ['--test', 'tests/dispatch-ledger.test.mjs', 'tests/dispatch-deadlock.test.mjs'],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    )
    return { ok: true, out: '' }
  } catch (error) {
    const out = `${error.stdout ?? ''}\n${error.stderr ?? ''}`
    return { ok: false, out }
  }
}

const mutations = [
  {
    name: 'M1：markDispatch 不再继承账本（还原 F1 前的行为）',
    apply: () => {
      const text = readFileSync(files.ledger, 'utf8')
      const broken = text.replace(
        'if (next[key] === undefined && prior[key] !== undefined) next[key] = prior[key]',
        'void key',
      )
      if (broken === text) throw new Error('M1 没找到替换点')
      writeFileSync(files.ledger, broken)
    },
  },
  {
    name: 'M2：累计账本每轮清零（还原 F2 前的窗口口径）',
    apply: () => {
      const text = readFileSync(files.observability, 'utf8')
      const broken = text.replace('rounds: num(prior.rounds) + 1,', 'rounds: 1,')
      if (broken === text) throw new Error('M2 没找到替换点')
      writeFileSync(files.observability, broken)
    },
  },
]

const results = []
try {
  for (const mutation of mutations) {
    mutation.apply()
    const result = runTests()
    const failing = [...result.out.matchAll(/^not ok \d+ - (.+)$/gm)].map(match => match[1])
    results.push({ name: mutation.name, red: !result.ok, failing })
    for (const backup of Object.values(backups)) copyFileSync(backup, backup.replace('.mutbak', ''))
  }
} finally {
  for (const backup of Object.values(backups)) rmSync(backup, { force: true })
}

const after = runTests()
console.log(JSON.stringify({ results, restoredGreen: after.ok }, null, 2))
if (results.some(item => !item.red) || !after.ok) {
  console.error('负控失败：改坏实现后测试没有变红，或还原后不绿')
  process.exit(1)
}
console.log('负控通过：两个变异都让测试变红，还原后全绿')
