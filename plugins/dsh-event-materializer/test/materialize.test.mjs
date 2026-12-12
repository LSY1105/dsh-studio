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

// —— 架构评审 MUST-5：comment 复用分支必须逐字段沿用既有卡 ——
// 根因：复用分支拿**评论**的值去覆盖既有卡的 title / type / severity / payloadDigest，
// 后果是 C2 一次评论就能把 bug 卡标题改成评论标题、bug 翻成 requirement、p1 降成 p2、正文被重写。
test('MUST-5①：comment 复用既有卡 → 标题/类型/严重级/正文摘要逐字段沿用，不许被评论覆盖', () => {
  const env = sanitizeEnvelope({
    ...SAMPLE,
    cause: 'comment',
    title: '评论标题：补充复现步骤',
    severity: 'p0',
    sourceRef: 'https://github.com/owner/repo/issues/42#1'
  })
  const existing = {
    cardId: 't-existing',
    threadKey: 'github:owner/repo#42',
    title: '原卡标题：登录接口 500',
    type: 'bug',
    severity: 'p1',
    column: 'dev_ready',
    role: 'dev',
    requirementId: 'req-1',
    pointId: 'p1',
    project: 'superagent',
    payloadDigest: 'sha1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    windowBucket: '2026-12-11',
    occurrences: 3
  }
  const plan = planCard({ env, cards: [existing] })
  assert.equal(plan.action, 'merge')
  assert.equal(plan.card.cardId, 't-existing')
  assert.equal(plan.card.title, '原卡标题：登录接口 500', '评论不许改写既有卡的标题')
  assert.equal(plan.card.type, 'bug', '评论不许把 bug 卡翻成 requirement')
  assert.equal(plan.card.severity, 'p1', '评论不许把既有卡的 p1 降级')
  assert.equal(plan.card.payloadDigest, 'sha1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', '评论不许用评论摘要重写主帖正文')
  assert.equal(plan.merge.contentRefresh, false, 'comment 族正文恒不重写')
  assert.equal(plan.merge.proposedSeverity, 'p0', '新算出的严重级只作建议，不覆盖既有卡')
  assert.equal(plan.severity, 'p0', '计划层仍如实报出新算出的严重级')
  assert.equal(plan.card.lastEnvelopeRef, env.eventId, '卡上要留最近一次信封引用')
  assert.equal(plan.card.occurrences, 4, 'occurrences 继续累加')
})

test('MUST-5②：既有卡缺字段才回落推导值；非 comment 族的同键合并不受影响', () => {
  const env = sanitizeEnvelope({ ...SAMPLE, cause: 'comment', sourceRef: 'https://github.com/owner/repo/issues/42#1' })
  const bare = {
    cardId: 't-bare',
    threadKey: 'github:owner/repo#42',
    column: 'clarify',
    role: 'product',
    requirementId: 'req-1',
    project: 'superagent',
    occurrences: 1
  }
  const plan = planCard({ env, cards: [bare] })
  assert.equal(plan.card.title, env.title, '既有卡没标题才回落信封标题')
  assert.equal(plan.card.type, 'requirement', '既有卡没类型才回落 cardTypeFor')
  assert.equal(plan.card.severity, 'p2', '既有卡没严重级才回落推导值')
  assert.equal(plan.card.payloadDigest, plan.fingerprint.payloadDigest, '既有卡没摘要才回落本信封摘要')
  assert.equal(plan.merge.contentRefresh, false, 'comment 族正文恒不重写（哪怕摘要不同）')
  assert.equal(plan.merge.digestChanged, true, '摘要确实变了，但要如实报出来')

  // 非 comment 族：同幂等键 + 摘要变了 → 正文仍要刷新（本轮不许改这条语义）
  const scheduleEnv = sanitizeEnvelope(scheduleSample())
  const first = planCard({ env: scheduleEnv, cards: [] })
  const existing = {
    cardId: 't-x',
    dedupKey: first.fingerprint.dedupKey,
    payloadDigest: 'sha1:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    windowBucket: first.fingerprint.windowBucket,
    occurrences: 1
  }
  const merged = planCard({ env: scheduleEnv, cards: [existing] })
  assert.equal(merged.merge.contentRefresh, true, '非 comment 族：摘要变了仍要刷新正文')
  assert.equal(merged.card.severity, 'p2', '非 comment 族：新信封的严重级照旧生效')
  assert.equal(merged.card.title, scheduleEnv.title, '非 comment 族：标题照旧取本信封')
})

