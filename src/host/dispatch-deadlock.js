/* 派单结算写回 + 死锁熔断（方案 D1 / D4 / D5 的落点）。
 *
 * 为什么从 dispatcher.js 拆出来：dispatcher.js 有 2000 行闸门
 * （tests/repo.test.mjs「every host source stays under 2000 lines」），
 * 新逻辑一律放这里，dispatcher.js 只留调用点。
 *
 * 三件事：
 *   D1  一轮派单到底跑没跑 → 写回卡上的 dispatch.runs / dispatch.summary；
 *   D4  作者本人就是本列负责人、且连续几轮推不动 → 熔断改派非作者（或转人工）；
 *   D5  派单矩阵那几个数（回合数 / 工具调用 / 错误码 / 零产出）由宿主算好摊在 dispatch 上。
 */
import {
  DEADLOCK_MAX_ROUNDS,
  accumulateTotals,
  appendRun,
  columnOwnerIds,
  deadlockDecision,
  designAuthorIds,
  rankReviewerCandidates,
  summarizeLedger,
  totalsFromRuns,
  totalsFromSummary,
} from './dispatch-observability.js'
import { readSessionSettlement } from './session-usage.js'
import { emitEvent } from './events.js'

/** 账本字段：写 task.dispatch 时**必须带着走**的那几个。
 *  印记（dispatch）是整条替换的，账本不是 —— 账本是这张卡的历史：
 *  runs（最近几轮明细）/ totals（累计）/ summary（看板矩阵读的那份）/ deadlock（熔断标记）。 */
export const DISPATCH_LEDGER_KEYS = ['runs', 'totals', 'summary', 'deadlock']

/** 印记是整条替换的：上一轮攒下的结算（runs/totals/summary）要跟着走，否则每轮结算把上一轮抹掉。
 *  熔断标记（deadlock）同样要带走 —— 改派那一轮是 markDispatch 整条替换印记，
 *  标记不跟过去，卡上就看不出「这一轮是被熔断改派来的」。
 *
 *  ⚠ 通则（REQ-2026-002 / p1 · 架构师评审 F1）：**凡是写 task.dispatch 的地方都要带账本**。
 *  以前 abortTask 直接 markDispatch 整条替换（印记里没有 runs/summary），
 *  一次「停止」就把这张卡攒下的结算抹光 —— 看板矩阵空了，看起来像「从没跑过」。
 *  账本字段清单见 DISPATCH_LEDGER_KEYS；markDispatch 自己也有一层兜底
 *  （印记没带账本时从旧印记继承），所以以后新加的调用点忘了 carry 也不会再丢历史。
 *
 *  ⚠ 两层优先级（架构师评审 F5，写在这里免得后来人把两条规则搞反）：
 *
 *    carryRuns    —— **prior 覆盖 imprint**：账本永远以库里的（prior）为准。
 *                    所以**调用点若自带账本（imprint 里已经带 runs/totals/summary），
 *                    会被 prior 顶掉**；想让自带账本生效就别用 carryRuns。
 *    markDispatch —— **印记自带则以印记为准**：只有印记没带账本时，才从旧印记继承
 *                    （这一层是兜底，不是「prior 覆盖」）。
 *
 *  另：prior 必须是**当下**的账本。闭包外先读快照再写回去，中间有缝（TOCTOU）：
 *  结算正好落在「读快照」与「闭包执行」之间时，写回去的就是旧账。
 *  要保留账本又不想踩这条缝，用 markDispatchCarrying（prior 在闭包里现读）。 */
export function carryRuns(imprint, prior) {
  const runs = Array.isArray(prior?.runs) ? prior.runs : []
  const kept = { ...imprint }
  if (runs.length > 0) {
    kept.runs = runs
    /* 累计账本（口径 A）：老卡没有 totals 时用明细反推一个保守值。 */
    kept.totals = prior?.totals ?? totalsFromRuns(runs)
    kept.summary = prior?.summary ?? summarizeLedger(kept.totals, runs)
  } else if (prior?.summary !== undefined && prior?.summary !== null) {
    /* 老卡：只有汇总没有明细 —— 照样带过去，别把历史清零。 */
    kept.summary = prior.summary
    kept.totals = prior?.totals ?? totalsFromSummary(prior.summary)
  }
  if (prior?.deadlock !== undefined && prior?.deadlock !== null) kept.deadlock = prior.deadlock
  return kept
}

