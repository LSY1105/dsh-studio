// U3 / U4：cause→落列与角色、需求归属三级、卡片计划。
import test from 'node:test'
import assert from 'node:assert/strict'
import { sanitizeEnvelope } from '../src/envelope.js'
import { routeFor, cardTypeFor, attributeRequirement, planCard, COLUMN_BY_CAUSE, ROLE_BY_CAUSE } from '../src/materialize.js'
import { SAMPLE, scheduleSample } from './fixtures.mjs'

function envWithCause(cause) {
  return sanitizeEnvelope({ ...SAMPLE, channel: 'local', cause })
}

test('U3：cause → 落列与角色逐条对上（v2 §2.4）', () => {
  const cases = [
    { cause: 'schedule', column: 'dev_ready', role: 'dev' },
    { cause: 'issue', column: 'clarify', role: 'product' },
    { cause: 'pr', column: 'review', role: 'dev' },
    { cause: 'webhook', column: 'clarify', role: 'product' },
    { cause: 'chat', column: 'clarify', role: 'product' }
  ]
  for (const item of cases) {
    const route = routeFor(envWithCause(item.cause))
    assert.equal(route.column, item.column, `cause=${item.cause} 的落列`)
    assert.equal(route.role, item.role, `cause=${item.cause} 的角色`)
  }
  assert.equal(Object.keys(COLUMN_BY_CAUSE).length, 5)
  assert.equal(Object.keys(ROLE_BY_CAUSE).length, 5)
})

test('U3 负控：换 cause 必须换落列（不是写死的默认值）', () => {
  const schedule = routeFor(sanitizeEnvelope(scheduleSample()))
  const issue = routeFor(envWithCause('issue'))
  assert.notEqual(schedule.column, issue.column)
  assert.equal(schedule.column, 'dev_ready')
  assert.equal(issue.column, 'clarify')
  assert.equal(schedule.role, 'dev')
  assert.equal(issue.role, 'product')
})

test('U3：comment 不新建卡，沿用 thread 所在卡', () => {
  const route = routeFor(envWithCause('comment'))
  assert.equal(route.reuseExistingCard, true)
  assert.equal(route.column, null)
  assert.equal(route.role, null)
})

test('U4：需求归属三级 —— thread 命中 > 信封显式 > 判不出（v2 §2.5 / P-1）', () => {
  const threadIndex = { 'github:owner/repo#42': { requirementId: 'req-thread', pointId: 'p1', cardId: 't-1' } }

  const byThread = attributeRequirement(sanitizeEnvelope(SAMPLE), { threadIndex })
  assert.equal(byThread.level, 'thread')
  assert.equal(byThread.requirementId, 'req-thread')
  assert.equal(byThread.pendingRequirement, false)

  const explicit = attributeRequirement(sanitizeEnvelope({ ...SAMPLE, requirementId: 'req-explicit' }), { threadIndex: {} })
  assert.equal(explicit.level, 'explicit')
  assert.equal(explicit.requirementId, 'req-explicit')

  const unresolved = attributeRequirement(sanitizeEnvelope(SAMPLE), { threadIndex: {} })
  assert.equal(unresolved.level, 'unresolved')
  assert.equal(unresolved.requirementId, null, '判不出就不挂需求，绝不猜')
  assert.equal(unresolved.pendingRequirement, true)
})

test('U4 负控：thread 命中优先于显式 requirementId（伪造 threadKey 必须挂到既有卡的需求）', () => {
  const threadIndex = { 'github:owner/repo#999': { requirementId: 'req-forged', pointId: 'p9', cardId: 't-9' } }
  const env = sanitizeEnvelope({ ...SAMPLE, threadKey: 'github:owner/repo#999', requirementId: 'req-explicit' })
  const result = attributeRequirement(env, { threadIndex })
  assert.equal(result.level, 'thread')
  assert.equal(result.requirementId, 'req-forged', '命中 thread 就不许用显式值覆盖')
  assert.equal(result.cardId, 't-9')
})

test('U4 负控：判不出需求且没带 project 时必须报错（不许产出无归属的卡）', () => {
  const env = sanitizeEnvelope(SAMPLE)
  assert.throws(() => planCard({ env, cards: [] }), /project/)
})

