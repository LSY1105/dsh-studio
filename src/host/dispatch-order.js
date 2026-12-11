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

/** 这张卡这一轮还能不能被派（BUG-003 的 a6）。
 *
 *  - `status === 'done'`：**不参与派单**。已完成的卡在 dispatcher.js:905 会被丢掉，
 *    可它先进了队列：探针 v17 实测 3 张 done 卡吃掉了 product 3/3 的份额，
 *    还把 people 从 3 撑到 4、把 share 从 ceil(8/2)=4 压到 ceil(8/3)=3 ——
 *    等于 done 卡替所有专家把名额压低。先滤掉，份额才算得准。
 *  - `dispatch.state === 'done'` 的卡**要留着**：dispatcher.js:941-957 的「催派」路径
 *    （AI 跑完但没换列 → 冷却后再催一次）靠它进计划；滤掉等于废掉催派机制。 */
const isDispatchable = task => String(task?.status ?? '') !== 'done'

/** 这一轮「大概率派不出去」的判据（BUG-003 的 a9）。
 *
 *  dispatcher 的派单循环里有一串 continue：阻塞中、退避冷却中、印记还在跑、
 *  跑完已推进 —— 这些卡这一轮拿不到新会话，却照样占着计划里的名额，
 *  把真正能发的卡挤到队列尾（BUG-003 现场：研发 3 张待派卡一张没派出去，
 *  别人家的卡倒派出去了）。
 *
 *  这里只判**配额口径**（「这一轮会不会真发牌」），让 remaining / share / people
 *  只按真会发牌的卡算。它**不决定派不派**：判定为发不出去的卡照样留在计划里，
 *  dispatcher 仍要过它们一眼 —— 催派、印记回收、条件自动解阻都走这条路径，
 *  从计划里删掉就等于废掉那三个机制。
 *
 *  返回空串 = 本轮会发牌；否则返回「不占名额」的原因。 */
