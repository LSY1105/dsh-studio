// 线程绑定的纯逻辑（准入 / 投递路径 / 编号 / 溢出）。
//
// 为什么要单独测：这些判定如果写在路由里，只能真机点一次才能验；
// 放在这里可以逐条把边界（幂等、冲突、连续失败、编号单调）钉死。
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  bindDecision,
  decideDelivery,
  nextNoteId,
  resolveChain,
  sanitizeThreadBinding,
  spillPlan,
  transitionBinding,
  FALLBACK_LIMIT,
} from '../src/host/thread-binding.js'

function task(overrides = {}) {
  return {
    id: 't-1',
    code: 'DEV-001',
    status: 'dev',
    expert: '研发',
    dispatch: { state: 'done', advanced: true, sessionId: 'sess-1' },
    ...overrides,
  }
}

const alwaysLive = () => true
const neverLive = () => false

test('准入：卡不存在 / 卡在终态 ⇒ 拒', () => {
  assert.equal(bindDecision({ task: undefined }).ok, false)
  assert.equal(bindDecision({ task: task({ status: 'done' }) }).ok, false)
  assert.equal(bindDecision({ task: task({ status: 'done' }) }).reason, 'task is done')
})

test('准入：派单没推进（advanced 不为 true）⇒ 拒，不放宽', () => {
  const decision = bindDecision({ task: task({ dispatch: { state: 'done', advanced: false, sessionId: 'sess-1' } }), live: alwaysLive })
  assert.equal(decision.ok, false)
  assert.equal(decision.reason, 'dispatch not advanced')
  const other = bindDecision({ task: task({ dispatch: { state: 'running', advanced: true, sessionId: 'sess-1' } }), live: alwaysLive })
  assert.equal(other.ok, false)
  assert.equal(other.reason, 'dispatch not advanced')
})

test('准入：会话不活着 ⇒ 拒', () => {
  const decision = bindDecision({ task: task(), live: neverLive })
  assert.equal(decision.ok, false)
  assert.equal(decision.reason, 'dispatch session is not live')
  /* 派单会话活着、但要绑的会话死了 ⇒ 同样拒，理由指向目标会话。 */
  const targetDead = bindDecision({ task: task(), sessionId: 'sess-2', live: sid => sid === 'sess-1' })
  assert.equal(targetDead.ok, false)
  assert.equal(targetDead.reason, 'session is not live')
})

test('准入：已绑定且未 allow replace ⇒ 冲突；replace 才换绑', () => {
  const bound = {
    thread: { threadKey: 'DEV-001', binding: { sessionId: 'sess-1', state: 'active', subscribers: [{ sessionId: 'sess-1', role: '研发', state: 'active' }] } },
  }
  const conflict = bindDecision({ task: task(bound), sessionId: 'sess-2', live: alwaysLive })
  assert.equal(conflict.ok, false)
  assert.equal(conflict.reason, 'binding conflict')
  const replaced = bindDecision({ task: task(bound), sessionId: 'sess-2', replace: true, live: alwaysLive })
  assert.equal(replaced.ok, true)
  assert.equal(replaced.binding.sessionId, 'sess-2')
})

test('幂等：同卡同会话重复绑定 ⇒ 原样返回，不重写 boundAt/boundBy', () => {
  const first = bindDecision({ task: task(), sessionId: 'sess-1', live: alwaysLive, now: 111, by: '研发' })
  assert.equal(first.ok, true)
  assert.equal(first.idempotent, false)
  const bound = task({ thread: { threadKey: 'DEV-001', binding: first.binding } })
  const again = bindDecision({ task: bound, sessionId: 'sess-1', live: alwaysLive, now: 999, by: '别人' })
  assert.equal(again.ok, true)
  assert.equal(again.idempotent, true)
  assert.equal(again.binding.boundAt, 111)
  assert.equal(again.binding.boundBy, '研发')
})

test('投递：会话活着 ⇒ direct', () => {
  const decision = decideDelivery({ binding: { sessionId: 'sess-1', state: 'active', subscribers: [{ sessionId: 'sess-1', role: '研发', state: 'active' }] }, threadKey: 'DEV-001', live: alwaysLive })
  assert.equal(decision.path, 'direct')
  assert.equal(decision.target, 'sess-1')
})

