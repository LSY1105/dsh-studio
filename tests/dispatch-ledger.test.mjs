// REQ-2026-002 / p1 返工（架构师评审 F1/F2）：派单账本的持久性与口径。
//
// F1：印记（task.dispatch）是**整条替换**的，但账本（结算轮次 runs / 累计 totals /
//     汇总 summary / 熔断标记 deadlock）是这张卡的历史账，不能被替换抹掉。
//     真机 2026-12-10：abortTask 走 markDispatch 整条替换，把 runs/summary 清成空，
//     看板「派单矩阵」就空了 —— 明明上一轮结算过。
// F2：summary 的 rounds/turns/toolCalls/tokens 口径必须钉死为**累计**（口径 A）：
//     明细 runs 只留最近 N 轮（/state 体积），数字不能跟着窗口缩水，
//     否则会被读成「总共只派了 6 轮」，与 a2 基线（69 次派单）打架。
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DISPATCH_RUN_LIMIT,
  accumulateTotals,
  appendRun,
  emptyTotals,
  summarizeLedger,
  totalsFromRuns,
  totalsFromSummary,
} from '../src/host/dispatch-observability.js'
import { carryRuns, markDispatchCarrying } from '../src/host/dispatch-deadlock.js'
import { markDispatch } from '../src/host/dispatcher.js'

/** 一个最小可用的假 store：只实现 dispatcher 用到的 mutate / snapshot。 */
function fakeStore(tasks) {
  return {
    snapshot() { return { tasks } },
    async mutate(fn) {
      const state = { tasks }
      fn(state)
      return state
    },
  }
}

function ledgerFixture() {
  return {
    runs: [{ at: 1, toolCalls: 2, turns: 1, outcome: 'ok', input: 10, output: 5, total: 15 }],
    totals: {
      rounds: 1,
      turns: 1,
      toolCalls: 2,
      retries: 0,
      tokens: { input: 10, output: 5, cacheRead: 0, total: 15 },
      errorCodes: {},
      effectiveRounds: 1,
      zeroOutputStreak: 0,
    },
    summary: {
      rounds: 1,
      turns: 1,
      toolCalls: 2,
      retries: 0,
      tokens: { input: 10, output: 5, cacheRead: 0, total: 15 },
      lastOutcome: 'ok',
      lastErrorCode: '',
      lastErrorMessage: '',
      errorCodes: [],
      zeroOutputRounds: 0,
      zeroOutput: false,
      effective: true,
      remediation: { fm: '', action: '' },
      window: { limit: DISPATCH_RUN_LIMIT, rounds: 1 },
    },
    deadlock: { reason: 'author-is-column-owner' },
  }
}

test('F1：印记整条替换（abortTask 那条路）不能抹掉派单账本', async () => {
  const ledger = ledgerFixture()
  const task = { id: 't-1', dispatch: { state: 'running', expert: 'dev', ...ledger } }
  const store = fakeStore([task])
  /* abortTask 的调用形状：印记里只有运行态，没有 runs/summary/totals。 */
  await markDispatch(store, 't-1', { state: 'stopped', at: 123, by: '人', expert: 'dev' })
  assert.equal(task.dispatch.state, 'stopped')
  assert.deepEqual(task.dispatch.runs, ledger.runs)
  assert.deepEqual(task.dispatch.totals, ledger.totals)
  assert.deepEqual(task.dispatch.summary, ledger.summary)
  assert.deepEqual(task.dispatch.deadlock, ledger.deadlock)
})

test('F1：印记里带了账本时以印记为准（不被旧账覆盖）', async () => {
  const task = { id: 't-1', dispatch: { state: 'running', ...ledgerFixture() } }
  const store = fakeStore([task])
  const fresh = { runs: [], totals: emptyTotals(), summary: null }
  await markDispatch(store, 't-1', { state: 'done', ...fresh })
  assert.deepEqual(task.dispatch.runs, [])
  assert.deepEqual(task.dispatch.totals, emptyTotals())
  assert.equal(task.dispatch.summary, null)
})

test('F1b：carryRuns 带得走累计账本与熔断标记', () => {
  const ledger = ledgerFixture()
  const kept = carryRuns({ state: 'done', advanced: false }, ledger)
  assert.deepEqual(kept.runs, ledger.runs)
  assert.deepEqual(kept.totals, ledger.totals)
  assert.deepEqual(kept.summary, ledger.summary)
  assert.deepEqual(kept.deadlock, ledger.deadlock)
})

test('F1b：没有账本时不凭空造（kept 里不该出现 runs/summary）', () => {
  const kept = carryRuns({ state: 'done' }, null)
  assert.equal(kept.runs, undefined)
  assert.equal(kept.summary, undefined)
  assert.equal(kept.totals, undefined)
})

