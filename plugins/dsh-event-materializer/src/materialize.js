// 物化决策（纯函数）：cause → 落列与角色、需求归属三级、严重级、卡片计划。
//
// 口径：v2 §2.4（落列）、§2.5（需求归属三级）、§4.2（卡上字段）、P-1（判不出不挂需求）、
// P-3（severity 缺省）。这里只算「该做什么」，不写库 —— 写库是 C2 的事。
import { severityFor } from './envelope.js'
import { fingerprintOf, planMerge } from './dedup.js'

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

/**
 * 需求归属三级（v2 §2.5，P-1）：
 *   ① threadKey 命中已有卡 → 挂那条卡所在需求；
 *   ② 信封显式带 requirementId/pointId → 直接挂；
 *   ③ 判不出 → 不挂需求，必须挂 project 并标「待归需求」，绝不猜需求。
 */
export function attributeRequirement(env, ctx = {}) {
  const threadIndex = ctx.threadIndex ?? {}
  const threadKeys = env?.threadKeys ?? (env?.threadKey ? [env.threadKey] : [])
  for (const threadKey of threadKeys) {
    const hit = threadIndex[threadKey]
    if (hit && hit.requirementId) {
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
 * 同 dedupKey → 同一张卡（合并，occurrences 累加）；否则新建。
 */
export function planCard({ env, cards = [], threadIndex = {} }) {
  const fingerprint = fingerprintOf(env)
  const existing = cards.find((card) => card.dedupKey === fingerprint.dedupKey) ?? null
  const merge = planMerge(fingerprint, existing)
  const route = routeFor(env)
  const requirement = attributeRequirement(env, { threadIndex })
  const severity = severityFor(env)
  if (requirement.pendingRequirement && !env?.project) {
    // P-1：判不出需求归属时必须「不挂需求 + 挂 project + 标待归需求」；
    // 连 project 都没有就没有任何归属可挂 —— fail closed，不产出无归属的卡。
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
      title: env.title,
      type: cardTypeFor(env),
      column: route.column,
      role: route.role,
      reuseExistingCard: route.reuseExistingCard,
      severity,
      requirementId: requirement.requirementId,
      pointId: requirement.pointId,
      pendingRequirement: requirement.pendingRequirement,
      project: env.project ?? null,
      eventKey: fingerprint.dedupKey,
      envelopeRef: env.eventId,
      occurrences: merge.occurrences,
      windowBucket: fingerprint.windowBucket,
      payloadDigest: fingerprint.payloadDigest,
      materializedBy: MATERIALIZED_BY,
      degradedBy: null
    }
  }
}