test('投递：会话死了 ⇒ R4 回 ROUTER；绑定已解绑 ⇒ R3', () => {
  const dead = decideDelivery({ binding: { sessionId: 'sess-1', state: 'active', subscribers: [{ sessionId: 'sess-1', role: '研发', state: 'active' }] }, threadKey: 'DEV-001', live: neverLive })
  assert.equal(dead.path, 'router')
  assert.equal(dead.reason, 'R4')
  const released = decideDelivery({ binding: { sessionId: 'sess-1', state: 'released' }, threadKey: 'DEV-001', live: alwaysLive })
  assert.equal(released.reason, 'R3')
  const missing = decideDelivery({ binding: null, threadKey: 'DEV-001', live: alwaysLive })
  assert.equal(missing.reason, 'R2')
  const noKey = decideDelivery({ binding: null, threadKey: '', live: alwaysLive })
  assert.equal(noKey.reason, 'R1')
})

test('投递：角色不对 ⇒ R7；同 dedupKey 已成功 ⇒ duplicate（不重发）', () => {
  const binding = { sessionId: 'sess-1', state: 'active', subscribers: [{ sessionId: 'sess-1', role: '研发', state: 'active' }] }
  const wrongRole = decideDelivery({ binding, threadKey: 'DEV-001', requiredRole: '测试', live: alwaysLive })
  assert.equal(wrongRole.reason, 'R7')
  const delivered = [{ dedupKey: 'k-1', ok: true, target: 'sess-1', noteId: 'mDEV-001#1' }]
  const dup = decideDelivery({ binding, threadKey: 'DEV-001', dedupKey: 'k-1', live: alwaysLive, delivered })
  assert.equal(dup.path, 'duplicate')
  assert.equal(dup.reason, 'R6')
  const fresh = decideDelivery({ binding, threadKey: 'DEV-001', dedupKey: 'k-2', live: alwaysLive, delivered })
  assert.equal(fresh.path, 'direct')
})

test('编号：msg# / spill# 单调递增，不回填', () => {
  const thread = { threadKey: 'DEV-001', nextSeq: 1 }
  const first = nextNoteId(thread, 'msg')
  assert.equal(first.id, 'mDEV-001#1')
  const second = nextNoteId({ ...thread, nextSeq: first.nextSeq }, 'msg')
  assert.equal(second.id, 'mDEV-001#2')
  const spill = nextNoteId({ ...thread, nextSeq: second.nextSeq }, 'spill')
  assert.equal(spill.id, 'sDEV-001#3')
})

test('编号链：spill# 展开成它覆盖的 msg#，按时间排', () => {
  const thread = {
    threadKey: 'DEV-001',
    notes: [
      { id: 'mDEV-001#1', at: 100, summary: '第一条' },
      { id: 'mDEV-001#2', at: 200, summary: '第二条' },
    ],
    spills: [{ id: 'sDEV-001#3', at: 300, file: 'docs/threads/DEV-001/sDEV-001#3.md', covers: ['mDEV-001#2'] }],
  }
  const { chain } = resolveChain(thread, ['sDEV-001#3'])
  assert.deepEqual(chain.map(item => item.id), ['mDEV-001#2', 'sDEV-001#3'])
  const unknown = resolveChain(thread, ['mX#9']).chain[0]
  assert.equal(unknown.kind, 'unknown')
})

test('溢出：预算不够就报错，不做部分交付', () => {
  const thread = { notes: [{ id: 'mDEV-001#1', at: 1, summary: 'x'.repeat(50) }] }
  const ok = spillPlan(thread, ['mDEV-001#1'], 100)
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.covers, ['mDEV-001#1'])
  const over = spillPlan(thread, ['mDEV-001#1'], 10)
  assert.equal(over.ok, false)
  assert.equal(over.reason, 'budget exceeded')
  assert.deepEqual(over.covers, [])
})

test('绑定形状：脏数据也归一（订阅者有界、计数不为负）', () => {
  const binding = sanitizeThreadBinding({
    cardId: 't-1',
    sessionId: 'sess-1',
    subscribers: Array.from({ length: 20 }, (_, index) => ({ sessionId: `s${index}`, role: '研发' })),
    fallback: { fallbackCount: -3 },
  })
  assert.equal(binding.subscribers.length, 10)
  assert.equal(binding.fallback.fallbackCount, 0)
  /* F3：状态缺失/非法一律落 'stale'（稿 §3），不再默认 'active'。 */
  assert.equal(binding.state, 'stale')
  assert.equal(binding.threadKey, 't-1')
})

