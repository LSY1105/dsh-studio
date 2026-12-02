/* 看板的「问题筛选」判据（工作台/项目页的 KPI 点进来时用）。
 *
 * 为什么单独成模块：这些判据以前散在 board.js 的 byStatus 里，工作台的数字由
 * `src/host/dashboard.js` 另算一遍 —— 两边一旦不同源就会「KPI 写 3、点进去 0 张」。
 * 2026-12-02 的「准出被拦点进去是空板」就是这么来的：看板读 `task.gate`，
 * 而 `/state` 从来没有下发过这个字段。现在判据只此一份，且由 tests 对着
 * dashboard.js 的统计逐条比。
 *
 * 纯函数，不碰 DOM / React：board.js 调它，测试也直接 import 它。
 */

/* 这些筛选只算未完成的卡（工作台的数字也是只算 open，两边必须同口径）。 */
export const DONE_SKIP_ISSUES = new Set(['open', 'overdue', 'stalled', 'blocked', 'slaOverdue', 'pipelineFailed', 'bug', 'designPending'])

export const ISSUE_LABEL = {
  overdue: '逾期',
  stalled: '停摆',
  gateFailed: '准出被拦',
  noRequirement: '未挂需求',
  designPending: '设计待评审',
  bug: '缺陷',
  blocked: '阻塞',
  slaOverdue: '缺陷超时',
  pipelineFailed: '流水线失败',
  open: '在办',
}

/** 是不是「未完成且挂阻塞」——与 src/host/blocked.js 的 isOpenBlocked 同一口径。 */
function isOpenBlocked(task) {
  if (task === null || task === undefined) return false
  if (task.blocked === null || task.blocked === undefined) return false
  return String(task.status ?? '') !== 'done'
}

/**
 * 一张卡是否命中某个问题筛选。`issue` 为空表示不筛。
 *
 * 每条都要能和 `dashboard.js` 的 risks 对上：
 *   overdue        ⇔ open + dueAt 过期
 *   blocked        ⇔ open + 挂阻塞标记
 *   stalled        ⇔ /state 的 stalled（服务端按活会话判）
 *   slaOverdue     ⇔ 缺陷且 SLA 逾期（/state 的 sla）
 *   gateFailed     ⇔ 待测试/待验收且 /state 的 exitGate.ready === false
 *   pipelineFailed ⇔ 最近一次流水线失败
 *   open           ⇔ 未完成
 */
export function matchesIssue(task, issue, now = Date.now()) {
  const id = String(issue ?? '').trim()
  if (id === '') return true
  if (task === null || task === undefined) return false
  if (String(task.status ?? '') === 'done' && DONE_SKIP_ISSUES.has(id)) return false
  switch (id) {
    case 'overdue':
      return Number(task.dueAt) > 0 && Number(task.dueAt) < now
    case 'stalled':
      return task.stalled === true
    case 'gateFailed':
      return task.exitGate !== null && task.exitGate !== undefined && task.exitGate.ready === false
    case 'noRequirement':
      return String(task.requirementId ?? '') === ''
    case 'designPending':
      return task.design !== null && task.design !== undefined && task.design.status !== 'approved'
    case 'bug':
      return task.type === 'bug'
    case 'open':
      return String(task.status ?? '') !== 'done'
    case 'blocked':
      return isOpenBlocked(task)
    case 'slaOverdue':
      return task.type === 'bug' && task.sla?.state === 'overdue'
    case 'pipelineFailed':
      return task.gitlabMR?.pipeline?.status === 'failed'
    default:
      return true
  }
}
