// issue #243：压缩失败要能翻译成「为什么 + 下一步做什么」，永久性派单错误不进重试队列。
import assert from 'node:assert/strict'
import test from 'node:test'

import { compactErrorInfo } from '../src/host/context-guard.js'
import { permanentAgentError } from '../src/host/dispatch-state.js'

test('压缩失败：会话开着 → 中文提示 + active_handle', () => {
  const info = compactErrorInfo(new Error('resume studio-x 失败：session "studio-x" is already owned by an active write handle'))
  assert.equal(info.code, 'active_handle')
  assert.match(info.error, /正开着/)
  assert.match(info.hint, /关掉/)
})

test('压缩失败：超窗 → compact_over_window，并把请求量与窗口带出来', () => {
  const raw = "desmart API error (400): This model's maximum context length is 1048576 tokens. However, you requested 1888140 tokens (1888124 in the messages, 16 in the completion)."
  const info = compactErrorInfo(new Error(raw))
  assert.equal(info.code, 'compact_over_window')
  assert.equal(info.requestedTokens, 1888140)
  assert.equal(info.contextWindow, 1048576)
  assert.match(info.hint, /换代|分块/)
  assert.match(info.error, /数学上不可能/)
})

test('压缩失败：凭据缺失与未知错误分开归因', () => {
  assert.equal(compactErrorInfo(new Error('llm-deepseek: no API key for provider route "deepseek-official"')).code, 'no_credential')
  assert.equal(compactErrorInfo(new Error('boom')).code, 'compact_failed')
})

test('永久性派单错误：凭据/404/400 不重试，429 与 5xx 仍然重试', () => {
  assert.equal(permanentAgentError('llm-deepseek: no API key for provider route "deepseek-official"'), '凭据没配好')
  assert.equal(permanentAgentError('MISSING_CREDENTIAL: nope'), '凭据没配好')
  assert.equal(permanentAgentError('resource not found (404)'), '模型或通道不可用')
  assert.equal(permanentAgentError('request rejected (400)'), '请求被模型服务拒绝')
  assert.equal(permanentAgentError('rate limited (429)'), '', '限流是可重试的')
  assert.equal(permanentAgentError('upstream timeout'), '', '超时是可重试的')
  assert.equal(permanentAgentError(''), '')
})