export function dispatchBlocker(task, now = Date.now()) {
  const status = String(task?.status ?? '')
  if (status === 'done') return 'done'
  if (task?.blocked !== null && task?.blocked !== undefined) return 'blocked'
  if ((Number(task?.retryAt) || 0) > Number(now)) return 'cooldown'
  const mark = task?.dispatch
  if (mark && typeof mark === 'object' && String(mark.status ?? '') === status) {
    const state = String(mark.state ?? '')
    if (state === 'running') return 'running'
    if (state === 'stopped') return 'stopped'
    if (state === 'stalled') return 'stalled'
    if ((state === 'done' || state === 'idle') && mark.advanced === true) return 'advanced'
  }
  return ''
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

/** 这一轮实际要派的卡：按人轮转 + 每人本轮最多 share 张新卡，且不超全局剩余容量。
 *
 *  口径（BUG-003，2026-12-10 修）：
 *  ① 全局硬约束：本轮**新派**的张数 ≤ 剩余容量 remaining = 并发上限 − 在跑会话数。
 *     在跑的会话已经占着槽位，不能再往上加。
 *  ② 人均份额 share = ceil(上限 / 有待办卡的专家数)：每人这一轮最多新派 share 张，
 *     **不再把「他已经在跑几张」从份额里扣掉**。
 *     2026-12-01 那版（39386c0）把在跑数扣进份额，于是「在跑 2 张、份额正好 2」的专家
 *     一张新卡都排不上 —— BUG-003 现场：研发 3 张待派卡一张没派出去，别人家的卡倒派出去了。
 *  ③ 只算**有待办卡**的专家：手上有活儿的人分份额，手上没活儿（只是在跑）的不摊薄份额。
 *  ④ 顺序可预期：优先级排好后按人轮转（每人内部保持优先级顺序）；被跳过的卡写明跳过理由。
 *  ⑤ 已完成的卡不进队列（a6）：它反正派不出去（dispatcher.js:905 会丢），却会占掉别人的
 *     份额、还把 share 压低 —— 在算 people/share 之前先滤掉。
 *  没人负责的卡（ownerOf 解析不出）直接从计划里去掉，不必等 dispatcher 再判一次。 */
export function planDispatch(holder, tasks, options = {}) {
  const { limit = 1, ownerOf, running, now = Date.now() } = options
  /* ownerOf 在 dispatcher 里不便宜（ownerFor + loadByExpert），一张卡只问一次。 */
  const ownerCache = new Map()
  const ownerOfTask = task => {
    const key = String(task?.id ?? '')
    const cached = ownerCache.get(key)
    if (cached !== undefined) return cached
    const owner = typeof ownerOf === 'function' ? ownerOf(task) : undefined
    const info = {
      agent: String(owner?.expert?.id ?? owner?.team?.id ?? ''),
      name: String(owner?.name ?? owner?.expert?.name ?? owner?.team?.name ?? ''),
    }
    ownerCache.set(key, info)
    return info
  }
  const queue = []
  for (const task of dispatchQueue(holder, tasks)) {
    const info = ownerOfTask(task)
    if (info.agent === '') continue
    queue.push({ task, agent: info.agent, name: info.name })
  }
  /* a9：把「这一轮真会发牌」与「这一轮发不出去」分开。
     只有前者计入名额（remaining / share / people）：阻塞中 / 退避冷却中 /
     印记还在跑 / 跑完已推进的卡，dispatcher 都会 continue 掉 —— 它们拿不到
     新会话，却照样占着计划里的名额，把真正能发的卡挤到队列尾。
     判定为「发不出去」的卡**照样留在计划里**（见 return 处的注释）。 */
  const ready = []
  const deferred = []
  for (const item of queue) {
    const blocker = dispatchBlocker(item.task, now)
    if (blocker === '') ready.push(item)
    else deferred.push({ ...item, reason: blocker })
  }
  const liveTotal = [...(running?.values?.() ?? [])].length
  const slots = Math.max(1, Math.trunc(Number(limit) || 1))
  const remaining = Math.max(0, slots - liveTotal)
  const people = new Set(ready.map(item => item.agent))
  const share = agentShare(slots, people.size)
  const taken = new Map()
  const out = []
  const skipped = []
  for (const item of balanceByAgent(ready, entry => entry.agent)) {
    if (out.length >= remaining) { skipped.push({ ...item, reason: 'capacity' }); continue }
    const used = taken.get(item.agent) ?? 0
    if (used >= share) { skipped.push({ ...item, reason: 'share' }); continue }
    taken.set(item.agent, used + 1)
    out.push(item.task)
  }
  noteSkipped(holder, skipped, { slots, liveTotal, share })
  noteDeferred(holder, deferred)
  /* 计划成员 = 真会发牌的 + 这一轮发不出去但 dispatcher 仍要过一眼的。
     顺序上把「发不出去」的放在前面：它们只会被 continue，不占槽位，
     这样催派 / 印记回收 / 条件自动解阻每轮都够得着。 */
  return [...deferred.map(item => item.task), ...out]
}

/** 被跳过的卡写一条看得见的理由（同一张卡、同一条理由只记一次，别每 5 秒刷屏）。
 *  「没派」也要有说法：不然面板上只看到别人家的卡在动，轮空的卡一声不吭。 */
function noteSkipped(holder, skipped, ctx) {
  if (!Array.isArray(skipped) || skipped.length === 0) return
  const seen = holder.dispatchSkipNotes instanceof Map ? holder.dispatchSkipNotes : (holder.dispatchSkipNotes = new Map())
  const alive = new Set()
  for (const item of skipped) {
    const key = String(item.task?.id ?? '')
    alive.add(key)
    const code = item.task?.code || key || '卡'
    const reason = item.reason === 'share'
      ? `${code} 本轮没派：${item.name || item.agent} 已达本轮人均份额 ${ctx.share} 张`
      : `${code} 本轮没派：并发槽位已满（在跑 ${ctx.liveTotal}/${ctx.slots}），顺延到下一轮`
    if (seen.get(key) === reason) continue
    seen.set(key, reason)
    holder.note?.(reason)
  }
  /* 这一轮没被跳过的卡，从去重表里清掉：它下一轮再被跳过时还要重新说一次。 */
  for (const key of [...seen.keys()]) if (!alive.has(key)) seen.delete(key)
}

/** 「这一轮发不出去」的卡也写一条看得见的理由。
 *  单独一张去重表：跟 quota 跳过的那张分开，免得 noteSkipped 的清理逻辑
 *  把这里的条目删掉、下一轮又重复刷一遍。 */
function noteDeferred(holder, deferred) {
  if (!Array.isArray(deferred) || deferred.length === 0) return
  const seen = holder.dispatchDeferNotes instanceof Map ? holder.dispatchDeferNotes : (holder.dispatchDeferNotes = new Map())
  const labels = {
    blocked: '卡在阻塞中（等人或等条件）',
    cooldown: '失败退避冷却中',
    running: '这一列的会话还在跑',
    stopped: '被人停过，等重新起',
    stalled: '印记停摆，待回收',
    advanced: '上一轮已推进到下一棒',
  }
  for (const item of deferred) {
    const key = String(item.task?.id ?? '')
    const code = item.task?.code || key || '卡'
    const reason = `${code} 本轮没派：${labels[item.reason] ?? item.reason}`
    if (seen.get(key) === reason) continue
    seen.set(key, reason)
    holder.note?.(reason)
  }
}

/** 每位专家这一轮最多新派几张：并发槽位按「有待办卡的专家数」均分，至少 1 张。
 *  这是**软上限**（本轮新派的张数），不再把「他已经在跑几张」算进去 —— BUG-003 的口径。 */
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
  const all = Array.isArray(tasks) ? tasks : []
  /* byId 必须收全量卡：依赖里那张「已完成的卡」要能被认出来（waitingFor 靠它放行）。 */
  const byId = new Map(all.map(item => [String(item?.id ?? ''), item]))
  const ready = []
  for (const task of orderedTasks(all)) {
    /* 已完成的卡不参与派单（a6）：它反正派不出去，却会白占别人的份额。 */
    if (!isDispatchable(task)) continue
    const waiting = waitingFor(task, byId)
    if (waiting.length > 0) {
      noteWaiting(holder, task, waiting)
      continue
    }
    ready.push(task)
  }
  return ready
}
