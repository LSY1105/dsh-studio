/* p5 watchdog：巡检判定与账本的纯函数（无 IO、无宿主依赖）。
 *
 * 为什么单独一个模块：判定是「阈值 + 三信号」的组合，最容易被后面的接线改坏。
 * 放纯函数里，单测能直接打，不需要起 dsh、不需要真会话。
 *
 * 口径来自定案 d-v1 + 强制修订 v1.1：
 *   K1 在岗（off-duty）  派单印记说在跑，会话其实已经没了
 *   K2 进展（progress）  会话还活着
 *   K3 超时（timeout）  v1 timeoutMs=0 不启用处置，但仍要出 level=info 的记录（采样本）
 *   K4 无进展（no-progress） 会话活着，但长时间看不到任何进展
 *
 * 阈值唯一来源 = config.watchdog；这里只读它，不自己再定一份。
 * 修订要点（照原稿写必错的三处）：
 *   A1 第 6 闸用 bindingKind（p2 没有 binding.kind 字段）
 *   A2 幂等键与 CAS 用 sessionId + boundAt（p2 的 sanitizeThreadBinding 会丢掉 binding.updatedAt）
 *   A3 transitionBinding 的 changed 恒为 true，不能当幂等判据
 */

export const WATCHDOG_LEDGER_KEY = 'watchdog-ledger'
export const WATCHDOG_STATE_KEY = 'watchdog-state'
export const WATCHDOG_LEDGER_CAP = 200
/** 看门狗挂的阻塞用这个前缀；解除时只认自己的前缀，不碰别人挂的阻塞。 */
export const WATCHDOG_BLOCK_PREFIX = '看门狗巡检：'
export const WATCHDOG_EVENTS = {
  OFF_DUTY: 'watchdog/off-duty',
  INTERVENED: 'watchdog/intervened',
  RECOVERED: 'watchdog/recovered',
}

const clampInt = (value, fallback, min, max) => {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.max(min, Math.min(max, Math.round(num)))
}

/** 配置清洗：阈值只在这里定，默认值只是启动值（Q1/Q2 仍待采集）。 */
export function sanitizeWatchdog(raw) {
  const input = raw !== null && typeof raw === 'object' ? raw : {}
  return {
    // 默认关闭：阈值还没标定（Q1/Q2 待采集），先不在这张生产卡上自动挂人。
    enabled: input.enabled === true,
    // 巡检周期：挂在既有 tick（5s）里，但按这个间隔才真巡一次。
    intervalMs: clampInt(input.intervalMs, 30_000, 1_000, 3_600_000),
    // 启动宽限：会话刚起时允许「查不到」，超过才算掉线。
    launchGraceMs: clampInt(input.launchGraceMs, 30_000, 0, 3_600_000),
    // 无进展窗口：超过这个时长没有任何进展才进入 K4 判定。
    zeroProgressWindowMs: clampInt(input.zeroProgressWindowMs, 1_800_000, 1_000, 86_400_000),
    // 无进展确认轮数：连续几轮都判无进展才介入（防抖）。
    zeroProgressRounds: clampInt(input.zeroProgressRounds, 3, 1, 100),
    // 超时阈值：v1 = 0（不启用处置，但照样出 info 记录）。
    timeoutMs: clampInt(input.timeoutMs, 0, 0, 86_400_000),
    // 掉线确认轮数：连续几轮都判会话没了才介入（防误接管活会话）。
    offDutyConfirmRounds: clampInt(input.offDutyConfirmRounds, 2, 1, 100),
    // 人工绑定永不接管；只有 worker 绑定才可能被标 stale。
    maxLedger: clampInt(input.maxLedger, WATCHDOG_LEDGER_CAP, 10, 1_000),
    notifyEnabled: input.notifyEnabled === true,
  }
}

/** 幂等键：stale:<taskId>:<sessionId>:<boundAt>（修订 A2：不用不存在的 binding.updatedAt）。 */
export function staleKey(taskId, binding) {
  return `stale:${String(taskId ?? '')}:${String(binding?.sessionId ?? '')}:${String(binding?.boundAt ?? '')}`
}

/** CAS：写入前重读绑定，只有 state/sessionId/boundAt 三者都与判活时读到的一致才允许改。 */
export function bindingCasOk(binding, expected) {
  if (binding === null || typeof binding !== 'object') return false
  if (String(binding.state ?? '') !== 'active') return false
  if (String(binding.sessionId ?? '') !== String(expected?.sessionId ?? '')) return false
  if (String(binding.boundAt ?? '') !== String(expected?.boundAt ?? '')) return false
  return true
}

/** 第 6 闸：只接管 worker 绑定（修订 A1：字段名是 bindingKind，全仓没有 binding.kind）。 */
export function isWorkerBinding(binding) {
  return String(binding?.bindingKind ?? '') === 'worker'
}

