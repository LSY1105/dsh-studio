// 探针输出的两个判据：跳过不许当通过、必须有可核对的计数。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { probeHasCount, probeSkipReason } from '../tools/lib/probe-output.mjs'

test('跳过判据：认出各家的跳过文案', () => {
  assert.equal(probeSkipReason('跳过：没装 puppeteer-core（devDependency，只在本地/发版前跑）'), '跳过：没装 puppeteer-core（devDependency，只在本地/发版前跑）')
  assert.equal(probeSkipReason('跳过：找不到 Chrome/Edge（可用 CHROME_PATH 指定）')?.startsWith('跳过：'), true)
  assert.equal(probeSkipReason('行内提到 skip: 但不在行首'), null, '只在行首才算跳过')
  assert.equal(probeSkipReason('skip: 没装依赖'), 'skip: 没装依赖')
  assert.equal(probeSkipReason('全部通过（7 项）'), null)
})

test('计数判据：覆盖真实探针的尾巴格式', () => {
  const reals = [
    '全部通过（7 项）',
    '全部通过（21 项）',
    '103/103 通过（截图：tmp/probe/）',
    '用例库探针通过（12 项）· 截图在 tmp/pages/cases-drafts.png',
    '空数据巡检通过：11 项（空数据下所有页签不崩，空看板有引导）',
    '无障碍巡检通过（current）：对比度 0 处 · 名称 0 缺失',
    '{\n "ok": true\n}',
  ]
  for (const line of reals) assert.equal(probeHasCount(line), true, `应该认得出：${line}`)

  const fakes = [
    '',
    'ok   某一条通过',
    '1 项失败（7 项）',
    '没有可核对的数字',
  ]
  for (const line of fakes) assert.equal(probeHasCount(line), false, `不该认：${line}`)
})

test('release-check 真的用了这两个判据（不是只在单测里存在）', () => {
  const source = readFileSync(new URL('../tools/release-check.mjs', import.meta.url), 'utf8')
  assert.match(source, /probeSkipReason\(out\)/, 'release-check 要用 probeSkipReason')
  assert.match(source, /probeHasCount\(out\)/, 'release-check 要用 probeHasCount')
  assert.match(source, /PROBE_ALLOW_SKIP/, '要有显式放行开关')
})
