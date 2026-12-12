// 物化决策（纯函数）：cause → 落列与角色、需求归属三级、严重级、卡片计划。
//
// 口径：v2 §2.4（落列）、§2.5（需求归属三级）、§4.2（卡上字段）、P-1（判不出不挂需求）、
// P-3（severity 缺省）。这里只算「该做什么」，不写库 —— 写库是 C2 的事。
import { severityFor } from './envelope.js'
import { cardKeyOf, fingerprintOf, planMerge } from './dedup.js'

/** v2 §4.2 的口径值（与插件包名 dsh-event-materializer 不是一回事）。 */
export const MATERIALIZED_BY = 'hub-event-materializer'

/** cause → 看板列（v2 §2.4）。 */
export const COLUMN_BY_CAUSE = Object.freeze({
  schedule: 'dev_ready',
  issue: 'clarify',
  pr: 'review',
  webhook: 'clarify',
  chat: 'clarify'
})

/** cause → 承接角色（v2 §2.4）。 */
export const ROLE_BY_CAUSE = Object.freeze({
  schedule: 'dev',
  issue: 'product',
  pr: 'dev',
  webhook: 'product',
  chat: 'product'
})

/**
 * 落列与角色。
 * comment 不新建卡：沿用该 thread 所在卡（v2 §2.4）。
 */
export function routeFor(env) {
  const cause = env?.cause
  if (cause === 'comment') {
    return { column: null, role: null, reuseExistingCard: true, reason: 'comment 沿用 thread 所在卡，不新建卡' }
  }
  return {
    column: COLUMN_BY_CAUSE[cause] ?? 'clarify',
    role: ROLE_BY_CAUSE[cause] ?? 'product',
    reuseExistingCard: false,
    reason: `cause=${cause} 的默认落列`
  }
}

/** 卡类型（设计稿未明写，C1 推定：C2 建卡前可修正）。 */
export function cardTypeFor(env) {
  return env?.cause === 'schedule' ? 'bug' : 'requirement'
}

/** 卡的标识：Studio 卡用 id，插件内部也认 cardId（评审 MUST-1 的探针形状）。 */
export function cardIdOf(card) {
  return card?.cardId ?? card?.id ?? null
}

/**
 * 按 threadKey 找既有卡（comment 族沿用 thread 所在卡，v2 §2.4）。
 * 卡上的 thread 线索有两种写法：threadKey（单值）与 threadKeys（数组）。
 */
export function findThreadCard(env, cards = []) {
  const threadKeys = env?.threadKeys ?? (env?.threadKey ? [env.threadKey] : [])
  if (!threadKeys.length) return null
  for (const card of cards) {
    const cardThreads = Array.isArray(card?.threadKeys)
      ? card.threadKeys
      : (typeof card?.threadKey === 'string' ? [card.threadKey] : [])
    if (threadKeys.some((threadKey) => cardThreads.includes(threadKey))) return card
  }
  return null
}

/**
 * 需求归属三级（v2 §2.5，P-1）：
 *   ① threadKey 命中已有卡 → 挂那条卡所在需求；
 *   ② 信封显式带 requirementId/pointId → 直接挂；
 *   ③ 判不出 → 不挂需求，必须挂 project 并标「待归需求」，绝不猜需求。
 * ctx.threadCard 是 comment 族沿用的那张既有卡 —— 它自己挂的需求也是一级依据，
 * 而且**排在 threadIndex 之前**（架构评审 MUST-8）：被复用卡才是归属的权威，
 * 否则索引把同一 thread 指向另一张卡时，输出会出现 cardId=t-main 却
 * requirementId=req-OTHER 的自相矛盾；两者不是同一张卡时显式失败，不猜。
 */
