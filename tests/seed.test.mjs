// 内置种子（seeds/）与种子包导出/导入。
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFileSync, readdirSync as fsReadDirSync } from 'node:fs'
import test from 'node:test'

import { loadSeedFiles, mergeSeed, seedMode, shouldApplySeed } from '../src/host/seed.js'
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
  /* 老库（已有专家/技能、从没播过种）：**只补技能**（同名跳过、不改名），专家不塞 ——
     2026-11-30 用户要求「别的机器装了插件就能直接用专家与技能」，而他们自己的库都不空。 */
  assert.equal(seedMode({ experts: [{ id: 'x' }], skills: [] }, seed), 'skills', '老库只补技能')
  assert.equal(shouldApplySeed({ experts: [{ id: 'x' }], skills: [] }, seed), true, '老库也要补技能')
  assert.equal(seedMode({ experts: [{ id: 'x' }], skills: [], seed: { applied: 2 } }, seed), null, '老库已补过就不再跑')
  assert.equal(seedMode({ experts: [], skills: [] }, seed), 'full', '空库全播')
  assert.equal(seedMode({ seed: { applied: 1 } }, seed), 'full', '播过种且版本落后 → 全播（补新增专家与技能）')
  assert.equal(seedMode({ experts: [], skills: [{ name: 's' }] }, seed), 'skills', '只有技能也算已有内容 → 只补技能')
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
test('专家引用的技能必须真的在 seeds/skills 里（否则新装的人会看到「技能不存在」）', () => {
  const seed = loadSeedFiles(SEED_DIR)
  const names = new Set(seed.skills.map(skill => String(skill.name)))
  for (const expert of seed.experts) {
    for (const skill of expert.skills ?? []) {
      assert.ok(names.has(String(skill)), `专家 ${expert.name} 引用了不存在的技能：${skill}`)
    }
  }
  // 五个角色位都要挂到真实技能上（空列表 = 装了插件也学不到东西）
  const withSkills = seed.experts.filter(expert => (expert.skills ?? []).length > 0)
  assert.ok(withSkills.length >= 5, `至少 5 位专家挂了技能，实际 ${withSkills.length}`)
})

test('沉淀的技能是「真的能用」的：每个 SKILL.md 有名字与足够正文', () => {
  const seed = loadSeedFiles(SEED_DIR)
  assert.ok(seed.skills.length >= 30, `至少 30 个内置技能（本机真实沉淀），实际 ${seed.skills.length}`)
  for (const skill of seed.skills) {
    assert.ok(String(skill.content ?? '').length >= 200, `技能 ${skill.name} 正文太短（可能是空壳）`)
    assert.ok(String(skill.description ?? '').length > 0, `技能 ${skill.name} 缺 description`)
  }
})

