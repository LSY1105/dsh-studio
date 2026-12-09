// REQ-2026-002 / p1 · FM-3：专家 model 必须在**保存时**就体检（方案 D3）。
// 裸 id 以前会被 dispatcher 挂到唯一 provider 下 → 每轮 UNKNOWN_MODEL 秒退。
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  assertExpertModels,
  candidateSpecs,
  catalogIndex,
  changedExperts,
  parseModelSpec,
  validateExpertModels,
  validateModelSpec,
} from '../src/host/model-check.js'

const CATALOG = [
  { provider: 'minimax-cn', model: 'MiniMax-M3.1-Flash' },
  { provider: 'minimax-cn', model: 'MiniMax-M2.5' },
  { provider: 'deepseek-official', model: 'deepseek-v4.1-flash' },
]

test('model 写法拆解：provider/model 与裸 id 分得开', () => {
  const full = parseModelSpec('minimax-cn/MiniMax-M3.1-Flash')
  assert.equal(full.provider, 'minimax-cn')
  assert.equal(full.model, 'MiniMax-M3.1-Flash')
  assert.equal(full.bare, false)
  const bare = parseModelSpec('deepseek-v4.1-flash')
  assert.equal(bare.provider, '')
  assert.equal(bare.model, 'deepseek-v4.1-flash')
  assert.equal(bare.bare, true)
  assert.equal(parseModelSpec('').empty, true)
})

test('授权目录索引与候选值：能直接抄的 provider/model', () => {
  const index = catalogIndex(CATALOG)
  assert.equal(index.size, 2)
  const candidates = candidateSpecs(index, 4)
  assert.ok(candidates.includes('minimax-cn/MiniMax-M3.1-Flash'))
  assert.ok(candidates.includes('deepseek-official/deepseek-v4.1-flash'))
})

test('裸 id 一律拦（不需要授权目录），并回显本机可用的候选值', () => {
  const result = validateModelSpec('deepseek-v4.1-flash', CATALOG)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'model_bare_id')
  assert.match(result.error, /provider\/model/)
  assert.ok(result.candidates.includes('minimax-cn/MiniMax-M3.1-Flash'))
})

test('provider 不在目录里 → model_provider_unknown', () => {
  const result = validateModelSpec('openai/gpt-5', CATALOG)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'model_provider_unknown')
  assert.ok(result.candidates.some(value => value.startsWith('minimax-cn/')))
})

test('provider 在但模型不在 → model_unknown', () => {
  const result = validateModelSpec('minimax-cn/deepseek-v4.1-flash', CATALOG)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'model_unknown')
  assert.match(result.error, /minimax-cn/)
})

test('写对了就放行', () => {
  const result = validateModelSpec('minimax-cn/MiniMax-M3.1-Flash', CATALOG)
  assert.equal(result.ok, true)
  assert.equal(result.code, 'ok')
  assert.equal(result.error, '')
})

test('拿不到授权目录时不拦（宿主可能没装 llm 服务），但裸 id 照样拦', () => {
  const unknown = validateModelSpec('openai/gpt-5', [])
  assert.equal(unknown.ok, true)
  assert.equal(unknown.code, 'catalog_unavailable')
  const bare = validateModelSpec('gpt-5', [])
  assert.equal(bare.ok, false)
  assert.equal(bare.code, 'model_bare_id')
})

test('空 model 不算错', () => {
  const result = validateModelSpec('', CATALOG)
  assert.equal(result.ok, true)
  assert.equal(result.code, 'empty')
})

test('只校验这次改了 model 的专家：没动的不算问题', () => {
  const result = validateExpertModels([
    { id: 'a', name: 'A', model: 'minimax-cn/MiniMax-M3.1-Flash' },
    { id: 'b', name: 'B', model: 'deepseek-v4.1-flash' },
  ], CATALOG)
  assert.equal(result.ok, false)
  assert.equal(result.problems.length, 1)
  assert.equal(result.problems[0].id, 'b')
  assert.equal(result.problems[0].code, 'model_bare_id')
})

test('changedExperts：新增的与改了 model 的都算「动了」', () => {
  const before = [{ id: 'a', model: 'minimax-cn/MiniMax-M3.1-Flash' }, { id: 'b', model: 'minimax-cn/MiniMax-M2.5' }]
  const after = [{ id: 'a', model: 'minimax-cn/MiniMax-M3.1-Flash' }, { id: 'b', model: 'deepseek-official/deepseek-v4.1-flash' }, { id: 'c', model: 'minimax-cn/MiniMax-M2.5' }]
  const touched = changedExperts(before, after)
  assert.deepEqual(touched.map(item => item.id).sort(), ['b', 'c'])
})

test('assertExpertModels：抛错带 code=model_invalid 与结构化 problems', () => {
  assert.throws(
    () => assertExpertModels([{ id: 'b', name: 'B', model: 'deepseek-v4.1-flash' }], CATALOG),
    error => {
      assert.equal(error.code, 'model_invalid')
      assert.equal(error.problems[0].code, 'model_bare_id')
      assert.match(error.message, /B/)
      return true
    },
  )
  const ok = assertExpertModels([{ id: 'a', name: 'A', model: 'minimax-cn/MiniMax-M3.1-Flash' }], CATALOG)
  assert.equal(ok.ok, true)
})