/**
 * 写一张卡的派单印记（不经工具的字段白名单）。
 *
 *  印记是整条替换的，但**账本必须跟着走**（通则见上方 carryRuns）：
 *  runs（最近几轮明细）/ totals（累计）/ summary（看板矩阵那份）/ deadlock（熔断标记）
 *  是这张卡的历史账 —— 调用方忘了 carryRuns 时由这一层兜底继承。
 *  以前 abortTask 直接整条替换（印记里没有账本），一次「停止」就把这张卡攒下的结算抹光：
 *  看板矩阵空了、零产出红标没了，看起来像「这张卡从没跑过」（真机 2026-12-10）。
 */
export async function markDispatch(store, id, dispatch) {
  await store.mutate(state => {
    const task = state.tasks.find(entry => entry.id === id)
    if (task === undefined) return
    const prior = task.dispatch !== null && typeof task.dispatch === 'object' ? task.dispatch : {}
    const next = { ...dispatch }
    for (const key of DISPATCH_LEDGER_KEYS) {
      if (next[key] === undefined && prior[key] !== undefined) next[key] = prior[key]
    }
    task.dispatch = next
  })
}

/**
 * 写印记，并**在 mutate 闭包里现读现带账本**（架构师评审 F4）。
 *
 *  为什么不能在外面 carry：以前的写法是「闭包外 `store.snapshot()` 读一次 prior →
 *  carryRuns(imprint, prior) 算好 → markDispatch 整条写回去」。快照读与闭包真正执行
 *  之间有缝（TOCTOU）：结算（recordSettlementFor）正好落在这条缝里时，
 *  abort 写回去的就是**旧账**，刚结算的那一轮被顶掉 —— 账本退后一轮（不是抹光，
 *  抹光是 F1 已经修掉的那个）。表现：看板矩阵的轮次比实际少一轮、
 *  累计 token 忽高忽低，像「这轮白跑了」。
 *
 *  这里把 prior 读进闭包：谁后写谁读到的是**最新**账本，账本只增不减。
 *
 *  与 markDispatch 的区别（优先级相反，见 carryRuns 的注释）：
 *   markDispatch        印记自带账本 → 以印记为准；没带才从旧印记继承。
 *   markDispatchCarrying 账本永远以库里的（闭包内现读）为准，印记自带的会被顶掉。
 *  所以：**要保留账本**用本函数，**要重置账本**用 markDispatch 并显式带上账本。
 */
export async function markDispatchCarrying(store, id, imprint) {
  await store.mutate(state => {
    const task = state.tasks.find(entry => entry.id === id)
    if (task === undefined) return
    const prior = task.dispatch !== null && typeof task.dispatch === 'object' ? task.dispatch : {}
    task.dispatch = carryRuns(imprint, prior)
  })
}

/**
 * 这一轮的结算写回卡上（方案 D1 · REQ-2026-002 p1）。
 * 口径 A（会话日志）：回合数、工具调用、重试、token、错误码与文案。
 * 口径 C（fast-mode-metrics）：模型侧的耗时与调用数。
 *
 * 写三样（**口径必须一致，架构师评审 F2**）：
 *   dispatch.runs    = 最近 6 轮**明细**（DISPATCH_RUN_LIMIT，会截断）
 *   dispatch.totals  = **累计**账本（不随窗口截断；数字口径 = 累计）
 *   dispatch.summary = 看板矩阵读的那份：数字取累计，最近一轮的事实在前
 * 老卡没有 totals 时用旧 summary / 明细当种子（保守估计，只可能偏小，不会虚高）。
 *
 * since = 本轮派单时刻：同一张卡的多个轮次共用一个会话，不切增量就会把上一轮再数一遍。
 *
 * deps.readSettlement 可注入（测试用桩换掉真读日志），默认走 session-usage 的真读法。
 */