// —— 架构评审 MUST-7：复用分支不得把评论的主键盖到主帖卡的 eventKey 上 ——
// 根因：既有卡没有 eventKey/dedupKey（Studio 旧建卡路径）时，复用分支回落成评论自己的主键；
// 后果：eventKey 是 C2 的幂等键，主帖后续事件再也找不到这张卡 → 重复建卡（违反 U1）。
test('MUST-7①：既有卡没有 eventKey 时，复用分支保持为空（不得盖成评论自己的主键）', () => {
  const env = sanitizeEnvelope({
    ...SAMPLE,
    cause: 'comment',
    sourceRef: 'https://github.com/owner/repo/issues/42#1'
  })
  const existing = {
    cardId: 't-main',
    threadKey: 'github:owner/repo#42',
    title: '主帖标题：登录接口 500',
    type: 'bug',
    severity: 'p1',
    column: 'dev_ready',
    role: 'dev',
    requirementId: 'req-1',
    pointId: 'p1',
    project: 'superagent',
    occurrences: 1
  }
  const plan = planCard({ env, cards: [existing] })
  assert.equal(plan.card.eventKey, null, '既有卡没有键就留空，不猜不补')
  assert.notEqual(plan.card.eventKey, plan.fingerprint.dedupKey, '绝不能把评论自己的主键盖到主帖卡上')
  assert.equal(plan.card.lastEnvelopeRef, env.eventId, '评论自身的键走 lastEnvelopeRef')
})

// —— 架构评审 MUST-8：复用分支的 project 与需求归属必须以被复用卡为准 ——
// 根因：4 个内容字段沿用了，3 个身份字段仍取评论信封/threadIndex，同一函数内两套口径。
test('MUST-8①：评论信封带别的 project 时，不得改写被复用卡的项目归属', () => {
  const env = sanitizeEnvelope({
    ...SAMPLE,
    cause: 'comment',
    project: 'OTHER-PROJECT',
    sourceRef: 'https://github.com/owner/repo/issues/42#1'
  })
  const existing = {
    cardId: 't-main',
    threadKey: 'github:owner/repo#42',
    title: '主帖标题：登录接口 500',
    type: 'bug',
    severity: 'p1',
    column: 'dev_ready',
    role: 'dev',
    requirementId: 'req-1',
    pointId: 'p1',
    project: 'superagent',
    occurrences: 1
  }
  const plan = planCard({ env, cards: [existing] })
  assert.equal(plan.card.project, 'superagent', '项目归属以被复用卡为准，评论不许改写')
  assert.notEqual(plan.card.project, 'OTHER-PROJECT', '评论信封的项目不许盖到主帖卡上')
})

test('MUST-8②：thread 索引与被复用卡不一致时，需求归属仍以被复用卡为准', () => {
  const env = sanitizeEnvelope({
    ...SAMPLE,
    cause: 'comment',
    sourceRef: 'https://github.com/owner/repo/issues/42#1'
  })
  const existing = {
    cardId: 't-main',
    threadKey: 'github:owner/repo#42',
    title: '主帖标题：登录接口 500',
    type: 'bug',
    severity: 'p1',
    column: 'dev_ready',
    role: 'dev',
    requirementId: 'req-1',
    pointId: 'p1',
    project: 'superagent',
    occurrences: 1
  }
  const threadIndex = {
    'github:owner/repo#42': { requirementId: 'req-OTHER', pointId: 'p9', cardId: 't-OTHER' }
  }
  const plan = planCard({ env, cards: [existing], threadIndex })
  assert.equal(plan.card.cardId, 't-main')
  assert.equal(plan.card.requirementId, 'req-1', '归属以被复用卡为准，不许被索引改写')
  assert.notEqual(plan.card.requirementId, 'req-OTHER', '不能出现 cardId 与 requirementId 指向不同对象')

  // 被复用卡自己没有需求，而索引指向另一张卡 → 归属会自相矛盾，显式失败（不猜）
  const bare = { ...existing, requirementId: undefined, pointId: undefined }
  assert.throws(
    () => planCard({ env, cards: [bare], threadIndex }),
    /矛盾/,
    '索引指向另一张卡时必须显式失败，不产出自相矛盾的归属'
  )
})
