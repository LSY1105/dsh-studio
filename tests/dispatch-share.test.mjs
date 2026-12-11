// BUG-003：研发（任何专家）的待派卡被「他在跑几张」顶掉了，一张都派不出去。
//
// 现场（2026-12-10 真机）：上限 6、在跑 5 个会话，研发手上 3 张待派卡 —— 计划里研发 0 张，
// 别人家的卡倒派出去了。根因：2026-12-01 的「平均分配」改造（39386c0）把「他在跑几张」
// 扣进了人均份额，研发在跑 2 + 份额正好 2 = 永远排不上。
//
// 本文件的判据：
//   ① 复现：同一份输入，旧口径研发 0 张，新口径研发 ≥ 1 张（口径对照，测试本身能分辨）；
//   ② 负控：总在跑 ≤ 上限（剩 1 个槽位时只派 1 张；在跑已满时一张都不派）；
//   ③ 回归：按人轮转、份额、跳过理由、在跑的人不再被扣份额。
import assert from 'node:assert/strict'
import test from 'node:test'

import { planDispatch } from '../src/host/dispatch-order.js'

const card = (id, extra = {}) => ({ id, code: id.toUpperCase(), status: 'dev', priority: 'normal', createdAt: 1000, ...extra })
const ownerA = { id: 'expert-a', name: '研发' }
const ownerB = { id: 'expert-b', name: '测试' }
const ownerC = { id: 'expert-c', name: '产品' }
const ownerD = { id: 'expert-d', name: '架构' }
const ownerOf = map => task => ({ kind: 'expert', expert: map[task.id], label: map[task.id]?.name })

/* 修复前（2026-12-01 版）的口径，原样抄一份当对照：红灯必须能被它点出来。 */
function oldPlanDispatch(holder, tasks, options = {}) {
  const { limit = 1, ownerOf, running } = options
  const agentOf = task => {
    const owner = typeof ownerOf === 'function' ? ownerOf(task) : undefined
    return String(owner?.expert?.id ?? owner?.team?.id ?? '')
  }
  const queue = tasks.filter(task => agentOf(task) !== '')
  const live = new Map()
  for (const info of running?.values?.() ?? []) {
    const id = String(info?.expert ?? '')
    if (id !== '') live.set(id, (live.get(id) ?? 0) + 1)
  }
  const people = new Set([...queue.map(agentOf), ...live.keys()].filter(id => id !== ''))
  const share = Math.max(1, Math.ceil(Math.max(1, limit) / Math.max(1, people.size)))
  const budget = new Map()
  const out = []
  for (const task of queue) {
    const agent = agentOf(task)
    const used = (budget.get(agent) ?? 0) + (live.get(agent) ?? 0)
    if (used >= share) continue
    budget.set(agent, (budget.get(agent) ?? 0) + 1)
    out.push(task)
  }
  return out
}

/* BUG-003 现场：上限 6、在跑 5 个会话（研发占 2 个）、研发 3 张待派卡。 */
const sceneTasks = [
  card('d1', { priority: 'urgent' }), card('d2', { priority: 'urgent' }), card('d3', { priority: 'urgent' }),
  card('q1'), card('p1'), card('a1'),
]
const sceneOwners = { d1: ownerA, d2: ownerA, d3: ownerA, q1: ownerB, p1: ownerC, a1: ownerD }
const sceneRunning = new Map([
  ['s1', { taskId: 'x1', expert: 'expert-a' }],
  ['s2', { taskId: 'x2', expert: 'expert-a' }],
  ['s3', { taskId: 'x3', expert: 'expert-b' }],
  ['s4', { taskId: 'x4', expert: 'expert-c' }],
  ['s5', { taskId: 'x5', expert: 'expert-d' }],
])

test('复现 BUG-003：旧口径研发 0 张，新口径研发至少 1 张', () => {
  const old = oldPlanDispatch({}, sceneTasks, { limit: 6, ownerOf: ownerOf(sceneOwners), running: sceneRunning })
  assert.equal(old.filter(item => item.id.startsWith('d')).length, 0, '旧口径：研发一张都派不出去（复现成功）')

  const plan = planDispatch({}, sceneTasks, { limit: 6, ownerOf: ownerOf(sceneOwners), running: sceneRunning })
  assert.ok(plan.filter(item => item.id.startsWith('d')).length >= 1, '新口径：研发这一轮拿得到卡')
})