export async function recordSettlementFor(store, info, deps = {}) {
  const read = typeof deps.readSettlement === 'function' ? deps.readSettlement : readSessionSettlement
  const settlement = await read(String(info?.sessionId ?? ''), {
    cardId: String(info?.taskId ?? ''),
    expert: String(info?.expert ?? ''),
    attempts: Number(info?.attempts ?? 0) || 0,
    since: Number(info?.at ?? 0) || 0,
  })
  if (settlement === null || settlement === undefined) return
  await store.mutate(state => {
    const task = state.tasks.find(item => item.id === info.taskId)
    if (task === undefined) return
    const dispatch = task.dispatch ?? {}
    /* 落盘前去掉冗余字段（cardId 在这张卡上就是它自己）：/state 每轮全量下发，能省则省。 */
    const compact = { ...settlement }
    delete compact.cardId
    const runs = appendRun(Array.isArray(dispatch.runs) ? dispatch.runs : [], compact)
    /* 累计账本（口径 A）：累计值不随明细窗口截断。
       老卡没有 totals 时用旧 summary（窗口口径）或明细反推当种子 —— 历史不归零。 */
    const seed = dispatch.totals ?? totalsFromSummary(dispatch.summary) ?? totalsFromRuns(dispatch.runs)
    const totals = accumulateTotals(seed, compact)
    const summary = summarizeLedger(totals, runs)
    /* 派单矩阵（方案 D5 的那几格）：直接摊在 dispatch 上，看板不用再自己算一遍。
       lastOutcome 非空 = 「有一次派单真跑过」；toolCalls>0 才算有效（方案 D1 的判据）。 */
    task.dispatch = {
      ...dispatch,
      runs,
      totals,
      summary,
      lastOutcome: summary.lastOutcome,
      lastErrorCode: summary.lastErrorCode,
      lastErrorMessage: summary.lastErrorMessage,
      turns: summary.turns,
      toolCalls: summary.toolCalls,
      tokens: summary.tokens,
      zeroOutput: summary.zeroOutput,
      remediation: summary.remediation,
    }
  }).catch(() => {})
}

/**
 * 死锁判定（方案 D4 / FM-1）：本列负责人就是稿作者，且已经连续 N 轮没换列。
 * 不满足时返回 null（照常催派 / 挂阻塞）。
 *
 * 纯函数：config / dispatch / plan 由调用方算好传进来。
 */
export function deadlockPlanFor({ task, column, dispatch, plan, config }) {
  const attempts = Math.max(Number(plan?.attempts ?? 0) || 0, Number(dispatch?.attempts ?? 0) || 0)
  const cfgMax = Number(config?.agents?.deadlockMaxRounds ?? 0)
  const maxAttempts = Number.isFinite(cfgMax) && cfgMax > 0 ? Math.trunc(cfgMax) : DEADLOCK_MAX_ROUNDS
  if (attempts < maxAttempts) return null
  const authorIds = designAuthorIds(task, config)
  if (authorIds.length === 0) return null
  const ownerIds = columnOwnerIds(config, column?.id)
  if (ownerIds.length === 0) return null
  /* 刚跑完的那一位必须是「列负责人 ∩ 稿作者」——只有这种才推不动（禁止自审）。 */
  const lastExpert = String(dispatch?.expert ?? '').trim()
  if (lastExpert === '') return null
  if (ownerIds.includes(lastExpert) === false) return null
  if (authorIds.includes(lastExpert) === false) return null
  const experts = (Array.isArray(config?.experts) ? config.experts : []).filter(item => item.enabled !== false)
  const pool = experts.filter(item => authorIds.includes(String(item?.id ?? '')) === false)
  const ranked = rankReviewerCandidates(pool, { preferRole: 'product' })
  const decision = deadlockDecision({
    attempts,
    maxAttempts,
    advanced: dispatch?.advanced === true,
    columnId: String(column?.id ?? ''),
    ownerExpertId: lastExpert,
    authorIds,
    candidates: ranked,
  })
  if (decision.action === 'none') return null
  return { ...decision, attempts, author: lastExpert, column: column?.label ?? '' }
}

/**
 * 死锁改派（方案 D4）：把卡派给**非作者**继续推进，并把这事写进卡上。
 * 判据：熔断事件里带 reason=author-is-column-owner 与 suggestedReviewer，人一眼能看懂。
 *
 * ctx = Dispatcher 实例（用它自己的 store / note / appendHistory / dispatchCard）。
 * broadcast = 飞书广播函数（可空）。
 */