/**
 * 巡检一张卡，产出 findings。
 *
 * ctx = { now, live, dispatch, progressAt, binding, deadRounds, noProgressRounds }
 *  - live：会话此刻还活着吗（宿主给的真判据，不是猜的）
 *  - dispatch：卡上的派单印记（谁在跑、从什么时候开始）
 *  - progressAt：最后一次能观测到的进展时间
 *  - deadRounds / noProgressRounds：连续判定的轮数（跨轮累计，由调用方保存）
 */
export function classifyTask(task, ctx, cfg) {
  const config = sanitizeWatchdog(cfg)
  const now = Number(ctx?.now) || Date.now()
  const findings = []
  const dispatch = ctx?.dispatch ?? task?.dispatch ?? null
  const state = String(dispatch?.state ?? '')
  const running = state === 'running'
  const live = ctx?.live === true
  const at = Number(dispatch?.at) || 0
  const age = at > 0 ? Math.max(0, now - at) : 0
  const binding = ctx?.binding ?? null
  const deadRounds = Math.max(0, Math.trunc(Number(ctx?.deadRounds) || 0))
  const noProgressRounds = Math.max(0, Math.trunc(Number(ctx?.noProgressRounds) || 0))
  const taskId = String(task?.id ?? '')

  if (running === false) return { findings, worst: null }

  // K3 超时：v1 不启用处置（timeoutMs=0），但必须留下 info 记录（采样本用）。
  findings.push({
    kind: 'timeout',
    level: 'info',
    action: 'none',
    reason: `本轮已跑 ${Math.round(age / 1000)} 秒（超时处置 v1 未启用，只记录）`,
  })

  if (live === true) {
    // K2 进展：会话活着。
    findings.push({ kind: 'progress', level: 'info', action: 'none', reason: '会话还活着' })
    // K4 无进展：会话活着但长时间没有进展。
    const progressAt = Number(ctx?.progressAt) || 0
    if (progressAt > 0 && now - progressAt > config.zeroProgressWindowMs) {
      const minutes = Math.round(config.zeroProgressWindowMs / 60_000)
      if (noProgressRounds >= config.zeroProgressRounds) {
        findings.push({
          kind: 'no-progress',
          level: 'error',
          action: 'block',
          reason: `连续 ${noProgressRounds} 轮巡检都没有观测到任何进展（阈值 ${minutes} 分钟）`,
        })
      } else {
        findings.push({
          kind: 'no-progress',
          level: 'warn',
          action: 'none',
          reason: `距上次进展已超过 ${minutes} 分钟，再确认 ${config.zeroProgressRounds - noProgressRounds} 轮才介入`,
        })
      }
    }
  } else {
    // K1 在岗：印记说在跑，会话其实没了。
    if (age < config.launchGraceMs) {
      findings.push({
        kind: 'off-duty',
        level: 'info',
        action: 'none',
        reason: `会话刚起（${Math.round(age / 1000)} 秒），还在启动宽限 ${Math.round(config.launchGraceMs / 1000)} 秒内`,
      })
    } else if (deadRounds < config.offDutyConfirmRounds) {
      findings.push({
        kind: 'off-duty',
        level: 'warn',
        action: 'none',
        reason: `印记说在跑但会话已经不在（第 ${deadRounds} 轮确认，还差 ${config.offDutyConfirmRounds - deadRounds} 轮）`,
      })
    } else if (binding !== null && binding !== undefined && isWorkerBinding(binding) === false) {
      // 负控闸：人工绑定永不接管。
      findings.push({
        kind: 'off-duty',
        level: 'warn',
        action: 'none',
        reason: '绑定不是 worker 绑定（人工绑定），不接管',
      })
    } else if (binding !== null && binding !== undefined && String(binding.state ?? 'active') !== 'active') {
      // 绑定已经不是 active（可能已 stale）：不接管，也不自动复活（修订口径）。
      // 但如果这个绑定之前已经介入过 ⇒ 本轮记 dedup（重复巡检不得重复介入）。
      findings.push({
        kind: 'off-duty',
        level: 'warn',
        action: ctx?.intervened === true ? 'dedup' : 'none',
        reason: ctx?.intervened === true
          ? '同一个绑定已经介入过，本轮不重复介入'
          : `绑定状态已是 ${String(binding.state ?? '')}，不接管也不自动复活`,
      })
    } else {
      const key = staleKey(taskId, binding)
      findings.push({
        kind: 'off-duty',
        level: 'error',
        action: 'stale',
        key,
        reason: binding === null || binding === undefined
          ? `连续 ${deadRounds} 轮都判会话已不在，但找不到绑定，只通知不接管`
          : `连续 ${deadRounds} 轮都判会话已不在，worker 绑定按 CAS 判 stale`,
      })
    }
  }
  return { findings, worst: worstOf(findings) }
}

