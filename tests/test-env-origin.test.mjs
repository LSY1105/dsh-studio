// p4：autoLocal 运行时 origin 缓存与显式入参优先级（test-env-origin.js 纯函数 + 进程内单值）
import assert from 'node:assert/strict'
import test from 'node:test'

import { noteOrigin, currentOrigin, resetOrigin, validOrigin, resolveRuntimeOrigin, effectiveTestingEnv } from '../src/host/test-env-origin.js'

test('validOrigin 只认带端口的 http(s) 地址', () => {
  assert.equal(validOrigin('http://127.0.0.1:53682'), true)
  assert.equal(validOrigin('https://example.com:443'), true)
  assert.equal(validOrigin('http://127.0.0.1'), false, '无端口不认')
  assert.equal(validOrigin('/studio-api/state'), false, '相对地址不认')
  assert.equal(validOrigin(''), false)
})

test('origin 缓存：写入/读取/清空，空值不覆盖', () => {
  resetOrigin()
  assert.equal(currentOrigin(), '')
  noteOrigin('http://127.0.0.1:53682')
  assert.equal(currentOrigin(), 'http://127.0.0.1:53682')
  noteOrigin('   ')
  assert.equal(currentOrigin(), 'http://127.0.0.1:53682', '空串不覆盖已有值')
  resetOrigin()
  assert.equal(currentOrigin(), '')
})

test('resolveRuntimeOrigin：显式优先，回落进程内缓存，都无则报未知端口', () => {
  resetOrigin()
  const none = resolveRuntimeOrigin('')
  assert.equal(none.origin, '')
  assert.match(none.error, /未知宿主端口/)

  noteOrigin('http://127.0.0.1:53682')
  assert.equal(resolveRuntimeOrigin('').origin, 'http://127.0.0.1:53682', '回落缓存')
  assert.equal(resolveRuntimeOrigin('http://127.0.0.1:9999').origin, 'http://127.0.0.1:9999', '显式优先')
  assert.equal(resolveRuntimeOrigin('bad-url').origin, 'http://127.0.0.1:53682', '非法显式值被忽略，回落缓存')
  resetOrigin()
})

test('effectiveTestingEnv：autoLocal 用运行时 origin 只读覆盖 baseUrl，不改原对象/不写 config', () => {
  resetOrigin()
  const env = { id: 'local', baseUrl: 'http://127.0.0.1:63773', headers: { Cookie: 'k=v' }, autoLocal: true }
  const off = effectiveTestingEnv({ ...env, autoLocal: false }, 'http://127.0.0.1:53682')
  assert.equal(off.autoLocal, false)
  assert.equal(off.env.baseUrl, 'http://127.0.0.1:63773', '关掉时逐字不改')

  const on = effectiveTestingEnv(env, 'http://127.0.0.1:53682')
  assert.equal(on.autoLocal, true)
  assert.equal(on.env.baseUrl, 'http://127.0.0.1:53682', '显式 origin 覆盖')
  assert.equal(on.env.headers.Cookie, 'k=v', 'header 原样保留，不重签')
  assert.equal(env.baseUrl, 'http://127.0.0.1:63773', '原 env 不被改写')

  const noOrigin = effectiveTestingEnv(env, '')
  assert.match(noOrigin.error, /未知宿主端口/, '没有 origin 时整卡不跑，绝不回落写死的旧端口')
  assert.equal(noOrigin.autoLocal, true, 'autoLocal 标记透传，供 auth 跳过判据用')

  noteOrigin('http://127.0.0.1:53688')
  const fallback = effectiveTestingEnv(env, '')
  assert.equal(fallback.env.baseUrl, 'http://127.0.0.1:53688', '回落进程缓存')
  assert.equal(fallback.error, '')
  resetOrigin()
})

test('effectiveTestingEnv：autoLocal 无 origin 时返回错误（整卡不跑）', () => {
  resetOrigin()
  const env = { id: 'local', baseUrl: 'http://127.0.0.1:63773', autoLocal: true }
  const out = effectiveTestingEnv(env, '')
  assert.match(out.error, /未知宿主端口/)
  resetOrigin()
})
