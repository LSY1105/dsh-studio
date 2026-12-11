// 线程绑定的 IO 层（绑定 / 投递 / 回落 / 解绑 / 溢出 / 锚点回读）。
//
// 用假 store + 假 dispatcher 打：验证的是「平台真的做了什么」，
// 不是「纯函数算出了什么」——所以断言都落在卡上的落库结果上。
//
// 返工轮新增的判据（对应架构师评审 F1–F11）：
//   F1 真 transcript 夹具（v4 事件形状）+ 按 messageId 精确锚定
//   F2 两次并发投递 ⇒ 两条记录、编号不复用
//   F4 注入的是中性框架（不是派单工单文本）
//   F5 followup 不回执 ⇒ deliveryState='queued'（不能说送达）
//   F6 部分注入（inject 成功、followup 失败）⇒ 不回落补发
//   F8 溢出文件落 ~/.dsh/dsh-studio-threads，不落卡 worktree
//   F11 会话取法走 ctx.agents.get（生产取法）
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'

import {
  bindThread,
  deliverToThread,
  messageFromLine,
  readTranscript,
  recallThread,
  releaseThread,
  resolveThreadIds,
  spillThread,
} from '../src/host/thread-delivery.js'
import { sessionWorkspaceSlug } from '../src/host/model-drift.js'

