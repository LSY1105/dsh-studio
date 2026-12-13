// U1 / U2：去重主键、合并与负控。
import test from 'node:test'
import assert from 'node:assert/strict'
import { sanitizeEnvelope } from '../src/envelope.js'
import { fingerprintOf, planMerge, windowBucketFor, dayBucket, probeBucket, contentHash, errorCodeOf, jobKeyOf } from '../src/dedup.js'
import { planCard } from '../src/materialize.js'
import { SAMPLE, scheduleSample } from './fixtures.mjs'

function cardOf(env) {
  const fp = fingerprintOf(env)
  return { dedupKey: fp.dedupKey, payloadDigest: fp.payloadDigest, windowBucket: fp.windowBucket, occurrences: 1 }
}

test('U1：同 dedupKey 两次到达只 1 张卡，occurrences 累加到 2', () => {
  const env = sanitizeEnvelope(scheduleSample())
  const first = planCard({ env, cards: [] })
  assert.equal(first.action, 'create')
  assert.equal(first.card.occurrences, 1)

  const existing = cardOf(env)
  const second = planCard({ env, cards: [existing] })
  assert.equal(second.action, 'merge', '同 dedupKey 必须合并，不新建卡')
  assert.equal(second.card.occurrences, 2, '合并后 occurrences 必须累加')
  assert.equal(second.merge.reason, 'same-content')
})

test('U1 负控：换 errorCode 必须 2 张卡（errorCode 进内容哈希）', () => {
  const first = sanitizeEnvelope(scheduleSample())
  const other = sanitizeEnvelope(scheduleSample({
    eventId: 'schedule:owner/repo:schedule:E_CONN:1',
    payload: { errorCode: 'E_CONN', message: 'connection refused' }
  }))
  assert.notEqual(fingerprintOf(other).dedupKey, fingerprintOf(first).dedupKey, '换 errorCode 后主键必须不同')

  const cards = [cardOf(first)]
  const plan = planCard({ env: other, cards })
  assert.equal(plan.action, 'create', '换 errorCode 必须新建第二张卡')
  assert.equal(cards.length + 1, 2)
})

test('U2：同 dedupKey 同 payloadDigest 只累加次数，正文不重写', () => {
  const env = sanitizeEnvelope(scheduleSample())
  const existing = cardOf(env)
  const plan = planMerge(fingerprintOf(env), existing)
  assert.equal(plan.action, 'merge')
  assert.equal(plan.occurrences, 2)
  assert.equal(plan.contentRefresh, false, '摘要没变就不该重写正文')
  assert.equal(plan.mergeMode, 'same-window')
})

test('U2 负控：换 payloadDigest 正文必须刷新', () => {
  const env = sanitizeEnvelope(scheduleSample())
  const changed = sanitizeEnvelope(scheduleSample({
    eventId: 'schedule:owner/repo:schedule:E_TIMEOUT:2',
    title: '定时任务失败（第二次）',
    payload: { errorCode: 'E_TIMEOUT', message: 'timeout again' }
  }))
  assert.equal(fingerprintOf(changed).dedupKey, fingerprintOf(env).dedupKey, '主键只跟内容身份有关，不跟正文有关')
  const plan = planMerge(fingerprintOf(changed), cardOf(env))
  assert.equal(plan.action, 'merge')
  assert.equal(plan.contentRefresh, true, '摘要变了正文必须刷新')
  assert.equal(plan.occurrences, 2)
})