test('F2：累计账本不随明细窗口截断（口径 A）', () => {
  let totals = emptyTotals()
  let runs = []
  for (let index = 1; index <= 10; index += 1) {
    const run = {
      at: index,
      turns: 1,
      toolCalls: index === 1 ? 3 : 0,
      outcome: index === 1 ? 'ok' : 'error',
      errorCode: index === 1 ? '' : 'UNKNOWN_MODEL',
      input: 100,
      output: 10,
      cacheRead: 0,
      total: 110,
    }
    totals = accumulateTotals(totals, run)
    runs = appendRun(runs, run)
  }
  assert.equal(runs.length, DISPATCH_RUN_LIMIT)
  assert.equal(totals.rounds, 10)
  assert.equal(totals.toolCalls, 3)
  const summary = summarizeLedger(totals, runs)
  assert.equal(summary.rounds, 10)
  assert.equal(summary.turns, 10)
  assert.equal(summary.toolCalls, 3)
  assert.equal(summary.tokens.total, 1100)
  /* 连续零产出是累计口径：窗口只剩 6 轮时也不该把「连续 9 轮」缩成 6。 */
  assert.equal(summary.zeroOutputRounds, 9)
  assert.equal(summary.zeroOutput, true)
  assert.equal(summary.errorCodes[0].code, 'UNKNOWN_MODEL')
  assert.equal(summary.errorCodes[0].count, 9)
  assert.equal(summary.effective, true)
  assert.equal(summary.window.limit, DISPATCH_RUN_LIMIT)
  assert.equal(summary.window.rounds, DISPATCH_RUN_LIMIT)
})

test('F2：累计账本一旦有工具调用，连续零产出归零', () => {
  let totals = emptyTotals()
  totals = accumulateTotals(totals, { toolCalls: 0 })
  totals = accumulateTotals(totals, { toolCalls: 0 })
  assert.equal(totals.zeroOutputStreak, 2)
  totals = accumulateTotals(totals, { toolCalls: 1 })
  assert.equal(totals.zeroOutputStreak, 0)
  assert.equal(totals.effectiveRounds, 1)
})

test('F2b：老卡没有 totals 时用旧 summary 当种子（历史不归零）', () => {
  const legacy = {
    rounds: 4,
    turns: 8,
    toolCalls: 12,
    retries: 1,
    tokens: { input: 100, output: 50, cacheRead: 0, total: 150 },
    lastOutcome: 'error',
    lastErrorCode: 'UNKNOWN_MODEL',
    lastErrorMessage: 'x',
    errorCodes: [{ code: 'UNKNOWN_MODEL', count: 3 }],
    zeroOutputRounds: 2,
    zeroOutput: true,
    effective: true,
    remediation: {},
  }
  const totals = totalsFromSummary(legacy)
  assert.equal(totals.rounds, 4)
  assert.equal(totals.toolCalls, 12)
  assert.equal(totals.tokens.total, 150)
  assert.equal(totals.zeroOutputStreak, 2)
  const next = accumulateTotals(totals, { turns: 1, toolCalls: 0 })
  assert.equal(next.rounds, 5)
  assert.equal(next.toolCalls, 12)
})

test('F2b：明细反推的账本只覆盖窗口内的量（老卡迁移的保守估计）', () => {
  const totals = totalsFromRuns([
    { at: 1, turns: 1, toolCalls: 2, total: 10 },
    { at: 2, turns: 1, toolCalls: 0, total: 20 },
  ])
  assert.equal(totals.rounds, 2)
  assert.equal(totals.toolCalls, 2)
  assert.equal(totals.tokens.total, 30)
})

// F5（架构师评审）：两层优先级必须钉死，写在 dispatch-deadlock.js 的注释里，
// 这里用断言守住 —— 后来人把两条规则搞反，测试要立刻红。
test('F5：carryRuns 以 prior 为准（调用点自带账本会被顶掉）', () => {
  const ledger = ledgerFixture()
  const stale = { runs: [], totals: emptyTotals(), summary: null }
  const kept = carryRuns({ state: 'stopped', at: 123, ...stale }, ledger)
  assert.deepEqual(kept.runs, ledger.runs, '库里的当下账本优先')
  assert.deepEqual(kept.totals, ledger.totals)
  assert.deepEqual(kept.summary, ledger.summary)
  assert.equal(kept.state, 'stopped', '非账本字段照常从印记走')
})

test('F5：markDispatchCarrying 闭包内现读当下账本（自带账本被顶掉）', async () => {
  const ledger = ledgerFixture()
  const task = { id: 't-1', dispatch: { state: 'running', ...ledger } }
  const store = fakeStore([task])
  const stale = { runs: [], totals: emptyTotals(), summary: null }
  await markDispatchCarrying(store, 't-1', { state: 'stopped', at: 123, ...stale })
  assert.deepEqual(task.dispatch.runs, ledger.runs)
  assert.deepEqual(task.dispatch.totals, ledger.totals)
  assert.deepEqual(task.dispatch.summary, ledger.summary)
  assert.equal(task.dispatch.state, 'stopped')
})

test('F5：markDispatch 与 markDispatchCarrying 的优先级正好相反（别把两条规则搞反）', async () => {
  const ledger = ledgerFixture()
  const task = { id: 't-1', dispatch: { state: 'running', ...ledger } }
  const store = fakeStore([task])
  const fresh = { runs: [], totals: emptyTotals(), summary: null }
  /* markDispatch：印记自带账本 → 以印记为准（要重置账本时用这个）。 */
  await markDispatch(store, 't-1', { state: 'done', ...fresh })
  assert.deepEqual(task.dispatch.runs, [])
  assert.deepEqual(task.dispatch.totals, emptyTotals())
})
