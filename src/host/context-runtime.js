/* 上下文闸门的执行侧：量压力 → 让宿主压缩 → 记一笔。
 *
 * 抽成模块的原因很实际：dispatcher.js 有 2000 行闸门，而这段逻辑要带注释才有人看懂。
 * 纯决策（阈值、说明文字）在 context-guard.js；这里只做「跟宿主服务打交道」。
 */

import { compactionSummary, compactionTriggerFor, contextLine, contextRatio } from './context-guard.js'

/**
 * 让一个 agent 的会话按需压缩。
 * @param {object} deps { ctx, note, modelFor }
 * @param {object} agent 活着的 agent（要有 session）
 * @param {object} info  可选 { taskId }：有卡号时把压缩写进卡历史
 * @param {object} options { force }：true = 用 context-overflow 强压（启动自愈用）
 * @param {Function} deps.appendHistory 可选，写卡历史用
 */
export async function compactTight(deps, agent, info, { force = false } = {}) {
  const session = agent?.session
  if (session === undefined || session === null) return null
  const compaction = deps.ctx?.get?.('compaction')
  if (compaction === null || compaction === undefined) return null
  const meter = deps.ctx?.get?.('tokenMeter')
  let ratio = null
  try {
    const pressure = meter?.contextPressure?.(session)
    ratio = contextRatio(pressure?.pressureTokens, pressure?.contextWindow)
  } catch { /* 量不到就不猜 */ }
  if (ratio === null) deps.note?.(`上下文自愈：量不到 ${session.id} 的压力（宿主没有 tokenMeter？），跳过`)
  const trigger = force === true ? 'context-overflow' : compactionTriggerFor(ratio)
  if (trigger === null) return null
  const options = deps.modelFor?.(agent?.expert ?? {}) ?? {}
  let result = null
  try {
    result = await compaction.compactIfNeeded({ session, options }, trigger, new AbortController().signal)
  } catch (error) {
    deps.note?.(`上下文压缩失败（${trigger}）：${String(error?.message ?? error).slice(0, 120)}`)
    return null
  }
  const summary = compactionSummary(result)
  if (summary === '') return null
  deps.note?.(`会话 ${session.id} 上下文 ${contextLine(ratio, trigger)}：${summary}`)
  if (info?.taskId !== undefined && typeof deps.appendHistory === 'function') {
    await deps
      .appendHistory(info.taskId, `上下文 ${contextLine(ratio, trigger)}：${summary}（派单会话自动压缩）`)
      .catch(() => {})
  }
  return result
}

/** dispatcher 侧的依赖打包：它自己只留两行委托（2000 行闸门逼的）。 */
export function dispatcherDeps(dispatcher) {
  return {
    ctx: dispatcher.ctx,
    store: dispatcher.store,
    note: text => dispatcher.note(text),
    modelFor: expert => dispatcher.modelFor(expert),
    appendHistory: (taskId, text) => dispatcher.appendHistory(taskId, text),
    resumeSession: sessionId => dispatcher.ctx.agents.resume({ resumeSessionId: sessionId }),
  }
}

/**
 * 启动自愈，两步：
 *   ① 活着的 studio 会话压力到线就用 context-overflow 强压；
 *   ② 启动那一刻通常**没有**活会话（agent 是按需 resume 的），所以再来一遍「把在推进的卡的老会话
 *      resume 起来、量一次压力、到线就压、然后释放」—— 这样「早就 100% 的历史会话」也能自修复，
 *      不用人手动清。最多处理 5 个，避免启动风暴。
 */
export async function healContexts(deps) {
  let healed = 0
  const agents = deps.ctx?.agents
  const live = agents !== null && agents !== undefined && typeof agents.list === 'function'
    ? agents.list().filter(agent => String(agent?.session?.id ?? '').includes('studio-'))
    : []
  for (const agent of live) {
    try {
      const result = await compactTight(deps, agent, undefined, { force: true })
      if (result !== null && result !== undefined) healed += 1
    } catch { /* 单个会话失败不影响启动 */ }
  }

  /* ② 没有活会话时（刚启动就是这样）：从在推进的卡里取会话 id，resume → 量 → 压 → 释放。
     只碰「开发中 / 待评审 / 待测试 / 待验收 / 待开发」这几列，已完成的卡不动（没必要花那次模型调用）。 */
  const OPEN = new Set(['dev', 'review', 'test', 'accept', 'dev_ready'])
  const tasks = deps.store?.snapshot?.().tasks ?? []
  const candidates = tasks
    .filter(task => OPEN.has(String(task.status ?? "")) && String(task.dispatch?.sessionId ?? "").length > 0)
    .slice(0, 5)
  for (const task of candidates) {
    if (typeof deps.resumeSession !== 'function') break
    let handle
    try {
      handle = await deps.resumeSession(task.dispatch.sessionId)
      deps.note?.(`上下文自愈：已 resume ${task.code || task.id} 的会话 ${task.dispatch.sessionId}`)
    } catch (error) {
      deps.note?.(`上下文自愈：resume ${task.code || task.id} 失败（${String(error?.message ?? error).slice(0, 80)}）`)
      continue
    }
    try {
      const result = await compactTight(deps, handle?.agent, { taskId: task.id })
      if (result !== null && result !== undefined) healed += 1
    } catch { /* 单个会话失败不影响启动 */ }
    finally {
      try { await handle?.dispose?.() } catch { /* 释放失败不影响别的会话 */ }
    }
  }

  if (healed > 0) deps.note?.(`启动自愈：压缩了 ${healed} 个快满的派单会话上下文`)
  return healed
}
