// 信封规范化 + 原型 Trigger 构造（映射表的实现侧）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { key, sha1Digest, stableStringify } from '../src/ids.js'
import { ENVELOPE_FIELDS, sanitizeEnvelope, severityFor, buildTrigger } from '../src/envelope.js'
import { SAMPLE, scheduleSample } from './fixtures.mjs'

test('原型 key() 口径：sha256(JSON.stringify(values)).slice(0,32)', () => {
  // 常量由 PowerShell 独立算出（sha256('["a","b"]') 的前 32 位十六进制），与原型实现对拍。
  assert.equal(key('a', 'b'), '0473ef2dc0d324ab659d3580c1134e9d')
  assert.equal(key('a', 'b'), key('a', 'b'), '同输入永远同 id')
  assert.notEqual(key('a', 'b'), key('b', 'a'), '顺序参与签名')
})

test('payloadDigest 口径 sha1:<hex>，且与键顺序无关', () => {
  assert.match(sha1Digest('x'), /^sha1:[0-9a-f]{40}$/)
  assert.equal(stableStringify({ a: 1, b: 2 }), stableStringify({ b: 2, a: 1 }))
  const env = sanitizeEnvelope({ ...SAMPLE, payload: { a: 1, b: 2 } })
  const other = sanitizeEnvelope({ ...SAMPLE, payload: { b: 2, a: 1 } })
  assert.equal(env.payloadDigest, other.payloadDigest)
})

test('sanitizeEnvelope 校验 channel/cause/时间，非法输入直接报错', () => {
  assert.throws(() => sanitizeEnvelope({ ...SAMPLE, channel: 'slack' }), /channel/)
  assert.throws(() => sanitizeEnvelope({ ...SAMPLE, cause: 'ping' }), /cause/)
  assert.throws(() => sanitizeEnvelope({ ...SAMPLE, occurredAt: '昨天' }), /occurredAt/)
  assert.throws(() => sanitizeEnvelope(null), /envelope/)
})

test('sanitizeEnvelope 保留 19 字段并把缺省值补齐', () => {
  const env = sanitizeEnvelope(SAMPLE)
  for (const field of ENVELOPE_FIELDS) {
    assert.ok(field in env, `信封缺字段 ${field}`)
  }
  assert.equal(env.schemaVersion, 1)
  assert.equal(env.attempt, 1)
  assert.equal(env.severity, null, '没给严重级就是 null，由 severityFor 推导')
  assert.deepEqual(env.threadKeys, [SAMPLE.threadKey], '单值 threadKey 退化成长度 1 的数组')
  assert.match(env.payloadDigest, /^sha1:[0-9a-f]{40}$/)
  assert.equal(env.dedupKey, key('github-issue', 'owner/repo', SAMPLE.sourceRef))
})

test('buildTrigger：v2 字段按映射表进 Trigger 与 ext', () => {
  const env = sanitizeEnvelope(SAMPLE)
  const { trigger, ext } = buildTrigger(env)

  assert.equal(trigger.id, env.dedupKey, '主键＝原型内容哈希，进 trigger.id')
  assert.equal(trigger.source, 'github', '来源渠道用 source（裁定①）')
  assert.deepEqual(trigger.threads, [{ source: 'github', id: 'github:owner/repo#42' }])
  assert.deepEqual(trigger.actor, { source: 'github', id: 'alice' })
  assert.equal(trigger.at, SAMPLE.occurredAt)
  assert.equal(trigger.text, SAMPLE.title)
  assert.deepEqual(trigger.meta, SAMPLE.payload, 'payload 进 meta（源端原生细节，core 不解释）')
  assert.equal(trigger.url, SAMPLE.sourceRef)
  assert.equal(trigger.human, false)

  assert.equal(ext.cause, 'issue')
  assert.equal(ext.repo, 'owner/repo')
  assert.deepEqual(ext.labels, ['bug', 'p1'])
  assert.equal(ext.severity, 'p2', 'P-3：没给严重级时默认 p2')
  assert.equal(ext.lastErrorCode, '')
  assert.equal(ext.windowBucket, null)
  assert.equal(ext.eventId, SAMPLE.eventId)
})

test('buildTrigger：回复地址走 trigger.channel，来源渠道不再叫 channel', () => {
  const env = sanitizeEnvelope({
    ...SAMPLE,
    channel: 'feishu',
    replyAddress: { source: 'feishu', thread: 'oc_abc', address: 'oc_abc' }
  })
  const { trigger } = buildTrigger(env)
  assert.equal(trigger.source, 'feishu')
  assert.deepEqual(trigger.channel, { source: 'feishu', thread: 'oc_abc', address: 'oc_abc' })
})

test('buildTrigger：非 http(s) 的 sourceRef 不进 url，原值留在 ext', () => {
  const env = sanitizeEnvelope({ ...SAMPLE, sourceRef: 'schedule://owner/repo/job/nightly' })
  const { trigger, ext } = buildTrigger(env)
  assert.equal(trigger.url, undefined)
  assert.equal(ext.sourceRef, 'schedule://owner/repo/job/nightly')
})

test('severityFor：显式值优先；schedule 失败 p2；探针类 p3', () => {
  assert.equal(severityFor({ cause: 'schedule', payload: { errorCode: 'E_TIMEOUT' } }), 'p2')
  assert.equal(severityFor({ cause: 'schedule', probe: true }), 'p3')
  assert.equal(severityFor({ cause: 'issue' }), 'p2')
  assert.equal(severityFor({ cause: 'issue', severity: 'p1' }), 'p1')
})

test('schedule 信封的 lastErrorCode 从 payload 取', () => {
  const env = sanitizeEnvelope(scheduleSample())
  const { ext } = buildTrigger(env)
  assert.equal(ext.lastErrorCode, 'E_TIMEOUT')
  assert.equal(ext.windowBucket, '2026-12-11', '非探针的 schedule 用 UTC 日桶')
  assert.equal(ext.probe, false)
})

// —— 架构评审 MUST-3：lastErrorCode 链路（顶层写法与 payload 写法折成同一个值）——
test('MUST-3：顶层 lastErrorCode 折进信封扩展字段，进 ext 且与主键同源', () => {
  const topLevel = sanitizeEnvelope({
    ...scheduleSample(),
    payload: { message: 'timeout' },
    lastErrorCode: 'E_TIMEOUT'
  })
  const inPayload = sanitizeEnvelope(scheduleSample())
  assert.equal(topLevel.lastErrorCode, 'E_TIMEOUT', '顶层写法必须折进信封扩展字段（原来被丢弃）')
  assert.equal(topLevel.lastErrorCode, inPayload.lastErrorCode, '两种写法折出同一个值')
  assert.equal(buildTrigger(topLevel).ext.lastErrorCode, 'E_TIMEOUT', 'ext.lastErrorCode 不能是空串')
  assert.equal(topLevel.dedupKey, inPayload.dedupKey, '错误码与主键同源：两种写法同一个主键')
})

// —— 架构评审 SHOULD-1：探针类封顶 p3（无人值守场景不许自己叫成事故）——
test('SHOULD-1：探针类事件封顶 p3（显式给 p0/p1 也不许抬高）', () => {
  assert.equal(severityFor({ cause: 'schedule', probe: true, severity: 'p0' }), 'p3')
  assert.equal(severityFor({ cause: 'schedule', probe: true, severity: 'p1' }), 'p3')
  assert.equal(severityFor({ cause: 'schedule', payload: { errorCode: 'PROBE_PING' } }), 'p3')
  assert.equal(severityFor({ cause: 'schedule', severity: 'p1' }), 'p1', '非探针的显式值仍然优先')
})
