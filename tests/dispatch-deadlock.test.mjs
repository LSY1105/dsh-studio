// 「稿作者就是本列负责人 → 改派非作者」（方案 D4 / FM-1）与「一轮派单到底跑没跑」
// （方案 D1 / D5）的回归测试。
//
// 背景（REQ-2026-002 / p1）：卡停在「待方案」，稿作者恰好也是这一列的负责人，
// 平台就一直派给同一作者 —— 作者不能自审推进，于是每轮都白跑（真机：连续 3 轮后
// 系统自动阻塞）。方案 D4 的做法是：同一列连续 N 轮没换列、且列负责人==稿作者时，
// 熔断改派给非作者；没有可改派的人就转人工，并把「缺的是非作者评审」写进阻塞原因。
//
// 这里用真实的 Dispatcher + 假宿主（不连 dsh、不花 token），断言四种形状：
//   ① 正控：作者即列负责人 + 连续 3 轮 → 改派非作者（产品经理），不挂阻塞；
//   ② 负控 A：列负责人不是作者 → 不熔断，照旧挂阻塞等人；
//   ③ 负控 B：非闸门列（待测试）→ 不熔断（改派解决不了「缺信息」）；
//   ④ D1：一轮结算写回卡上（回合数 / 工具调用 / 错误码 / 处置建议 / 零产出判据）。
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { Dispatcher, configureDispatcher } from '../src/host/dispatcher.js'
import { recordSettlementFor } from '../src/host/dispatch-deadlock.js'
import { summarizeRuns } from '../src/host/dispatch-observability.js'

const EXPERTS = [
  { id: 'product', name: '产品经理', role: 'product', enabled: true, model: 'acme/flash' },
  { id: 'architect', name: '架构师', role: 'architect', enabled: true, model: 'acme/flash' },
  { id: 'dev', name: '研发工程师', role: 'dev', enabled: true, model: 'acme/flash' },
  { id: 'qa', name: '测试工程师', role: 'qa', enabled: true, model: 'acme/flash' },
]

function makeStore(state) {
  return {
    snapshot: () => state,
    mutate: async fn => { fn(state); return state },
    readSide: async () => undefined,
    writeSide: async () => undefined,
  }
}

/**
 * 手动放行的 store：mutate 只入队，等 release() 才按 FIFO 落地。
 * 用来把「结算」和「abort」钉在同一条时间线上，逼出 TOCTOU（F4）：
 * 真 store 是串行链，结算的 mutate 落地后，abort 的 mutate 才轮得到；
 * 但 abort 以前是**闭包外**读快照算账本 —— 只要它读快照那一步落在结算落地之前，
 * 写回去的就是旧账，刚结算的那一轮被顶掉（账本退后一轮）。
 */
function makeGatedStore(state) {
  const queue = []
  const store = {
    snapshot: () => state,
    mutate: fn => new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }) }),
    /** 按入队顺序把排队的变更落地（真 store 的串行链，这里手动控制落地时机）。 */
    release() {
      while (queue.length > 0) {
        const item = queue.shift()
        try { item.fn(state); item.resolve(state) } catch (error) { item.reject(error) }
      }
    },
    pending: () => queue.length,
    readSide: async () => undefined,
    writeSide: async () => undefined,
  }
  return store
}

/** 让挂起的微任务（await 的读日志等）跑完，好让 mutate 真的入队。 */
function tick() {
  return new Promise(resolve => setImmediate(resolve))
}

function task(overrides = {}) {
  return {
    id: 't-1',
    code: 'REQ-2026-002-01',
    title: '一张卡',
    status: 'design',
    role: 'architect',
    expert: 'architect',
    blocked: null,
    retryAt: 0,
    agentFailures: 0,
    dispatch: null,
    comments: [],
    history: [],
    requirements: [],
    coding: null,
    design: {
      status: 'approved',
      chosenId: 'd-v1',
      drafts: [{ id: 'd-v1', name: '方案 v1', by: '架构师' }],
    },
    ...overrides,
  }
}