export function attributeRequirement(env, ctx = {}) {
  const threadIndex = ctx.threadIndex ?? {}
  const threadKeys = env?.threadKeys ?? (env?.threadKey ? [env.threadKey] : [])
  // comment 族沿用的那张既有卡是归属的**权威**（定稿稿 §2.5 ①）：
  // 它自己挂的需求先判，排在 threadIndex 之前（架构评审 MUST-8）。
  const threadCard = ctx.threadCard ?? null
  if (threadCard?.requirementId) {
    return {
      level: 'thread',
      requirementId: threadCard.requirementId,
      pointId: threadCard.pointId ?? null,
      cardId: cardIdOf(threadCard),
      pendingRequirement: false,
      reason: 'thread 所在卡已挂需求：沿用该卡的需求归属'
    }
  }
  for (const threadKey of threadKeys) {
    const hit = threadIndex[threadKey]
    if (hit && hit.requirementId) {
      // 被复用的卡与索引指向的卡不是同一张 → 归属会自相矛盾（架构评审 MUST-8）：
      // 显式失败，不猜。
      const reusedCardId = cardIdOf(threadCard)
      if (reusedCardId && hit.cardId && hit.cardId !== reusedCardId) {
        throw new Error(
          '需求归属自相矛盾：被复用的卡 ' + reusedCardId +
          ' 与 thread 索引指向的卡 ' + hit.cardId + ' 不是同一张，不产出归属'
        )
      }
      return {
        level: 'thread',
        requirementId: hit.requirementId,
        pointId: hit.pointId ?? null,
        cardId: hit.cardId ?? null,
        pendingRequirement: false,
        reason: 'threadKey 命中已有卡：挂该卡所在需求'
      }
    }
  }
  if (env?.requirementId) {
    return {
      level: 'explicit',
      requirementId: env.requirementId,
      pointId: env.pointId ?? null,
      cardId: null,
      pendingRequirement: false,
      reason: '信封显式带 requirementId：直接挂'
    }
  }
  return {
    level: 'unresolved',
    requirementId: null,
    pointId: null,
    cardId: null,
    pendingRequirement: true,
    reason: '判不出需求归属：不挂需求，必须挂 project 并标待归需求（绝不猜需求）'
  }
}

/**
 * 端到端的物化计划（纯函数）：
 *   - comment 族：沿用 thread 所在卡（v2 §2.4）—— 命中既有卡就合并到它（返回既有 cardId），
 *     查不到就 fail closed 抛错，**绝不新建 column=null 的孤儿卡**（评审 MUST-1）；
 *   - 其余族：同幂等键 → 同一张卡（合并，occurrences 累加）；否则新建。
 * 幂等键查找认两个字段名：Studio 卡上叫 eventKey，插件内部叫 dedupKey（评审 MUST-4）。
 */
