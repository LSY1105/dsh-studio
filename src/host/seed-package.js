/* 种子包导出/导入：把「当前这套专家 + 技能 + 列负责人 + 模板」带走。
 *
 * 为什么不是导出整份 state：那是卡片/评论/审计，换机器带不走也不该带走；
 * 而且整份 state 里混着配置；**密钥一律不导出**（它们本来就不在 state 里，这里再挡一层）。
 */
import { SEED_KIND, mergeSeed } from './seed.js'
import { sanitizeSkills } from './skill-shape.js'

/** 只挑「可移植的那部分」；顺带把形状统一成 loadSeedFiles 的产物，便于与内置种子互相导入。 */
export function buildSeedExport(state, options = {}) {
  const config = state?.config ?? {}
  const app = String(options.app ?? '')
  return {
    kind: SEED_KIND,
    seedVersion: Math.max(1, Number(state?.seed?.applied) || 1),
    exportedAt: Number(options.at) || Date.now(),
    app,
    secretsOmitted: ['gitlabToken', 'feishuAppSecret', 'weknora.apiKey'],
    /* 以 config.experts 为准（state.experts 是给前端的精简名册，真机实测只有 5 条而 config 有 8 条）。 */
    experts: (Array.isArray(config.experts) ? config.experts : (Array.isArray(state?.experts) ? state.experts : [])).map(item => ({
      id: String(item.id ?? ''),
      name: String(item.name ?? ''),
      emoji: String(item.emoji ?? ''),
      role: String(item.role ?? ''),
      domain: String(item.domain ?? ''),
      description: String(item.description ?? '').slice(0, 200),
      prompt: String(item.prompt ?? ''),
      model: String(item.model ?? ''),
      skills: Array.isArray(item.skills) ? item.skills.slice(0, 20) : [],
      enabled: item.enabled !== false,
    })),
    /* 专家团：成员只带 id（自建专家 id 换机器就没了，导入时会按当时的名册再过滤）。 */
    teams: (Array.isArray(config.teams) ? config.teams : []).map(item => ({
      id: String(item.id ?? ''),
      name: String(item.name ?? ''),
      emoji: String(item.emoji ?? ''),
      description: String(item.description ?? '').slice(0, 600),
      members: (Array.isArray(item.members) ? item.members : []).map(String).slice(0, 12),
      lead: String(item.lead ?? ''),
      enabled: item.enabled !== false,
    })),
    skills: sanitizeSkills(Array.isArray(state?.skills) ? state.skills : []).map(item => ({
      name: item.name,
      description: item.description,
      projects: item.projects ?? [],
      content: item.content ?? '',
      enabled: item.enabled !== false,
    })),
    /* config.columns 是以列 id 为键的对象（不是数组）；id 从键取。 */
    columns: Object.entries(config.columns ?? {}).map(([id, column]) => ({
      id: String(id),
      owner: column?.owner ?? null,
      wip: Number(column?.wip) || 0,
    })),
    roles: Array.isArray(config.roles) ? config.roles.slice(0, 24) : [],
    /* templates 同样是以卡片类型为键的对象。 */
    templates: Object.entries(config.templates ?? {}).map(([type, item]) => ({ type, items: (item?.items ?? []).slice(0, 30) })),
    /* 项目只带「名字/代号/说明」，不带 repoPath —— 换机器的路径必然是错的。 */
    projects: (config.gitlab?.projects ?? []).map(item => ({
      id: String(item.id ?? ''),
      name: String(item.name ?? ''),
      key: String(item.key ?? ''),
      description: String(item.description ?? '').slice(0, 200),
    })),
  }
}

/** 导入前的形状校验：未知 kind / 版本过高直接拒，别把半份数据写进库。 */
export function parseSeedImport(raw) {
  if (raw === null || typeof raw !== 'object') return { ok: false, error: '导入内容不是对象' }
  if (String(raw.kind ?? SEED_KIND) !== SEED_KIND) return { ok: false, error: `不认识的种子类型：${String(raw.kind ?? '')}` }
  const version = Number(raw.seedVersion ?? 1)
  if (!Number.isFinite(version) || version < 1) return { ok: false, error: 'seedVersion 不合法' }
  if (version > 99) return { ok: false, error: `种子版本 ${version} 太新，先升级插件` }
  if (!Array.isArray(raw.experts) && !Array.isArray(raw.skills) && !Array.isArray(raw.teams)) return { ok: false, error: '种子里既没有专家、技能，也没有专家团' }
  return { ok: true, seed: { seedVersion: version, experts: raw.experts ?? [], skills: raw.skills ?? [], teams: raw.teams ?? [] } }
}

/** 应用导入：专家/技能走与内置种子同一条合并逻辑；列负责人与模板按 id 覆盖。 */
export function applySeedImport(state, seed, options = {}) {
  const merged = mergeSeed(state, seed, options)
  const config = state?.config ?? {}
  /* columns 是对象：按 id 直接改，未知列 id 跳过。 */
  const columns = config.columns !== null && typeof config.columns === 'object' ? config.columns : {}
  for (const incoming of seed.columns ?? []) {
    const target = columns[String(incoming?.id ?? '')]
    if (target === undefined) continue
    if (incoming.owner !== undefined && incoming.owner !== null) target.owner = incoming.owner
    if (Number(incoming.wip) > 0) target.wip = Math.min(50, Number(incoming.wip))
  }
  return { ...merged, columns }
}
