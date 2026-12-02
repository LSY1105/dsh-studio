// 效能页口径 + 无 UI 配置项补入口。
// 纯函数直接驱动；面板接线用源码守卫（真渲染由 verify:pages / probe:panel 兜）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { buildQuality } from '../src/host/quality.js'
import { dashboardOf, exitGateSummary } from '../src/host/dashboard.js'
import { recordRun, runSummary } from '../src/host/dispatcher.js'
import { workloadOf } from '../src/host/workload.js'
import { matchesIssue } from '../web/src/studio/issue-filter.js'

const source = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')

const task = extra => ({
  id: 't-' + Math.random().toString(36).slice(2, 8),
  code: 'DEV-001', title: '卡', status: 'done', expert: 'dev', project: 'pj-a',
  checklist: [], artifacts: [], cases: [], history: [], comments: [], blocked: null,
  ...extra,
})

test('buildQuality：按项目筛选只算那个项目的卡，并回报 scope', () => {
  const tasks = [
    task({ id: 'a1', project: 'pj-a', status: 'done' }),
    task({ id: 'a2', project: 'pj-a', status: 'dev' }),
    task({ id: 'b1', project: 'pj-b', status: 'done' }),
  ]
  const state = { tasks, config: { experts: [{ id: 'dev', name: '开发工程师', role: 'dev' }] } }
  const all = buildQuality(state, { byExpert: [] })
  assert.equal(all.scope.project, '')
  assert.equal(all.scope.cards, 3, '不筛项目时是全部卡')

  const one = buildQuality(state, { byExpert: [] }, { project: 'pj-a' })
  assert.equal(one.scope.project, 'pj-a')
  assert.equal(one.scope.cards, 2, '筛了项目只剩 pj-a 的两张')
  assert.equal(one.totals.cards, 2)
  assert.equal(one.experts.reduce((sum, row) => sum + row.cards, 0), 2)
})

test('runSummary：按 taskIds 筛派单日志（效能页项目筛选要用）', () => {
  const key = 'ux-batch-' + Date.now().toString(36)
  recordRun({ sessionId: key + '-1', taskId: key + '-t1', expert: 'dev', model: 'm1', at: Date.now(), ms: 100 })
  recordRun({ sessionId: key + '-2', taskId: key + '-t2', expert: 'qa', model: 'm2', at: Date.now(), ms: 200 })
  const all = runSummary()
  assert.ok(all.total >= 2)
  const only = runSummary({ taskIds: new Set([key + '-t1']) })
  assert.equal(only.total, 1, '只算这个项目下的那一次派单')
  assert.equal(only.byExpert.length, 1)
  assert.equal(only.byExpert[0].key, 'dev')
})

test('workloadOf：按项目筛选，running 仍按专家统计', () => {
  const state = {
    tasks: [
      task({ id: 'a1', project: 'pj-a', status: 'dev', dispatch: { expert: 'dev' } }),
      task({ id: 'b1', project: 'pj-b', status: 'dev', dispatch: { expert: 'dev' } }),
      task({ id: 'b2', project: 'pj-b', status: 'dev', dispatch: { expert: 'qa' } }),
    ],
    config: { experts: [{ id: 'dev', name: '开发工程师' }, { id: 'qa', name: '测试工程师' }] },
  }
  const all = workloadOf(state, [], {}, {})
  assert.equal(all.experts.find(row => row.id === 'dev').open, 2)
  const scoped = workloadOf(state, [{ expert: 'dev' }], {}, { project: 'pj-a' })
  assert.equal(scoped.experts.find(row => row.id === 'dev').open, 1, '只算 pj-a 的')
  assert.equal(scoped.experts.find(row => row.id === 'qa').open, 0)
  assert.equal(scoped.scope.project, 'pj-a')
  assert.equal(scoped.busy, 1, 'running 是派单器的实时状态，项目筛选不影响它')
})

