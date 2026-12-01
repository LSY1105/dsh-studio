// 契约：自动归档开关必须真的被两个工具读到（以前只写进配置，全仓库没人读）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(new URL('../src/host/tools.js', import.meta.url), 'utf8')

test('studio_task_artifact 与 studio_requirement_folder 的 sync 默认值都来自设置', () => {
  const hits = source.match(/wantsArtifactSync\(/g) ?? []
  assert.ok(hits.length >= 2, '两个工具都要走 wantsArtifactSync，实际 ' + hits.length + ' 处')
  assert.ok(!/args\.sync !== false/.test(source), '不能再有写死的「不等于 false 就归档」')
})
