// 派单顺序与卡间依赖（issue #225）：拆完卡应该先派 p1，而不是最后那张报告卡。
import assert from 'node:assert/strict'
import test from 'node:test'

import { PRIORITY_RANK, agentShare, orderedTasks, planDispatch, waitingFor, waitingNote } from '../src/host/dispatch-order.js'

const task = (id, extra = {}) => ({ id, code: id.toUpperCase(), status: 'dev', priority: 'normal', createdAt: 1000, ...extra })

test('priority 真的参与排序：urgent 先于 normal、normal 先于 relaxed', () => {
  assert.deepEqual(Object.keys(PRIORITY_RANK), ['urgent', 'normal', 'relaxed'])
  const sorted = orderedTasks([
    task('c', { priority: 'relaxed' }),
    task('a', { priority: 'urgent' }),
    task('b', { priority: 'normal' }),
  ]).map(item => item.id)
  assert.deepEqual(sorted, ['a', 'b', 'c'])
})

test('同优先级按 order：拆卡写进来的功能点顺序先派', () => {
  const sorted = orderedTasks([
    task('p3', { order: 3 }),
    task('p1', { order: 1 }),
    task('p2', { order: 2 }),
  ]).map(item => item.id)
  assert.deepEqual(sorted, ['p1', 'p2', 'p3'])
})

test('没有 order 时按 createdAt，再按 id：稳定且可复现', () => {
  const sorted = orderedTasks([
    task('b', { createdAt: 2000 }),
    task('a', { createdAt: 1000 }),
    task('c', { createdAt: 2000 }),
  ]).map(item => item.id)
  assert.deepEqual(sorted, ['a', 'b', 'c'], '同 createdAt 时用 id 兜底')
  // 同一份输入排序两次结果必须一致（tick 每 5 秒跑一次，不能抖）
  const once = orderedTasks([task('x'), task('y'), task('z')]).map(item => item.id)
  const twice = orderedTasks([task('x'), task('y'), task('z')]).map(item => item.id)
  assert.deepEqual(once, twice)
})

test('数组倒序进来的新卡（unshift）也能按顺序派：这就是 issue #225 的现场', () => {
  // 拆卡产生 p7..p1，并且新卡被 unshift 到数组前面
  const unshifted = [task('p7', { order: 7 }), task('p6', { order: 6 }), task('p5', { order: 5 }),
    task('p4', { order: 4 }), task('p3', { order: 3 }), task('p2', { order: 2 }), task('p1', { order: 1 })]
  assert.deepEqual(orderedTasks(unshifted).map(item => item.id), ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'])
})

test('waitingFor：依赖没完成 / 不存在都算在等；完成后放行', () => {
  const byId = new Map([
    ['p1', task('p1', { status: 'done' })],
    ['p2', task('p2', { status: 'dev' })],
  ])
  assert.deepEqual(waitingFor(task('p3', { dependsOn: ['p1'] }), byId), [], 'p1 完成就放行')
  assert.deepEqual(waitingFor(task('p3', { dependsOn: ['p2'] }), byId), ['p2'], 'p2 还在做')
  assert.deepEqual(waitingFor(task('p3', { dependsOn: ['p1', 'p9'] }), byId), ['p9'], '不存在的依赖也算在等')
  assert.deepEqual(waitingFor(task('p3'), byId), [], '没有依赖就是空')
  // 也接受数组
  assert.deepEqual(waitingFor(task('p3', { dependsOn: ['p2'] }), [task('p2', { status: 'dev' })]), ['p2'])
})

test('waitingNote 说清楚是谁在等谁', () => {
  assert.equal(waitingNote(task('p3'), []), '')
  assert.equal(waitingNote(task('p3', { dependsOn: ['p1'] }), ['p1']), 'P3 等前置卡完成：p1')
})

/* ── 多专家并行时的平均分配（2026-12-01 用户要求）──────────────────────── */

const card = (id, extra = {}) => ({ id, code: id.toUpperCase(), status: 'dev', priority: 'normal', createdAt: 1000, ...extra })
const ownerA = { id: 'expert-a', name: '甲' }
const ownerB = { id: 'expert-b', name: '乙' }
const ownerOf = map => task => ({ kind: 'expert', expert: map[task.id], label: map[task.id]?.name })

test('上限 2、两人都有待办：每人 1 张，不会一个人占满两个槽位', () => {
  const tasks = [card('a1'), card('a2'), card('a3'), card('b1'), card('b2')]
  const plan = planDispatch({}, tasks, { limit: 2, ownerOf: ownerOf({ a1: ownerA, a2: ownerA, a3: ownerA, b1: ownerB, b2: ownerB }) })
  assert.equal(plan.length, 2)
  assert.deepEqual(plan.map(item => item.id).sort(), ['a1', 'b1'], '各取一张，且都是各人队列里的第一张')
})

test('上限 4、两人：每人 2 张（仍在各自额度内平均）', () => {
  const tasks = [card('a1'), card('a2'), card('a3'), card('b1')]
  const plan = planDispatch({}, tasks, { limit: 4, ownerOf: ownerOf({ a1: ownerA, a2: ownerA, a3: ownerA, b1: ownerB }) })
  assert.deepEqual(plan.map(item => item.id).sort(), ['a1', 'a2', 'b1'])
})

test('已经有人在跑：不再从他的份额里扣（在跑的数只占全局槽位）', () => {
  // 2026-12-01 那版把「他在跑几张」扣进人均份额，于是「在跑 1 + 份额 1 = 永远 0 张」。
  // BUG-003 修完的口径：在跑的会话只占全局槽位（上限 2、在跑 1 → 本轮还能派 1 张），
  // 这一张按轮转给甲（队列里他在前）。回归细节见 tests/dispatch-share.test.mjs。
  const tasks = [card('a1'), card('b1'), card('b2')]
  const running = new Map([['a1', { taskId: 'running-a', expert: 'expert-a' }]])
  const plan = planDispatch({}, tasks, { limit: 2, ownerOf: ownerOf({ a1: ownerA, b1: ownerB, b2: ownerB }), running })
  assert.deepEqual(plan.map(item => item.id), ['a1'], '甲不再被扣成 0 张；剩的 1 个槽位按轮转给甲')
  assert.equal(running.size + plan.length, 2, '总在跑 ≤ 上限')
})

test('只有一个人有待办时不受均分限制（用满并发）', () => {
  const tasks = [card('a1'), card('a2'), card('a3')]
  const plan = planDispatch({}, tasks, { limit: 2, ownerOf: ownerOf({ a1: ownerA, a2: ownerA, a3: ownerA }) })
  assert.deepEqual(plan.map(item => item.id), ['a1', 'a2'])
})

test('没人负责的卡不从计划里占位', () => {
  const tasks = [card('x1'), card('a1')]
  const plan = planDispatch({}, tasks, { limit: 2, ownerOf: ownerOf({ a1: ownerA }) })
  assert.deepEqual(plan.map(item => item.id), ['a1'])
})

test('agentShare：向上取整，至少 1', () => {
  assert.equal(agentShare(2, 2), 1)
  assert.equal(agentShare(4, 3), 2)
  assert.equal(agentShare(8, 3), 3)
  assert.equal(agentShare(1, 5), 1)
  assert.equal(agentShare(0, 0), 1)
})