test('F3：非法 state 落 stale，不落 active（不拿不明状态去直投）', () => {
  const binding = sanitizeThreadBinding({ sessionId: 'sess-1', state: 'bogus-state' })
  assert.equal(binding.state, 'stale')
  /* 负控：合法 state 不受影响。 */
  assert.equal(sanitizeThreadBinding({ sessionId: 'sess-1', state: 'active' }).state, 'active')
  assert.equal(sanitizeThreadBinding({ sessionId: 'sess-1', state: 'released' }).state, 'released')
})

test('F3：bindingKind 口径统一为 worker|router|human（稿 §3）', () => {
  assert.equal(sanitizeThreadBinding({ sessionId: 'sess-1' }).bindingKind, 'worker')
  assert.equal(sanitizeThreadBinding({ sessionId: 'sess-1', bindingKind: 'router' }).bindingKind, 'router')
  assert.equal(sanitizeThreadBinding({ sessionId: 'sess-1', bindingKind: 'human' }).bindingKind, 'human')
  /* 旧枚举（dispatch|chat|manual）不再被接受 ⇒ 落默认 worker。 */
  assert.equal(sanitizeThreadBinding({ sessionId: 'sess-1', bindingKind: 'dispatch' }).bindingKind, 'worker')
  assert.equal(sanitizeThreadBinding({ sessionId: 'sess-1', bindingKind: 'manual' }).bindingKind, 'worker')
  assert.equal(sanitizeThreadBinding({ sessionId: 'sess-1', bindingKind: 'chat' }).bindingKind, 'worker')
})

test('F9：多于 1 个 active 订阅者 ⇒ 显式回 ROUTER，不静默取第一个', () => {
  const binding = sanitizeThreadBinding({
    sessionId: 'sess-1',
    state: 'active',
    subscribers: [
      { sessionId: 'sess-1', role: '研发', state: 'active' },
      { sessionId: 'sess-2', role: '研发', state: 'active' },
    ],
  })
  const decision = decideDelivery({ binding, threadKey: 'DEV-001', live: alwaysLive })
  assert.equal(decision.path, 'router')
  assert.equal(decision.reason, 'R2')
  assert.equal(decision.detail, 'multiple active subscribers')
  assert.notEqual(decision.target, 'sess-1')
})

test('F9：已有活跃订阅者又没显式 replace ⇒ 显式拒绝换绑', () => {
  const binding = sanitizeThreadBinding({
    sessionId: 'sess-1',
    state: 'active',
    subscribers: [{ sessionId: 'sess-1', role: '研发', state: 'active' }],
  })
  const decision = bindDecision({
    task: task({ thread: { threadKey: 'DEV-001', binding } }),
    sessionId: 'sess-2',
    live: alwaysLive,
  })
  assert.equal(decision.ok, false)
  assert.equal(decision.reason, 'binding conflict')
})

test('解绑 / 失败：状态迁移后不再有活着的订阅者', () => {
  const binding = sanitizeThreadBinding({ sessionId: 'sess-1', state: 'active', subscribers: [{ sessionId: 'sess-1', role: '研发', state: 'active' }] })
  const released = transitionBinding(binding, 'release', 5)
  assert.equal(released.binding.state, 'released')
  assert.equal(released.binding.sessionId, '')
  assert.equal(released.binding.subscribers[0].state, 'released')
  const failed = transitionBinding(binding, 'fail', 5)
  assert.equal(failed.binding.state, 'failed')
  assert.equal(failed.binding.subscribers[0].state, 'stale')
})

test('连续失败阈值：解绑后一律回 ROUTER（R3）', () => {
  const binding = sanitizeThreadBinding({ sessionId: 'sess-1', state: 'active', subscribers: [{ sessionId: 'sess-1', role: '研发', state: 'active' }] })
  let count = 0
  let current = binding
  while (count < FALLBACK_LIMIT) {
    count += 1
    current = transitionBinding(current, 'fail', count).binding
  }
  assert.equal(count, FALLBACK_LIMIT)
  assert.equal(current.state, 'failed')
  const decision = decideDelivery({ binding: current, threadKey: 'DEV-001', live: alwaysLive })
  assert.equal(decision.path, 'router')
  assert.equal(decision.reason, 'R3')
})
