// REQ-2026-002 / p1：派单结算可观测（方案 D1/D4/D5）的纯函数口径。
// 背景：20 个 studio 会话 / 74 轮里 71 轮是错误轮（UNKNOWN_MODEL 67 + RATE_LIMIT 4），
// 17 个会话是「建了会话、0 工具调用、0 token」的静默秒退 —— 看板上看不出来。
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  appendRun,
  columnOwnerIds,
  deadlockDecision,
  designAuthorIds,
  rankReviewerCandidates,
  remediationFor,
  settlementFromLog,
  summarizeRuns,
} from '../src/host/dispatch-observability.js'
import { permanentAgentError } from '../src/host/dispatch-state.js'

function makeLog(events) {
  return events.map(event => JSON.stringify(event)).join('\n')
}

test('结算口径：一轮 turn 数、工具调用数与完成态都算出来', () => {
  const text = makeLog([
    { type: 'turn/start', time: 1000 },
    { type: 'tool/call', time: 1100 },
    { type: 'tool/call', time: 1150 },
    { type: 'turn/end', time: 1200, data: { reason: { kind: 'completed' } } },
  ])
  const result = settlementFromLog(text, { sid: 'studio-x', cardId: 't-1', expert: 'architect' })
  assert.equal(result.turns, 1)
  assert.equal(result.toolCalls, 2)
  assert.equal(result.outcome, 'ok')
  assert.equal(result.errorCode, '')
  assert.equal(result.startedAt, 1000)
  assert.equal(result.endedAt, 1200)
  assert.equal(result.durationMs, 200)
  assert.equal(result.sid, 'studio-x')
})

test('结算口径：错误轮认得出 UNKNOWN_MODEL 的错误码与人话', () => {
  const text = makeLog([
    { type: 'turn/start', time: 1000 },
    { type: 'turn/end', time: 1100, data: { reason: { kind: 'error', error: { code: 'UNKNOWN_MODEL', message: 'provider "minimax-cn" has no configured model "deepseek-v4.1-flash"' } } } },
  ])
  const result = settlementFromLog(text)
  assert.equal(result.outcome, 'error')
  assert.equal(result.errorCode, 'UNKNOWN_MODEL')
  assert.match(result.errorMessage, /has no configured model/)
  assert.equal(result.toolCalls, 0)
})

test('结算口径：同一会话多轮时 since 只算增量（第二轮不重复数第一轮）', () => {
  const text = makeLog([
    { type: 'turn/start', time: 1000 },
    { type: 'tool/call', time: 1100 },
    { type: 'turn/end', time: 1200, data: { reason: { kind: 'completed' } } },
    { type: 'turn/start', time: 3000 },
    { type: 'turn/end', time: 3100, data: { reason: { kind: 'completed' } } },
  ])
  const second = settlementFromLog(text, { since: 2500 })
  assert.equal(second.turns, 1)
  assert.equal(second.toolCalls, 0)
  assert.equal(second.startedAt, 3000)
})

test('结算口径：坏行跳过不抛（日志可能正被写或被截断）', () => {
  const text = `{"type":"turn/start","time":1000}\n{不是 JSON\n\n{"type":"turn/end","time":1100,"data":{"reason":{"kind":"completed"}}}`
  const result = settlementFromLog(text)
  assert.equal(result.turns, 1)
  assert.equal(result.outcome, 'ok')
})

test('派单矩阵：轮次按时间正序保留最近 6 条', () => {
  let runs = []
  for (let index = 0; index < 20; index += 1) {
    runs = appendRun(runs, { at: index, toolCalls: index })
  }
  assert.equal(runs.length, 6)
  assert.equal(runs[0].at, 14)
  assert.equal(runs[runs.length - 1].at, 19)
})

test('派单矩阵：连续两轮 0 工具调用 → zeroOutput（派单零产出）', () => {
  const summary = summarizeRuns([
    { at: 1, toolCalls: 3, turns: 1, outcome: 'ok' },
    { at: 2, toolCalls: 0, turns: 1, outcome: 'error', errorCode: 'UNKNOWN_MODEL' },
    { at: 3, toolCalls: 0, turns: 1, outcome: 'error', errorCode: 'UNKNOWN_MODEL' },
  ])
  assert.equal(summary.rounds, 3)
  assert.equal(summary.turns, 3)
  assert.equal(summary.toolCalls, 3)
  assert.equal(summary.zeroOutput, true)
  assert.equal(summary.zeroOutputRounds, 2)
  assert.equal(summary.lastOutcome, 'error')
  assert.equal(summary.lastErrorCode, 'UNKNOWN_MODEL')
  assert.equal(summary.remediation.fm, 'FM-3')
  assert.equal(summary.errorCodes[0].code, 'UNKNOWN_MODEL')
  assert.equal(summary.errorCodes[0].count, 2)
})