/** 假 store：像真 store 一样把 mutate 串行化（真 store 用 this.chain）。 */
function fakeStore(task) {
  const state = { tasks: [task], revision: 1 }
  let chain = Promise.resolve()
  return {
    state,
    snapshot: () => state,
    async mutate(fn) {
      const run = async () => {
        fn(state)
        state.revision += 1
      }
      chain = chain.then(run, run)
      return chain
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

/**
 * 假 dispatcher：会话取法走 ctx.agents.get（生产取法，F11）。
 * followUp: 'resolve' | 'reject' | 'never' —— 用来验送达三态与部分注入。
 */
function fakeDispatcher({ live = true, followUp = 'resolve', has = {} } = {}) {
  const calls = []
  const makeAgent = sessionId => ({
    id: sessionId,
    inject(frame) {
      calls.push({ kind: 'inject', sessionId, text: frame?.content?.[0]?.text ?? '' })
    },
    followup(frame) {
      calls.push({ kind: 'followup', sessionId, text: frame?.content?.[0]?.text ?? '', id: frame?.id ?? '' })
      if (followUp === 'reject') return Promise.reject(new Error('boom'))
      if (followUp === 'never') return new Promise(() => {})
      return Promise.resolve('ok')
    },
  })
  const agentFor = sessionId => {
    if (live !== true) return undefined
    return has[sessionId] ?? makeAgent(sessionId)
  }
  return {
    calls,
    followups: () => calls.filter(item => item.kind === 'followup'),
    hasLiveSession(sessionId) {
      return live === true
    },
    agentFor,
    ctx: { agents: { get: sessionId => (live === true ? agentFor(sessionId) : undefined) } },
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
  /* F3：绑定类别口径统一成稿 §3 的 worker|router|human。 */
  assert.equal(card.thread.binding.bindingKind, 'worker')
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

test('绑定：换到第二个会话且没 replace ⇒ 显式拒绝（v1 只允许 1 个 active 订阅者）', async () => {
  const store = fakeStore(fakeTask())
  const dispatcher = fakeDispatcher()
  await bindThread({ store, dispatcher, taskId: 't-1', sessionId: 'sess-1' })
  await assert.rejects(
    () => bindThread({ store, dispatcher, taskId: 't-1', sessionId: 'sess-2' }),
    /not eligible: binding conflict/,
  )
  assert.equal(store.state.tasks[0].thread.binding.sessionId, 'sess-1')
})

test('投递：直投成功 ⇒ 落编号、落投递记录，回落计数归零', async () => {
  const store = fakeStore(fakeTask())
  const dispatcher = fakeDispatcher()
  await bindThread({ store, dispatcher, taskId: 't-1', sessionId: 'sess-1' })
  const out = await deliverToThread({ store, dispatcher, taskId: 't-1', body: 'hello', dedupKey: 'k-1' })
  assert.equal(out.path, 'direct')
  assert.equal(out.ok, true)
  assert.equal(out.noteId, 'mDEV-001#1')
  /* F5：followup 有回执 ⇒ sent（确实送达）。 */
  assert.equal(out.deliveryState, 'sent')
  assert.equal(dispatcher.followups().length, 1)
  const card = store.state.tasks[0]
  assert.equal(card.thread.notes[0].id, 'mDEV-001#1')
  assert.equal(card.thread.deliveries[0].ok, true)
  assert.equal(card.thread.deliveries[0].deliveryState, 'sent')
  assert.equal(card.thread.binding.fallback.fallbackCount, 0)
})

test('F4：注入的是中性线程框架，不是派单工单文本', async () => {
  const store = fakeStore(fakeTask())
  const dispatcher = fakeDispatcher()
  await bindThread({ store, dispatcher, taskId: 't-1', sessionId: 'sess-1' })
  await deliverToThread({ store, dispatcher, taskId: 't-1', body: 'hello', dedupKey: 'k-1' })
  const injected = dispatcher.calls.filter(item => item.kind === 'inject').map(item => item.text).join('\n')
  assert.ok(injected.includes('线程消息'))
  assert.ok(!injected.includes('派单工单'))
  assert.ok(!injected.includes('studio_task_update'))
})

test('投递：同 dedupKey 再来一次 ⇒ 幂等挡掉，不再发、不再写投递记录', async () => {
  const store = fakeStore(fakeTask())
  const dispatcher = fakeDispatcher()
  await bindThread({ store, dispatcher, taskId: 't-1', sessionId: 'sess-1' })
  await deliverToThread({ store, dispatcher, taskId: 't-1', body: 'hello', dedupKey: 'k-1' })
  const again = await deliverToThread({ store, dispatcher, taskId: 't-1', body: 'hello', dedupKey: 'k-1' })
  assert.equal(again.path, 'duplicate')
  assert.equal(again.reason, 'R6')
  assert.equal(dispatcher.followups().length, 1)
  assert.equal(store.state.tasks[0].thread.deliveries.length, 1)
})

test('F2：两次并发投递 ⇒ 两条记录、两个编号（seq 不复用）', async () => {
  const store = fakeStore(fakeTask())
  const dispatcher = fakeDispatcher()
  await bindThread({ store, dispatcher, taskId: 't-1', sessionId: 'sess-1' })
  const [a, b] = await Promise.all([
    deliverToThread({ store, dispatcher, taskId: 't-1', body: 'A', dedupKey: 'k-A' }),
    deliverToThread({ store, dispatcher, taskId: 't-1', body: 'B', dedupKey: 'k-B' }),
  ])
  const card = store.state.tasks[0]
  assert.equal(card.thread.notes.length, 2)
  assert.equal(card.thread.deliveries.length, 2)
  assert.deepEqual(card.thread.notes.map(item => item.id).sort(), ['mDEV-001#1', 'mDEV-001#2'])
  assert.equal(new Set(card.thread.notes.map(item => item.id)).size, 2)
  assert.equal(card.thread.nextSeq, 3)
  assert.notEqual(a.noteId, b.noteId)
})

test('投递：会话死了 ⇒ 回 ROUTER（R4），不假装投出去了', async () => {
  const store = fakeStore(fakeTask())
  const dead = fakeDispatcher({ live: false })
  await bindThread({ store, dispatcher: fakeDispatcher(), taskId: 't-1', sessionId: 'sess-1' })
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
  const live = fakeDispatcher()
  await bindThread({ store, dispatcher: live, taskId: 't-1', sessionId: 'sess-1' })
  const dead = fakeDispatcher({ live: false })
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

test('F5：followup 没有回执 ⇒ deliveryState=queued（不能说送达，也不重发）', async () => {
  const store = fakeStore(fakeTask())
  const dispatcher = fakeDispatcher({ followUp: 'never' })
  await bindThread({ store, dispatcher, taskId: 't-1', sessionId: 'sess-1' })
  const out = await deliverToThread({ store, dispatcher, taskId: 't-1', body: 'hello', dedupKey: 'k-1', timeoutMs: 50 })
  assert.equal(out.path, 'direct')
  assert.equal(out.deliveryState, 'queued')
  assert.equal(store.state.tasks[0].thread.deliveries[0].deliveryState, 'queued')
  assert.equal(store.state.tasks[0].thread.deliveries.length, 1)
})

test('F6：inject 成功、followup 失败 ⇒ 记 uncertain，不回落补发（不双派）', async () => {
  const store = fakeStore(fakeTask())
  const dispatcher = fakeDispatcher({ followUp: 'reject' })
  await bindThread({ store, dispatcher, taskId: 't-1', sessionId: 'sess-1', routerSessionId: 'router-1' })
  const out = await deliverToThread({ store, dispatcher, taskId: 't-1', body: 'hello', dedupKey: 'k-1', timeoutMs: 50 })
  assert.equal(out.path, 'direct')
  assert.equal(out.ok, false)
  assert.equal(out.deliveryState, 'uncertain')
  assert.equal(out.reason, 'R5')
  const card = store.state.tasks[0]
  assert.equal(card.thread.deliveries.length, 1)
  assert.equal(card.thread.deliveries[0].path, 'direct')
  assert.equal(card.thread.deliveries[0].deliveryState, 'uncertain')
  /* 没有第二条（router）记录 ⇒ 没有补发。 */
  assert.equal(card.thread.deliveries.filter(item => item.path === 'router').length, 0)
  assert.equal(dispatcher.followups().length, 1)
})

test('解绑：状态变 released', async () => {
  const store = fakeStore(fakeTask())
  const dispatcher = fakeDispatcher()
  await bindThread({ store, dispatcher, taskId: 't-1', sessionId: 'sess-1' })
  await releaseThread({ store, taskId: 't-1', by: '研发' })
  assert.equal(store.state.tasks[0].thread.binding.state, 'released')
  assert.equal(store.state.tasks[0].thread.binding.sessionId, '')
})

test('没绑定的卡不能投递 ⇒ not bound（R2 在端点不可达）', async () => {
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

/* ---- F1：真 transcript 夹具（v4 事件形状） ---- */

function v4Line(role, id, body, time = 0) {
  return JSON.stringify({
    type: role === 'user' ? 'user/message' : 'assistant/message',
    seq: 1,
    time,
    data: { id, role, content: [{ type: 'text', text: body }], source: { kind: 'user' } },
  })
}

async function fixtureHome(lines) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'thread-home-'))
  const cwd = path.join(home, 'work')
  const dir = path.join(home, '.dsh', 'sessions', sessionWorkspaceSlug(cwd), 'sess-1')
  await mkdir(dir, { recursive: true })
  await writeFile(
    path.join(dir, 'session.v4.jsonl.zstd'),
    zlib.zstdCompressSync(Buffer.from(lines.join('\n'), 'utf8')),
  )
  return { home, cwd }
}

test('F1：v4 事件形状的行能认出消息（旧形状也认）', () => {
  const modern = messageFromLine(v4Line('user', 'studio:sess-1:1:body', '你好'))
  assert.equal(modern.role, 'user')
  assert.equal(modern.id, 'studio:sess-1:1:body')
  assert.equal(modern.text, '你好')
  const legacy = messageFromLine(JSON.stringify({ role: 'assistant', content: '旧形状', at: 5 }))
  assert.equal(legacy.role, 'assistant')
  assert.equal(legacy.text, '旧形状')
  assert.equal(messageFromLine(JSON.stringify({ type: 'tool/call', data: {} })), null)
})

test('F1：readTranscript 能读出真 transcript 的消息（不是空数组）', async () => {
  const { home, cwd } = await fixtureHome([
    v4Line('user', 'studio:sess-1:1:body', '第一条'),
    v4Line('assistant', 'studio:sess-1:2:body', '第二条'),
  ])
  const out = await readTranscript({ sessionId: 'sess-1', cwd, home })
  assert.equal(out.ok, true)
  assert.equal(out.messages.length, 2)
  assert.equal(out.messages[0].text, '第一条')
})

test('F1：recall 按 messageId 精确锚定（不按最近时间戳猜）', async () => {
  const { home, cwd } = await fixtureHome([
    v4Line('user', 'studio:sess-1:1:body', '第一条', 100),
    v4Line('assistant', 'studio:sess-1:2:body', '第二条', 100),
    v4Line('assistant', 'studio:sess-1:3:body', '第三条', 100),
  ])
  const store = fakeStore(fakeTask({
    thread: {
      threadKey: 'DEV-001',
      binding: { sessionId: 'sess-1', state: 'active', subscribers: [{ sessionId: 'sess-1', role: '研发', state: 'active' }] },
      notes: [{ id: 'mDEV-001#1', at: 100, summary: '第二条', sessionId: 'sess-1', messageId: 'studio:sess-1:2:body' }],
      deliveries: [],
      spills: [],
      nextSeq: 2,
    },
  }))
  const out = await recallThread({ store, taskId: 't-1', anchorId: 'mDEV-001#1', cwd, home })
  assert.equal(out.ok, true)
  /* 三条消息时间戳完全一样：按时间戳会错锚到第一条，按 id 精确命中第二条。 */
  assert.equal(out.anchor.text, '第二条')
  assert.equal(out.anchor.messageId, 'studio:sess-1:2:body')
})

test('F1 负控：锚点 id 不在 transcript 里 ⇒ 判失败，不猜', async () => {
  const { home, cwd } = await fixtureHome([v4Line('user', 'studio:sess-1:1:body', '第一条', 100)])
  const store = fakeStore(fakeTask({
    thread: {
      threadKey: 'DEV-001',
      binding: { sessionId: 'sess-1', state: 'active' },
      notes: [{ id: 'mDEV-001#1', at: 100, summary: 'x', sessionId: 'sess-1', messageId: 'studio:sess-1:999:body' }],
      deliveries: [],
      spills: [],
      nextSeq: 2,
    },
  }))
  const out = await recallThread({ store, taskId: 't-1', anchorId: 'mDEV-001#1', cwd, home })
  assert.equal(out.ok, false)
  assert.equal(out.reason, 'anchor not found in transcript')
})

test('F1 负控：笔记上没有 messageId ⇒ 判失败，不按时间戳兜底', async () => {
  const { home, cwd } = await fixtureHome([v4Line('user', 'studio:sess-1:1:body', '第一条', 100)])
  const store = fakeStore(fakeTask({
    thread: {
      threadKey: 'DEV-001',
      binding: { sessionId: 'sess-1', state: 'active' },
      notes: [{ id: 'mDEV-001#1', at: 100, summary: 'x', sessionId: 'sess-1', messageId: '' }],
      deliveries: [],
      spills: [],
      nextSeq: 2,
    },
  }))
  const out = await recallThread({ store, taskId: 't-1', anchorId: 'mDEV-001#1', cwd, home })
  assert.equal(out.ok, false)
  assert.equal(out.reason, 'no message id recorded')
})

/* ---- F8：溢出文件落在用户目录，不落卡 worktree ---- */

test('F8：溢出文件落在 ~/.dsh/dsh-studio-threads 下，不污染卡 worktree', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'thread-home-'))
  const store = fakeStore(fakeTask())
  const dispatcher = fakeDispatcher()
  await bindThread({ store, dispatcher, taskId: 't-1', sessionId: 'sess-1' })
  await deliverToThread({ store, dispatcher, taskId: 't-1', body: '要溢出的内容', dedupKey: 'k-1' })
  const out = await spillThread({
    store,
    taskId: 't-1',
    ids: ['mDEV-001#1'],
    budget: 4000,
    home,
  })
  assert.ok(out.file.startsWith('.dsh/dsh-studio-threads/'))
  assert.ok(!out.file.includes('worktree'))
  const file = path.join(home, ...out.file.split('/'))
  const body = await readFile(file, 'utf8')
  assert.ok(body.includes('mDEV-001#1'))
  assert.equal(store.state.tasks[0].thread.spills.length, 1)
  assert.equal(store.state.tasks[0].thread.spills[0].file, out.file)
})
