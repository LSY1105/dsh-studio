// 把需求的功能点拆成卡：HTTP 路由与 studio_requirement_split 工具共用这一份。
//
// 为什么要共用：拆卡是「会话里聊完需求 → 开工」的最后一跳，以前只有 HTTP 有，
// agent 要自己拼 curl、记两套参数形状、还要知道服务端口（issue #21）。
//
// 门禁照旧（评审通过 + 澄清答完才让拆），因为那两道门才是这个流程的价值所在。
import { checklistFromAcceptance } from './acceptance.js'
import { addDraftCases } from './executor.js'
import { backendCoverageWarning, discoveryGaps, frontendOnlyWarning, vaguePointsWarning } from './discovery.js'
import { resolveRequirement, requirementRefHint, reviewRequirement } from './reviews.js'

/** 拆卡前的提示（不拦）：说了有后端却没覆盖、说了没后端却要动接口、功能点太空。 */
export function splitWarnings(requirement) {
  return [backendCoverageWarning(requirement), frontendOnlyWarning(requirement), vaguePointsWarning(requirement)].filter(item => item !== null)
}

/**
 * 把功能点拆成卡。
 *
 * @param store      台账
 * @param input      { id（id 或编号）, pointIds?, status? }
 * @param createTask 建卡函数（路由与工具各自注入宿主实现）
 */
export async function splitRequirement(store, input, createTask) {
  const before = store.snapshot()
  const requirement = resolveRequirement(before, input?.id)
  if (requirement === undefined) throw new Error(requirementRefHint(before, input?.id))
  const requested = (Array.isArray(input?.pointIds) ? input.pointIds : []).map(item => String(item))
  const column = String(input?.status ?? 'clarify')

  const approved = (requirement.review ?? null)?.status === 'approved'
  const started = ['active', 'delivered', 'closed'].includes(requirement.status)
  if (!approved && !started) throw new Error('需求还没评审通过，先过评审再拆卡（studio_requirement_review decision=approve）')
  const gaps = discoveryGaps(requirement)
  if (gaps.length > 0) throw new Error('拆卡前先把澄清答完：' + gaps.join('；'))

  const points = (requirement.points ?? []).filter(point => requested.length === 0 || requested.includes(point.id))
  if (points.length === 0) throw new Error('这条需求没有可拆的功能点：先用 studio_requirement_save 的 points 写进去')
  const uncovered = points.filter(point => !before.tasks.some(task => task.requirementId === requirement.id && task.pointId === point.id))
  if (uncovered.length === 0) throw new Error('这些功能点都已经有卡了')

  /* 产品这一棒的价值在「把需求挖到能验收」：功能点没有可判定的验收条件就不许拆卡。
     没有验收条件的卡，研发只能猜、测试只能编，后面的门禁全是空转。
     确认不适用时可在设置里关 requirementGate.requireAcceptance。 */
  const gate = before.config?.requirementGate ?? {}
  if (gate.requireAcceptance !== false) {
    const bare = uncovered.filter(point => (Array.isArray(point.acceptance) ? point.acceptance : [])
      .every(item => String(item?.text ?? '').trim() === ''))
    if (bare.length > 0) {
      throw new Error('这些功能点还没有可判定的验收条件，先补上再拆卡：'
        + bare.map(point => `${point.id} ${point.title}`).join('、')
        + '（用 studio_requirement_save 的 points[].acceptance 写；确实不适用可在设置里关 requirementGate.requireAcceptance）')
    }
  }

  const created = []
  for (const [index, point] of uncovered.entries()) {
    const checklist = checklistFromAcceptance(point.acceptance)
    const task = await createTask(store, {
      title: `${point.id} ${point.title}`.slice(0, 200),
      type: 'requirement',
      requirementId: requirement.id,
      pointId: point.id,
      project: requirement.project,
      iteration: requirement.iteration,
      priority: requirement.priority,
      status: column,
      requirement: point.description ?? point.title,
      // 卡的验收清单 = 这个功能点的验收条件；没写才退回按类型的通用模板
      checklist: checklist.length > 0 ? checklist : undefined,
      /* 顺序与依赖（issue #225）：拆出来的卡按功能点顺序排，并且 p2 等 p1 完成才派；
         以前没有依赖表达，tick 又按数组顺序（新卡在最前）→ 第一个派的是最后那张报告卡。 */
      order: index,
      ...(created.length > 0 ? { dependsOn: [String(created[created.length - 1].id)] } : {}),
    })
    /* 产品确认（拆卡）就把用例草稿按验收条件铺到卡上：以前要等测试开工才「生成用例」，
       产品觉得方案已经定了、卡上却一条用例都没有（2026-12-01 真机）。 */
    try { await addDraftCases(store, task.id, '产品') } catch {}
    created.push(task)
  }
  return { requirement, created, warnings: splitWarnings(requirement) }
}

/**
 * 评审 + 通过后自动拆卡（HTTP 路由与 studio_requirement_review 共用这一份）。
 *
 * 为什么放在这里：用户 2026-12-02 反馈「点了评审通过，卡没建出来，还得再点一次拆卡」。
 * 自动拆卡的门禁与手动拆卡完全一样（评审通过 + 澄清答完 + 有可判定验收条件），
 * 不满足就把原因放进 splitSkipped 原样带回去——不静默失败，也不越权替人跳过门禁。
 *
 * @returns {{ requirement, split: {created, warnings}|null, splitSkipped: string }}
 */
export async function reviewRequirementAndSplit(store, input, createTask) {
  const requirement = await reviewRequirement(store, input)
  let split = null
  let splitSkipped = ''
  if (String(input?.decision ?? '') === 'approve') {
    try {
      const out = await splitRequirement(store, { id: requirement.id }, createTask)
      split = { created: out.created, warnings: out.warnings }
    } catch (error) {
      splitSkipped = String(error?.message ?? error).slice(0, 300)
    }
  }
  return { requirement, split, splitSkipped }
}


