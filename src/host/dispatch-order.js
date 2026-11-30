/* 派单顺序与卡间依赖（issue #225）。
 *
 * 问题：`tick()` 以前直接遍历 `state.tasks` 数组。而新卡是 unshift 到数组前面的，
 * 于是「拆完卡第一个派的是最后一张」——报告类（依赖前面所有卡）的卡会第一个被派出去。
 * `task.priority` 虽然存在，但全包只出现在提示词里，对「谁先被派」零影响。
 *
 * 这里的规则（纯函数，便于单测）：
 *   1. priority：urgent → normal → relaxed；
 *   2. order：拆卡时按功能点顺序写进来的权重（没写就是 0）；
 *   3. createdAt：更早建的先派（同权重时的稳定次序）；
 *   4. id：最后一道稳定排序，保证同一快照两次排序结果一致。
 *
 * 依赖：`dependsOn` 里的卡必须全部「已完成」，否则这张卡这一轮不派（不是失败，只是排队）。
 */

/** 派单优先级：数字小的先派。 */
export const PRIORITY_RANK = { urgent: 0, normal: 1, relaxed: 2 }

const rankOf = task => PRIORITY_RANK[String(task?.priority ?? '')] ?? PRIORITY_RANK.normal
const orderOf = task => {
  const value = Number(task?.order)
  return Number.isFinite(value) ? value : 0
}
const createdOf = task => {
  const value = Number(task?.createdAt)
  return Number.isFinite(value) ? value : 0
}

/** 按「谁该先被派」排好序（返回新数组，不改入参）。 */
export function orderedTasks(tasks) {
  return [...(Array.isArray(tasks) ? tasks : [])].sort((a, b) => (
    rankOf(a) - rankOf(b)
    || orderOf(a) - orderOf(b)
    || createdOf(a) - createdOf(b)
    || String(a?.id ?? '').localeCompare(String(b?.id ?? ''))
  ))
}

/** 这张卡还在等哪些卡（返回未完成/不存在的依赖 id）。 */
export function waitingFor(task, byId) {
  const deps = Array.isArray(task?.dependsOn) ? task.dependsOn : []
  if (deps.length === 0) return []
  const lookup = byId instanceof Map ? byId : new Map((Array.isArray(byId) ? byId : []).map(item => [String(item?.id ?? ''), item]))
  const waiting = []
  for (const id of deps) {
    const dep = lookup.get(String(id))
    if (dep === undefined || String(dep.status ?? '') !== 'done') waiting.push(String(id))
  }
  return waiting
}

/** 给人看的一句话（写进派单日志，说明为什么这一轮没派它）。 */
export function waitingNote(task, waiting) {
  if (waiting.length === 0) return ''
  const name = task?.code || task?.id || '卡'
  return `${name} 等前置卡完成：${waiting.slice(0, 3).join('、')}`
}

/** 同一张卡的等待原因只记一次（tick 每 5 秒一轮，别刷屏）。 */
export function noteWaiting(holder, task, waiting) {
  const line = waitingNote(task, waiting)
  if (holder.lastWaitingNote === line) return
  holder.lastWaitingNote = line
  holder.note?.(line)
}

/**
 * 这一轮可以派的卡（已按顺序），并把「在等前置卡」的记一次日志。
 * dispatcher 的 tick 只需要 `for (const task of dispatchQueue(this, state.tasks))`，
 * 排序与依赖判据都不必长在 dispatcher 里（那边有 2000 行闸门）。
 */
export function dispatchQueue(holder, tasks) {
  const byId = new Map((Array.isArray(tasks) ? tasks : []).map(item => [String(item?.id ?? ''), item]))
  const ready = []
  for (const task of orderedTasks(tasks)) {
    const waiting = waitingFor(task, byId)
    if (waiting.length > 0) {
      noteWaiting(holder, task, waiting)
      continue
    }
    ready.push(task)
  }
  return ready
}