test('效能页：四个次接口分开收（一个挂了不拖空其它）、上下文错误与空态分开、项目筛选说明口径', () => {
  const page = source('web/src/studio/pages/analytics.js')
  assert.ok(!/Promise\.all\(\[api\('\/workload'\)/.test(page), '不再用 Promise.all 一把抓')
  assert.match(page, /const settle = \(path, apply\) => api\(path\)/, '每块各取各的')
  assert.match(page, /const withProject = path =>/, '四个次接口都要带项目参数')
  assert.match(page, /data-contexts-error/, '读不到会话日志要单独说，不能冒充「没有数据」')
  assert.match(page, /data-analytics-scope/, '筛了项目要说明对所有分区生效')
})

test('飞书面板：多维表格有 baseToken / tableId 与「演练 / 镜像」入口', () => {
  const panel = source('web/src/studio/panels/integrations.js')
  assert.match(panel, /data-section': 'bitable'/, '要有独立分节')
  assert.match(panel, /setBaseToken/, 'baseToken 要能填')
  assert.match(panel, /setTableId/, 'tableId 要能填')
  assert.match(panel, /api\('\/feishu\/mirror', \{ dryRun: dryRun === true \}\)/, '要能触发镜像（含演练）')
  assert.match(panel, /if \(dryRun !== true\) await onChanged\(\)/, '真写后刷新')
})

test('自动派单：重试三件套有输入并能落库（秒 → 毫秒）', () => {
  const pane = source('web/src/studio/panels/settings-panes.js')
  const client = source('client.src.js')
  assert.match(pane, /numberField\('agentsRetryMax'/, '要有重试次数')
  assert.match(pane, /numberField\('agentsRetryBase'/, '要有首次冷却')
  assert.match(pane, /numberField\('agentsRetryFactor'/, '要有倍率')
  assert.match(client, /agentsRetryBase: String\(Math\.round\(/, '表单从 config 回填（毫秒转秒）')
  assert.match(client, /baseMs: Math\.round\(Number\(form\.agentsRetryBase\) \* 1000\)/, '保存时秒转毫秒')
  assert.match(client, /retry: \{/, '随 agents 一起提交')
})

test('列的负责人：缺陷 SLA 与默认验收模板有入口', () => {
  const panel = source('web/src/studio/panels/governance.js')
  assert.match(panel, /data-section': 'sla-templates'/)
  assert.match(panel, /const saveSla = async/, '要能保存 SLA')
  assert.match(panel, /api\('\/config', \{ sla: patch \}\)/)
  assert.match(panel, /const saveTemplates = async/, '要能保存默认验收清单')
  assert.match(panel, /templates: \{ \.\.\.\(config\.templates \?\? \{\}\), dev: items \}/)
})

test('测试执行：shell 用例的默认工作目录有入口', () => {
  const panel = source('web/src/studio/panels/people.js')
  assert.match(panel, /const \[shellCwdDraft, setShellCwdDraft\]/)
  assert.match(panel, /shellCwd: shellCwdDraft/, '保存时带上 shellCwd')
})

/* ── 看板「问题筛选」与工作台数字同源 ─────────────────────────────────────
 * 2026-12-02 真机：工作台点「准出被拦」跳过去是**空板** —— 看板读 `task.gate`，
 * 而 `/state` 从来没下发过这个字段。现在判据收在 `web/src/studio/issue-filter.js`，
 * 由 `/state` 的 `exitGate` 摘要供数；下面把两边的口径逐条钉住。 */
const gateOf = blockers => () => ({ ready: blockers === 0, blockers: Array.from({ length: blockers }, () => '拦'), warnings: [] })

const dashOf = (tasks, gate = gateOf(0)) => dashboardOf(
  { tasks, requirements: [], releases: [], config: {} },
  {
    taskExitGate: gate,
    bugSla: card => card.sla ?? { state: 'ok' },
    releaseGate: () => ({ ready: true, blockers: [] }),
    healthReport: () => ({ broken: 0 }),
    activeRunCount: 0,
    runLog: [],
  },
)

test('准出被拦：/state 只给待测试/待验收卡发 exitGate，且筛选数与工作台一致', () => {
  const state = { tasks: [
    { id: 'a1', code: 'BUG-1', title: '被拦', status: 'accept', checklist: [], cases: [], artifacts: [], history: [], comments: [], blocked: null },
    { id: 'a2', code: 'BUG-2', title: '能过', status: 'test', checklist: [], cases: [], artifacts: [], history: [], comments: [], blocked: null },
    { id: 'a3', code: 'DEV-1', title: '还没到验收', status: 'dev', checklist: [], cases: [], artifacts: [], history: [], comments: [], blocked: null },
  ], requirements: [], releases: [], config: {} }
  const gate = (_state, task) => gateOf(task.id === 'a1' ? 2 : 0)()
  const shaped = state.tasks.map(task => {
    const summary = exitGateSummary(state, task, gate)
    return summary === null ? task : { ...task, exitGate: summary }
  })
  const dash = dashOf(state.tasks, gate)
  assert.equal(dash.risks.gateFailed, 1, '工作台只数待测试/待验收里过不了的')
  const matched = shaped.filter(task => matchesIssue(task, 'gateFailed')).map(task => task.id)
  assert.deepEqual(matched, ['a1'], '看板筛出来必须就是工作台数的那张')
  assert.deepEqual(shaped[0].exitGate, { ready: false, blockers: 2, first: '拦' })
  assert.equal(shaped[2].exitGate, undefined, '其它列不下发 exitGate')
  assert.equal(exitGateSummary(state, { status: 'done' }, gate), null, '已完成卡不算准出被拦')
})

test('其余问题筛选：每条都要和工作台的风险数字对上（口径漂移就会红）', () => {
  const past = Date.now() - 86_400_000
  const base = { checklist: [], cases: [], artifacts: [], history: [], comments: [] }
  const tasks = [
    { ...base, id: 't1', status: 'dev', dueAt: past, blocked: null },
    { ...base, id: 't2', status: 'done', dueAt: past, blocked: { reason: 'x' } },
    { ...base, id: 't3', status: 'test', blocked: { reason: 'x' } },
    { ...base, id: 't4', status: 'accept', blocked: null, type: 'bug', sla: { state: 'overdue' } },
    { ...base, id: 't5', status: 'dev', blocked: null, type: 'requirement', sla: { state: 'ok' } },
    { ...base, id: 't6', status: 'review', blocked: null, gitlabMR: { pipeline: { status: 'failed' } } },
  ]
  tasks[3].sla = { state: 'overdue' }
  const dash = dashOf(tasks)
  const count = issue => tasks.filter(task => matchesIssue(task, issue)).length
  assert.equal(dash.risks.overdue, count('overdue'), '逾期')
  assert.equal(dash.risks.blocked, count('blocked'), '阻塞（已完成卡上的残留标记不算）')
  assert.equal(dash.risks.slaOverdue, count('slaOverdue'), '缺陷超时')
  assert.equal(dash.risks.pipelineFailed, count('pipelineFailed'), '流水线失败')
  assert.equal(dash.scope.open, count('open'), '在办卡')
  assert.equal(count('gateFailed'), 0, '没有 exitGate 的卡不该被「准出被拦」误筛')
})

test('看板不再读不存在的 task.gate；筛选判据只有一份（issue-filter.js）', () => {
  const board = source('web/src/studio/board.js')
  assert.doesNotMatch(board, /task\.gate\?\.ready/, '以前就是读这个字段，/state 里没有 → 空板')
  assert.match(board, /matchesIssue\(task, issueFilter\)/, '走共用判据')
  const filter = source('web/src/studio/issue-filter.js')
  for (const issue of ['overdue', 'stalled', 'gateFailed', 'blocked', 'slaOverdue', 'pipelineFailed', 'open']) {
    assert.match(filter, new RegExp(`case '${issue}'`), `${issue} 要有判据`)
  }
  assert.match(filter, /task\.exitGate\.ready === false/, '准出被拦只认 /state 的 exitGate 摘要')
  const index = source('index.js')
  assert.match(index, /exitGateSummary\(state, task, taskExitGate\)/, '/state 要用同一份摘要供数')
})
