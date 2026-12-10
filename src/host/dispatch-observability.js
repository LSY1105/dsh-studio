/* 派单结算的可观测口径（纯函数）。
 *
 * 为什么要有（REQ-2026-002 / p1 · 方案 D1/D4/D5）：
 * 以前「这一轮派单到底跑没跑」只能靠翻会话日志推断 —— 卡片上只有一个
 * `dispatch.state=done`，人看到的是「又派了一轮」，看不到「这一轮 0 产出」。
 * 本机实测 20 个 studio 会话 / 74 轮里 71 轮是错误轮（UNKNOWN_MODEL 67 +
 * RATE_LIMIT 4），17 个会话（85%）是「建了会话、0 工具调用、0 token」的静默秒退，
 * 而看板上完全看不出来。
 *
 * 这里把「一轮派单到底发生了什么」压成一条结构化事件：
 *   { sid, cardId, expert, attempts, turns, toolCalls, input, output,
 *     cacheRead, llmMs, outcome, errorCode, startedAt, endedAt }
 * 挂到卡上的 dispatch.runs（滚动保留最近若干轮），看板直接读它。
 *
 * 口径来源（与架构师方案 §2 一致，两条互相独立的口径）：
 *   B 会话侧 ~/.dsh/sessions/<工作区>/session.v4.jsonl.zstd（多帧 zstd）
 *   C 计量侧 ~/.dsh/fast-mode-metrics.jsonl（llmMs / calls / errors）
 *
 * 本文件只做解析与汇总，不碰 IO：读文件那半在 session-usage.js。
 */

import { summarizeUsage, usageOfEntry } from './usage.js'

/** 一轮派单最多保留几轮结算记录。
 *  6 轮是「看板上能看出这一串派单在空转」的最小够用数；再多就是往 /state 里塞体积
 *  （每轮约 260 字节，12 轮 ≈ 6 KB/卡，75 张卡就是 +450 KB —— 轮询不该为此变胖）。 */
export const DISPATCH_RUN_LIMIT = 6

/**
 * 死锁熔断的默认轮数（方案 D4）：同一列连续这么多轮没换列、且列负责人==稿作者时熔断。
 * 可用 config.agents.deadlockMaxRounds 覆盖（0 或非法值 = 用这个默认）。
 * 默认 3 与 handoff.maxAttempts（retry.max + 1）对齐：催派次数用完的那一轮就熔断，
 * 不再多烧一轮退避重试。
 */
export const DEADLOCK_MAX_ROUNDS = 3

/**
 * 只有「闸门列」才会出现作者不能自审推进的死锁。
 * 待方案 / 待评审这两列要求**别人**定案或评审，作者恰是本列负责人时，
 * 继续派给同一作者就是空转；其它列（开发中 / 待测试…）推不动通常是
 * 「缺信息 / 有缺陷要退回去」，改派解决不了，所以不熔断。
 */
export const DEADLOCK_COLUMNS = ['design', 'review']

/**
 * 从会话日志正文算出这一轮的结算。
 * 坏行跳过，不抛 —— 日志可能正被写、或被截断。
 *
 * options.since：只算这个时刻之后的事件（epoch ms）。**同一张卡的多个轮次共用一个会话**
 * （session-rotation 只在换代时才换目录），不切增量的话第二轮会把第一轮的回合数再数一遍。
 */