test('seedVersion 跟上：老库升级时会把新增技能补进来（不覆盖同名）', () => {
  const seed = loadSeedFiles(SEED_DIR)
  assert.ok(seed.seedVersion >= 2, `沉淀了真实技能后 seedVersion 应 >= 2，实际 ${seed.seedVersion}`)
})
test('全新安装（空库）：一次启动就把 5 位专家 + 全部真实技能装进去', async () => {
  const { mkdtempSync, readdirSync, existsSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { applySeedAtBoot } = await import('../src/host/seed.js')

  const dir = mkdtempSync(join(tmpdir(), 'dsh-seed-fresh-'))
  try {
    // 假的「技能库」：mutate 改 draft，syncAll 把 draft 写成磁盘文件（真实 SkillLibrary 就是这个形状）
    const draft = { skills: [] }
    const skills = {
      mutate: async fn => { await fn(draft) },
      syncAll: async () => {
        const { mkdirSync, writeFileSync: write } = await import('node:fs')
        for (const skill of draft.skills) {
          mkdirSync(join(dir, skill.name), { recursive: true })
          write(join(dir, skill.name, 'SKILL.md'), String(skill.content ?? ''))
        }
      },
    }
    const state = { config: { experts: [] }, seed: null }
    const store = {
      ready: Promise.resolve(),
      snapshot: () => state,
      mutate: async fn => { await fn(state) },
    }

    await applySeedAtBoot({ store, skills, seedDir: SEED_DIR, log: () => {} })

    const seed = loadSeedFiles(SEED_DIR)
    // 专家与技能都到位
    assert.equal(state.config.experts.length, seed.experts.length, '专家应该全部导入')
    assert.equal(draft.skills.length, seed.skills.length, '技能应该全部导入')
    // 磁盘上真的能读到 SKILL.md（装完能用，而不是只在内存里）
    const onDisk = readdirSync(dir).filter(name => existsSync(join(dir, name, 'SKILL.md')))
    assert.equal(onDisk.length, seed.skills.length, '磁盘上应能读到全部 SKILL.md')
    // 每位专家引用的技能都落到了库里
    const names = new Set(draft.skills.map(skill => String(skill.name)))
    for (const expert of state.config.experts) {
      for (const skill of expert.skills ?? []) assert.ok(names.has(String(skill)), expert.name + ' 引用的 ' + skill + ' 没装进去')
    }
    assert.ok(state.seed.applied >= 2, 'seedVersion 应被记下来：' + JSON.stringify(state.seed))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
import { join as pathJoin } from 'node:path'
const joinFromSeed = (...parts) => pathJoin(...parts)

test('磁盘上有多少个 SKILL.md，就要加载多少个（防止静默截断）', () => {
  const readdirSync = fsReadDirSync
  const dir = joinFromSeed(SEED_DIR, 'skills')
  const onDisk = readdirSync(dir).filter(name => existsSync(joinFromSeed(dir, name, 'SKILL.md')))
  const seed = loadSeedFiles(SEED_DIR)
  assert.equal(seed.skills.length, onDisk.length,
    `seeds/skills 磁盘 ${onDisk.length} 个、只加载了 ${seed.skills.length} 个 —— 有静默截断（历史上上限写死 60 丢过 16 个）`)
})

test('沉淀的技能覆盖四个角色位的「通用方法论」（不是只收 dsh-studio 自己的）', () => {
  const seed = loadSeedFiles(SEED_DIR)
  const names = seed.skills.map(skill => String(skill.name))
  const groups = {
    架构: names.filter(name => name.startsWith('arch-')).length,
    研发: names.filter(name => name.startsWith('dev-') || name.startsWith('deployed-')).length,
    产品: names.filter(name => name.startsWith('product-')).length,
    测试: names.filter(name => name.startsWith('qa-')).length,
  }
  for (const [role, count] of Object.entries(groups)) {
    assert.ok(count >= 4, `${role} 类技能至少 4 个，实际 ${count}：${JSON.stringify(groups)}`)
  }
})
test('专家团也随种子走：seeds/teams.json 能被读出来，成员都是内置专家', () => {
  const seed = loadSeedFiles(SEED_DIR)
  assert.ok(Array.isArray(seed.teams), 'loadSeedFiles 要返回 teams')
  assert.ok(seed.teams.length >= 1, '至少要有一个内置专家团')
  const team = seed.teams[0]
  assert.equal(team.name, '交付专家团')
  for (const member of team.members) {
    assert.ok(seed.experts.some(expert => expert.id === member), `成员 ${member} 必须是内置专家（自建专家 id 换台机器就没了）`)
  }
  assert.ok(team.members.includes(team.lead), '团长要在成员里')
  assert.ok(seed.seedVersion >= 4, '带团的那一版种子版本要 >= 4')
})

test('mergeSeed：缺的团补上、已有的跳过、成员对不上不建', () => {
  const seedTeams = [{ id: 'delivery', name: '交付专家团', emoji: '👥', description: '演示', members: ['architect', 'qa'], lead: 'architect', enabled: true }]
  const experts = [{ id: 'architect', name: '架构师' }, { id: 'qa', name: '测试工程师' }]
  // 空库：补上
  const first = mergeSeed({ experts, skills: [], teams: [] }, { seedVersion: 4, experts: [], skills: [], teams: seedTeams })
  assert.equal(first.teams.length, 1)
  assert.deepEqual(first.teams[0].members, ['architect', 'qa'])
  assert.equal(first.added, 1)
  assert.ok(first.seed.names.includes('team:delivery'))
  // 已有同 id：跳过（不覆盖用户改过的成员）
  const second = mergeSeed({ experts, skills: [], teams: [{ id: 'delivery', name: '改过的名字', members: ['qa'], lead: 'qa' }] }, { seedVersion: 4, experts: [], skills: [], teams: seedTeams })
  assert.equal(second.teams.length, 1)
  assert.equal(second.teams[0].name, '改过的名字', '同名团不能被种子盖回去')
  // 同名但 id 不同（用户自己在界面上建过「交付专家团」）：按名字判重，不再建第二个
  const sameName = mergeSeed({ experts, skills: [], teams: [{ id: 'team-abc123', name: '交付专家团', members: ['architect'], lead: 'architect' }] }, { seedVersion: 4, experts: [], skills: [], teams: seedTeams })
  assert.equal(sameName.teams.length, 1, '同名团不重复建')
  assert.equal(sameName.teams[0].id, 'team-abc123', '保留用户自己的那个')
  // 成员一个都对不上（老实例把 qa 换成了自建专家）：不建空团
  const third = mergeSeed({ experts: [{ id: 'custom-qa', name: '测试' }], skills: [], teams: [] }, { seedVersion: 4, experts: [], skills: [], teams: seedTeams })
  assert.equal(third.teams.length, 0, '成员全对不上的团不建')
  // 部分对得上：只留对得上的成员，团长跟着换
  const fourth = mergeSeed({ experts: [{ id: 'qa', name: '测试工程师' }], skills: [], teams: [] }, { seedVersion: 4, experts: [], skills: [], teams: seedTeams })
  assert.deepEqual(fourth.teams[0].members, ['qa'])
  assert.equal(fourth.teams[0].lead, 'qa', '团长不在了要落到剩下的第一个成员')
})

test('种子包往返：导出带专家团，导入能还原', () => {
  const exported = buildSeedExport({
    seed: { applied: 4 },
    config: {
      experts: [{ id: 'architect', name: '架构师' }, { id: 'qa', name: '测试工程师' }],
      teams: [{ id: 'delivery', name: '交付专家团', emoji: '👥', description: '全流程', members: ['architect', 'qa'], lead: 'architect', enabled: true }],
    },
    skills: [],
  })
  assert.equal(exported.teams.length, 1)
  assert.equal(exported.teams[0].name, '交付专家团')
  const parsed = parseSeedImport(exported)
  assert.equal(parsed.ok, true)
  const merged = applySeedImport({ experts: exported.experts, skills: [], teams: [], config: {} }, parsed.seed, { mode: 'merge' })
  assert.equal(merged.teams.length, 1)
  assert.deepEqual(merged.teams[0].members, ['architect', 'qa'])
  // 只有专家团的种子包也不再被当成空包拒掉
  assert.equal(parseSeedImport({ kind: 'dsh-studio-seed', seedVersion: 1, teams: exported.teams }).ok, true)
})
test('专家团成员按角色回落到本实例的 id（种子 qa 的哈希 id ↔ 实例里的 qa）', () => {
  const seed = {
    seedVersion: 4,
    experts: [{ id: 'expert-d3c58341', name: '测试工程师', role: 'qa' }, { id: 'architect', name: '架构师', role: 'architect' }],
    skills: [],
    teams: [{ id: 'delivery', name: '交付专家团', members: ['architect', 'expert-d3c58341'], lead: 'architect' }],
  }
  const merged = mergeSeed({
    experts: [{ id: 'qa', name: '测试工程师', role: 'qa' }, { id: 'architect', name: '架构师', role: 'architect' }],
    skills: [],
    teams: [],
  }, seed, { skipExperts: true })
  assert.deepEqual(merged.teams[0].members, ['architect', 'qa'], '按角色映射到本实例的 id')
  assert.equal(merged.experts.length, 2, 'skipExperts：老库不塞种子专家')
})
