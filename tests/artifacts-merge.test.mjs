// 交付物合并（2026-12-01 真机「待评审/待测试/待验收一片缺正文」）：推卡不能把带正文的交付物冲成空壳。
import assert from 'node:assert/strict'
import test from 'node:test'

import { mergeArtifacts, wantsArtifactSync } from '../src/host/artifacts.js'

const rich = { id: 'a1', kind: 'doc', title: '接口说明', ref: 'docs/api.md', content: '# 接口\n详细正文', stage: 'review', status: 'delivered', by: '架构师', at: 1, doc: { token: 't', url: '', name: '', at: 0, error: '' }, docs: {} }

test('推卡只给标题：同标题的旧条目继承正文与链接', () => {
  const merged = mergeArtifacts([rich], [{ id: 'a1', kind: 'other', title: '接口说明', ref: '', content: '' }])
  assert.equal(merged.length, 1)
  assert.equal(merged[0].content, '# 接口\n详细正文', '正文要继承')
  assert.equal(merged[0].ref, 'docs/api.md', 'ref 也要继承')
  assert.equal(merged[0].title, '接口说明')
})

test('新条目带正文：以新的为准', () => {
  const merged = mergeArtifacts([rich], [{ ...rich, content: '改过的正文' }])
  assert.equal(merged[0].content, '改过的正文')
})

test('旧清单里有正文、新清单没提到的条目要保留（推卡不删证据）', () => {
  const merged = mergeArtifacts([rich], [{ id: 'a2', title: '新的报告', content: 'x' }])
  assert.equal(merged.length, 2)
  assert.ok(merged.some(item => item.title === '接口说明' && item.content !== ''))
})

test('旧条目本来就没正文：新清单没提到就按新清单走（不留垃圾）', () => {
  const hollow = { id: 'a9', title: '空壳', ref: '', content: '' }
  const merged = mergeArtifacts([hollow], [{ id: 'a2', title: '真报告', content: 'x' }])
  assert.equal(merged.length, 1)
  assert.equal(merged[0].title, '真报告')
})
test('自动归档开关：显式参数优先，没传时看设置（默认开）', () => {
  const on = { feishu: { autoSyncArtifacts: true } }
  const off = { feishu: { autoSyncArtifacts: false } }
  assert.equal(wantsArtifactSync(on, undefined), true)
  assert.equal(wantsArtifactSync(off, undefined), false, '关掉开关就不再自动归档（以前这个开关没人读）')
  assert.equal(wantsArtifactSync(off, true), true, '单次显式要归档仍可强制')
  assert.equal(wantsArtifactSync(on, false), false, '单次显式跳过')
  assert.equal(wantsArtifactSync({}, undefined), true, '没配过默认开')
  assert.equal(wantsArtifactSync({ feishu: {} }, undefined), true)
})
