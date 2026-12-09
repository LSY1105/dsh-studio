import { sanitizeAccess } from '../domain.js'
import { accessAdmins, withAdminFallback } from '../access.js'
import { applySeedImport, buildSeedExport, parseSeedImport } from '../seed-package.js'
import { assertExpertModels, changedExperts } from '../model-check.js'
const INJECTED = ["applyConfig","checkToolAccess","getSkills","getWorkspaceRegistry","listModels","operatorFromSessionId","operatorOf","publicState","readJsonBody","sendJson"]
let host = {
  applyConfig: () => {},
  checkToolAccess: () => {},
  getSkills: () => undefined,
  getWorkspaceRegistry: () => undefined,
  listModels: async () => [],
  operatorFromSessionId: () => {},
  operatorOf: () => {},
  publicState: () => {},
  readJsonBody: () => {},
  sendJson: () => {},
}
/** 配置、权限成员、审计与快照。宿主能力由 configureAdminRoutes() 注入。 */
export function configureAdminRoutes(services) {
  host = { ...host, ...(services ?? {}) }
}

export async function handleAdminRoute({ method, route, req, res, store, url }) {
/* 种子包：把当前这套专家/技能/列负责人/模板带走（不含密钥）。与内置 seeds/ 同一形状。 */
if (method === 'GET' && route === '/seed/export') {
  const snapshot = store.snapshot()
  const library = host.getSkills?.()
  /* 技能真源是技能库（~/.dsh/skills + JSON）；store 里的 state.skills 不是给人看的那份。 */
  const skillsNow = typeof library?.list === 'function' ? library.list() : (snapshot.skills ?? [])
  const body = buildSeedExport({ ...snapshot, skills: skillsNow }, { app: String(host.appVersion?.() ?? '') })
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('content-disposition', `attachment; filename="dsh-studio-seed-${new Date().toISOString().slice(0, 10)}.json"`)
  host.sendJson(res, 200, body)
  return true
}
if (method === 'POST' && route === '/seed/import') {
  const body = await host.readJsonBody(req)
  const mode = String(body?.mode ?? 'merge')
  if (!['merge', 'skip', 'replace'].includes(mode)) {
    host.sendJson(res, 400, { ok: false, error: 'mode 只能是 merge / skip / replace' })
    return true
  }
  if (mode === 'replace' && String(body?.confirm ?? '') !== 'replace') {
    host.sendJson(res, 400, { ok: false, error: 'replace 会覆盖同名专家与技能，confirm 必须填 replace', code: 'confirm_required' })
    return true
  }
  const parsed = parseSeedImport(body?.seed ?? body)
  if (parsed.ok !== true) {
    host.sendJson(res, 400, { ok: false, error: parsed.error })
    return true
  }
  const library = host.getSkills?.()
  const skillsNow = typeof library?.list === 'function' ? library.list() : (Array.isArray(store.snapshot().skills) ? store.snapshot().skills : [])
  const stateNow = store.snapshot()
  const incoming = { seedVersion: parsed.seed.seedVersion, experts: parsed.seed.experts, skills: parsed.seed.skills, teams: parsed.seed.teams }
  const merged = applySeedImport({ experts: Array.isArray(stateNow?.config?.experts) ? stateNow.config.experts : [], skills: skillsNow, teams: Array.isArray(stateNow?.config?.teams) ? stateNow.config.teams : [], config: stateNow?.config ?? {} }, incoming, { mode: mode === 'skip' ? 'merge' : mode })
  await store.mutate(state => {
    state.config.experts = merged.experts
    state.config.teams = merged.teams
    state.seed = merged.seed
  })
  if (typeof library?.mutate === 'function') {
    await library.mutate(draft => { draft.skills = merged.skills })
    if (merged.added > 0) await library.syncAll().catch(() => {})
  }
  host.sendJson(res, 200, { ok: true, mode, added: merged.added, updated: merged.updated, skipped: merged.skipped })
  return true
}

if (method === 'POST' && route === '/config') {
  const body = await host.readJsonBody(req)
  /* access 归 /access/save 管：从 /config 传进来会被 mergeConfig 静默丢掉却返回 200
     （这一轮实测踩到）。只针对它给明确报错，其它形状保持原样 —— 面板用的是「直接给配置键」，
     一律拒绝未知顶层键会把面板的「保存」打成 400。 */
  if (body?.access !== undefined || body?.patch?.access !== undefined) {
    host.sendJson(res, 400, { ok: false, error: '权限名单请用 /access/save（enabled / agents / member），/config 不接受 access' })
    return true
  }
  /* localAuth 同理：/config 的 patch 路径不认这个键（传了会 200 但什么也不做）。
     口令归 /auth/password，开关目前只能改代码默认值。 */
  if (body?.localAuth !== undefined || body?.patch?.localAuth !== undefined) {
    host.sendJson(res, 400, { ok: false, error: '本地账号口令请用 /auth/password，/config 不接受 localAuth' })
    return true
  }
  /* 文档出口的写入层校验（REQ-2026-003 p3）：形状错 / WeKnora 没配全 → 400 结构化体，
     让调用方看到「哪个键错、缺什么、影响哪些范围」。其它错误继续往上抛给全局 catch。
     applyConfig 在 store.mutate 里抛错时状态已回滚，所以这里返回 400 时是「一项都没落库」。 */
  /* 模型路由体检（方案 D3 · REQ-2026-002 p1 / FM-3）：
     改专家的 model 时，裸 id（没有 provider）或本机目录里没有的 provider/model 直接 400，
     并回显「本机可用的是 …」。以前这种写法只在派单失败后才暴露（UNKNOWN_MODEL 秒退）。
     只校验**这次改了 model 的**专家：库里早就有的陈旧写法不该把不相干的配置保存一起挡死。 */
  if (Array.isArray(body?.experts)) {
    const touched = changedExperts(store.snapshot().config.experts, body.experts)
    if (touched.length > 0) {
      const catalog = await host.listModels()
      try {
        assertExpertModels(touched, catalog)
      } catch (error) {
        if (error?.code !== 'model_invalid') throw error
        host.sendJson(res, 400, { ok: false, code: error.code, error: error.message, problems: error.problems ?? [] })
        return true
      }
    }
  }
  try {
    await host.applyConfig(store, body)
  } catch (error) {
    /* 顶层键白名单（agentsMaxConcurrent 这类扁平键以前会被静默丢掉）：明确 400，并列出认得的键。 */
    if (error?.code === 'config_unknown_key') {
      host.sendJson(res, 400, { ok: false, code: error.code, error: error.message, unknown: error.unknown ?? [] })
      return true
    }
    if (error?.code === 'docs_config_invalid' || error?.code === 'docs_config_not_ready') {
      host.sendJson(res, 400, {
        ok: false, code: error.code, error: error.message,
        invalid: error.invalid ?? [], missing: error.missing ?? [], scopes: error.scopes ?? [],
      })
      return true
    }
    throw error
  }
  host.sendJson(res, 200, { ok: true, state: host.publicState(store) })
  return true
}
/* 侧栏工作区的注册表：列出来 / 删掉重复注册（会话日志不删）。
   工作区按 cwd 精确归属，插件没法合并；清理只能删注册。 */
if (method === 'POST' && route === '/workspace/list') {
  req.__studioReadOnly = true
  const registry = host.getWorkspaceRegistry()
  let list = []
  try { list = typeof registry?.list === 'function' ? registry.list() : [] } catch { list = [] }
  host.sendJson(res, 200, {
    ok: true,
    workspaces: list.map(item => ({
      id: String(item.id ?? ''),
      title: String(item.title ?? ''),
      path: String(item.path ?? ''),
      sessions: Array.isArray(item.sessionIds) ? item.sessionIds.length : 0,
      sessionIds: Array.isArray(item.sessionIds) ? item.sessionIds.map(String) : [],
      createdAt: String(item.createdAt ?? ''),
      updatedAt: String(item.updatedAt ?? ''),
    })),
  })
  return true
}
if (method === 'POST' && route === '/workspace/detach') {
  const body = await host.readJsonBody(req)
  const workspaceId = String(body.workspaceId ?? '').trim()
  const sessionId = String(body.sessionId ?? '').trim()
  const registry = host.getWorkspaceRegistry()
  const workspace = workspaceId === '' ? undefined : (typeof registry?.get === 'function' ? registry.get(workspaceId) : undefined)
  if (workspace === undefined || typeof workspace?.detachSession !== 'function' || sessionId === '') {
    host.sendJson(res, 400, { ok: false, error: '缺 workspaceId/sessionId，或宿主没提供 workspaceRegistry' })
    return true
  }
  await workspace.detachSession(sessionId)
  host.sendJson(res, 200, { ok: true })
  return true
}
if (method === 'POST' && route === '/workspace/delete') {
  const body = await host.readJsonBody(req)
  const id = String(body.id ?? '').trim()
  const registry = host.getWorkspaceRegistry()
  if (id === '' || typeof registry?.delete !== 'function') {
    host.sendJson(res, 400, { ok: false, error: '缺 workspace id，或宿主没提供 workspaceRegistry' })
    return true
  }
  const removed = await registry.delete(id)
  host.sendJson(res, 200, { ok: true, removed: removed === true })
  return true
}
if (method === 'POST' && route === '/access/save') {
  const body = await host.readJsonBody(req)
  /* 传 {"access":{"enabled":true}} 会 200 但无效 —— 字段名写错就是静默失败。 */
  if (body?.access !== undefined) {
    host.sendJson(res, 400, { ok: false, error: 'enabled / agents / member 要放在顶层，不要包在 access 里' })
    return true
  }
  const member = body.member !== null && typeof body.member === 'object' ? body.member : null
  await store.mutate(state => {
    const access = state.config.access ?? { enabled: false, agents: 'inherit', members: [] }
    const wasEnabled = access.enabled === true
    if (typeof body.enabled === 'boolean') access.enabled = body.enabled
    if (body.agents === 'inherit' || body.agents === 'bypass') access.agents = body.agents
    if (member !== null) {
      const name = String(member.name ?? '').trim()
      if (name !== '') {
        const key = name.toLowerCase()
        const rest = access.members.filter(item => item.name.toLowerCase() !== key)
        access.members = sanitizeAccess({ members: [...rest, member] }).members
      }
    }
    // 刚打开权限时，把现有专家按「成员」自动登记：否则所有 AI 会在下一张卡上被自己人拦死。
    if (wasEnabled !== true && access.enabled === true) {
      const known = new Set(access.members.map(item => item.name.toLowerCase()))
      for (const expert of state.config.experts ?? []) {
        if (expert.enabled === false) continue
        const name = String(expert.name ?? '').trim()
        if (name === '' || known.has(name.toLowerCase())) continue
        known.add(name.toLowerCase())
        access.members.push({ name, role: 'member' })
      }
      /* 只登记成 member 是不够的：名单里没有一个 admin 时，连「关掉这个开关」都会被拦
         （issue #241 的实测库就是 9 个成员 / 0 个管理员）。这里把点开关的人登记成管理员。 */
      access.members = withAdminFallback(access.members, String(req?.studioActor ?? '').trim())
    }
    /* 任何一次保存后，只要还开着权限，就必须至少有一个管理员 —— 否则这份配置会自锁。 */
    if (access.enabled === true) {
      const guarded = withAdminFallback(access.members, String(req?.studioActor ?? '').trim())
      if (guarded !== access.members) access.members = sanitizeAccess({ members: guarded }).members
    }
    state.config.access = access
  })
  host.sendJson(res, 200, { ok: true, access: store.snapshot().config.access, state: host.publicState(store) })
  return true
}
if (method === 'POST' && route === '/access/delete') {
  const body = await host.readJsonBody(req)
  const name = String(body.name ?? '').trim().toLowerCase()
  const accessNow = store.snapshot().config.access
  const target = (accessNow.members ?? []).find(item => String(item.name).toLowerCase() === name)
  /* 删掉最后一个管理员 = 自锁：之后连「关掉成员权限」和「把别人设成管理员」都做不了
     （只能本机逃生舱 / 本地超管）。直接拒绝，并说清先做什么。 */
  if (accessNow.enabled === true && target?.role === 'admin' && accessAdmins(accessNow).length <= 1) {
    host.sendJson(res, 400, { ok: false, code: 'last_admin', error: '这是名单里最后一个管理员：先把别人设为管理员，或先关闭「成员权限」，再移除' })
    return true
  }
  await store.mutate(state => {
    state.config.access.members = state.config.access.members.filter(item => item.name.toLowerCase() !== name)
  })
  host.sendJson(res, 200, { ok: true, access: store.snapshot().config.access, state: host.publicState(store) })
  return true
}
if (method === 'POST' && route === '/audit/clear') {
  await store.mutate(state => { state.audit = [] })
  host.sendJson(res, 200, { ok: true, state: host.publicState(store) })
  return true
}
if (method === 'POST' && route === '/access/explain') {
  const body = await host.readJsonBody(req)
  const config = store.snapshot().config
  const sessionId = String(body.sessionId ?? '')
  const tool = String(body.tool ?? '')
  const resolved = host.operatorFromSessionId(sessionId, config)
  const who = host.operatorOf(req)
  const operator = resolved ?? { id: who, name: who }
  const verdict = host.checkToolAccess(config, operator, tool)
  host.sendJson(res, 200, {
    ok: true,
    operator,
    tool,
    level: verdict.level,
    allowed: verdict.denial === null,
    reason: verdict.denial ?? '',
    mode: config?.access?.enabled === true ? (config.access.agents ?? 'inherit') : 'off',
  })
  return true
}
if (method === 'GET' && route === '/snapshots') {
  host.sendJson(res, 200, { ok: true, storage: store.describe(), snapshots: store.snapshots() })
  return true
}
if (method === 'POST' && route === '/snapshot/restore') {
  const body = await host.readJsonBody(req)
  await store.restoreSnapshot(String(body.id ?? ''))
  host.sendJson(res, 200, { ok: true, state: host.publicState(store) })
  return true
}
  return false
}
