// 线程绑定的 IO 层（绑定 / 投递 / 回落 / 解绑）。
//
// 用假 store + 假 dispatcher 打：验证的是「平台真的做了什么」，
// 不是「纯函数算出了什么」——所以断言都落在卡上的落库结果上。
import assert from 'node:assert/strict'
import test from 'node:test'

import { bindThread, deliverToThread, releaseThread, resolveThreadIds } from '../src/host/thread-delivery.js'

function fakeStore(task) {
  const state = { tasks: [task], revision: 1 }
  return {
    state,
    snapshot: () => state,
    async mutate(fn) {
      fn(state)
      state.revision += 1
      return state
    },
  }
}

function fakeTask(overrides = {}) {
  return {
    id: 't-1',
    code: 'DEV-001',
    status: 'dev',
    expert: '研发',
    dispatch: { state: 'done', advanced: true, sessionId: 'sess-1' },
    history: [],
    ...overrides,
  }
}

function fakeDispatcher({ live = true, deliverOk = true, has = {} } = {}) {
  const calls = []
  return {
    calls,
    hasLiveSession(sessionId) {
      return live === true
    },
    agentFor(sessionId) {
      if (live !== true) return undefined
      return has[sessionId] ?? { id: sessionId }
    },
    async deliver(agent, sessionId, text) {
      calls.push({ sessionId, text })
      if (deliverOk !== true) throw new Error('boom')
      return 'followup'
    },
  }
}

test('绑定：准入通过 ⇒ 卡上落下绑定，历史也记一笔', async () => {
  const store = fakeStore(fakeTask())
  const dispatcher = fakeDispatcher()
  const out = await bindThread({ store, dispatcher, taskId: 't-1', sessionId: 'sess-1', by: '研发', now: 1000 })
  assert.equal(out.ok, true)
  assert.equal(out.idempotent, false)
  const card = store.state.tasks[0]
  assert.equal(card.thread.binding.sessionId, 'sess-1')
  assert.equal(card.thread.binding.threadKey, 'DEV-001')
  assert.equal(card.thread.binding.boundAt, 1000)
  assert.ok(card.history.some(item => String(item.note).includes('绑定会话')))
})

test('绑定：派单没推进 ⇒ 拒（不写卡）', async () => {
  const store = fakeStore(fakeTask({ dispatch: { state: 'done', advanced: false, sessionId: 'sess-1' } }))
  await assert.rejects(
    () => bindThread({ store, dispatcher: fakeDispatcher(), taskId: 't-1', sessionId: 'sess-1' }),
    /not eligible: dispatch not advanced/,
  )
  assert.equal(store.state.tasks[0].thread, undefined)
})

test('绑定：同卡同会话再来一次 ⇒ 幂等，boundAt 不变', async () => {
  const store = fakeStore(fakeTask())
  const dispatcher = fakeDispatcher()
  await bindThread({ store, dispatcher, taskId: 't-1', sessionId: 'sess-1', by: '研发', now: 1000 })
  const again = await bindThread({ store, dispatcher, taskId: 't-1', sessionId: 'sess-1', by: '别人', now: 5000 })
  assert.equal(again.idempotent, true)
  assert.equal(store.state.tasks[0].thread.binding.boundAt, 1000)
  assert.equal(store.state.tasks[0].thread.binding.boundBy, '研发')
})

test('绑定：卡不存在 ⇒ no task', async () => {
  const store = fakeStore(fakeTask())
  await assert.rejects(
    () => bindThread({ store, dispatcher: fakeDispatcher(), taskId: 'nope', sessionId: 'sess-1' }),
    /no task nope/,
  )
})

test('投递：直投成功 ⇒ 落编号、落投递记录，回落计数归零', async () => {
  const store = fakeStore(fakeTask())
  const dispatcher = fakeDispatcher()
  await bindThread({ store, dispatcher, taskId: 't-1', sessionId: 'sess-1' })
  const out = await deliverToThread({ store, dispatcher, taskId: 't-1', body: 'hello', dedupKey: 'k-1' })
  assert.equal(out.path, 'direct')
  assert.equal(out.ok, true)
  assert.equal(out.noteId, 'mDEV-001#1')
  assert.equal(dispatcher.calls.length, 1)
  const card = store.state.tasks[0]
  assert.equal(card.thread.notes[0].id, 'mDEV-001#1')
  assert.equal(card.thread.deliveries[0].ok, true)
  assert.equal(card.thread.binding.fallback.fallbackCount, 0)
})

