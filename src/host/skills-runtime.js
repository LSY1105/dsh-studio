// 运行时技能目录与 Studio 自有技能库是两个数据源。
//
// `~/.dsh/skills/<name>/SKILL.md` 是 Studio 把自有库物化给 agent 的落盘目录；
// 宿主 skills 服务还按层聚合全局、工作区、skills-manager 等来源。本端点没有会话
// 上下文，snapshot() 不传 scope 时只保证全局/host 层可见技能，不代表所有工作区技能。
// 这里只读取服务的公开合同，不依赖任何第三方插件的私有目录。
// index.js 有 2700 行棘轮，纯逻辑放模块里，装配处只加一行。

const RUNTIME_UNAVAILABLE = 'runtime skills service unavailable'

function normalizedName(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/** 把宿主 SkillCatalogSnapshot 转成稳定、去重、排序的展示项。 */
export function runtimeSkillTitles(view) {
  const rows = Array.isArray(view?.skills) ? view.skills : []
  const byName = new Map()
  for (const row of rows) {
    const name = normalizedName(row?.name)
    if (name === '' || byName.has(name)) continue
    byName.set(name, {
      name,
      source: typeof row?.source === 'string' ? row.source : null,
      provider: typeof row?.provider === 'string' ? row.provider : null,
    })
  }
  return [...byName.values()].sort((left, right) => left.name.localeCompare(right.name))
}

/** 可选读取宿主 skills 服务；缺失、抛错、观察不完整都不让 /skills 500。 */
export async function runtimeSkillState(service) {
  // list() 只返回 SkillSummary[]，拿不到 complete；用 snapshot() 才不会把 partial 观察当成功。
  if (!service || typeof service.snapshot !== 'function') {
    return { complete: false, status: 'unavailable', skills: [], error: RUNTIME_UNAVAILABLE }
  }
  try {
    const view = await service.snapshot()
    const complete = view?.complete !== false
    // incomplete 时保留已成功 provider 的名字，只标记 partial，不回退到自有库落盘目录。
    const skills = runtimeSkillTitles(view)
    return { complete, status: complete ? 'ok' : 'partial', skills, error: null }
  } catch (error) {
    const code = typeof error?.code === 'string' ? error.code : 'runtime_skills_error'
    return { complete: false, status: 'error', skills: [], error: code }
  }
}