test('U4：判不出需求但带了 project → 不挂需求、挂 project、标待归需求', () => {
  const env = sanitizeEnvelope({ ...SAMPLE, project: 'superagent' })
  const plan = planCard({ env, cards: [] })
  assert.equal(plan.requirement.level, 'unresolved')
  assert.equal(plan.card.requirementId, null)
  assert.equal(plan.card.project, 'superagent')
  assert.equal(plan.card.pendingRequirement, true)
})

test('planCard：新建一张卡的形状（issue → 需求卡，clarify/product）', () => {
  const env = sanitizeEnvelope({ ...SAMPLE, project: 'superagent' })
  const plan = planCard({ env, cards: [] })
  assert.equal(plan.action, 'create')
  assert.equal(plan.card.title, SAMPLE.title)
  assert.equal(plan.card.type, 'requirement')
  assert.equal(plan.card.column, 'clarify')
  assert.equal(plan.card.role, 'product')
  assert.equal(plan.card.severity, 'p2')
  assert.equal(plan.card.occurrences, 1)
  assert.equal(plan.card.eventKey, plan.fingerprint.dedupKey)
  assert.equal(plan.card.envelopeRef, SAMPLE.eventId)
  assert.equal(plan.card.materializedBy, 'hub-event-materializer')
  assert.equal(plan.card.degradedBy, null)
})

test('planCard：schedule → 缺陷卡，dev_ready/dev', () => {
  const env = sanitizeEnvelope({ ...scheduleSample(), project: 'superagent' })
  const plan = planCard({ env, cards: [] })
  assert.equal(plan.card.type, 'bug')
  assert.equal(plan.card.column, 'dev_ready')
  assert.equal(plan.card.role, 'dev')
  assert.equal(plan.card.severity, 'p2')
  assert.equal(cardTypeFor(env), 'bug')
})

test('planCard：同 dedupKey 的第二张信封 → 合并进已有卡（不新建）', () => {
  const env = sanitizeEnvelope(scheduleSample({ project: 'superagent' }))
  const first = planCard({ env, cards: [] })
  const existing = {
    dedupKey: first.fingerprint.dedupKey,
    payloadDigest: first.fingerprint.payloadDigest,
    windowBucket: first.fingerprint.windowBucket,
    occurrences: 1
  }
  const second = planCard({ env, cards: [existing] })
  assert.equal(second.action, 'merge')
  assert.equal(second.card.occurrences, 2)
  assert.equal(second.merge.contentRefresh, false)
})

// —— 架构评审 MUST-1：comment 族必须「沿用 thread 所在卡」，不新建孤儿卡 ——
test('MUST-1①：comment 命中 thread 所在卡 → 不新建卡，返回既有 cardId', () => {
  const env = sanitizeEnvelope({
    ...SAMPLE,
    cause: 'comment',
    sourceRef: 'https://github.com/owner/repo/issues/42#1'
  })
  const existing = {
    cardId: 't-existing',
    threadKey: 'github:owner/repo#42',
    column: 'dev_ready',
    role: 'dev',
    requirementId: 'req-1',
    pointId: 'p1',
    project: 'superagent',
    payloadDigest: 'sha1:0000000000000000000000000000000000000000',
    occurrences: 1
  }
  const plan = planCard({ env, cards: [existing] })
  assert.notEqual(plan.action, 'create', 'comment 不许新建卡')
  assert.equal(plan.action, 'merge')
  assert.equal(plan.card.cardId, 't-existing', '必须返回既有 cardId，消费方才知道更新哪张卡')
  assert.equal(plan.card.column, 'dev_ready', '沿用既有卡的列，不落新列')
  assert.equal(plan.card.role, 'dev')
  assert.equal(plan.card.requirementId, 'req-1', '沿用 thread 所在卡的需求归属')
  assert.equal(plan.card.occurrences, 2)
  assert.equal(plan.merge.mergeMode, 'thread-reuse')
})

test('MUST-1②：comment 没命中任何既有卡 → fail closed 抛错（不许 create column=null 的孤儿卡）', () => {
  const env = sanitizeEnvelope({ ...SAMPLE, cause: 'comment' })
  assert.throws(() => planCard({ env, cards: [] }), /thread/, '查不到 thread 所在卡必须抛错，不许新建卡')
})