test('负控：总在跑 ≤ 上限（在跑 5/6 时只补 1 个槽位；在跑满时一张都不派）', () => {
  const plan = planDispatch({}, sceneTasks, { limit: 6, ownerOf: ownerOf(sceneOwners), running: sceneRunning })
  assert.equal(plan.length, 1, '只剩 1 个槽位，就只派 1 张')
  assert.equal(sceneRunning.size + plan.length, 6, '在跑 + 新派 ≤ 上限')

  const full = new Map([...sceneRunning, ['s6', { taskId: 'x6', expert: 'expert-a' }]])
  const none = planDispatch({}, sceneTasks, { limit: 6, ownerOf: ownerOf(sceneOwners), running: full })
  assert.deepEqual(none, [], '在跑已经等于上限时不能再派')
})

test('在跑的人不再被扣份额：他在跑 1 张，这一轮照样能拿到卡', () => {
  const tasks = [card('a1'), card('b1'), card('b2')]
  const running = new Map([['s1', { taskId: 'x1', expert: 'expert-a' }]])
  const plan = planDispatch({}, tasks, { limit: 2, ownerOf: ownerOf({ a1: ownerA, b1: ownerB, b2: ownerB }), running })
  assert.deepEqual(plan.map(item => item.id), ['a1'], '甲不再因为在跑 1 张而被扣成 0 张；剩下的槽位按轮转给甲')
  assert.equal(running.size + plan.length, 2, '总在跑 ≤ 上限')
})

test('分配顺序可预期：按人轮转（每人内部保持优先级顺序），同样输入两次结果一致', () => {
  const tasks = [card('a1'), card('a2'), card('b1'), card('b2')]
  const owners = { a1: ownerA, a2: ownerA, b1: ownerB, b2: ownerB }
  const once = planDispatch({}, tasks, { limit: 4, ownerOf: ownerOf(owners) }).map(item => item.id)
  const twice = planDispatch({}, tasks, { limit: 4, ownerOf: ownerOf(owners) }).map(item => item.id)
  assert.deepEqual(once, ['a1', 'b1', 'a2', 'b2'], '轮转发牌：每人先各拿一张，再拿第二张')
  assert.deepEqual(once, twice, '同一份输入两次结果一致（tick 每 5 秒跑一次，不能抖）')
})

test('人均份额只算「有待办卡」的专家：光在跑的人不摊薄份额', () => {
  const tasks = [card('a1'), card('a2'), card('a3'), card('b1'), card('b2'), card('b3')]
  const owners = { a1: ownerA, a2: ownerA, a3: ownerA, b1: ownerB, b2: ownerB, b3: ownerB }
  const running = new Map([['s1', { taskId: 'x1', expert: 'expert-z' }]]) // 光在跑、手上没有待办卡
  const plan = planDispatch({}, tasks, { limit: 6, ownerOf: ownerOf(owners), running })
  assert.equal(plan.length, 5, '在跑 1 个 + 本轮 5 个 = 6 个槽位，用满')
  assert.deepEqual(plan.map(item => item.id), ['a1', 'b1', 'a2', 'b2', 'a3'])
})

test('被跳过的卡有可见理由：槽位满了 / 份额到了，各说各的', () => {
  const notes = []
  const holder = { note: line => notes.push(line) }
  const plan = planDispatch(holder, sceneTasks, { limit: 1, ownerOf: ownerOf(sceneOwners) })
  assert.equal(plan.length, 1)
  assert.ok(notes.some(line => line.includes('Q1') && line.includes('并发槽位已满')), `槽位满的理由要写出来：${JSON.stringify(notes)}`)
  assert.ok(notes.some(line => line.includes('D2') && line.includes('顺延')), '没派上的卡也要有说法')

  const shareNotes = []
  const tasks = [card('a1'), card('a2'), card('a3'), card('b1')]
  planDispatch({ note: line => shareNotes.push(line) }, tasks, { limit: 4, ownerOf: ownerOf({ a1: ownerA, a2: ownerA, a3: ownerA, b1: ownerB }) })
  assert.ok(shareNotes.some(line => line.includes('A3') && line.includes('人均份额')), `份额到了的理由要写出来：${JSON.stringify(shareNotes)}`)
})

test('跳过理由不刷屏：同样的理由连续两轮只记一次', () => {
  const notes = []
  const holder = { note: line => notes.push(line) }
  const options = { limit: 1, ownerOf: ownerOf(sceneOwners) }
  planDispatch(holder, sceneTasks, options)
  const first = notes.length
  assert.ok(first > 0)
  planDispatch(holder, sceneTasks, options)
  assert.equal(notes.length, first, '第二轮同样的理由不再重复记')
})

