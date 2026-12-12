// p4：用例地址规范化 + 失败结构化分类（case-url.js 纯函数）
import assert from 'node:assert/strict'
import test from 'node:test'

import { isFixedLocalPortUrl, failureKindFromError, failureKindFromStatus, shouldSkipEnvBug } from '../src/host/case-url.js'

test('isFixedLocalPortUrl：写死 127.0.0.1/localhost 端口判真', () => {
  assert.equal(isFixedLocalPortUrl('http://127.0.0.1:63773/studio-api/state'), true)
  assert.equal(isFixedLocalPortUrl('https://localhost:18099/x'), true)
  assert.equal(isFixedLocalPortUrl('http://[::1]:18080/x'), true, 'IPv6 回环也算写死')
  assert.equal(isFixedLocalPortUrl('http://127.0.0.1/studio-api/state'), false, '本机但无端口不算写死')
  assert.equal(isFixedLocalPortUrl('/studio-api/state'), false, '相对路径不算写死')
  assert.equal(isFixedLocalPortUrl('http://example.com:8080/x'), false, '外部域名不算本机写死')
  assert.equal(isFixedLocalPortUrl('not a url'), false)
  assert.equal(isFixedLocalPortUrl(undefined), false)
})

test('failureKindFromError：连接类错误判 network', () => {
  assert.equal(failureKindFromError({ name: 'TimeoutError' }), 'network')
  assert.equal(failureKindFromError({ name: 'AbortError' }), 'network')
  assert.equal(failureKindFromError({ cause: { code: 'ECONNREFUSED' } }), 'network')
  assert.equal(failureKindFromError({ code: 'ENOTFOUND' }), 'network')
  assert.equal(failureKindFromError(new Error('socket hang up')), 'network')
  assert.equal(failureKindFromError(new Error('some other bug')), '', '普通错误不归网络')
})

test('failureKindFromStatus：autoLocal 下 401/403 判 auth，否则不判', () => {
  assert.equal(failureKindFromStatus(401, true), 'auth')
  assert.equal(failureKindFromStatus(403, true), 'auth')
  assert.equal(failureKindFromStatus(401, false), '', '非 autoLocal 的 401 不判 auth，照常开缺陷')
  assert.equal(failureKindFromStatus(404, true), '')
  assert.equal(failureKindFromStatus(200, true), '')
})

test('shouldSkipEnvBug：结构化 kind 优先，回落旧正则', () => {
  assert.equal(shouldSkipEnvBug({ lastRun: { kind: 'network' } }), true)
  assert.equal(shouldSkipEnvBug({ lastRun: { kind: 'auth', autoLocal: true } }), true, 'autoLocal 的 auth 跳过')
  assert.equal(shouldSkipEnvBug({ lastRun: { kind: 'auth', autoLocal: false } }), false, '非 autoLocal 的 auth 照常开缺陷，不吞真实鉴权回归')
  assert.equal(shouldSkipEnvBug({ kind: 'auth', autoLocal: true }), true, '兼容 case 顶层的 auth+autoLocal')
  assert.equal(shouldSkipEnvBug({ lastRun: { kind: 'assert' } }), false, '断言失败照常开缺陷')
  assert.equal(shouldSkipEnvBug({ lastRun: { kind: 'assert', error: 'ECONNREFUSED' } }), false, 'assert 明确时不回落旧正则')
  assert.equal(shouldSkipEnvBug({ kind: 'network' }), true, '兼容 case 顶层的 kind')
  assert.equal(shouldSkipEnvBug({ note: 'ECONNREFUSED' }, value => /ECONNREFUSED/.test(value)), true, '无 kind 回落旧正则')
  assert.equal(shouldSkipEnvBug({ note: '期望 200 实际 500' }, value => /ECONNREFUSED/.test(value)), false)
  assert.equal(shouldSkipEnvBug({}, value => value === ''), true, '空证据交给旧正则自行判定')
})
