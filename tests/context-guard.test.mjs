// 上下文闸门的纯决策：什么时候该让宿主压缩派单会话。
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CONTEXT_HARD_RATIO,
  CONTEXT_WARN_RATIO,
  compactionSummary,
  compactionTriggerFor,
  contextLine,
  contextRatio,
} from '../src/host/context-guard.js'

test('比例：算得出来才算，窗口未知就返回 null（不猜）', () => {
  assert.equal(contextRatio(64_000, 128_000), 0.5)
  assert.equal(contextRatio(0, 128_000), 0)
  assert.equal(contextRatio(128_000, 128_000), 1)
  assert.equal(contextRatio(undefined, 128_000), null)
  assert.equal(contextRatio(64_000, 0), null, '窗口 0 视为未知')
  assert.equal(contextRatio(64_000, undefined), null)
  assert.equal(contextRatio(-1, 128_000), null, '负数不猜')
})

test('触发词：85% 警戒、97% 算溢出，中间那句是 pressure', () => {
  assert.equal(CONTEXT_WARN_RATIO, 0.85)
  assert.equal(CONTEXT_HARD_RATIO, 0.97)
  assert.equal(compactionTriggerFor(null), null)
  assert.equal(compactionTriggerFor(0.5), null)
  assert.equal(compactionTriggerFor(0.849), null)
  assert.equal(compactionTriggerFor(0.85), 'pressure')
  assert.equal(compactionTriggerFor(0.96), 'pressure')
  assert.equal(compactionTriggerFor(0.97), 'context-overflow')
  assert.equal(compactionTriggerFor(1.4), 'context-overflow', '真机上见过超过 100% 的会话')
})

test('说明文字：百分比保留一位小数，溢出与警戒说法不同', () => {
  assert.equal(contextLine(null, null), '')
  assert.equal(contextLine(0.857, 'pressure'), '85.7% · 超过 85% 警戒线')
  assert.equal(contextLine(1.02, 'context-overflow'), '102% · 已到窗口上限')
  assert.equal(contextLine(0.3, null), '30% · 正常')
})

test('压缩结果：只有真压了才写历史；0 token 不写', () => {
  assert.equal(compactionSummary(null), '')
  assert.equal(compactionSummary({ shadowedTokenCount: 0, summary: [] }), '')
  assert.equal(compactionSummary({ shadowedTokenCount: 42_000, summary: [{ type: 'text' }] }), '压缩了 42000 token 的历史（换成 1 段摘要）')
})