async function harness(t, { tasks, autoStatuses = [], columns = {}, store: storeKind = 'sync' } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'studio-deadlock-'))
  t.after(async () => { await rm(dir, { recursive: true, force: true }) })
  const deliveries = []
  const state = {
    config: {
      roles: ['product', 'architect', 'dev', 'qa'],
      experts: EXPERTS,
      teams: [],
      columns: {
        design: { kind: 'expert', id: 'architect' },
        dev: { kind: 'role', id: 'dev' },
        test: { kind: 'role', id: 'qa' },
        ...columns,
      },
      agents: {
        enabled: true,
        maxConcurrent: 1,
        autoStatuses,
        isolation: 'none',
        sandbox: 'workspace-write',
        workspaceDir: dir,
        retry: { max: 2, baseMs: 60_000, factor: 2 },
      },
      projects: [],
      requirements: [],
    },
    tasks: tasks.map(entry => task(entry)),
    requirements: [],
  }
  const store = storeKind === 'gated' ? makeGatedStore(state) : makeStore(state)
  configureDispatcher({
    ensureWorktree: async () => undefined,
    commentTask: async () => {},
    feishuBroadcast: async () => {},
    bugSla: () => null,
    broadcastChange: () => {},
    serviceOf: () => undefined,
    workProjectOf: () => undefined,
    serviceConflicts: () => undefined,
    listWorkspaces: () => [],
  })
  const live = new Set()
  const ctx = {
    agents: {
      get: id => (live.has(id) ? { abort: () => {} } : undefined),
      create: async () => {
        const agent = {
          session: { requestContext: () => ({ provider: 'acme', model: 'flash' }) },
          inject: () => {},
          followup: () => {
            deliveries.push({
              id: state.tasks[0]?.id,
              expert: String(state.tasks[0]?.dispatch?.expert ?? ''),
              sessionId: String(state.tasks[0]?.dispatch?.sessionId ?? ''),
            })
          },
          abort: () => {},
          dispose: async () => {},
        }
        return { agent, dispose: async () => {} }
      },
    },
    workspaceRegistry: {
      create: async path => ({ id: `ws:${path}`, path, sessionIds: [], attachSession: async () => {} }),
    },
    permissionPresets: { set: () => {} },
    sessionController: { rename: async () => {} },
    get: () => undefined,
  }
  const dispatcher = new Dispatcher(ctx, store)
  return { dispatcher, state, store, deliveries, live, dir }
}

/** 「已经派过 3 轮、每轮都跑完但没换列」的印记形状。 */
function exhaustedDispatch(overrides = {}) {
  return {
    key: 't-1:design',
    status: 'design',
    expert: 'architect',
    sessionId: 'studio-t-1-architect',
    state: 'done',
    advanced: false,
    attempts: 3,
    at: Date.now() - 200_000,
    ...overrides,
  }
}

test('D4 正控：稿作者就是本列负责人、连续 3 轮没换列 → 熔断改派非作者，不挂阻塞', async t => {
  const { dispatcher, state, deliveries } = await harness(t, {
    tasks: [{ dispatch: exhaustedDispatch() }],
    autoStatuses: ['design'],
  })
  await dispatcher.tick()
  assert.equal(deliveries.length, 1, '熔断后要真派一次（改派给非作者）')
  assert.equal(deliveries[0].expert, 'product', '改派给非作者：产品经理')
  assert.equal(state.tasks[0].blocked, null, '熔断改派不是阻塞，不该挂阻塞等人')
  const deadlock = state.tasks[0].dispatch.deadlock
  assert.ok(deadlock !== undefined, '熔断痕迹要落在卡上')
  assert.equal(deadlock.reason, 'author-is-column-owner')
  assert.equal(deadlock.suggestedReviewer, 'product')
  assert.equal(deadlock.author, 'architect')
  assert.ok(state.tasks[0].history.some(entry => /死锁熔断改派/.test(entry.note)), '卡片历史要留痕')
})

test('D4 负控 A：列负责人不是稿作者 → 不熔断，照旧挂阻塞等人', async t => {
  const { dispatcher, state, deliveries } = await harness(t, {
    tasks: [{ dispatch: exhaustedDispatch() }],
    autoStatuses: ['design'],
    columns: { design: { kind: 'expert', id: 'product' } },
  })
  await dispatcher.tick()
  assert.equal(deliveries.length, 0, '没到死锁判据就不该再派')
  assert.ok(state.tasks[0].blocked !== null, '催派用完要挂阻塞等人')
  assert.equal(state.tasks[0].blocked.by, '系统')
  assert.doesNotMatch(state.tasks[0].blocked.reason, /非作者评审/, '不是死锁，阻塞原因里不该提非作者评审')
})