test('派单矩阵：只有一轮 0 工具调用不算零产出', () => {
  const summary = summarizeRuns([
    { at: 1, toolCalls: 2 },
    { at: 2, toolCalls: 0 },
  ])
  assert.equal(summary.zeroOutput, false)
  assert.equal(summary.zeroOutputRounds, 1)
  assert.equal(summary.effective, true)
})

test('处置建议：错误码映射到 FM-1~FM-4', () => {
  assert.equal(remediationFor('UNKNOWN_MODEL').fm, 'FM-3')
  assert.equal(remediationFor('RATE_LIMIT').fm, 'FM-4')
  assert.match(remediationFor('MISSING_CREDENTIAL').action, /凭据/)
  assert.equal(remediationFor('', 'no API key for provider route "x"').fm, 'FM-2')
  assert.equal(remediationFor('').fm, '')
})

test('永久错误：UNKNOWN_MODEL 不再进退避重试队列', () => {
  assert.match(permanentAgentError('UNKNOWN_MODEL: provider "minimax-cn" has no configured model "deepseek-v4.1-flash"'), /provider\/model/)
  assert.equal(permanentAgentError('rate limited (429)'), '', '限流仍可重试')
})

test('死锁熔断：轮数不到上限不熔断', () => {
  const decision = deadlockDecision({ attempts: 1, maxAttempts: 3, ownerExpertId: 'architect', authorIds: ['architect'], candidates: ['product'] })
  assert.equal(decision.action, 'none')
})

test('死锁熔断：作者就是列负责人且轮数够 → 改派非作者', () => {
  const decision = deadlockDecision({ attempts: 3, maxAttempts: 3, ownerExpertId: 'architect', authorIds: ['architect'], candidates: ['architect', 'product'] })
  assert.equal(decision.action, 'reassign')
  assert.equal(decision.reason, 'author-is-column-owner')
  assert.equal(decision.suggestedReviewer, 'product')
})

test('死锁熔断：候选全是作者 → 转人工', () => {
  const decision = deadlockDecision({ attempts: 5, maxAttempts: 3, ownerExpertId: 'architect', authorIds: ['architect'], candidates: ['architect'] })
  assert.equal(decision.action, 'escalate')
  assert.equal(decision.suggestedReviewer, '')
})

test('死锁熔断：列负责人不是作者 → 不熔断（作者自审是另一道闸门的事）', () => {
  const decision = deadlockDecision({ attempts: 5, maxAttempts: 3, ownerExpertId: 'qa', authorIds: ['architect'], candidates: ['product'] })
  assert.equal(decision.action, 'none')
})

test('死锁熔断：已推进过（advanced）→ 不熔断', () => {
  const decision = deadlockDecision({ attempts: 9, maxAttempts: 3, ownerExpertId: 'architect', authorIds: ['architect'], candidates: ['product'], advanced: true })
  assert.equal(decision.action, 'none')
})

test('作者识别：设计稿 by 用显示名也能对上专家 id', () => {
  const config = {
    experts: [
      { id: 'architect', name: '架构师', role: 'architect' },
      { id: 'product', name: '产品经理', role: 'product' },
    ],
  }
  const ids = designAuthorIds({
    design: { drafts: [{ by: '架构师' }, { by: 'product' }] },
    expert: 'architect',
    dispatch: { expert: 'architect' },
  }, config)
  assert.deepEqual(ids.sort(), ['architect', 'product'])
})

test('列负责人展开：expert / role / team 三种来源', () => {
  const config = {
    experts: [
      { id: 'architect', name: '架构师', role: 'architect' },
      { id: 'qa-fast', name: '快测', role: 'qa' },
      { id: 'qa-slow', name: '慢测', role: 'qa' },
    ],
    teams: [{ id: 't1', lead: 'architect', members: ['qa-fast'] }],
    columns: {
      design: { kind: 'expert', id: 'architect' },
      test: { kind: 'role', id: 'qa' },
      review: { kind: 'team', id: 't1' },
      accept: { kind: 'nope', id: '' },
    },
  }
  assert.deepEqual(columnOwnerIds(config, 'design'), ['architect'])
  assert.deepEqual(columnOwnerIds(config, 'test').sort(), ['qa-fast', 'qa-slow'])
  assert.deepEqual(columnOwnerIds(config, 'review'), ['architect', 'qa-fast'])
  assert.deepEqual(columnOwnerIds(config, 'accept'), [])
  assert.deepEqual(columnOwnerIds(config, 'missing'), [])
})

test('改派候选排序：产品经理优先，其次按 id', () => {
  const ranked = rankReviewerCandidates([
    { id: 'qa-fast', role: 'qa' },
    { id: 'architect', role: 'architect' },
    { id: 'product', role: 'product' },
  ])
  assert.equal(ranked[0], 'product')
  assert.deepEqual(ranked.slice(1).sort(), ['architect', 'qa-fast'])
})
