/* p5 watchdog：巡检的执行侧（IO）。判定口径在 watchdog.js（纯函数），这里只做 IO。
 *
 * 硬边界（红线）：
 *   · 写面只有两处：worker 绑定的 state（active→stale）与 task.blocked（by='系统'，只停不前进）
 *   · 不写 signoff / accept、不推进列、不重派、不 abort 活会话、不碰人签判定
 *   · 挂不上（找不到绑定 / 没有 setBindingStale 能力）时只 notify + 账本记 unrouted:true，
 *     不许挑一个「看起来像」的会话去投
 *   · 挂的阻塞不设 until（block-until.js 只有两种条件型），所以只会人工解除
 */

import { configureEventLedger, emitEvent } from './events.js'
import {
  WATCHDOG_BLOCK_PREFIX,
  WATCHDOG_EVENTS,
  WATCHDOG_LEDGER_KEY,
  WATCHDOG_STATE_KEY,
  alreadyIntervened,
  appendWatchdogLedger,
  classifyTask,
  detectRecovery,
  sanitizeWatchdog,
  staleKey,
  bindingCasOk,
  sanitizeWatchdogLedger,
  sanitizeWatchdogState,
} from './watchdog.js'

/** 这次能观测到的「最后一次进展」：卡自身更新时间与最近一条历史里较新的那个。
 *
 * 关键：看门狗自己写进去的记录（history note 以 'watchdog：' 开头）不算进展，
 * 否则「挂阻塞 → 下一轮看到自己的记录 → 判为有进展 → 解除阻塞」会自激。
 */
export function progressAtOf(task) {
  const updated = Number(task?.updatedAt) || 0
  const history = Array.isArray(task?.history) ? task.history : []
  let last = 0
  for (const item of history) {
    if (isWatchdogHistory(item) === true) continue
    const at = Number(item?.at) || 0
    if (at > last) last = at
  }
  return Math.max(updated, last)
}

/** 看门狗自己写的历史行（不算进展）。 */
export function isWatchdogHistory(item) {
  return String(item?.note ?? '').startsWith('watchdog：')
}

/**
 * 绑定读取：默认从 p2 的落库位置读（task.thread.binding）。
 * p2 的形状由 sanitizeThreadBinding 重建，只保留 cardId/cardCode/threadKey/
 * sessionId/boundAt/boundBy/bindingKind/state/subscribers[]/fallback{...}。
 * p2 未合入时这张卡没有 thread ⇒ 读不到绑定 ⇒ 走「只通知不接管」分支（fail-closed）。
 */
export function bindingOfTask(task) {
  const binding = task?.thread?.binding
  if (binding === null || typeof binding !== 'object') return null
  return binding
}

/**
 * 绑定标 stale：写入前在库内重读一次做 CAS（state/sessionId/boundAt 三项都要一致），
 * 不一致就丢弃不写（修订 A2）。只有 worker 绑定能被接管（修订 A1 的负控闸）。
 * 返回 { ok, reason }。
 */
export async function markBindingStale(store, taskId, expected) {
  // store.mutate 返回的是整份 state，不是 fn 的返回值 ⇒ 结果用闭包变量取回。
  let outcome = { ok: false, reason: '绑定已被改动' }
  await store.mutate(draft => {
    const found = (draft.tasks ?? []).find(entry => String(entry?.id ?? '') === String(taskId ?? ''))
    if (found === undefined) { outcome = { ok: false, reason: '卡不存在' }; return }
    const current = bindingOfTask(found)
    if (current === null) { outcome = { ok: false, reason: '卡上没有绑定' }; return }
    if (String(current.bindingKind ?? '') !== 'worker') {
      outcome = { ok: false, reason: '不是 worker 绑定，不接管' }
      return
    }
    if (bindingCasOk(current, expected) !== true) {
      outcome = { ok: false, reason: '绑定已被改动（state/sessionId/boundAt 不一致）' }
      return
    }
    found.thread = { ...(found.thread ?? {}), binding: { ...current, state: 'stale' } }
    found.history = [...(found.history ?? []), {
      at: Date.now(),
      by: '系统',
      status: found.status,
      note: `watchdog：会话不在，按 CAS 把 worker 绑定标为 stale（会话 ${String(current.sessionId ?? '')}）`,
    }]
    outcome = { ok: true }
  })
  return outcome
}

const nowOf = deps => {
  const value = typeof deps?.now === 'function' ? deps.now() : deps?.now
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : Date.now()
}

/**
 * 巡检一次。
 *
 * deps = { now, isLive(sessionId), getBinding(taskId), setBindingStale(taskId, binding, key), notify(text) }
 * 返回 { ok, skipped, findings, actions, writes, ledger }
 */