export function planCard({ env, cards = [], threadIndex = {} }) {
  const fingerprint = fingerprintOf(env)
  const route = routeFor(env)
  const reuse = route.reuseExistingCard

  // —— 既有卡查找 ——
  let existing = null
  if (reuse) {
    existing = findThreadCard(env, cards)
    if (!existing) {
      // fail closed：threadKey 没命中任何既有卡就不新建卡（定稿稿 :100「不新建卡」）。
      throw new Error('comment 族必须沿用 thread 所在卡：threadKey 未命中任何既有卡，不新建孤儿卡（v2 §2.4）')
    }
  } else {
    existing = cards.find((card) => cardKeyOf(card) === fingerprint.dedupKey) ?? null
  }

  const severity = severityFor(env)
  const merge = reuse
    ? mergeIntoThreadCard(fingerprint, existing, severity)
    : planMerge(fingerprint, existing)
  const requirement = attributeRequirement(env, { threadIndex, threadCard: reuse ? existing : null })
  if (!reuse && requirement.pendingRequirement && !env?.project) {
    // P-1：判不出需求归属时必须「不挂需求 + 挂 project + 标待归需求」；
    // 连 project 都没有就没有任何归属可挂 —— fail closed，不产出无归属的卡。
    // comment 族不新建卡，归属随既有卡走，不在此处抛错。
    throw new Error('判不出需求归属时必须带 project（v2 §2.5 / P-1），不产出无归属的卡')
  }
  return {
    action: merge.action,
    merge,
    fingerprint,
    route,
    requirement,
    severity,
    card: {
      // comment 族返回既有卡的 id（消费方 update/merge，不新建）；幂等合并也返回既有卡的 id；
      // 真正新建时为 null。
      cardId: existing ? cardIdOf(existing) : null,
      // —— comment 族逐字段沿用既有卡（架构评审 MUST-5）——
      // 评论只补充事实，不得改写既有卡的标题 / 类型 / 严重级 / 正文摘要；
      // 既有卡缺哪个字段才回落信封/推导值，评论本身不提供标题与类型。
      title: reuse ? (existing.title ?? env.title) : env.title,
      type: reuse ? (existing.type ?? cardTypeFor(env)) : cardTypeFor(env),
      // comment 族沿用既有卡的列与角色，不落新列。
      column: reuse ? (existing.column ?? null) : route.column,
      role: reuse ? (existing.role ?? null) : route.role,
      reuseExistingCard: reuse,
      // 严重级：comment 族沿用既有卡的；新算出的值只作建议给 C2（merge.proposedSeverity）。
      severity: reuse ? (existing.severity ?? severity) : severity,
      requirementId: requirement.requirementId,
      pointId: requirement.pointId,
      pendingRequirement: requirement.pendingRequirement,
      // 项目归属以被复用卡为准（架构评审 MUST-8）：评论信封带的 project 不许改写主帖卡。
      project: reuse ? (existing.project ?? null) : (env.project ?? null),
      // 幂等键：新建时是本信封的主键；沿用既有卡时保持既有卡的键不变。
      // 既有卡没有键就留空，**绝不把评论自己的主键盖上去**（架构评审 MUST-7）：
      // eventKey 是 C2 的幂等键，盖上去会让主帖后续事件找不到这张卡 → 重复建卡。
      // 评论自身的键走 card.lastEnvelopeRef（SHOULD-2）。
      eventKey: reuse ? cardKeyOf(existing) : fingerprint.dedupKey,
      envelopeRef: env.eventId,
      // 最近一次信封引用：comment 复用时 C2 拿它做重复投递的幂等去重键（SHOULD-2）。
      lastEnvelopeRef: env.eventId,
      occurrences: merge.occurrences,
      // 时间窗桶：comment 族沿用既有卡的桶，是否换窗由 merge.windowChanged 报出。
      windowBucket: reuse ? (existing.windowBucket ?? fingerprint.windowBucket) : fingerprint.windowBucket,
      // 正文摘要：comment 族沿用既有卡的（不重写正文）；其余族用本信封的。
      payloadDigest: reuse ? (existing.payloadDigest ?? fingerprint.payloadDigest) : fingerprint.payloadDigest,
      materializedBy: MATERIALIZED_BY,
      degradedBy: null
    }
  }
}

/**
 * comment 族的合并判定：沿用 thread 所在卡，只累加 occurrences。
 * 架构评审 MUST-5：**正文不重写**（contentRefresh 恒 false）—— 评论只补充事实，
 * 拿评论的摘要去刷新主帖卡正文会把主帖标题/正文冲掉；
 * 新算出的严重级只作为建议给出（proposedSeverity），由 C2 决定是否升级，**不覆盖既有卡**。
 * 幂等键不参与比较（comment 的主键按 sourceRef 归一，
 * 每个评论各不相同，比较它会把评论拆成一张张新卡 —— 正是 v2 §2.4 要防的）。
 */
function mergeIntoThreadCard(fingerprint, card, severity) {
  const contentRefresh = false
  return {
    action: 'merge',
    occurrences: (card?.occurrences ?? 0) + 1,
    contentRefresh,
    digestChanged: (card?.payloadDigest ?? null) !== (fingerprint.payloadDigest ?? null),
    proposedSeverity: severity ?? null,
    windowChanged: (card?.windowBucket ?? null) !== (fingerprint.windowBucket ?? null),
    mergeMode: 'thread-reuse',
    reason: 'comment 沿用 thread 所在卡'
  }
}
