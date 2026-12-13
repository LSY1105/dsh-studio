// 插件公开入口：纯函数集合，无副作用、无网络、无 Studio / DSH 内核依赖。
export { key, sha1Digest, stableStringify } from './ids.js'
export {
  contentHash,
  payloadDigestOf,
  windowBucketFor,
  dayBucket,
  probeBucket,
  fingerprintOf,
  planMerge,
  isProbeEvent,
  errorCodeOf,
  jobKeyOf
} from './dedup.js'
export { ENVELOPE_FIELDS, CHANNELS, CAUSES, SEVERITIES, sanitizeEnvelope, severityFor, buildTrigger } from './envelope.js'
export {
  MATERIALIZED_BY,
  COLUMN_BY_CAUSE,
  ROLE_BY_CAUSE,
  routeFor,
  cardTypeFor,
  attributeRequirement,
  planCard
} from './materialize.js'
