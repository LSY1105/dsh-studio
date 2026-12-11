// U1 / U2：去重主键、合并与负控。
import test from 'node:test'
import assert from 'node:assert/strict'
import { sanitizeEnvelope } from '../src/envelope.js'
import { fingerprintOf, planMerge, windowBucketFor, dayBucket, probeBucket } from '../src/dedup.js'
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
