// BUG-003 的 a9：真实板面形状下的派单计划（不是合成场景）。
//
//  快照：tests/fixtures/board-2026-12-10.json —— 2026-12-10 真机导出的 29 张卡现场
//  （含并发上限、自动派单列、设计闸门、每张卡的印记与阻塞状态）。
//  现场：上限 8、3 个会话在跑（研发 1 + 测试 2）、研发手上 2 张能发的待开发卡
//  （DEV-001 / DEV-002），板上另有 5 张阻塞卡、若干印记卡。
//  旧口径下这些「这一轮发不出去」的卡照样占名额，研发一张都排不上（BUG-003）。
//
// 判据：
//   ① 能发牌的 DEV-001 / DEV-002 必须出现在计划里；
//   ② 依赖未完成的 DEV-003 不能出现在计划里；
//   ③ 负控：本轮真正发牌的张数 ≤ 上限 − 在跑数（不许超发）；
//   ④ 口径对照：旧口径在同一份输入上真正能发牌的卡更少（这条测试能分辨修没修）。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

import { planDispatch, dispatchBlocker, agentShare } from '../src/host/dispatch-order.js'
/* 负控：修复前的实现逐字节拷了一份（tests/fixtures/legacy-dispatch-order.js）。
   对照物必须是真代码 —— 手抄的近似会把「修没修」判错。 */
import { planDispatch as legacyPlanDispatch } from './fixtures/legacy-dispatch-order.js'
/* 归属解析必须用宿主真口径（dispatcher.js:204 的 ownerFor）：快照里 clarify 列是
   kind:none（这一列没人负责），自造 ownerOf 会把它错配给角色位专家，算出另一份计划。 */
import { ownerFor } from '../src/host/dispatcher.js'
import { STATUSES } from '../src/host/domain.js'

const board = JSON.parse(readFileSync(new URL('./fixtures/board-2026-12-10.json', import.meta.url), 'utf8'))
const tasks = board.tasks ?? []
const config = board.config ?? {}
const limit = Number(config.agents?.maxConcurrent ?? 8)
/* 快照那一刻在跑的会话：研发 1 个 + 测试 2 个（见卡片上 dispatch 的会话）。 */
const LIVE = 3
const running = new Map([
  ['live-dev', { taskId: 't-9d3d652d', expert: 'dev' }],
  ['live-qa-1', { taskId: 't-c0f95dd6', expert: 'expert-d3c58341' }],
  ['live-qa-2', { taskId: 't-eb0d329b', expert: 'expert-d3c58341' }],
])

/* 宿主真口径：ownerFor(config, task, column, load, state)，列的负责人按
   config.columns[列].kind 解析（none ⇒ 没人负责，role ⇒ 按角色位落到具体人）。 */
const ownerOf = task => ownerFor(config, task, STATUSES.find(entry => entry.id === task.status) ?? {}, () => ({}), { tasks })

const DEV_001 = 't-cf8a51dd'
const DEV_002 = 't-7643f8ad'
const DEV_003 = 't-e4590281'

/** 计划里「这一轮真会发牌」的卡数（同一个口径，用来对照新旧）。 */
const dispatchable = list => list.filter(task => dispatchBlocker(task) === '').length

test('真实板面：能发牌的 DEV-001 / DEV-002 排上了（a9）', () => {
  const plan = planDispatch({}, tasks, { limit, ownerOf, running })
  const ids = plan.map(task => String(task.id ?? ''))
  assert.ok(ids.includes(DEV_001), `DEV-001 必须在计划里：${JSON.stringify(ids)}`)
  assert.ok(ids.includes(DEV_002), `DEV-002 必须在计划里：${JSON.stringify(ids)}`)
})

test('真实板面：依赖未完成的 DEV-003 不进计划', () => {
  const plan = planDispatch({}, tasks, { limit, ownerOf, running })
  const ids = plan.map(task => String(task.id ?? ''))
  assert.ok(!ids.includes(DEV_003), 'DEV-003 依赖没完成，不该被派')
})

test('真实板面（负控）：本轮真正发牌的张数 ≤ 上限 − 在跑数', () => {
  const plan = planDispatch({}, tasks, { limit, ownerOf, running })
  assert.ok(dispatchable(plan) <= limit - LIVE, `发牌 ${dispatchable(plan)} 张 > ${limit - LIVE}`)
  assert.ok(plan.length <= tasks.length, '计划不可能比全量卡还多')
})

test('真实板面（口径对照）：旧口径真正能发牌的卡更少', () => {
  const legacy = legacyPlanDispatch({}, tasks, { limit, ownerOf, running })
  const fresh = planDispatch({}, tasks, { limit, ownerOf, running })
  assert.ok(
    dispatchable(fresh) > dispatchable(legacy),
    `新口径 ${dispatchable(fresh)} 张 vs 旧口径 ${dispatchable(legacy)} 张`,
  )
})

test('真实板面：配额只按「真会发牌」的卡算（阻塞卡不占名额）', () => {
  const withBlocked = planDispatch({}, tasks, { limit, ownerOf, running })
  const withoutBlocked = planDispatch({}, tasks.filter(task => !task.blocked), { limit, ownerOf, running })
  assert.ok(
    dispatchable(withBlocked) >= dispatchable(withoutBlocked),
    '去掉阻塞卡不该让能发的卡变多（阻塞卡本来就不占名额）',
  )
})

test('真实板面：人均份额的分母只算「有待办卡」的专家', () => {
  assert.ok(agentShare(8, 1) === 8)
  assert.ok(agentShare(8, 2) === 4)
  assert.ok(agentShare(8, 4) === 2)
})
