// 事件幂等键（eventKey）：建卡时透传，同一个键再次建卡返回既有卡，而不是新建一张。
//
// 口径（REQ-2026-001 p1 §4.2 / §4.5）：
// · eventKey 就是信封的 dedupKey（主键 = 原型内容哈希；时间窗桶只是「同哈希同窗内合并」的附加维度）。
// · 卡上落一个 eventKey 字段：加字段即可，不需要迁移库；旧卡没有这个字段 ⇒ 不参与去重。
// · 查卡走遍历（当前卡量 < 200，一次 O(n) 在毫秒级），不建独立索引。

/** 事件幂等键的长度上限：内容哈希本来就短，超长的一律截断，避免把整段正文塞进键里。 */
export const EVENT_KEY_MAX = 200

/**
 * 归一化事件幂等键：只认字符串与数字，去掉控制字符与首尾空白，截到上限。
 * 其它类型（对象 / 数组 / undefined）一律归一成 '' —— 空键不参与去重，建卡照旧新建。
 */
export function sanitizeEventKey(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return ''
  return String(value).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, EVENT_KEY_MAX)
}

/**
 * 按事件幂等键找卡：命中返回那张卡，找不到返回 null。
 * 比较前两边都归一化，所以 ' abc ' 与 'abc' 视为同一个键。
 */
export function findTaskByEventKey(tasks, key) {
  const wanted = sanitizeEventKey(key)
  if (wanted === '') return null
  const list = Array.isArray(tasks) ? tasks : []
  for (const task of list) {
    if (task === null || typeof task !== 'object') continue
    if (sanitizeEventKey(task.eventKey) === wanted) return task
  }
  return null
}
