/* 上下文闸门的执行侧：量压力 → 让宿主压缩 → 记一笔。
 *
 * 抽成模块的原因很实际：dispatcher.js 有 2000 行闸门，而这段逻辑要带注释才有人看懂。
 * 纯决策（阈值、说明文字）在 context-guard.js；这里只做「跟宿主服务打交道」。
 */

import { statSync } from 'node:fs'
import { join } from 'node:path'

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
  const trigger = force === true ? 'manual' : compactionTriggerFor(ratio)
  if (trigger === null) return null
  /* 真机教训（2026-11-30）：`compactIfNeeded`（自动压缩）**必须在 turn 内**调用，我们在外面调只会拿到
     `compactRegion: no open turn` —— 派单间隙（挂载后 / 每轮前 / 每轮后 / 启动自愈）都不在 turn 里。
     所以这里统一走 `compactNow`（宿主的「手动压缩」入口，自己写 compaction/start 标记），
     压力门槛仍由上面的 ratio 决定，免得白花一次摘要调用。turn 内的自动压缩由宿主自己做（后端一装就有）。 */
  const options = deps.modelFor?.(agent?.expert ?? {}) ?? {}
  let result = null
  try {
    result = await compaction.compactNow({ session, options, runMaintenance: task => task(new AbortController().signal) }, new AbortController().signal)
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
    /* 会话日志体积：压完前后各量一次，才说得清「省了多少」。找不到就返回 null，不猜。 */
    sessionBytes: sessionId => { try { const dir = dispatcher.ctx?.agents?.get?.(sessionId)?.session?.dir; if (!dir) return null; return statSync(join(dir, 'session.v4.jsonl.zstd')).size } catch { return null } },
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
  const availability = compactionAvailability(deps.ctx)
  if (availability.present !== true) {
    deps.note?.('这台机器没装上下文压缩实现（ctx.get("compaction") 为空）：长会话会顶满，见 manual §8.2a')
    return 0
  }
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

/**
 * 这台机器到底有没有上下文压缩实现。
 *
 * 真机教训（2026-11-30）：`compaction` 是**可选服务**，压缩实现（`@deepseek-ai/dsh-compaction-basic`）
 * 没挂进 profile 时 `ctx.get('compaction')` 就是 undefined —— 我们的闸门全部静默跳过，
 * 看起来「代码写好了、就是没压」。所以状态里要能一眼看到它缺，而不是靠猜。
 */
export function compactionAvailability(ctx) {
  const svc = ctx?.get?.('compaction')
  return {
    present: svc !== null && svc !== undefined,
    hasCompactNow: typeof svc?.compactNow === 'function',
    hasCompactIfNeeded: typeof svc?.compactIfNeeded === 'function',
  }
}

/**
 * 显式压缩（人主动点的）：走宿主的 `compactNow` —— 它明确允许「低于自动阈值也压」。
 * 为什么不用 compactIfNeeded + context-overflow：那条路宿主仍会判「没有可压的安全区间」直接返回 null，
 * 真机上就是 compacted=false（2026-11-30 实测）。
 */
export async function compactManual(deps, agent) {
  const session = agent?.session
  if (session === undefined || session === null) return null
  const compaction = deps.ctx?.get?.('compaction')
  if (compaction === null || compaction === undefined || typeof compaction.compactNow !== 'function') return null
  const options = deps.modelFor?.(agent?.expert ?? {}) ?? {}
  const signal = new AbortController().signal
  try {
    return await compaction.compactNow({ session, options, runMaintenance: task => task(signal) }, signal)
  } catch (error) {
    deps.note?.(`手动压缩失败：${String(error?.message ?? error).slice(0, 160)}`)
    throw error
  }
}

/**
 * 手动压一个「不在内存里」的会话：resume → 量 → 压 → 释放。
 *
 * 为什么需要它：启动自愈只扫「在推进的卡」，运维/用户想知道某个历史会话到底压没压、压了多少时，
 * 没有入口只能看日志。这条路由（`POST /agents/compact`）也给「刚升上来还满着的会话」一个即刻可用的开关。
 * 返回压缩前后的文件体积（zstd 日志字节数），这样「压了没压」是量出来的，不是感觉。
 */
export async function compactStoredSession(deps, sessionId, { force = false } = {}) {
  const id = String(sessionId ?? '').trim()
  if (id === '') throw new Error('sessionId is required')
  if (typeof deps.resumeSession !== 'function') throw new Error('宿主没有 agents.resume：这台机器上压不了历史会话')
  let handle
  try {
    handle = await deps.resumeSession(id)
  } catch (error) {
    throw new Error(`resume ${id} 失败：${String(error?.message ?? error).slice(0, 200)}`)
  }
  try {
    const before = deps.sessionBytes?.(id) ?? null
    /* 先量一次压力再压：不给出这个数，「压了没压」只能猜（真机上第一次就是这样，只看到 compacted=false）。 */
    let pressure = null
    try {
      const meter = deps.ctx?.get?.('tokenMeter')
      const raw = meter?.contextPressure?.(handle?.agent?.session)
      const ratio = contextRatio(raw?.pressureTokens, raw?.contextWindow)
      pressure = { pressureTokens: raw?.pressureTokens ?? null, contextWindow: raw?.contextWindow ?? null, ratio }
    } catch { /* 量不到就留 null */ }
    const result = force === true
      ? await compactManual(deps, handle?.agent)
      : await compactTight(deps, handle?.agent, undefined, {})
    const after = deps.sessionBytes?.(id) ?? null
    return {
      sessionId: id,
      compacted: result !== null && result !== undefined,
      shadowedTokenCount: Number(result?.shadowedTokenCount) || 0,
      pressure,
      mode: force === true ? 'compactNow' : 'compactIfNeeded',
      service: (() => {
        const svc = deps.ctx?.get?.('compaction')
        return { present: svc !== null && svc !== undefined, hasCompactNow: typeof svc?.compactNow === 'function', hasCompactIfNeeded: typeof svc?.compactIfNeeded === 'function' }
      })(),
      trigger: force === true ? 'manual' : compactionTriggerFor(pressure?.ratio),
      bytesBefore: before,
      bytesAfter: after,
      bytesSaved: before !== null && after !== null ? before - after : null,
    }
  } finally {
    try { await handle?.dispose?.() } catch { /* 释放失败不影响结果 */ }
  }
}