test('裁定②负控：时间窗桶不得单独决定分卡（同哈希换窗仍是 1 张卡）', () => {
  const env = sanitizeEnvelope(scheduleSample())
  const nextDay = sanitizeEnvelope(scheduleSample({
    eventId: 'schedule:owner/repo:schedule:E_TIMEOUT:2',
    occurredAt: '2026-12-12T09:07:00.000Z',
    receivedAt: '2026-12-12T09:07:02.000Z'
  }))
  const fpEnv = fingerprintOf(env)
  const fpNext = fingerprintOf(nextDay)
  assert.equal(fpEnv.dedupKey, fpNext.dedupKey, '桶不进主键')
  assert.notEqual(fpEnv.windowBucket, fpNext.windowBucket, '桶变了要看得出来')

  const plan = planMerge(fpNext, cardOf(env))
  assert.equal(plan.action, 'merge', '换桶不得分卡')
  assert.equal(plan.windowChanged, true)
  assert.equal(plan.mergeMode, 'new-window')
  assert.equal(plan.occurrences, 2)
})

test('时间窗桶：schedule 用 UTC 日桶，探针类用 15 分钟桶', () => {
  const env = sanitizeEnvelope(scheduleSample({ occurredAt: '2026-12-11T23:30:00.000Z' }))
  assert.equal(windowBucketFor(env), '2026-12-11')
  assert.equal(dayBucket(Date.parse('2026-12-11T23:59:59.000Z')), '2026-12-11')

  const probe = sanitizeEnvelope(scheduleSample({ probe: true, occurredAt: '2026-12-11T09:07:00.000Z' }))
  assert.equal(windowBucketFor(probe), '2026-12-11T09:00')
  assert.equal(probeBucket(Date.parse('2026-12-11T09:22:00.000Z')), '2026-12-11T09:15')

  const issue = sanitizeEnvelope(SAMPLE)
  assert.equal(windowBucketFor(issue), null, '单次事件族不适用时间窗桶')
})

test('单次事件族的主键按 source+cause+repo+sourceRef 归一', () => {
  const a = sanitizeEnvelope(SAMPLE)
  const b = sanitizeEnvelope({ ...SAMPLE, eventId: 'github:owner/repo:issue:42:delivery-2' })
  assert.equal(fingerprintOf(a).dedupKey, fingerprintOf(b).dedupKey, '投递实例 id 不进主键')
})

// —— 架构评审 MUST-2：主键只有一套口径（对最终信封求值 + 顶层/payload 写法等价）——
test('MUST-2①：env.dedupKey === contentHash(env)（含顶层 jobId/lastErrorCode 的信封）', () => {
  const env = sanitizeEnvelope({
    ...scheduleSample(),
    payload: { message: 'timeout' },
    lastErrorCode: 'E_TIMEOUT',
    jobId: 'nightly'
  })
  assert.equal(env.lastErrorCode, 'E_TIMEOUT', '顶层 lastErrorCode 折进信封')
  assert.equal(env.jobId, 'nightly', '顶层 jobId 折进信封')
  assert.equal(env.dedupKey, contentHash(env), '主键必须对最终信封求值（扩展字段也参与）')
})

test('MUST-2②：同一逻辑事件，errorCode 放 payload 还是放顶层 → 同一个主键', () => {
  const inPayload = sanitizeEnvelope(scheduleSample())
  const onTop = sanitizeEnvelope({ ...scheduleSample(), payload: { message: 'timeout' }, lastErrorCode: 'E_TIMEOUT' })
  assert.equal(onTop.lastErrorCode, inPayload.lastErrorCode, '两种写法折出同一个错误码')
  assert.equal(onTop.dedupKey, inPayload.dedupKey, '两种写法不许被拆成两张卡')
})

test('MUST-2③：顶层 jobId 与 payload.job → 同一个主键', () => {
  const inPayload = sanitizeEnvelope(scheduleSample({ payload: { errorCode: 'E_TIMEOUT', job: 'nightly' } }))
  const onTop = sanitizeEnvelope(scheduleSample({ payload: { errorCode: 'E_TIMEOUT' }, jobId: 'nightly' }))
  assert.equal(onTop.jobId, 'nightly')
  assert.equal(onTop.dedupKey, inPayload.dedupKey, '顶层 jobId 与 payload.job 必须同键')
})

