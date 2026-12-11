/* 负控用：BUG-003 修复前的 src/host/dispatch-order.js（git HEAD 的逐字节副本，
   2026-12-10 拷出，仅供测试对照「修没修」，不参与打包、不被产品代码引用）。 */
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

/** 多个专家都有待办时按「人」轮流发牌：同一轮不让一个人占满所有槽位。
 *
 *  2026-12-01 用户要求「多专家并行时要尽量平均分配」。只靠全局并发槽位不够：
 *  优先级+order 排出来的队列常常把同一个人的好几张卡排在最前面，于是两个槽位都被甲占住，
 *  乙明明有待办也要等甲跑完。这里保留每人内部的优先级顺序，只在「人」之间轮转。
 *  入参 cards 已按优先级排好，返回新数组；agentOf 为空的（本列没人负责）单独成组排最后。 */
export function balanceByAgent(cards, agentOf) {
  const groups = new Map()
  const order = []
  for (const card of Array.isArray(cards) ? cards : []) {
    const agent = String(agentOf?.(card) ?? '')
    if (!groups.has(agent)) {
      groups.set(agent, [])
      order.push(agent)
    }
    groups.get(agent).push(card)
  }
  /* 没人负责的那组放最后：它们本来就会被 skip，不该占掉前面的位置。 */
  const rest = order.filter(agent => agent !== '')
  const tail = order.filter(agent => agent === '')
  const out = []
  for (let round = 0; ; round += 1) {
    let pushed = false
    for (const agent of [...rest, ...tail]) {
      const bucket = groups.get(agent)
      if (bucket.length > round) {
        out.push(bucket[round])
        pushed = true
      }
    }
    if (!pushed) break
  }
  return out
}

/** 这一轮实际要派的卡：按人轮转 + 每人最多 share 张（扣掉他已经在跑的）。
 *
 *  share = ceil(并发上限 / 有活的专家数)。例：上限 2、甲乙都有待办 → 每人 1 张，
 *  不会出现「甲连占两槽、乙一直排不上」。上限 4、3 个人 → 每人 2 张，第三个仍有机会。
 *  没人负责的卡（ownerOf 解析不出）直接从计划里去掉，不必等 dispatcher 再判一次。 */
export function planDispatch(holder, tasks, options = {}) {
  const { limit = 1, ownerOf, running } = options
  const agentOf = task => {
    const owner = typeof ownerOf === 'function' ? ownerOf(task) : undefined
    return String(owner?.expert?.id ?? owner?.team?.id ?? '')
  }
  const queue = dispatchQueue(holder, tasks).filter(task => agentOf(task) !== '')
  const live = new Map()
  for (const info of running?.values?.() ?? []) {
    const id = String(info?.expert ?? '')
    if (id !== '') live.set(id, (live.get(id) ?? 0) + 1)
  }
  const people = new Set([...queue.map(agentOf), ...live.keys()].filter(id => id !== ''))
  const share = agentShare(limit, people.size)
  const budget = new Map()
  const out = []
  for (const task of balanceByAgent(queue, agentOf)) {
    const agent = agentOf(task)
    const used = (budget.get(agent) ?? 0) + (live.get(agent) ?? 0)
    if (used >= share) continue
    budget.set(agent, (budget.get(agent) ?? 0) + 1)
    out.push(task)
  }
  return out
}

/** 每位专家这一轮最多同时在跑几张：并发槽位按「有活的专家数」均分，至少 1 张。 */
export function agentShare(limit, agentCount) {
  const slots = Math.max(1, Math.trunc(Number(limit) || 1))
  const people = Math.max(1, Math.trunc(Number(agentCount) || 1))
  return Math.max(1, Math.ceil(slots / people))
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