export function settlementFromLog(text, options = {}) {
  const lines = String(text ?? '').split('\n')
  const since = Number(options.since ?? 0) || 0
  let turns = 0
  let toolCalls = 0
  let retries = 0
  let startedAt = 0
  let endedAt = 0
  let model = ''
  let outcome = 'unknown'
  let errorCode = ''
  let errorMessage = ''
  const usage = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed[0] !== '{') continue
    let entry = null
    try { entry = JSON.parse(trimmed) } catch { continue }
    const type = String(entry?.type ?? '')
    const time = Number(entry?.time ?? 0) || 0
    if (since > 0 && time > 0 && time < since) continue
    if (type === 'turn/start') {
      turns += 1
      if (startedAt === 0) startedAt = time
    } else if (type === 'tool/call' || type === 'tool-call') {
      /* 真日志里的事件名是 tool/call（旧代码认 tool-call，所以工具调用数恒为 0）。 */
      toolCalls += 1
    } else if (type === 'llm/retry') {
      retries += 1
    } else if (type === 'turn/end') {
      if (time > endedAt) endedAt = time
      const reason = entry?.data?.reason ?? {}
      const kind = String(reason?.kind ?? '')
      if (kind === 'completed') {
        outcome = 'ok'
        errorCode = ''
        errorMessage = ''
      } else if (kind === 'error') {
        outcome = 'error'
        const error = reason?.error ?? {}
        errorCode = String(error?.code ?? '').trim().slice(0, 60)
        /* 错误文案截到 120 字：它是给人看的第一手线索（UNKNOWN_MODEL 那句就说明了
           该改哪个字段），但整段堆进 /state 会把轮询体积顶起来。 */
        errorMessage = String(error?.message ?? '').trim().slice(0, 120)
      }
    }
    const declared = entry?.data?.model ?? entry?.data?.header?.config?.model
    if (typeof declared === 'string' && declared !== '') model = declared
    const used = usageOfEntry(entry)
    if (used !== null) usage.push(used)
  }
  const tokens = summarizeUsage(usage)
  return {
    sid: String(options.sid ?? ''),
    cardId: String(options.cardId ?? ''),
    expert: String(options.expert ?? ''),
    attempts: Number(options.attempts ?? 0) || 0,
    turns,
    toolCalls,
    retries,
    input: tokens.input,
    output: tokens.output,
    cacheRead: tokens.cacheRead,
    calls: tokens.calls,
    total: tokens.total,
    llmMs: Number(options.llmMs ?? 0) || 0,
    outcome,
    errorCode,
    errorMessage,
    model,
    startedAt,
    endedAt,
    durationMs: startedAt > 0 && endedAt > 0 ? Math.max(0, endedAt - startedAt) : 0,
    at: Number(options.at ?? 0) || 0,
  }
}

/** 把一轮结算并进历史（**按时间正序**：最早在前，最新在后，最多 limit 条）。 */
export function appendRun(runs, run, limit = DISPATCH_RUN_LIMIT) {
  const list = Array.isArray(runs) ? runs.filter(item => item !== null && typeof item === 'object') : []
  const max = Number(limit) > 0 ? Number(limit) : DISPATCH_RUN_LIMIT
  return [...list, run].slice(-max)
}

/**
 * 汇总**传入的这一批**结算 —— 看板「派单矩阵」要的那几个数。
 * zeroOutput = 连续两轮 toolCalls=0（方案 D5：直接标红「派单零产出」）。
 * runs 按时间正序（最早在前），所以「最后一轮」是数组最后一个。
 *
 * ⚠ 口径提醒（REQ-2026-002 / p1，架构师评审 F2）：本函数是**窗口口径** ——
 * 只对传进来的这批明细求和。传进来的是「最近 N 轮」，它就会缩水。
 * 看板矩阵与对外发布的累计数请用 summarizeLedger()（累计口径）。
 */
export function summarizeRuns(runs) {
  const list = Array.isArray(runs) ? runs.filter(item => item !== null && typeof item === 'object') : []
  const sum = field => list.reduce((total, item) => total + (Number(item?.[field]) || 0), 0)
  let zeroStreak = 0
  for (let index = list.length - 1; index >= 0; index -= 1) {
    if (Number(list[index]?.toolCalls ?? 0) === 0) zeroStreak += 1
    else break
  }
  const last = list.length > 0 ? list[list.length - 1] : null
  const errorCodes = []
  for (const item of list) {
    const code = String(item?.errorCode ?? '').trim()
    if (code === '') continue
    const previous = errorCodes[errorCodes.length - 1]
    if (previous !== undefined && previous.code === code) previous.count += 1
    else errorCodes.push({ code, count: 1 })
  }
  return {
    rounds: list.length,
    turns: sum('turns'),
    toolCalls: sum('toolCalls'),
    retries: sum('retries'),
    tokens: { input: sum('input'), output: sum('output'), cacheRead: sum('cacheRead'), total: sum('total') },
    lastOutcome: String(last?.outcome ?? ''),
    lastErrorCode: String(last?.errorCode ?? ''),
    lastErrorMessage: String(last?.errorMessage ?? ''),
    errorCodes,
    zeroOutputRounds: zeroStreak,
    zeroOutput: zeroStreak >= 2,
    effective: list.some(item => Number(item?.toolCalls ?? 0) > 0),
    remediation: remediationFor(last?.errorCode, last?.errorMessage),
  }
}

