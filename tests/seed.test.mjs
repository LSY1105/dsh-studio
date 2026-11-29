// 内置种子（seeds/）与种子包导出/导入。
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { loadSeedFiles, mergeSeed, shouldApplySeed } from '../src/host/seed.js'
import { applySeedImport, buildSeedExport, parseSeedImport } from '../src/host/seed-package.js'

const SEED_DIR = new URL('../seeds', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')

test('内置种子随仓库发布：seeds/experts.json + seeds/skills/*/SKILL.md', () => {
  assert.ok(existsSync(SEED_DIR), 'seeds/ 必须在仓库里')
  const seed = loadSeedFiles(SEED_DIR)
  assert.ok(seed !== null, 'seeds/experts.json 要能读出来')
  assert.ok(seed.experts.length >= 4, `至少 4 位内置专家，实际 ${seed.experts.length}`)
  assert.ok(seed.skills.length >= 8, `至少 8 个内置技能，实际 ${seed.skills.length}`)
  assert.ok(seed.seedVersion >= 1)
  for (const expert of seed.experts) {
    assert.ok(String(expert.id).length > 0, '专家要有 id')
    assert.ok(String(expert.prompt ?? '').length > 50, `专家 ${expert.name} 的 prompt 太短`)
  }
  for (const skill of seed.skills) {
    assert.ok(String(skill.name).length > 0, '技能要有名字')
  }
})

test('只播一次：applied 追上 seedVersion 之后不再跑', () => {
  const seed = { seedVersion: 2, experts: [], skills: [] }
  assert.equal(shouldApplySeed({}, seed), true, '空库要跑')
  assert.equal(shouldApplySeed({ seed: { applied: 1 } }, seed), true, '播过种且版本落后要跑')
  assert.equal(shouldApplySeed({ seed: { applied: 2 } }, seed), false, '同版本不跑')
  assert.equal(shouldApplySeed({ seed: { applied: 3 } }, seed), false, '更新版本不跑')
  assert.equal(shouldApplySeed({}, null), false, '没有种子不跑')
  /* 老库（已有专家/技能、从没播过种）：不补，避免升级一次就多出几位内置专家 */
  assert.equal(shouldApplySeed({ experts: [{ id: 'x' }], skills: [] }, seed), false, '已有内容的老库不补')
  assert.equal(shouldApplySeed({ experts: [], skills: [{ name: 's' }] }, seed), false, '只有技能也算已有内容')
})

test('合并：按 id/name 补缺，第二次跑全部跳过（幂等）', () => {
  const seed = { seedVersion: 1, experts: [{ id: 'architect', name: '架构师', prompt: 'P1' }], skills: [{ name: 'a-skill', description: 'x', content: 'y' }] }
  const first = mergeSeed({ experts: [], skills: [] }, seed, { at: 1 })
  assert.equal(first.added, 2)
  assert.equal(first.experts.length, 1)
  assert.equal(first.skills.length, 1)
  assert.equal(first.seed.applied, 1)

  const second = mergeSeed({ experts: first.experts, skills: first.skills }, seed, { at: 2 })
  assert.equal(second.added, 0, '第二次不该再新增')
  assert.equal(second.skipped, 2)
})

test('不覆盖用户改过的 prompt（merge）；replace 才覆盖', () => {
  const seed = { seedVersion: 1, experts: [{ id: 'architect', name: '架构师', prompt: '种子文案' }], skills: [] }
  const mine = { experts: [{ id: 'architect', name: '架构师', prompt: '我改过的文案' }], skills: [] }
  const merged = mergeSeed(mine, seed, { mode: 'merge' })
  assert.equal(merged.experts[0].prompt, '我改过的文案', 'merge 不许覆盖用户改动')
  const replaced = mergeSeed(mine, { ...seed, seedVersion: 2 }, { mode: 'replace' })
  assert.equal(replaced.experts[0].prompt, '种子文案', 'replace 才覆盖')
  assert.equal(replaced.updated, 1)
})

test('导出：白名单挑选，且不含任何密钥', () => {
  const state = {
    experts: [{ id: 'dev', name: '开发工程师', prompt: 'p', model: 'm', skills: ['s1'] }],
    skills: [{ name: 's1', description: 'd', content: 'c', projects: ['p'] }],
    config: {
      columns: { review: { owner: { kind: 'role', id: 'architect' }, wip: 2 } },
      roles: ['product'],
      templates: [{ type: 'dev', items: ['x'] }],
      gitlab: { projects: [{ id: 'p1', name: '示例', key: 'DEMO', description: 'd', repoPath: '/secret/path' }] },
    },
  }
  const pkg = buildSeedExport(state, { at: 1, app: '0.19.4' })
  assert.equal(pkg.kind, 'dsh-studio-seed')
  assert.equal(pkg.experts.length, 1)
  assert.equal(pkg.skills.length, 1)
  assert.equal(pkg.columns.find(item => item.id === 'review').wip, 2)
  assert.equal(pkg.projects[0].name, '示例')
  assert.equal(pkg.projects[0].repoPath, undefined, '换机器路径必然错，不能带出去')
  /* secretsOmitted 是「告知哪些被省略」的说明字段，本身会带名字；扫描时把它排除。 */
  const text = JSON.stringify({ ...pkg, secretsOmitted: [] })
  for (const forbidden of ['gitlabToken', 'feishuAppSecret', 'weknora', 'apiKey', 'password']) {
    assert.ok(!text.includes(forbidden), `导出包里不该出现 ${forbidden}`)
  }
  assert.ok(!text.includes('/secret/path'), '仓库路径不该出现')
})

test('导入前校验：未知类型 / 版本过新 / 空内容都拒绝', () => {
  assert.equal(parseSeedImport(null).ok, false)
  assert.equal(parseSeedImport({ kind: 'what', experts: [] }).ok, false)
  assert.equal(parseSeedImport({ kind: 'dsh-studio-seed', seedVersion: 999, experts: [] }).ok, false)
  assert.equal(parseSeedImport({ kind: 'dsh-studio-seed', seedVersion: 1 }).ok, false, '既没专家也没技能要拒')
  const good = parseSeedImport({ kind: 'dsh-studio-seed', seedVersion: 1, experts: [{ id: 'a' }] })
  assert.equal(good.ok, true)
})

test('导入：专家/技能并入，列负责人按 id 覆盖', () => {
  const state = {
    experts: [],
    skills: [],
    config: { columns: { review: { owner: { kind: 'role', id: 'dev' }, wip: 0 } } },
  }
  const seed = { seedVersion: 2, experts: [{ id: 'architect', name: '架构师' }], skills: [{ name: 's1' }], columns: [{ id: 'review', owner: { kind: 'role', id: 'architect' }, wip: 3 }] }
  const applied = applySeedImport(state, seed, { at: 5 })
  assert.equal(applied.experts.length, 1)
  assert.equal(applied.columns.review.owner.id, 'architect')
  assert.equal(applied.columns.review.wip, 3)
  assert.equal(applied.seed.applied, 2)
  assert.equal(state.experts.length, 0, '纯函数，不许改入参')
})

test('seeds/ 在 npm 包的 files 白名单里（否则从 npm 装完没有默认专家）', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.ok(pkg.files.includes('seeds'), 'files 要包含 seeds')
})
