// 内容标识工具。
//
// 原型 `core/ids.ts` 的口径：同输入永远同 id ——
//   createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0, 32)
// 原型仓库不在本机（未落盘），所以按同一算法重写一份，并用 test/envelope.test.mjs 里
// 独立算出的常量把它钉住，避免实现与原型口径漂移。
import { createHash } from 'node:crypto'

/** 内容哈希：同输入永远同 id（原型 core/ids.ts 的 key）。 */
export function key(...values) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0, 32)
}

/** 负载摘要：v2 §1.12 的 payloadDigest 口径（sha1:<hex>）。 */
export function sha1Digest(value) {
  return `sha1:${createHash('sha1').update(value).digest('hex')}`
}

/** 稳定序列化：键排序后序列化，保证同样的 payload 得到同样的摘要。 */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`
}