/**
 * 累计账本（**口径 A**）：看板矩阵那几个数是**累计的**，不随明细窗口截断而缩水。
 *
 * 为什么（REQ-2026-002 / p1 · 架构师评审 F2）：
 * 明细 runs 只保留最近 DISPATCH_RUN_LIMIT 轮（/state 每轮全量下发，体积所限）。
 * 如果 summary 直接对窗口求和，看板上「轮次 6」会被读成「这张卡总共只派了 6 轮」——
 * 与 a2 基线（studio_costs：69 次派单、平均 97 秒）口径打架，成本被低估。
 * 所以三样东西各司其职：
 *   dispatch.runs    = 最近 N 轮**明细**（会截断，给人看每一轮发生了什么）
 *   dispatch.totals  = **累计**账本（不截断，这张卡一共派了几轮/调了多少工具/烧了多少 token）
 *   dispatch.summary = 看板读的那份：数字取累计口径，最近一轮的事实在最前面
 */
export function emptyTotals() {
  return {
    rounds: 0,
    turns: 0,
    toolCalls: 0,
    retries: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, total: 0 },
    errorCodes: {},
    effectiveRounds: 0,
    zeroOutputStreak: 0,
  }
}

function num(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/** 把一轮结算并进累计账本（纯函数：同一份账本 + 同一轮 ⇒ 同一份结果，可重放）。 */
export function accumulateTotals(totals, run) {
  const base = emptyTotals()
  const prior = totals !== null && typeof totals === 'object' ? totals : base
  const priorTokens = prior.tokens !== null && typeof prior.tokens === 'object' ? prior.tokens : base.tokens
  const errorCodes = { ...(prior.errorCodes ?? {}) }
  const code = String(run?.errorCode ?? '').trim()
  if (code !== '') errorCodes[code] = num(errorCodes[code]) + 1
  const toolCalls = num(prior.toolCalls) + num(run?.toolCalls)
  return {
    rounds: num(prior.rounds) + 1,
    turns: num(prior.turns) + num(run?.turns),
    toolCalls,
    retries: num(prior.retries) + num(run?.retries),
    tokens: {
      input: num(priorTokens.input) + num(run?.input),
      output: num(priorTokens.output) + num(run?.output),
      cacheRead: num(priorTokens.cacheRead) + num(run?.cacheRead),
      total: num(priorTokens.total) + num(run?.total),
    },
    errorCodes,
    effectiveRounds: num(prior.effectiveRounds) + (num(run?.toolCalls) > 0 ? 1 : 0),
    /* 连续零产出是**累计**口径：窗口截断后也不能把「连续 9 轮」缩成 6。 */
    zeroOutputStreak: num(run?.toolCalls) > 0 ? 0 : num(prior.zeroOutputStreak) + 1,
  }
}

/** 老卡迁移：只有明细时，反推一个保守的账本（只覆盖窗口内的量）。 */
export function totalsFromRuns(runs) {
  const list = Array.isArray(runs) ? runs.filter(item => item !== null && typeof item === 'object') : []
  return list.reduce((totals, run) => accumulateTotals(totals, run), emptyTotals())
}

/** 老卡迁移：只有旧版 summary（窗口口径）时，把它当种子用（历史不归零）。 */
export function totalsFromSummary(summary) {
  if (summary === null || typeof summary !== 'object') return null
  const tokens = summary.tokens !== null && typeof summary.tokens === 'object' ? summary.tokens : {}
  const errorCodes = {}
  for (const item of Array.isArray(summary.errorCodes) ? summary.errorCodes : []) {
    const code = String(item?.code ?? '').trim()
    if (code === '') continue
    errorCodes[code] = num(item?.count)
  }
  return {
    rounds: num(summary.rounds),
    turns: num(summary.turns),
    toolCalls: num(summary.toolCalls),
    retries: num(summary.retries),
    tokens: {
      input: num(tokens.input),
      output: num(tokens.output),
      cacheRead: num(tokens.cacheRead),
      total: num(tokens.total),
    },
    errorCodes,
    effectiveRounds: summary.effective === true ? 1 : 0,
    zeroOutputStreak: num(summary.zeroOutputRounds),
  }
}

/**
 * 看板矩阵读的那份 summary（**累计口径**）：数字取累计账本，
 * 「最近一轮」的事实在前面（lastOutcome / lastErrorCode / 处置建议）。
 * window 字段说明明细只留最近 N 轮 —— 人看到「累计 12 轮」时知道下面只列 6 轮明细。
 */
export function summarizeLedger(totals, runs) {
  const list = Array.isArray(runs) ? runs.filter(item => item !== null && typeof item === 'object') : []
  const last = list.length > 0 ? list[list.length - 1] : null
  const account = totals !== null && typeof totals === 'object' ? totals : emptyTotals()
  const accountTokens = account.tokens !== null && typeof account.tokens === 'object' ? account.tokens : emptyTotals().tokens
  const codes = Object.entries(account.errorCodes ?? {})
    .map(([code, count]) => ({ code, count: num(count) }))
    .filter(item => item.code !== '')
    .sort((left, right) => right.count - left.count || left.code.localeCompare(right.code))
  return {
    rounds: num(account.rounds),
    turns: num(account.turns),
    toolCalls: num(account.toolCalls),
    retries: num(account.retries),
    tokens: {
      input: num(accountTokens.input),
      output: num(accountTokens.output),
      cacheRead: num(accountTokens.cacheRead),
      total: num(accountTokens.total),
    },
    lastOutcome: String(last?.outcome ?? ''),
    lastErrorCode: String(last?.errorCode ?? ''),
    lastErrorMessage: String(last?.errorMessage ?? ''),
    errorCodes: codes,
    zeroOutputRounds: num(account.zeroOutputStreak),
    zeroOutput: num(account.zeroOutputStreak) >= 2,
    effective: num(account.effectiveRounds) > 0,
    remediation: remediationFor(last?.errorCode, last?.errorMessage),
    window: { limit: DISPATCH_RUN_LIMIT, rounds: list.length },
  }
}

/**
 * 错误码 → 人话处置建议（方案 D5：errorCode 旁给一行该谁动）。
 * 分类与架构师方案 §5 的 FM-1~FM-4 对齐；判据与 permanentAgentError 同源但更细。
 */
export function remediationFor(code, message = '') {
  const raw = String(code ?? '').trim()
  const upper = raw.toUpperCase()
  const text = `${raw} ${String(message ?? '')}`
  if (upper === 'UNKNOWN_MODEL' || /has no configured model|unknown model/i.test(text)) {
    return { fm: 'FM-3', action: '模型路由错误：把专家的 model 改成 provider/model（本机可用 minimax-cn/MiniMax-M3.1-Flash）；重试无用，先改配置' }
  }
  if (upper === 'RATE_LIMIT' || /rate_limit_error|rate limit|\b429\b/i.test(text)) {
    return { fm: 'FM-4', action: '配额/限流：升 Token Plan 或开积分自动消耗；这类可重试，退避后再派' }
  }
  if (/MISSING_CREDENTIAL|no API key|invalid api key|unauthorized|forbidden|\b401\b|\b403\b/i.test(text)) {
    return { fm: 'FM-2', action: '凭据没配好：检查该 provider 的凭据，配好后重派（重试无用）' }
  }
  if (/\b404\b|model not found|channel/i.test(text)) {
    return { fm: 'FM-3', action: '模型或通道不可用：确认 provider 与 model 的拼写，以及该通道在本机授权目录里' }
  }
  if (raw === '') return { fm: '', action: '看这一轮的错误日志再决定（没有错误码，通常是 agent 正常结束但没推进卡片）' }
  return { fm: '', action: `查这条错误码 ${raw} 的含义` }
}

/**
 * 死锁熔断的判定（方案 D4 / FM-1）：
 * 同一张卡在同一列连续 N 轮没换列、且**这一列的负责人就是稿作者**时，
 * 继续派给同一作者只是空转（作者不能自审推进）。
 *
 * 返回 { action, reason, suggestedReviewer }：
 *   action = none（不熔断）| reassign（改派非作者）| escalate（转人工）
 *   reason = 'author-is-column-owner'（人一眼能看懂）
 *
 * 纯函数：调用方负责把「列负责人」「稿作者」「候选专家」算好传进来。
 */
export function deadlockDecision(options = {}) {
  const attempts = Number(options.attempts ?? 0) || 0
  const rawMax = Number(options.maxAttempts ?? 3)
  const maxAttempts = Number.isFinite(rawMax) && rawMax > 0 ? rawMax : 3
  const columnId = String(options.columnId ?? '').trim()
  if (columnId !== '' && DEADLOCK_COLUMNS.includes(columnId) === false) {
    return { action: 'none', reason: '', suggestedReviewer: '' }
  }
  if (options.advanced === true) return { action: 'none', reason: '', suggestedReviewer: '' }
  if (attempts < maxAttempts) return { action: 'none', reason: '', suggestedReviewer: '' }
  const owner = String(options.ownerExpertId ?? '').trim()
  const authors = new Set((Array.isArray(options.authorIds) ? options.authorIds : []).map(id => String(id ?? '').trim()).filter(id => id !== ''))
  if (owner === '' || authors.has(owner) === false) return { action: 'none', reason: '', suggestedReviewer: '' }
  const candidates = (Array.isArray(options.candidates) ? options.candidates : []).map(id => String(id ?? '').trim())
  const reviewer = candidates.find(id => id !== '' && authors.has(id) === false)
  if (reviewer === undefined) return { action: 'escalate', reason: 'author-is-column-owner', suggestedReviewer: '' }
  return { action: 'reassign', reason: 'author-is-column-owner', suggestedReviewer: reviewer }
}

/**
 * 卡上「谁写了这一稿」：设计稿的 by + 卡上负责的专家。
 * by 记的是**显示名**（「架构师」），专家 id 是「architect」—— 两边都得认，
 * 否则作者和列负责人对不上（同一个人的两种写法），死锁就检测不出来。
 *
 * **不包括「上一轮派给谁」**：最后跑的那一位只是执行者，不是作者。
 * 把它算成作者的话，QA 在待测试列连跑几轮没推进就会被误判成死锁并被改派给产品经理
 * （2026-12-09 真机回归测试 241 就是这么红的）。
 */
export function designAuthorIds(task, config = {}) {
  const experts = Array.isArray(config?.experts) ? config.experts : []
  const resolveId = raw => {
    const value = String(raw ?? '').trim()
    if (value === '') return ''
    const byId = experts.find(item => String(item?.id ?? '') === value)
    if (byId !== undefined) return String(byId.id)
    const byName = experts.find(item => String(item?.name ?? '') === value)
    if (byName !== undefined) return String(byName.id)
    return value
  }
  const ids = new Set()
  const drafts = Array.isArray(task?.design?.drafts) ? task.design.drafts : []
  for (const draft of drafts) {
    const id = resolveId(draft?.by)
    if (id !== '') ids.add(id)
  }
  const expert = resolveId(task?.expert)
  if (expert !== '') ids.add(expert)
  return [...ids]
}

/**
 * 这一列的「负责人」展开成的专家 id 集合。
 * kind=expert 就是那一位；kind=role 是这个角色位上的所有人；kind=team 是团成员。
 */
export function columnOwnerIds(config, columnId) {
  const raw = config?.columns?.[columnId]
  if (raw === undefined || raw === null) return []
  const experts = Array.isArray(config?.experts) ? config.experts : []
  const teams = Array.isArray(config?.teams) ? config.teams : []
  const kind = String(raw?.kind ?? '')
  const id = String(raw?.id ?? '').trim()
  if (kind === 'expert') return id === '' ? [] : [id]
  if (kind === 'role') return experts.filter(item => String(item?.role ?? '') === id && item.enabled !== false).map(item => String(item.id))
  if (kind === 'team') {
    const team = teams.find(item => String(item?.id ?? '') === id)
    if (team === undefined) return []
    const lead = String(team?.lead ?? '').trim()
    const members = (Array.isArray(team?.members) ? team.members : []).map(item => String(item ?? '').trim())
    return lead === '' ? members : [lead, ...members]
  }
  return []
}

/**
 * 候选改派对象：优先非作者里的 product（产品经理是非作者评审的惯例人选），
 * 其次其它启用中的专家。调用方给「非作者 id 列表」，这里只排序。
 */
export function rankReviewerCandidates(candidates, options = {}) {
  const list = (Array.isArray(candidates) ? candidates : [])
    .filter(item => item !== null && typeof item === 'object')
    .map(item => ({ id: String(item?.id ?? '').trim(), role: String(item?.role ?? '').trim(), name: String(item?.name ?? '').trim() }))
    .filter(item => item.id !== '')
  const preferred = String(options.preferRole ?? 'product').trim()
  list.sort((a, b) => {
    const score = item => (preferred !== '' && item.role === preferred ? 0 : 1)
    return score(a) - score(b) || a.id.localeCompare(b.id)
  })
  return list.map(item => item.id)
}