export async function applyDeadlockReassign(ctx, task, column, deadlock, broadcast = null) {
  const reviewer = String(deadlock?.suggestedReviewer ?? '').trim()
  if (reviewer === '') {
    await parkHandoff(ctx, task, column, { attempts: deadlock?.attempts ?? 0 }, deadlock, broadcast)
    return
  }
  const state = ctx.store.snapshot()
  const expert = (state.config?.experts ?? []).find(item => String(item?.id ?? '') === reviewer)
  const name = expert?.name ?? reviewer
  const note = `死锁熔断改派（reason=author-is-column-owner）：这张卡的稿作者就是「${column.label}」这一列的负责人，继续派给同一作者是空转（作者不能自审推进）；改派给非作者「${name}」继续。suggestedReviewer=${reviewer}`
  const deadlockMark = {
    reason: 'author-is-column-owner',
    suggestedReviewer: reviewer,
    author: String(deadlock?.author ?? ''),
    column: column.id,
    attempts: Number(deadlock?.attempts ?? 0) || 0,
    at: Date.now(),
    note,
  }
  await ctx.store.mutate(draft => {
    const found = draft.tasks.find(item => item.id === task.id)
    if (found === undefined) return
    found.dispatch = { ...(found.dispatch ?? {}), deadlock: deadlockMark }
    found.history = [...(found.history ?? []), { at: Date.now(), status: found.status, by: '系统', note }]
  }).catch(() => {})
  /* 派单那一轮会 markDispatch 整条替换 dispatch 印记；先把标记放进手里这张卡，
     carryRuns 才会把它一起带进新印记（否则熔断痕迹当场就被抹掉）。 */
  task.dispatch = { ...(task.dispatch ?? {}), deadlock: deadlockMark }
  await ctx.appendHistory(task.id, note)
  emitEvent('agent/reassigned', {
    taskId: task.id,
    reason: 'author-is-column-owner',
    suggestedReviewer: reviewer,
    from: String(deadlock?.author ?? ''),
    by: '系统',
  })
  ctx.note(`deadlock reassign ${task.id} → ${name}（author-is-column-owner）`)
  const instruction = `【死锁熔断改派】这张卡的稿作者就是「${column.label}」这一列的负责人，平台已按 reason=author-is-column-owner 把你改派过来（suggestedReviewer=${reviewer}）。缺的是**非作者视角的推进**：请读卡上的需求、方案与评论，判断这稿能不能定案；能定案就按设计闸门把稿定案并推进卡片换列，不能定案就写清缺什么。`
  await ctx.dispatchCard(task, column, `${task.id}:${task.status}:reassign:${Date.now()}`, {
    owner: { kind: 'expert', id: reviewer },
    instruction,
    manual: true,
  })
}

/** 催派次数用完：把卡挂成阻塞，等人补一句更具体的指令再「马上处理」。
 *  不挂阻塞的话，下次 tick 还会在同一张卡上循环判「已用尽」，看不出来需要人介入。
 *  ctx = Dispatcher 实例；broadcast = 飞书广播函数（可空）。 */
export async function parkHandoff(ctx, task, column, plan, deadlock = null, broadcast = null) {
  /* 死锁熔断但列上没有可改派的非作者 → 转人工，并把「缺的是非作者评审」写进原因（D4）。 */
  const deadlocked = deadlock !== null && deadlock !== undefined && String(deadlock?.reason ?? '') === 'author-is-column-owner'
  const reason = deadlocked === true
    ? `AI 连续 ${plan.attempts} 轮跑完都没有推进这张卡（还停在「${column.label}」），而且这一列的负责人就是稿作者（reason=author-is-column-owner）——缺的是**非作者评审**，自动派单推不动了。请人工看一眼：指定一位非作者专家复核这一稿，或补一条更具体的指令后点「马上处理」`
    : `AI 连续 ${plan.attempts} 轮跑完都没有推进这张卡（还停在「${column.label}」），先停下等人：看看卡上缺什么，补一条更具体的指令后点「马上处理」`
  let parked = false
  await ctx.store.mutate(draft => {
    const found = draft.tasks.find(entry => entry.id === task.id)
    if (found === undefined) return
    if (found.blocked !== null && found.blocked !== undefined) return
    found.blocked = { by: '系统', at: Date.now(), reason }
    found.blockedReason = reason
    found.history = [...(found.history ?? []), { at: Date.now(), by: '系统', status: found.status, note: reason }]
    parked = true
  }).catch(() => {})
  if (parked !== true) return
  ctx.note(`催派用完，挂阻塞 ${task.id}`)
  emitEvent('agent/failed', { taskId: task.id, attempts: plan.attempts, exhausted: true, error: reason, by: '系统' })
  if (typeof broadcast === 'function') {
    broadcast(ctx.store.snapshot().config, `【AI 没推进】${task.code || task.id} ${task.title}\n${reason}`)
      .catch(() => undefined)
  }
}
