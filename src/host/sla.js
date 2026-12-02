// 缺陷 SLA 判定：按严重级别从 config.sla 取时限，算出 dueAt / 剩余时间 / 状态。
//
// 从 index.js 抬出来（那边有 2700 行棘轮）：它是纯计算，只读 config，
// 被 /state、工作台、派单器与效能页共用；口径必须只有这一份，否则「缺陷超时」
// 在不同页面会给出不同数字。
import { SEVERITIES, sanitizeSla } from './domain.js'

/**
 * 返回 { severity, hours, dueAt, closedAt, remaining, state }；
 * 非缺陷卡返回 null。state：ok / due_soon / overdue / met / late。
 */
export function bugSla(task, config) {
  if (task === null || typeof task !== 'object' || task.type !== 'bug') return null
  const table = sanitizeSla(config?.sla)
  const severity = SEVERITIES.includes(task.severity) ? task.severity : 'p2'
  const hours = table[severity]
  const dueAt = (Number(task.createdAt) || 0) + hours * 3600 * 1000
  const closedAt = task.status === 'done' ? (Number(task.updatedAt) || Date.now()) : 0
  const end = closedAt > 0 ? closedAt : Date.now()
  const remaining = dueAt - end
  let state = 'ok'
  if (closedAt > 0) state = closedAt <= dueAt ? 'met' : 'late'
  else if (remaining < 0) state = 'overdue'
  else if (remaining < hours * 3600 * 1000 * 0.25) state = 'due_soon'
  return { severity, hours, dueAt, closedAt, remaining, state }
}