test('D4 负控 B：非闸门列（待测试）→ 不熔断（改派解决不了「缺信息 / 有缺陷要退回去」）', async t => {
  const { dispatcher, state, deliveries } = await harness(t, {
    tasks: [{
      status: 'test',
      role: 'qa',
      expert: 'qa',
      design: null,
      dispatch: exhaustedDispatch({ key: 't-1:test', status: 'test', expert: 'qa', sessionId: 'studio-t-1-qa' }),
    }],
    autoStatuses: ['test'],
  })
  await dispatcher.tick()
  assert.equal(deliveries.length, 0, '待测试列不熔断')
  assert.ok(state.tasks[0].blocked !== null, '还是照旧挂阻塞')
  assert.doesNotMatch(state.tasks[0].blocked.reason, /非作者评审/)
})

test('D1：一轮结算写回卡上（回合数 / 工具调用 / 错误码 / 处置建议 / 零产出判据）', async t => {
  const { state, store } = await harness(t, { tasks: [{}] })
  const settlement = {
    sid: 'studio-t-1-dev',
    cardId: 't-1',
    expert: 'dev',
    attempts: 1,
    turns: 3,
    toolCalls: 12,
    retries: 1,
    input: 100,
    output: 20,
    cacheRead: 500,
    calls: 3,
    total: 620,
    llmMs: 4200,
    outcome: 'error',
    errorCode: 'UNKNOWN_MODEL',
    errorMessage: 'provider "minimax-cn" has no configured model "deepseek-v4.1-flash"',
    startedAt: 1000,
    endedAt: 2000,
    durationMs: 1000,
    at: 2000,
  }
  await recordSettlementFor(store, {
    taskId: 't-1',
    sessionId: 'studio-t-1-dev',
    expert: 'dev',
    attempts: 1,
    at: 2000,
  }, { readSettlement: async () => settlement })
  const dispatch = state.tasks[0].dispatch
  assert.equal(dispatch.runs.length, 1, '这一轮要落在 dispatch.runs 里')
  assert.equal(dispatch.summary.rounds, 1)
  assert.equal(dispatch.summary.turns, 3)
  assert.equal(dispatch.summary.toolCalls, 12)
  assert.equal(dispatch.summary.tokens.total, 620)
  assert.equal(dispatch.lastOutcome, 'error')
  assert.equal(dispatch.lastErrorCode, 'UNKNOWN_MODEL')
  assert.equal(dispatch.zeroOutput, false, '有工具调用就不算零产出')
  assert.equal(dispatch.remediation.fm, 'FM-3', '裸 model id → FM-3')
  assert.equal(dispatch.deadlock, undefined, '没有熔断就不要留空壳字段')
})

test('D5：连续两轮 toolCalls=0 → 判「派单零产出」（静默秒退不再是看不见的事）', async t => {
  const { state, store } = await harness(t, { tasks: [{}] })
  const zero = {
    sid: 'studio-t-1-dev', cardId: 't-1', expert: 'dev', attempts: 1,
    turns: 1, toolCalls: 0, retries: 0, input: 0, output: 0, cacheRead: 0, calls: 0, total: 0,
    llmMs: 0, outcome: 'error', errorCode: 'UNKNOWN_MODEL', errorMessage: 'no configured model',
    startedAt: 1, endedAt: 2, durationMs: 1, at: 2,
  }
  for (const at of [2, 3]) {
    await recordSettlementFor(store, {
      taskId: 't-1', sessionId: 'studio-t-1-dev', expert: 'dev', attempts: 1, at,
    }, { readSettlement: async () => ({ ...zero, at }) })
  }
  const summary = summarizeRuns(state.tasks[0].dispatch.runs)
  assert.equal(summary.rounds, 2)
  assert.equal(summary.zeroOutputRounds, 2)
  assert.equal(summary.zeroOutput, true, '连续两轮 0 工具调用 = 派单零产出')
  assert.equal(summary.effective, false, '没有一轮真的跑过')
  assert.equal(state.tasks[0].dispatch.zeroOutput, true, '卡上也要摊开这个判据（D5）')
})

