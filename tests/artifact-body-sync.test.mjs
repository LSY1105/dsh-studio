// 云盘文档「没有正文」的两个来源：标题里的路径没被认成 ref；没有正文也照样上传。
import assert from 'node:assert/strict'
import test from 'node:test'

import { artifactSyncBlocker, refFromTitle } from '../src/host/artifacts.js'
import { sanitizeArtifact } from '../src/host/domain.js'

test('标题里的路径能被认成 ref（绝对路径 / 带目录的相对路径）', () => {
  assert.equal(refFromTitle('测试报告：/tmp/studio-wt-test/BUG-042/docs/report.md（云盘 https://x）'), '/tmp/studio-wt-test/BUG-042/docs/report.md')
  assert.equal(refFromTitle('证据：docs/api.md 第 3 节'), 'docs/api.md')
  assert.equal(refFromTitle('C:\\work\\repo\\a.md 的日志'), 'C:\\work\\repo\\a.md')
  assert.equal(refFromTitle('平台用例 7 条（2 单测 + 5 集成）'), '', '没有路径就不猜')
  assert.equal(refFromTitle('report.md'), '', '纯文件名不猜（同名文件到处都有）')
})

test('登记时：标题里的路径落进 ref，正文才有机会被读回来', () => {
  const item = sanitizeArtifact({ title: '测试报告：/tmp/x/REQ-1/report.md（云盘 https://e.com/f/1）', kind: 'report', content: '' }, 0)
  assert.equal(item.ref, '/tmp/x/REQ-1/report.md')
  const explicit = sanitizeArtifact({ title: '测试报告：/tmp/x/report.md', ref: 'https://e.com/f/1', content: '' }, 0)
  assert.equal(explicit.ref, 'https://e.com/f/1', '已填 ref 时不要覆盖')
})

test('没有正文不许同步：给原因，不造空文档', () => {
  assert.match(artifactSyncBlocker(''), /没有正文/)
  assert.match(artifactSyncBlocker('   '), /没有正文/)
  assert.equal(artifactSyncBlocker('# 正文'), '')
})