test('MUST-2④：未 sanitize 的原始信封算出的主键与 sanitize 后一致（错误码只在 payload 里也认）', () => {
  const raw = scheduleSample()
  const sanitized = sanitizeEnvelope(raw)
  assert.equal(contentHash(raw), sanitized.dedupKey, '原始信封回落 payload 取值，主键必须一致')
  assert.equal(fingerprintOf(raw).dedupKey, sanitized.dedupKey, '指纹也必须一致')
})

// —— 架构评审 MUST-4：既有卡查找认 Studio 卡的真实字段名 eventKey ——
test('MUST-4：Studio 卡形状（eventKey）喂进 planCard → 必须 merge 且 occurrences 递增', () => {
  const env = sanitizeEnvelope(scheduleSample())
  const first = planCard({ env, cards: [] })
  const studioCard = {
    cardId: 't-studio',
    eventKey: first.fingerprint.dedupKey,
    payloadDigest: first.fingerprint.payloadDigest,
    windowBucket: first.fingerprint.windowBucket,
    occurrences: 1
  }
  const second = planCard({ env, cards: [studioCard] })
  assert.equal(second.action, 'merge', 'Studio 卡用 eventKey，查找必须命中（不许静默新建）')
  assert.equal(second.card.occurrences, 2, '合并后 occurrences 必须累加')
  assert.equal(second.card.cardId, 't-studio', '必须返回既有卡的 id，消费方才知道更新哪张卡')
})

// —— 架构评审 MUST-6：空串不许遮蔽 payload 回落（?? 判空把空串当「有值」）——
// 根因：`env.lastErrorCode ?? env.payload?.errorCode` 里空串不是 nullish，
// 顶层空串会直接短路 ⇒ 原始信封算出的主键 ≠ sanitize 后的主键 ⇒ 幂等必然 miss。
test('MUST-6①：顶层错误码是空串时必须回落 payload，且与 sanitize 后同主键', () => {
  const raw = scheduleSample({ lastErrorCode: '', payload: { errorCode: 'E_TIMEOUT', message: 'timeout' } })
  const sanitized = sanitizeEnvelope(raw)
  assert.equal(errorCodeOf(raw), 'E_TIMEOUT', '顶层空串不许遮蔽 payload 的错误码')
  assert.equal(errorCodeOf(sanitized), 'E_TIMEOUT', 'sanitize 后折出同一个错误码')
  assert.equal(contentHash(raw), sanitized.dedupKey, '原始信封与 sanitize 后必须同主键（否则跨进程幂等 miss）')
  assert.equal(fingerprintOf(raw).dedupKey, sanitized.dedupKey, '指纹也必须一致')
  assert.equal(
    contentHash(scheduleSample()),
    sanitized.dedupKey,
    '顶层写空串与压根不写必须是同一个主键（空串等价于缺省）'
  )
})

test('MUST-6②：顶层作业键是空串时必须回落 payload.job，同键不拆卡', () => {
  const raw = scheduleSample({ jobId: '', payload: { errorCode: 'E_TIMEOUT', job: 'nightly' } })
  const sanitized = sanitizeEnvelope(raw)
  assert.equal(jobKeyOf(raw), 'nightly', '顶层空串不许遮蔽 payload 的作业键')
  assert.equal(jobKeyOf(sanitized), 'nightly', 'sanitize 后折出同一个作业键')
  assert.equal(contentHash(raw), sanitized.dedupKey, '原始信封与 sanitize 后必须同主键')
  const withoutTop = scheduleSample({ payload: { errorCode: 'E_TIMEOUT', job: 'nightly' } })
  assert.equal(contentHash(raw), contentHash(withoutTop), '顶层写空串与不写必须是同一个主键')
  // 判别力：换作业键必须换主键（否则回落规则会把不同作业吞成一张卡）
  const otherJob = scheduleSample({ payload: { errorCode: 'E_TIMEOUT', job: 'weekly' } })
  assert.notEqual(contentHash(otherJob), contentHash(raw), '换作业键必须换主键')
})