export async function scanWatchdog(store, deps = {}) {
  try {
    const state = store.snapshot()
    // 事件账本落库（幂等：宿主启动时也会配一次，同一个 store 无副作用）。
    configureEventLedger(store)
    const cfg = sanitizeWatchdog(state.config?.watchdog)
    if (cfg.enabled !== true) {
      return { ok: true, skipped: 'disabled', findings: [], actions: [], writes: 0 }
    }
    const now = nowOf(deps)
    const memory = sanitizeWatchdogState(await store.readSide(WATCHDOG_STATE_KEY).catch(() => null))
    if (deps.force !== true && memory.lastScanAt > 0 && now - memory.lastScanAt < cfg.intervalMs) {
      return { ok: true, skipped: 'interval', findings: [], actions: [], writes: 0 }
    }
    const ledger = sanitizeWatchdogLedger(await store.readSide(WATCHDOG_LEDGER_KEY).catch(() => null))

    const findings = []
    const actions = []
    const rounds = { ...memory.rounds }
    const noProgress = { ...memory.noProgress }
    const pendingBlocks = []
    const pendingUnblocks = []

    for (const task of state.tasks ?? []) {
      if (task === null || typeof task !== 'object') continue
      if (String(task.status ?? '') === 'done') continue
      const dispatch = task.dispatch ?? null
      if (dispatch === null || String(dispatch.state ?? '') !== 'running') continue

      const live = typeof deps.isLive === 'function'
        ? deps.isLive(String(dispatch.sessionId ?? '')) === true
        : false
      // 绑定读取：优先用宿主注入的读法；没注入就按 p2 的落库位置读（task.thread.binding）。
      const binding = typeof deps.getBinding === 'function'
        ? (deps.getBinding(task.id) ?? null)
        : bindingOfTask(task)
      // 标 stale 的写法：优先用宿主注入的写法；没注入就用本模块的 CAS 写（读同一处 task.thread.binding）。
      const setStale = typeof deps.setBindingStale === 'function'
        ? deps.setBindingStale
        : (id, expected) => markBindingStale(store, id, expected)
      const progressAt = progressAtOf(task)
      const deadRounds = live === true ? 0 : (Number(memory.rounds[task.id]) || 0) + 1
      rounds[task.id] = deadRounds
      const noProgressRounds = live === true ? (Number(memory.noProgress[task.id]) || 0) + 1 : 0
      noProgress[task.id] = noProgressRounds

      const bindingKey = staleKey(task.id, binding ?? {})
      const already = alreadyIntervened(ledger, bindingKey)
      const result = classifyTask(task, { now, live, dispatch, progressAt, binding, deadRounds, noProgressRounds, intervened: already }, cfg)
      // 一条判定 = 账本一行：后续只改这一行的 action，不再另起一行（否则同一次判定会出现两行）。
      const rows = result.findings.map(finding => ({ ...finding, taskId: String(task.id) }))
      findings.push(...rows)

      // 恢复：看门狗自己挂的阻塞，会话又活了且重新有进展 ⇒ 解除。
      const recovery = detectRecovery(task, { live, progressAt, now, windowMs: cfg.zeroProgressWindowMs })
      if (recovery !== null) {
        findings.push({ ...recovery, taskId: String(task.id), key: `recover:${String(task.id)}` })
        pendingUnblocks.push({ taskId: String(task.id), key: `recover:${String(task.id)}`, reason: recovery.reason })
      }

      for (const finding of rows) {
        if (finding.action === 'stale') {
          const key = String(finding.key ?? '')
          if (alreadyIntervened(ledger, key) === true) {
            finding.action = 'dedup'
            finding.reason = '同一个绑定已经介入过，本轮不重复介入'
            continue
          }
          if (binding === null || binding === undefined) {
            finding.action = 'unrouted'
            finding.unrouted = true
            finding.reason = '找不到绑定，只通知不接管'
            continue
          }
          if (typeof setStale !== 'function') {
            finding.action = 'unrouted'
            finding.unrouted = true
            finding.reason = '当前实例没有标 stale 的能力（绑定模块未接入），只通知不接管'
            continue
          }
          let outcome = null
          try {
            outcome = await setStale(task.id, binding, key)
          } catch (error) {
            outcome = { ok: false, reason: String(error?.message ?? error).slice(0, 200) }
          }
          if (outcome?.ok === true) {
            actions.push({ action: 'stale', taskId: String(task.id), key })
            finding.action = 'stale'
          } else {
            finding.action = 'cas-mismatch'
            finding.reason = `CAS 不符，未写入：${String(outcome?.reason ?? '绑定已被改动')}`
          }
          continue
        }
        if (finding.action === 'block') {
          // 已经挂着阻塞就不重复挂（只停不前进，等人处理）。
          if (task.blocked !== null && task.blocked !== undefined) {
            finding.action = 'dedup'
            finding.reason = '这张卡已经挂着阻塞，不重复介入'
            continue
          }
          const key = `block:${task.id}:${noProgressRounds}`
          if (alreadyIntervened(ledger, key) === true) {
            finding.action = 'dedup'
            finding.reason = '本轮已介入过，不重复介入'
            continue
          }
          pendingBlocks.push({
            taskId: String(task.id),
            key,
            reason: `${WATCHDOG_BLOCK_PREFIX}${finding.reason}，已停下等人处理`,
          })
          actions.push({ action: 'block', taskId: String(task.id), key })
          finding.action = 'block'
          finding.key = key
          continue
        }
        if (finding.action === 'none' && finding.kind === 'off-duty' && finding.level === 'error') {
          // 没有绑定可接管：只通知（unrouted）。
          finding.action = 'unrouted'
          finding.unrouted = true
        }
      }
    }

    // 账本：一轮的所有 finding 全部落账（K3 的 info 也在里面）。先落账，拿到 seq 再写卡，
    // 这样卡 history 里的介入记录能带上账本 seq（可对账）。
    const batch = findings.map(item => ({
      at: now,
      taskId: String(item.taskId ?? ''),
      kind: String(item.kind ?? ''),
      level: String(item.level ?? ''),
      action: String(item.action ?? 'none'),
      reason: String(item.reason ?? ''),
      key: String(item.key ?? ''),
      unrouted: item.unrouted === true,
    }))
    const appended = appendWatchdogLedger(ledger, batch, cfg.maxLedger)
    const seqOf = (taskId, key, action) => appended.ledger.events.find(item => (
      item.taskId === taskId && item.key === key && item.action === action
    ))?.seq ?? 0

    // 写任务状态：只动 task.blocked（挂 / 解除），不推进列、不写签字。
    let writes = 0
    if (pendingBlocks.length > 0 || pendingUnblocks.length > 0) {
      await store.mutate(draft => {
        for (const item of pendingBlocks) {
          const found = (draft.tasks ?? []).find(entry => entry.id === item.taskId)
          if (found === undefined) continue
          if (found.blocked !== null && found.blocked !== undefined) continue
          const seq = seqOf(item.taskId, item.key, 'block')
          const reason = `${item.reason}（账本 seq ${seq}）`
          found.blocked = { by: '系统', at: now, reason }
          found.blockedReason = reason
          found.history = [...(found.history ?? []), { at: now, by: '系统', status: found.status, note: `watchdog：${reason}` }]
          writes += 1
        }
        for (const item of pendingUnblocks) {
          const found = (draft.tasks ?? []).find(entry => entry.id === item.taskId)
          if (found === undefined) continue
          if (found.blocked === null || found.blocked === undefined) continue
          const seq = seqOf(item.taskId, item.key, 'unblock')
          const reason = `${item.reason}（账本 seq ${seq}）`
          found.blocked = null
          found.blockedReason = ''
          found.history = [...(found.history ?? []), { at: now, by: '系统', status: found.status, note: `watchdog：${reason}` }]
          writes += 1
        }
      })
    }

    await store.writeSide(WATCHDOG_LEDGER_KEY, appended.ledger).catch(() => {})
    await store.writeSide(WATCHDOG_STATE_KEY, { lastScanAt: now, rounds, noProgress }).catch(() => {})

    // 事件账本：off-duty / intervened / recovered 三类（可按 seq 查回来）。
    const offDutySeen = new Set()
    for (const item of findings) {
      if (item.kind === 'off-duty' && item.level === 'error') {
        const dedupKey = `${item.taskId}|${item.key ?? ''}`
        if (offDutySeen.has(dedupKey)) continue
        offDutySeen.add(dedupKey)
        emitEvent(WATCHDOG_EVENTS.OFF_DUTY, { taskId: item.taskId, key: item.key ?? '', reason: item.reason })
      }
    }
    for (const action of actions) {
      emitEvent(WATCHDOG_EVENTS.INTERVENED, { taskId: action.taskId, action: action.action, key: action.key })
    }
    for (const item of pendingUnblocks) {
      emitEvent(WATCHDOG_EVENTS.RECOVERED, { taskId: item.taskId, reason: item.reason })
    }

    // 通知：只通知「需要人看」的那些（unrouted / 掉线确认）。
    if (cfg.notifyEnabled === true && typeof deps.notify === 'function') {
      for (const item of findings) {
        if (item.action !== 'unrouted' && item.action !== 'stale') continue
        try {
          await deps.notify(`【看门狗】${item.taskId}\n${item.reason}`)
        } catch { /* 通知失败不影响账本 */ }
      }
    }

    return { ok: true, skipped: '', findings, actions, writes, ledger: appended.ledger }
  } catch (error) {
    return { ok: false, skipped: 'error', error: String(error?.message ?? error).slice(0, 300), findings: [], actions: [], writes: 0 }
  }
}
