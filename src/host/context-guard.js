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

/** 压缩失败的原因分类（issue #243）：能把「压不动」翻译成「为什么、下一步做什么」。
 *  宿主抛出来的多是英文内部错误（400 超窗 / active write handle），直接回给用户等于没说。 */
export function compactErrorInfo(error) {
  const message = String(error?.message ?? error ?? '').slice(0, 300)
  const requested = Number((message.match(/requested\s+(\d+)\s+tokens/i) ?? [])[1])
  const window = Number((message.match(/maximum context length is\s+(\d+)/i) ?? [])[1])
  const detail = {
    ...(Number.isFinite(requested) && requested > 0 ? { requestedTokens: requested } : {}),
    ...(Number.isFinite(window) && window > 0 ? { contextWindow: window } : {}),
  }
  if (/active write handle|already owned/i.test(message)) {
    return { code: 'active_handle', error: '这个会话正开着（有活跃的写句柄），现在压不了', hint: '先关掉它的标签页 / 停掉这次派单，再点一次压缩', ...detail }
  }
  if (/maximum context length|in the messages/i.test(message) || (detail.requestedTokens !== undefined && detail.contextWindow !== undefined && detail.requestedTokens > detail.contextWindow)) {
    return {
      code: 'compact_over_window',
      error: '要压缩的那段历史比模型窗口还长：摘要请求本身超窗，压缩在数学上不可能成功',
      hint: '这次不用再点了。可以让宿主分块摘要，或先给会话换代（记忆在卡上：handoff + 交付物 + 最近评论）',
      ...detail,
    }
  }
  if (/no API key|MISSING_CREDENTIAL|unauthorized|\b401\b|\b403\b/i.test(message)) {
    return { code: 'no_credential', error: '这个模型的凭据没配好，压缩调用发不出去', hint: '到「设置 → 模型」里把 API key 配上再试', ...detail }
  }
  return { code: 'compact_failed', error: message, hint: '', ...detail }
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
