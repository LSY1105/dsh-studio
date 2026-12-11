// 事件信封：v2 的 19 个字段 → 原型 Trigger ＋ envelope.ext。
//
// 映射口径见 docs/field-mapping.md（该表由 test/mapping.test.mjs 与本文件逐行比对）。
// 冲突处置（产品裁定）：
//   ① v2.channel（来源渠道）→ trigger.source；回复地址 → trigger.channel；
//   ② 去重主键＝原型内容哈希 → trigger.id；时间窗桶只作附加合并维度；
//   ③ Trigger 没有 severity/labels/repo → 外挂 envelope.ext；
//   ④ threadKey 的数组语义 → trigger.threads[]（单值退化为长度 1）。
import { contentHash, errorCodeOf, isProbeEvent, payloadDigestOf, windowBucketFor } from './dedup.js'

/** v2 §1 的 19 个字段（顺序即映射表顺序）。 */
export const ENVELOPE_FIELDS = Object.freeze([
  'schemaVersion', 'eventId', 'channel', 'repo', 'cause', 'subject', 'labels', 'internalTags',
  'actor', 'title', 'payload', 'payloadDigest', 'sourceRef', 'occurredAt', 'receivedAt',
  'dedupKey', 'threadKey', 'severity', 'attempt'
])

export const CHANNELS = Object.freeze(['github', 'gitee', 'gitlab', 'feishu', 'schedule', 'local'])
export const CAUSES = Object.freeze(['issue', 'pr', 'comment', 'schedule', 'webhook', 'chat'])
export const SEVERITIES = Object.freeze(['p0', 'p1', 'p2', 'p3'])

/** 规范化并校验一个事件信封。 */
export function sanitizeEnvelope(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('envelope 必须是对象')
  const raw = input
  const channel = oneOf(raw.channel, CHANNELS, 'channel')
  const cause = oneOf(raw.cause, CAUSES, 'cause')
  const eventId = nonEmptyString(raw.eventId, 'eventId')
  const occurredAt = isoTime(raw.occurredAt, 'occurredAt')
  const receivedAt = isoTime(raw.receivedAt ?? raw.occurredAt, 'receivedAt')
  const payload = raw.payload && typeof raw.payload === 'object' && !Array.isArray(raw.payload) ? raw.payload : {}

  const base = {
    schemaVersion: Number.isFinite(raw.schemaVersion) ? raw.schemaVersion : 1,
    eventId,
    channel,
    repo: typeof raw.repo === 'string' && raw.repo ? raw.repo : null,
    cause,
    subject: typeof raw.subject === 'string' ? raw.subject : '',
    labels: stringList(raw.labels),
    internalTags: stringList(raw.internalTags),
    actor: typeof raw.actor === 'string' ? raw.actor : '',
    title: typeof raw.title === 'string' ? raw.title : '',
    payload,
    sourceRef: typeof raw.sourceRef === 'string' ? raw.sourceRef : '',
    occurredAt,
    receivedAt,
    attempt: Number.isFinite(raw.attempt) ? raw.attempt : 1
  }

  const threadKey = typeof raw.threadKey === 'string' && raw.threadKey ? raw.threadKey : null
  const threadKeys = Array.isArray(raw.threadKeys) ? stringList(raw.threadKeys) : threadKey ? [threadKey] : []

  return {
    ...base,
    payloadDigest: typeof raw.payloadDigest === 'string' && raw.payloadDigest ? raw.payloadDigest : payloadDigestOf({ payload }),
    dedupKey: typeof raw.dedupKey === 'string' && raw.dedupKey ? raw.dedupKey : contentHash(base),
    threadKey,
    threadKeys,
    severity: raw.severity == null ? null : oneOf(raw.severity, SEVERITIES, 'severity'),
    // —— 以下是 19 字段之外的信封可选扩展，供需求归属（§2.5）与物化器使用 ——
    requirementId: typeof raw.requirementId === 'string' && raw.requirementId ? raw.requirementId : null,
    pointId: typeof raw.pointId === 'string' && raw.pointId ? raw.pointId : null,
    project: typeof raw.project === 'string' && raw.project ? raw.project : null,
    addressed: raw.addressed === 'mention' || raw.addressed === 'direct' ? raw.addressed : null,
    human: typeof raw.human === 'boolean' ? raw.human : null,
    replyAddress: raw.replyAddress && typeof raw.replyAddress === 'object' ? raw.replyAddress : null,
    probe: raw.probe === true,
    jobId: typeof raw.jobId === 'string' && raw.jobId ? raw.jobId : null
  }
}

/** 严重级缺省推导（P-3）：显式值优先；schedule 失败 p2；探针类 p3；其余 p2。 */
export function severityFor(env) {
  if (env?.severity && SEVERITIES.includes(env.severity)) return env.severity
  if (env?.cause === 'schedule') return isProbeEvent(env) ? 'p3' : 'p2'
  return 'p2'
}

/** 构建原型 Trigger ＋ envelope.ext。 */
export function buildTrigger(env) {
  const threadKeys = env.threadKeys ?? (env.threadKey ? [env.threadKey] : [])
  const trigger = {
    id: env.dedupKey,
    source: env.channel,
    threads: threadKeys.map((id) => ({ source: env.channel, id })),
    actor: { source: env.channel, id: env.actor },
    human: env.human ?? env.payload?.actorType === 'user',
    at: env.occurredAt,
    text: env.title,
    meta: env.payload
  }
  if (env.addressed) trigger.addressed = env.addressed
  if (env.replyAddress) {
    trigger.channel = {
      source: env.replyAddress.source ?? env.channel,
      thread: env.replyAddress.thread ?? threadKeys[0] ?? '',
      address: env.replyAddress.address ?? env.replyAddress
    }
  }
  if (isHttpUrl(env.sourceRef)) trigger.url = env.sourceRef

  const ext = {
    schemaVersion: env.schemaVersion,
    eventId: env.eventId,
    cause: env.cause,
    dedupKey: env.dedupKey,
    payloadDigest: env.payloadDigest,
    sourceRef: env.sourceRef,
    occurredAt: env.occurredAt,
    receivedAt: env.receivedAt,
    attempt: env.attempt,
    severity: severityFor(env),
    labels: env.labels,
    internalTags: env.internalTags,
    repo: env.repo,
    lastErrorCode: errorCodeOf(env),
    threadKeys,
    subject: env.subject,
    windowBucket: windowBucketFor(env),
    probe: isProbeEvent(env)
  }
  return { trigger, ext }
}

function oneOf(value, allowed, name) {
  if (!allowed.includes(value)) {
    throw new TypeError(`${name} 必须是 ${allowed.join('|')} 之一，收到 ${JSON.stringify(value)}`)
  }
  return value
}

function nonEmptyString(value, name) {
  if (typeof value !== 'string' || !value) throw new TypeError(`${name} 必须是非空字符串`)
  return value
}

function isoTime(value, name) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    throw new TypeError(`${name} 必须是 ISO8601 时间字符串`)
  }
  return value
}

function stringList(value) {
  if (!Array.isArray(value)) return []
  return value.filter((item) => typeof item === 'string')
}

function isHttpUrl(value) {
  return typeof value === 'string' && /^https?:\/\//i.test(value)
}