/** 最严重的一条：error > warn > info。 */
export function worstOf(findings) {
  const rank = { error: 3, warn: 2, info: 1 }
  let worst = null
  for (const item of Array.isArray(findings) ? findings : []) {
    if (item === null || typeof item !== 'object') continue
    if (worst === null || (rank[item.level] ?? 0) > (rank[worst.level] ?? 0)) worst = item
  }
  return worst
}

/**
 * 恢复判定：这张卡上挂的阻塞是看门狗自己挂的，而会话现在又活了（有近期进展）⇒ 解除。
 * 只认自己前缀的阻塞，别人挂的一律不动。
 * ctx = { live, progressAt, now, windowMs }：windowMs 给了就要求「最近真的有进展」，
 * 否则会话活着但依旧没进展时会反复挂/解（v1 明确要求：会话活着 **且** 有进展才算恢复）。
 */
export function detectRecovery(task, ctx) {
  const blocked = task?.blocked ?? null
  if (blocked === null || blocked === undefined) return null
  if (String(blocked.by ?? '') !== '系统') return null
  if (String(blocked.reason ?? '').startsWith(WATCHDOG_BLOCK_PREFIX) !== true) return null
  if (ctx?.live !== true) return null
  const windowMs = Number(ctx?.windowMs)
  if (Number.isFinite(windowMs) && windowMs > 0) {
    const progressAt = Number(ctx?.progressAt) || 0
    const now = Number(ctx?.now) || Date.now()
    if (progressAt <= 0 || now - progressAt > windowMs) return null
  }
  return {
    kind: 'recovered',
    level: 'info',
    action: 'unblock',
    reason: '会话恢复响应且重新有进展，解除看门狗挂的阻塞',
  }
}

/** 账本清洗：seq 单调，坏数据当没有。 */
export function sanitizeWatchdogLedger(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  const seq = Math.max(0, Math.trunc(Number(source.seq) || 0))
  const events = (Array.isArray(source.events) ? source.events : [])
    .filter(item => item !== null && typeof item === 'object')
    .map(item => ({
      seq: Math.trunc(Number(item.seq) || 0),
      at: Number(item.at) || 0,
      taskId: String(item.taskId ?? ''),
      kind: String(item.kind ?? ''),
      level: String(item.level ?? ''),
      action: String(item.action ?? ''),
      reason: String(item.reason ?? '').slice(0, 300),
      key: String(item.key ?? ''),
      unrouted: item.unrouted === true,
    }))
    .filter(item => item.seq > 0)
    .sort((a, b) => a.seq - b.seq)
  return { seq: Math.max(seq, events.length > 0 ? events[events.length - 1].seq : 0), events }
}

/** 追加一批记录：分配 seq、保留最近 cap 条。 */
export function appendWatchdogLedger(raw, batch, cap = WATCHDOG_LEDGER_CAP) {
  const ledger = sanitizeWatchdogLedger(raw)
  const stamped = []
  let seq = ledger.seq
  for (const item of Array.isArray(batch) ? batch : []) {
    if (item === null || typeof item !== 'object') continue
    seq += 1
    const entry = {
      seq,
      at: Number(item.at) || Date.now(),
      taskId: String(item.taskId ?? ''),
      kind: String(item.kind ?? ''),
      level: String(item.level ?? ''),
      action: String(item.action ?? ''),
      reason: String(item.reason ?? '').slice(0, 300),
      key: String(item.key ?? ''),
      unrouted: item.unrouted === true,
    }
    ledger.events.push(entry)
    stamped.push(entry)
  }
  if (ledger.events.length > cap) ledger.events.splice(0, ledger.events.length - cap)
  return { ledger: { seq, events: ledger.events }, stamped }
}

/** 幂等判据：这个 key 已经介入过就不再介入（修订 A3：不看 transitionBinding 的 changed）。 */
export function alreadyIntervened(ledger, key) {
  const id = String(key ?? '')
  if (id === '') return false
  return sanitizeWatchdogLedger(ledger).events.some(item => (
    item.key === id && (item.action === 'stale' || item.action === 'block')
  ))
}

/** 跨轮计数（掉线轮数 / 无进展轮数）：清洗成 { lastScanAt, rounds, noProgress }。 */
export function sanitizeWatchdogState(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  const rounds = {}
  for (const [key, value] of Object.entries(source.rounds ?? {})) {
    rounds[String(key)] = Math.max(0, Math.trunc(Number(value) || 0))
  }
  const noProgress = {}
  for (const [key, value] of Object.entries(source.noProgress ?? {})) {
    noProgress[String(key)] = Math.max(0, Math.trunc(Number(value) || 0))
  }
  return { lastScanAt: Math.max(0, Number(source.lastScanAt) || 0), rounds, noProgress }
}
