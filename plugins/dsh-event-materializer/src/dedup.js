// 去重：主键（内容哈希）＋ 时间窗桶（附加合并维度）＋ 合并判定。
//
// 口径来自产品拍板：
//   - 主键＝原型内容哈希（原型 core/ids.ts 的 key()）；
//   - 时间窗桶**不进主键**，只作「同哈希同窗内合并」的附加维度，**不得单独决定分卡**；
//   - errorCode 进主键 → 换错误码必须分卡。
import { key, sha1Digest, stableStringify } from './ids.js'

/** 探针/心跳类事件判定：探针类保持 p3，且用 15 分钟桶。 */
export function isProbeEvent(env) {
  if (env?.probe === true) return true
  if (env?.payload?.probe === true) return true
  if (env?.payload?.kind === 'probe') return true
  // 探测判定允许直接看 payload：它只影响 severity 与时间窗桶，**不进主键**；
  // 错误码统一走 errorCodeOf（跳过空串），避免「顶层空串遮蔽 payload 的 PROBE_*」漏判。
  const code = errorCodeOf(env)
  return typeof code === 'string' && code.startsWith('PROBE_')
}

/**
 * 错误码：**唯一取值路径**是信封的规范化字段 `lastErrorCode`。
 * sanitizeEnvelope 已把顶层 lastErrorCode 与 payload.errorCode / payload.code 折进这个字段，
 * 所以「顶层写法」与「payload 写法」在主键里完全等价（不再存在两套口径）。
 * 回落分支只服务「未 sanitize 的原始信封」：两条路径给出**同一个值**，主键仍只有一条。
 *
 * 语义与 envelope.js 的 firstString **完全一致**（架构评审 MUST-6）：只认非空字符串、
 * **跳过空串**。原先用 `??` 判空时，空串不是 nullish —— 顶层 `lastErrorCode:''`
 * 会直接短路、不再回落 payload，导致「原始信封算出的主键 ≠ sanitize 后的主键」
 * ⇒ 跨进程重算主键必然 miss ⇒ 同一故障重复建卡。
 */
export function errorCodeOf(env) {
  const top = env?.lastErrorCode
  const fromPayload = env?.payload?.errorCode
  const fromCode = env?.payload?.code
  if (typeof top === 'string' && top) return top
  if (typeof fromPayload === 'string' && fromPayload) return fromPayload
  if (typeof fromCode === 'string' && fromCode) return fromCode
  return ''
}

/**
 * 稳定作业标识（不是运行实例 id）：把不同定时作业区分开，避免互相吞并。
 * 同样只认信封的规范化字段 `jobId`（顶层 jobId 与 payload.job / payload.jobId 已折进来）。
 * 语义与 firstString 一致：**跳过空串**（架构评审 MUST-6）。
 */
export function jobKeyOf(env) {
  const topJob = env?.jobId
  const payloadJob = env?.payload?.job
  const payloadJobId = env?.payload?.jobId
  if (typeof topJob === 'string' && topJob) return topJob
  if (typeof payloadJob === 'string' && payloadJob) return payloadJob
  if (typeof payloadJobId === 'string' && payloadJobId) return payloadJobId
  return ''
}

/**
 * 既有卡的幂等键字段名：**Studio 卡上叫 eventKey，插件内部叫 dedupKey**（v2 §4.2 / 定稿稿 :176）。
 * 查找既有卡时两个名字都认，否则 C2 用 Studio 形状建卡、C1 用插件字段名找卡就永远 miss。
 */
export function cardKeyOf(card) {
  return card?.eventKey ?? card?.dedupKey ?? null
}

/**
 * 去重主键＝原型内容哈希。
 *   单次事件族（issue/pr/comment/webhook/chat）：key('<source>-<cause>', repo, sourceRef)
 *   重复事件族（schedule）：key('<source>-schedule', repo, errorCode, jobKey)
 * 时间窗桶不在元组里 —— 它是附加合并维度，不进主键。
 */
export function contentHash(env) {
  const source = String(env?.channel ?? '')
  const cause = String(env?.cause ?? '')
  const repo = env?.repo ?? ''
  if (cause === 'schedule') return key(`${source}-${cause}`, repo, errorCodeOf(env), jobKeyOf(env))
  return key(`${source}-${cause}`, repo, String(env?.sourceRef ?? ''))
}

/** 负载摘要：信封给了就用给的，没给按稳定序列化现算。 */
export function payloadDigestOf(env) {
  const given = env?.payloadDigest
  if (typeof given === 'string' && given) return given
  return sha1Digest(stableStringify(env?.payload ?? null))
}

/** 时间窗桶：schedule 默认 UTC 日桶；探针类 15 分钟桶；其它事件族不适用。 */
export function windowBucketFor(env) {
  if (env?.cause !== 'schedule') return null
  const at = Date.parse(env?.occurredAt ?? '')
  if (!Number.isFinite(at)) return null
  return isProbeEvent(env) ? probeBucket(at) : dayBucket(at)
}

/** UTC 日桶，例如 2026-12-11。 */
export function dayBucket(at) {
  const d = new Date(at)
  const year = d.getUTCFullYear()
  const month = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** 15 分钟桶（UTC），例如 2026-12-11T09:00。 */
export function probeBucket(at) {
  const d = new Date(at)
  const minutes = Math.floor(d.getUTCMinutes() / 15) * 15
  const hours = String(d.getUTCHours()).padStart(2, '0')
  return `${dayBucket(at)}T${hours}:${String(minutes).padStart(2, '0')}`
}

/** 指纹：主键 + 内容摘要 + 附加合并维度（桶）。 */
export function fingerprintOf(env) {
  return {
    dedupKey: env?.dedupKey ?? contentHash(env),
    payloadDigest: payloadDigestOf(env),
    windowBucket: windowBucketFor(env)
  }
}

/**
 * 合并判定：
 *   - 同 dedupKey 永远是同一张卡（U1）；
 *   - 同 digest → 只累加 occurrences、正文不重写（U2）；
 *   - digest 变了 → 正文必须刷新（U2 负控）；
 *   - 桶变了 → 仍是同一张卡，只记成新窗口（桶不得单独决定分卡）。
 */
export function planMerge(fingerprint, card) {
  if (!card) {
    return { action: 'create', occurrences: 1, contentRefresh: false, windowChanged: false, mergeMode: 'first', reason: 'no-card' }
  }
  if (cardKeyOf(card) !== fingerprint.dedupKey) {
    return { action: 'create', occurrences: 1, contentRefresh: false, windowChanged: false, mergeMode: 'first', reason: 'key-mismatch' }
  }
  const contentRefresh = card.payloadDigest !== fingerprint.payloadDigest
  const windowChanged = (card.windowBucket ?? null) !== (fingerprint.windowBucket ?? null)
  return {
    action: 'merge',
    occurrences: (card.occurrences ?? 0) + 1,
    contentRefresh,
    windowChanged,
    mergeMode: windowChanged ? 'new-window' : 'same-window',
    reason: contentRefresh ? 'digest-changed' : 'same-content'
  }
}
