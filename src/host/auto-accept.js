// 自动验收：待验收卡的准出全绿后自动进「已完成」（2026-12-02 用户决定）。
//
// 为什么放开：卡上每一项都有可验标准（清单 / 用例 / 交付物 / 项目检查 / 评审 / 子卡），
// 再让人写一句结论等于把签字变成形式——真机上 5 条人签里有 4 条写的是「确认 / OK」。
// 现在：可验项全绿就由派单 tick 自动收口，并写一条**带证据摘要**的系统验收记录；
// 需求级验收签字仍然要人（那是「这批交付我认了」的责任锚点，见 requirement-gate.js）。
//
// 纯函数放这里，派单器只负责调；口径单测在 tests/gates.test.mjs。
import { isExecutable } from './case-strength.js'
import { dispatchPhase } from './dispatch-state.js'
import { emitEvent } from './events.js'

/** 自动验收的「签字人」：不是人，也不是 AI —— 系统按规则收口。 */
export const AUTO_ACCEPTOR = '系统'

/** 自动完成的证据摘要：写进签字记录与历史，回答「凭什么算完成」。 */
export function autoAcceptNote(task) {
  const checklist = Array.isArray(task?.checklist) ? task.checklist : []
  const cases = Array.isArray(task?.cases) ? task.cases : []
  const executable = cases.filter(item => isExecutable(item))
  const passed = executable.filter(item => item.result === 'pass')
  const artifacts = Array.isArray(task?.artifacts) ? task.artifacts : []
  const readable = artifacts.filter(item => String(item?.content ?? '').trim() !== '' || String(item?.ref ?? '').trim() !== '')
  const review = String(task?.coding?.review?.status ?? '')
  const bits = [
    `清单 ${checklist.filter(item => item.done === true).length}/${checklist.length}`,
    cases.length === 0 ? '无用例' : `用例 ${passed.length}/${executable.length} 条通过`,
    `交付物 ${readable.length}/${artifacts.length} 件可读`,
  ]
  if (review !== '') bits.push(`代码评审 ${review}`)
  return bits.join(' · ')
}

/**
 * 这张卡现在该不该自动收口。
 *
 * 只认「待验收」这一列：前几列即使门禁全绿也还没走到验收；已完成的卡不重复处理。
 * 有派单会话还在跑（`live`）或占着并发槽位（`busy`）时先不动——它可能正在补证据。
 */
export function shouldAutoComplete(task, gate, options = {}) {
  if (task === null || task === undefined) return false
  if (String(task.status ?? '') !== 'accept') return false
  if (gate?.ready !== true) return false
  if (task.blocked !== null && task.blocked !== undefined) return false
  if (options.live === true || options.busy === true) return false
  return true
}

/**
 * 扫一遍待验收卡，准出全绿的就收口；返回这次收了几张。
 *
 * engine 由派单器传入（store / busy / hasLiveSession / note / exitGate），
 * 这样自动验收不必长在 dispatcher.js 里（那边有 2000 行闸门）。
 */
export async function runAutoComplete(engine, state, exitGate) {
  const store = engine?.store
  if (typeof exitGate !== 'function' || store === null || store === undefined) return 0
  let count = 0
  for (const task of state?.tasks ?? []) {
    if (String(task.status ?? '') !== 'accept') continue
    const dispatch = task.dispatch ?? null
    const phase = dispatch !== null && String(dispatch.status ?? '') === 'accept'
      ? dispatchPhase(task, { isLive: sessionId => engine.hasLiveSession?.(sessionId) === true })
      : ''
    /* 只有「会话真的在跑」才等；stopped / idle 是人主动停的，卡上门禁已经全绿就该收口。 */
    const live = phase === 'running'
    const busy = engine.busy?.(task.id) === true
    if (!shouldAutoComplete(task, exitGate(state, task), { live, busy })) continue
    await completeTask(store, engine, task)
    count += 1
  }
  return count
}

/** 自动验收落库：状态、系统签字记录（actorKind=system）、历史、派单印记复位。 */
async function completeTask(store, engine, task) {
  const note = autoAcceptNote(task)
  const at = Date.now()
  await store.mutate(draft => {
    const found = draft.tasks.find(entry => entry.id === task.id)
    if (found === undefined || String(found.status ?? '') !== 'accept') return
    found.status = 'done'
    found.version = (Number(found.version) || 0) + 1
    found.updatedAt = at
    found.signoff = { by: AUTO_ACCEPTOR, at, note, actorKind: 'system', source: 'auto' }
    found.history = [...(Array.isArray(found.history) ? found.history : []), { at, by: AUTO_ACCEPTOR, status: 'done', note: `自动验收：${note}` }]
    if (found.dispatch !== null && typeof found.dispatch === 'object') {
      found.dispatch = { ...found.dispatch, status: '', state: 'queued', at, attempts: 0 }
    }
  })
  emitEvent('task/moved', { taskId: task.id, code: task.code ?? '', title: task.title, from: 'accept', to: 'done', by: `${AUTO_ACCEPTOR}（自动验收）`, expert: '' })
  engine.note?.(`auto-accept ${task.code || task.id}：${note}`)
}