test('投递：同 dedupKey 再来一次 ⇒ 幂等挡掉，不再发、不再写投递记录', async () => {
  const store = fakeStore(fakeTask())
  const dispatcher = fakeDispatcher()
  await bindThread({ store, dispatcher, taskId: 't-1', sessionId: 'sess-1' })
  await deliverToThread({ store, dispatcher, taskId: 't-1', body: 'hello', dedupKey: 'k-1' })
  const again = await deliverToThread({ store, dispatcher, taskId: 't-1', body: 'hello', dedupKey: 'k-1' })
  assert.equal(again.path, 'duplicate')
  assert.equal(again.reason, 'R6')
  assert.equal(dispatcher.calls.length, 1)
  assert.equal(store.state.tasks[0].thread.deliveries.length, 1)
})

test('投递：会话死了 ⇒ 回 ROUTER（R4），不假装投出去了', async () => {
  const store = fakeStore(fakeTask())
  const dead = fakeDispatcher({ live: false })
  await bindThread({ store, dispatcher: { hasLiveSession: () => true, agentFor: () => ({ id: 'sess-1' }), deliver: async () => 'followup' }, taskId: 't-1', sessionId: 'sess-1' })
  const out = await deliverToThread({ store, dispatcher: dead, taskId: 't-1', body: 'hello', dedupKey: 'k-1' })
  assert.equal(out.path, 'router')
  assert.equal(out.reason, 'R4')
  assert.equal(out.ok, false)
  assert.equal(out.target, 'ROUTER')
  assert.equal(store.state.tasks[0].thread.deliveries[0].path, 'router')
  assert.equal(store.state.tasks[0].thread.deliveries[0].ok, false)
})

test('投递：连续失败 3 次 ⇒ 解绑，之后一律回 ROUTER（R8/R3）', async () => {
  const store = fakeStore(fakeTask())
  const live = { hasLiveSession: () => true, agentFor: () => ({ id: 'sess-1' }), deliver: async () => 'followup' }
  await bindThread({ store, dispatcher: live, taskId: 't-1', sessionId: 'sess-1' })
  const dead = { hasLiveSession: () => false, agentFor: () => undefined, deliver: async () => 'followup' }
  const first = await deliverToThread({ store, dispatcher: dead, taskId: 't-1', body: 'a', dedupKey: 'k-1' })
  assert.equal(first.fallbackCount, 1)
  const second = await deliverToThread({ store, dispatcher: dead, taskId: 't-1', body: 'b', dedupKey: 'k-2' })
  assert.equal(second.fallbackCount, 2)
  const third = await deliverToThread({ store, dispatcher: dead, taskId: 't-1', body: 'c', dedupKey: 'k-3' })
  assert.equal(third.reason, 'R8')
  assert.equal(third.unbound, true)
  assert.equal(store.state.tasks[0].thread.binding.state, 'failed')
  const after = await deliverToThread({ store, dispatcher: dead, taskId: 't-1', body: 'd', dedupKey: 'k-4' })
  assert.equal(after.reason, 'R3')
})

test('解绑：状态变 released', async () => {
  const store = fakeStore(fakeTask())
  const dispatcher = fakeDispatcher()
  await bindThread({ store, dispatcher, taskId: 't-1', sessionId: 'sess-1' })
  await releaseThread({ store, taskId: 't-1', by: '研发' })
  assert.equal(store.state.tasks[0].thread.binding.state, 'released')
  assert.equal(store.state.tasks[0].thread.binding.sessionId, '')
})

test('没绑定的卡不能投递 ⇒ not bound', async () => {
  const store = fakeStore(fakeTask())
  await assert.rejects(
    () => deliverToThread({ store, dispatcher: fakeDispatcher(), taskId: 't-1', body: 'x' }),
    /not bound/,
  )
})

test('编号链：投过的消息能按编号展开', async () => {
  const store = fakeStore(fakeTask())
  const dispatcher = fakeDispatcher()
  await bindThread({ store, dispatcher, taskId: 't-1', sessionId: 'sess-1' })
  const out = await deliverToThread({ store, dispatcher, taskId: 't-1', body: '第一条消息', dedupKey: 'k-1' })
  const chain = resolveThreadIds(store.state.tasks[0], [out.noteId]).chain
  assert.equal(chain.length, 1)
  assert.equal(chain[0].id, 'mDEV-001#1')
  assert.equal(chain[0].summary, '第一条消息')
})