/**
 * F4（架构师评审）：abort 与结算交错时，abort **不能**把刚结算的账本顶回旧值。
 *
 * 旧写法（缺陷本体）：abortTask 在 mutate 闭包**外**读 store.snapshot() 拿 prior，
 * 在闭包外 carryRuns 算好账本，再交给 markDispatch 整条替换 —— 于是
 * 「读快照」与「闭包执行」之间落地的结算会被旧账覆盖：账本退后一轮。
 * 修法：账本派生搬进闭包（markDispatchCarrying），谁后写谁读到当下账本。
 *
 * 这里用 gated store 把时间线钉死：
 *   ① 种子结算落地 → 账本 rounds=1；
 *   ② 第二轮结算的 mutate **入队但没落地**；
 *   ③ abortTask 触发（此刻快照里的账本还是 rounds=1）；
 *   ④ release()：先落地结算（rounds→2），再落地 abort 的写入。
 * 期望：abort 写回后 rounds 仍是 2（刚结算的那轮没丢）。
 */
test('F4：abort 与结算交错 → abort 不能把刚结算的账本顶回旧值（TOCTOU）', async t => {
  const { dispatcher, state, store } = await harness(t, {
    tasks: [{ status: 'dev', role: 'dev', expert: 'dev', design: null, dispatch: null }],
    store: 'gated',
  })
  const settlement = overrides => ({
    sid: 'studio-t-1-dev', cardId: 't-1', expert: 'dev', attempts: 1,
    turns: 2, toolCalls: 5, retries: 0, input: 100, output: 20, cacheRead: 300, calls: 2, total: 420,
    llmMs: 1000, outcome: 'ok', errorCode: '', errorMessage: '',
    startedAt: 1, endedAt: 2, durationMs: 1, at: 2, ...overrides,
  })

  // ① 种子：结算第 1 轮并落地 → 账本 rounds=1
  const seed = recordSettlementFor(store, {
    taskId: 't-1', sessionId: 'studio-t-1-dev', expert: 'dev', attempts: 1, at: 2,
  }, { readSettlement: async () => settlement({ at: 2 }) })
  await tick()
  store.release()
  await seed
  assert.equal(state.tasks[0].dispatch.totals.rounds, 1, '种子账本要落地')
  const roundsBeforeAbort = state.tasks[0].dispatch.totals.rounds
  const runsBeforeAbort = state.tasks[0].dispatch.runs.length

  // ② 第二轮结算：mutate 入队但**不落地**（真实 store 里也是排队等着串行落地）
  const settleSecond = recordSettlementFor(store, {
    taskId: 't-1', sessionId: 'studio-t-1-dev', expert: 'dev', attempts: 2, at: 3,
  }, { readSettlement: async () => settlement({ attempts: 2, at: 3, turns: 3, toolCalls: 7, total: 640 }) })
  await tick()
  assert.ok(store.pending() > 0, '第二轮结算的 mutate 应该已经入队')

  // ③ abort：旧写法此刻在闭包外读快照 → 读到的是**结算前**的账本（rounds=1）
  dispatcher.running.set('t-1:dev', {
    taskId: 't-1', sessionId: 'studio-t-1-dev', expert: 'dev', team: '',
    at: Date.now(), status: 'dev', attempts: 2, key: 't-1:dev', state: 'running',
  })
  assert.equal(dispatcher.abortTask('t-1', 'dev', '人'), 1, 'abort 要真的停掉这一轮')

  // ④ 落地：先结算（rounds→2），再 abort 的写入
  store.release()
  await settleSecond

  const dispatch = state.tasks[0].dispatch
  assert.equal(dispatch.state, 'stopped', 'abort 要真的生效（否则后面的账本断言是空转）')
  assert.equal(dispatch.by, '人')
  assert.equal(dispatch.totals.rounds, 2, '刚结算的那一轮不能被 abort 顶掉（F4）')
  assert.ok(dispatch.totals.rounds >= roundsBeforeAbort, '账本只能增不能退')
  assert.equal(dispatch.runs.length, runsBeforeAbort + 1, 'runs 要逐轮累积，不能少一条')
  const last = dispatch.runs[dispatch.runs.length - 1]
  assert.equal(last.turns, 3, '最后一轮的明细字段不能丢')
  assert.equal(last.toolCalls, 7)
  assert.equal(dispatch.summary.rounds, 2, '看板读的 summary 也要是累计口径')
  assert.equal(dispatch.summary.toolCalls, 12, '累计工具调用 = 5 + 7')
})
