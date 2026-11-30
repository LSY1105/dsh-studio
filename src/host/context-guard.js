/* 上下文闸门：什么时候该让宿主压缩会话历史。
 *
 * 为什么需要它（2026-11-30 用户报障）：专家执行框（派单会话）会把上下文顶到 100%，
 * 宿主提供了 `compaction` 服务（`compactIfNeeded` / `compactNow`），但**我们从来没调用过** ——
 * 派单只在 create/resume 之后一路 followup，长卡（几十轮工具调用）必然把窗口吃满，
 * 之后每一轮都在"上下文已满"的边缘跑。真机台账里能看到单会话峰值 46 万 token。
 *
 * 这个模块只做**纯决策**：给压力与窗口，返回该做什么；真正的压缩由 dispatcher 调宿主服务。
 */

/** 到这个比例就该压缩（留出余量给下一轮的工具结果）。 */
export const CONTEXT_WARN_RATIO = 0.85
/** 到这个比例已经算「溢出」，用 host 的 context-overflow 触发（允许低于常规阈值也压）。 */
export const CONTEXT_HARD_RATIO = 0.97

/** 压力比例（0..1）。窗口未知时返回 null —— 不猜，交给调用方跳过。 */
export function contextRatio(pressureTokens, contextWindow) {
  const used = Number(pressureTokens)
  const window = Number(contextWindow)
  if (!Number.isFinite(used) || !Number.isFinite(window) || window <= 0 || used < 0) return null
  return used / window
}

/**
 * 该不该压缩，以及用哪个触发词：
 *   null             → 不用管
 *   'pressure'       → 常规压力（宿主实现按自己的阈值决定压不压）
 *   'context-overflow' → 已经顶到窗口，允许强制做一次平衡压缩
 */
export function compactionTriggerFor(ratio) {
  if (ratio === null || !Number.isFinite(ratio)) return null
  if (ratio >= CONTEXT_HARD_RATIO) return 'context-overflow'
  if (ratio >= CONTEXT_WARN_RATIO) return 'pressure'
  return null
}

/** 给人看的一句话（写进卡历史/播报）。 */
export function contextLine(ratio, trigger) {
  if (ratio === null) return ''
  const percent = Math.round(ratio * 1000) / 10
  const why = trigger === 'context-overflow' ? '已到窗口上限' : trigger === 'pressure' ? '超过 85% 警戒线' : '正常'
  return `${percent}% · ${why}`
}

/** 一次压缩的结果要不要写进卡历史（只有真的压了才写）。 */
export function compactionSummary(result) {
  if (result === null || result === undefined) return ''
  const shadowed = Number(result.shadowedTokenCount)
  const blocks = Array.isArray(result.summary) ? result.summary.length : 0
  if (!Number.isFinite(shadowed) || shadowed <= 0) return ''
  return `压缩了 ${shadowed} token 的历史（换成 ${blocks} 段摘要）`
}