/* ── a6：已完成的卡不占份额（探针 v17 实测 3 张 done 卡吃掉 product 3/3 的份额）───── */

test('a6 已完成的卡不占份额：多一张 done 卡，share 与名额都不变', () => {
  const tasks = [
    card('a1'), card('a2'), card('a3'),
    card('b1'), card('b2'), card('b3'),
    card('c1', { status: 'done' }), // 某专家手上只剩这一张 done 卡
  ]
  const owners = { a1: ownerA, a2: ownerA, a3: ownerA, b1: ownerB, b2: ownerB, b3: ownerB, c1: ownerC }
  const plan = planDispatch({}, tasks, { limit: 6, ownerOf: ownerOf(owners) })
  assert.equal(plan.length, 6, 'done 卡既不占槽位，也不把 share 从 3 压到 2')
  assert.ok(plan.every(item => item.status !== 'done'), '返回的计划里没有已完成的卡')
  assert.deepEqual(plan.map(item => item.id).sort(), ['a1', 'a2', 'a3', 'b1', 'b2', 'b3'])
})

test('a6 已完成的卡不进计划，也不占 people', () => {
  const tasks = [card('a1'), card('b1'), card('z1', { status: 'done' })]
  const plan = planDispatch({}, tasks, { limit: 4, ownerOf: ownerOf({ a1: ownerA, b1: ownerB, z1: ownerC }) })
  assert.deepEqual(plan.map(item => item.id).sort(), ['a1', 'b1'])
  assert.equal(plan.filter(item => item.status === 'done').length, 0)
})

test('dispatch.state=done 的卡仍留在计划里（催派路径靠它进计划）', () => {
  // dispatcher.js:941-957：AI 跑完但没换列 → 冷却后再催一次。这条路径靠卡进计划实现，
  // 把 dispatch.state=done 的卡滤掉等于废掉催派机制（a4 不回归）。
  const tasks = [card('a1', { dispatch: { state: 'done', status: 'dev' } })]
  const plan = planDispatch({}, tasks, { limit: 2, ownerOf: ownerOf({ a1: ownerA }) })
  assert.deepEqual(plan.map(item => item.id), ['a1'])
})

test('依赖已完成的前置卡才放行：done 卡被滤掉不影响依赖判定', () => {
  const tasks = [card('dep', { status: 'done' }), card('main', { dependsOn: ['dep'] })]
  const plan = planDispatch({}, tasks, { limit: 2, ownerOf: ownerOf({ dep: ownerA, main: ownerB }) })
  assert.deepEqual(plan.map(item => item.id), ['main'], '前置卡完成了就放行（别把 done 卡从 byId 里踢掉）')
})

/* ── a7：三态对照（在跑会话 / 清空 / 只去掉某专家）────────────────────────── */

test('a7 三态单调：拿掉在跑会话后拿到的张数不减，且总量不超 limit', () => {
  const tasks = [card('a1'), card('a2'), card('a3'), card('b1'), card('b2'), card('b3')]
  const owners = { a1: ownerA, a2: ownerA, a3: ownerA, b1: ownerB, b2: ownerB, b3: ownerB }
  const runA = new Map([
    ['s1', { taskId: 'x1', expert: 'expert-a' }],
    ['s2', { taskId: 'x2', expert: 'expert-a' }],
    ['s3', { taskId: 'x3', expert: 'expert-b' }],
  ])
  const runC = new Map([['s3', { taskId: 'x3', expert: 'expert-b' }]])
  const planA = planDispatch({}, tasks, { limit: 6, ownerOf: ownerOf(owners), running: runA })
  const planB = planDispatch({}, tasks, { limit: 6, ownerOf: ownerOf(owners), running: new Map() })
  const planC = planDispatch({}, tasks, { limit: 6, ownerOf: ownerOf(owners), running: runC })
  assert.ok(planA.filter(item => item.id.startsWith('a')).length >= 1, 'A 场景：甲有在跑会话也照样拿到卡')
  assert.ok(planB.length >= planC.length, '拿掉全部在跑会话后，张数单调不减')
  assert.ok(planC.length >= planA.length, '只拿掉甲的在跑会话后，张数单调不减')
  assert.ok(planA.length <= 6 && planB.length <= 6 && planC.length <= 6, '候选总数 ≤ limit')
})
