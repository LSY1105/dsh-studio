// 效能页「上下文」的统计口径：多帧 zstd 解码、会话画像（Token/耗时/上下文/时间线/事件）、格式化函数。
// 这些是纯函数，用合成的事件流断言，不读真实日志。
import test from 'node:test'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { decodeZstdLog, frameLengthAt, frameRanges } from '../src/host/zstd-log.js'
import {
  charsToTokens, compactionEvents, condenseEvents, injectSummary, profileSession, sampleTimeline, streamTimings, textChars, userCategoryOf,
} from '../src/host/context-profile.js'
import { donutSegments, fmtDuration, fmtElapsed, fmtTokens } from '../web/src/studio/format.js'

const hasZstd = typeof zlib.zstdCompressSync === 'function' && typeof zlib.zstdDecompressSync === 'function'

test('zstd-log: 多帧日志要逐帧解（Node 的同步接口只解第一帧）', { skip: !hasZstd && '这个 Node 没有 zstd' }, () => {
  const first = zlib.zstdCompressSync(Buffer.from('{"a":1}\n'))
  const second = zlib.zstdCompressSync(Buffer.from('{"b":2}\n'))
  const buf = Buffer.concat([first, second])
  const ranges = frameRanges(buf)
  assert.equal(ranges.length, 2, '两帧要切成两段')
  assert.equal(ranges[0].start, 0)
  assert.equal(ranges[1].start, first.length)
  assert.equal(decodeZstdLog(buf, zlib.zstdDecompressSync), '{"a":1}\n{"b":2}\n')
  // 单帧直接量长度
  assert.equal(frameLengthAt(buf, 0), first.length)
  // 尾巴被截断（日志正在追加写）：只丢那半帧，前面的照常解出来
  const cut = buf.subarray(0, buf.length - 4)
  assert.equal(frameRanges(cut).length, 1)
  assert.equal(decodeZstdLog(cut, zlib.zstdDecompressSync), '{"a":1}\n')
})

test('zstd-log: 不是 zstd 的东西返回空，不抛', () => {
  assert.equal(frameRanges(Buffer.from('hello world this is not zstd')).length, 0)
  assert.equal(frameLengthAt(Buffer.from([1, 2]), 0), -1)
  assert.equal(decodeZstdLog(Buffer.alloc(0), zlib.zstdDecompressSync ?? (() => Buffer.alloc(0))), '')
})

test('textChars / userCategoryOf：只数正文，按来源归类', () => {
  assert.equal(textChars([{ type: 'text', text: 'abc' }, { type: 'image' }, { type: 'text', text: 'de' }]), 5)
  assert.equal(textChars(null), 0)
  assert.equal(userCategoryOf('user'), 'user')
  assert.equal(userCategoryOf('skill-catalog'), 'skill')
  assert.equal(userCategoryOf('runtime-context'), 'inject')
  assert.equal(userCategoryOf(''), 'inject')
})

/** 一条最小会话：一次请求、一次工具调用。 */
function fixture(extra = {}) {
  const lines = [
    { type: 'session', version: 4, id: 'studio-t-1-dev', createdAt: 1000 },
    { type: 'session/title', time: 1000, data: { title: '[架构师] 测试会话' } },
    { type: 'request/context', time: 1001, data: { contextWindow: 100000, model: 'm1', provider: 'p1' } },
    { type: 'request/header', time: 1002, data: { header: { config: { model: 'm1', provider: 'p1' }, tools: [{ name: 'a', description: 'x'.repeat(300) }] } } },
    { type: 'system/message', time: 1003, data: { message: { role: 'system', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 's'.repeat(300) }] } } },
    { type: 'turn/start', time: 1004, data: { turn: 1 } },
    { type: 'step/start', time: 1010, data: { turn: 1, step: 1 } },
    { type: 'user/message', time: 1011, data: { content: [{ type: 'text', text: 'u'.repeat(30) }], source: { kind: 'user' } } },
    { type: 'user/message', time: 1012, data: { content: [{ type: 'text', text: 'k'.repeat(60) }], source: { kind: 'skill-catalog' } } },
    { type: 'user/message', time: 1013, data: { content: [{ type: 'text', text: 'r'.repeat(90) }], source: { kind: 'runtime-context' } } },
    {
      type: 'assistant/message', time: 1020,
      data: {
        turn: 1, step: 1,
        message: { role: 'assistant', content: [{ type: 'reasoning', text: 'z'.repeat(120) }, { type: 'text', text: 'a'.repeat(30) }] },
        usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 900, cacheWriteTokens: 0, totalTokens: 1020 },
        stream: [
          { type: 'chunk', time: 1015, chunk: { type: 'block-start', index: 0, blockType: 'reasoning' } },
          { type: 'chunk', time: 1016, chunk: { type: 'block-end', index: 0 } },
          { type: 'chunk', time: 1017, chunk: { type: 'block-start', index: 1, blockType: 'text' } },
          { type: 'chunk', time: 1019, chunk: { type: 'block-end', index: 1 } },
        ],
      },
    },
    { type: 'tool/call', time: 1020, data: { turn: 1, step: 1, name: 'studio_task_get', arguments: '{"id":"t-1"}' } },
    { type: 'tool/result', time: 1020, data: { turn: 1, step: 1, message: { role: 'tool', content: [{ type: 'text', text: 'o'.repeat(60) }] } } },
    { type: 'step/end', time: 1021, data: { turn: 1, step: 1 } },
  ]
  return [...lines, ...(extra.lines ?? [])]
}

test('profileSession：类别、计数、当前上下文与缓存命中', () => {
  const profile = profileSession(fixture())
  assert.equal(profile.sessionId, 'studio-t-1-dev')
  assert.equal(profile.title, '[架构师] 测试会话', '会话名取自 session/title')
  assert.equal(profile.model, 'm1')
  assert.equal(profile.calls, 1)
  assert.equal(profile.contextWindow, 100000)
  assert.equal(profile.toolCalls, 1)
  assert.equal(profile.turns, 1)
  assert.equal(profile.steps, 1)
  // 当前上下文：最后一次请求的实测占用 = input + cacheRead
  assert.equal(profile.context.used, 1000)
  assert.equal(profile.context.percent, 1)
  // 缓存命中 = 缓存读 / (输入 + 缓存读)
  assert.equal(profile.cacheHit, 0.9)
  const byKey = Object.fromEntries(profile.context.parts.map(part => [part.key, part]))
  assert.equal(byKey.system.chars, 300)
  assert.equal(byKey.system.count, 1)
  assert.equal(byKey.tools.count, 1, '工具定义按条数算，不是按字符')
  assert.equal(byKey.user.count, 1)
  assert.equal(byKey.skill.chars, 60)
  assert.equal(byKey.inject.chars, 90)
  assert.equal(byKey.assistant.chars, 30)
  assert.equal(byKey.assistant.count, 1)
  assert.equal(byKey.toolResult.chars, 60)
  // 工具调用只进 token 统计，不进「当前上下文」的类别里（宿主面板同样把参数算进工具定义/调用侧）
  assert.equal(byKey.toolCall, undefined)
  // token 统计：每轮重发，所以系统提示词 = 每次的体积 × 调用次数
  const tokenOf = Object.fromEntries(profile.tokens.parts.map(part => [part.key, part]))
  assert.equal(tokenOf.system.tokens, charsToTokens(300))
  assert.equal(tokenOf.reasoning.tokens, charsToTokens(120))
  assert.equal(tokenOf.assistant.tokens, charsToTokens(30))
  // 只有一次调用时，工具调用发生在这次请求之后 —— 它只会进**下一次**请求的累计量
  assert.equal(tokenOf.toolCall.tokens, 0)
  assert.ok(profile.tokens.total > 0)
  const percentSum = profile.tokens.parts.reduce((sum, part) => sum + part.percent, 0)
  assert.ok(Math.abs(percentSum - 100) <= 2, '占比加起来要接近 100，实际 ' + percentSum)
})

test('profileSession：事件与压缩点', () => {
  const profile = profileSession(fixture())
  const labels = profile.events.map(event => event.label)
  assert.ok(labels.includes('目录更新·skill-catalog'), JSON.stringify(labels))
  assert.ok(labels.includes('状态快照·runtime-context'), JSON.stringify(labels))
  // 压缩：第二次请求的上下文比第一次掉下去 70% 以上 → 时间线上标 compact，事件里补一条
  const compressed = fixture({ lines: [
    { type: 'turn/start', time: 1030, data: { turn: 2 } },
    { type: 'step/start', time: 1030, data: { turn: 2, step: 1 } },
    { type: 'assistant/message', time: 1040, data: { turn: 2, step: 1, message: { content: [{ type: 'text', text: 'b'.repeat(10) }] }, usage: { inputTokens: 10, cacheReadTokens: 90, outputTokens: 5, totalTokens: 105 } } },
    { type: 'step/end', time: 1041, data: { turn: 2, step: 1 } },
  ] })
  const compressedProfile = profileSession(compressed)
  assert.equal(compressedProfile.timeline[1].compact, true)
  assert.ok(compressedProfile.events.some(event => event.kind === 'compact'), '压缩点要进事件')
  assert.equal(compactionEvents(compressedProfile.timeline).length, 1)
  // 第二次请求把第一次的工具调用重发了 → 累计量里要出现工具调用
  const tokenOf = Object.fromEntries(compressedProfile.tokens.parts.map(part => [part.key, part]))
  assert.equal(tokenOf.toolCall.tokens, charsToTokens('{"id":"t-1"}'.length))
})

test('profileSession：耗时按 stream 分四段，工具执行单独算', () => {
  const withTool = fixture({ lines: [
    { type: 'turn/start', time: 1100, data: { turn: 2 } },
    { type: 'step/start', time: 1100, data: { turn: 2, step: 1 } },
    { type: 'job/settled', time: 1110, data: { jobId: 'j1', startedAt: 1100, finishedAt: 1110 } },
    { type: 'step/end', time: 1110, data: { turn: 2, step: 1 } },
  ] })
  const profile = profileSession(withTool)
  // 第一步：等待 1015-1010=5ms、思考 1ms、回复 2ms、步长 11ms
  assert.equal(profile.timing.wait, 5)
  assert.equal(profile.timing.think, 1)
  assert.equal(profile.timing.reply, 2)
  assert.equal(profile.timing.tool, 10)
  assert.equal(profile.timing.total, 21, '活跃时长 = 两步相加（11 + 10）')
  const parts = profile.timing.wait + profile.timing.think + profile.timing.reply + profile.timing.params + profile.timing.tool + profile.timing.other
  assert.equal(parts, profile.timing.total, '六段相加要等于总时长')
})

test('streamTimings：没有 stream 的日志不炸，四段全 0', () => {
  assert.deepEqual(streamTimings({ data: {} }), { first: 0, think: 0, reply: 0, params: 0 })
  assert.deepEqual(streamTimings(null), { first: 0, think: 0, reply: 0, params: 0 })
  const timings = streamTimings({ data: { stream: [
    { time: 10, chunk: { type: 'block-start', index: 0, blockType: 'tool-call' } },
    { time: 30, chunk: { type: 'block-end', index: 0 } },
  ] } })
  assert.equal(timings.first, 10)
  assert.equal(timings.params, 20)
})

test('sampleTimeline / condenseEvents：上限与顺序', () => {
  const points = Array.from({ length: 100 }, (_, index) => ({ index, used: index }))
  const sampled = sampleTimeline(points, 40)
  assert.equal(sampled.length, 40)
  assert.equal(sampled[39].index, 99, '最后一点要保留')
  const events = Array.from({ length: 30 }, (_, index) => ({ at: index, chars: 3, label: 'e' + index }))
  const condensed = condenseEvents(events, 10)
  assert.equal(condensed.length, 10)
  assert.equal(condensed[0].label, 'e29', '最近的排最前')
  assert.equal(condensed[0].tokens, 1)
})

test('format：token / 时长 / 环形分段', () => {
  assert.equal(fmtTokens(324), '324')
  assert.equal(fmtTokens(5240), '5.2k')
  assert.equal(fmtTokens(908500), '909k')
  assert.equal(fmtTokens(2500000), '2.5M')
  assert.equal(fmtDuration(101), '101ms')
  // 平均耗时以前写成「2344 秒」；超过 1 分钟要换单位
  assert.equal(fmtElapsed(2344000), '39 分 4 秒')
  assert.equal(fmtElapsed(45000), '45 秒')
  assert.equal(fmtElapsed(90000), '1 分 30 秒')
  assert.equal(fmtDuration(42600), '42.6s')
  assert.equal(fmtDuration(221000), '3m41s')
  // 秒不能是 60：四舍五入要进位到分钟
  assert.equal(fmtDuration(59960), '1m0s')
  assert.equal(fmtDuration(60960), '1m1s')
  // 跨小时 / 跨天按大单位写，别出现「27192m60s」这种（真机 218 上见过）
  assert.equal(fmtDuration(7 * 3600 * 1000 + 12 * 60 * 1000), '7h12m')
  assert.equal(fmtDuration(18 * 86400 * 1000 + 21 * 3600 * 1000), '18d21h')
  const segments = donutSegments([{ key: 'a', value: 3 }, { key: 'b', value: 1 }], 10)
  assert.equal(segments.length, 2)
  assert.equal(segments[0].percent, 75)
  assert.equal(segments[1].offset, segments[0].length)
  // 全 0 时不除零：每段长度 0，不抛
  const empty = donutSegments([{ key: 'a', value: 0 }], 10)
  assert.equal(empty[0].length, 0)
})
test('sessionsRoot 认 DSH_HOME（和宿主库同一套口径），没设才回 ~/.dsh/sessions', async () => {
  const { sessionsRoot } = await import('../src/host/session-usage.js')
  const { homedir } = await import('node:os')
  const { join } = await import('node:path')
  const before = process.env.DSH_HOME
  process.env.DSH_HOME = join('/tmp', 'studio-home-probe')
  assert.equal(sessionsRoot(), join('/tmp', 'studio-home-probe', 'sessions'))
  delete process.env.DSH_HOME
  assert.equal(sessionsRoot(), join(homedir(), '.dsh', 'sessions'))
  if (before !== undefined) process.env.DSH_HOME = before
})
test('注入按来源聚合：次数 / token / 占比（issue #250 的统计维度）', () => {
  const events = [
    { kind: 'inject', source: 'skill-catalog', chars: 3000 },
    { kind: 'inject', source: 'skill-catalog', chars: 1000 },
    { kind: 'inject', source: 'runtime-context', chars: 500 },
    { kind: 'inject', source: 'time-context', chars: 100 },
    { kind: 'compact', chars: 0 },
  ]
  const summary = injectSummary(events)
  assert.equal(summary.total.count, 4, '压缩点不算注入')
  assert.equal(summary.rows[0].source, 'skill-catalog')
  assert.equal(summary.rows[0].count, 2)
  assert.equal(summary.rows[0].chars, 4000)
  assert.equal(summary.rows.reduce((sum, row) => sum + row.percent, 0), 100, '占比合计 100%（四舍五入后允许 ±1，这里正好）')
})

test('事件采样：压缩点单独限额，不再把真实注入挤出名额', () => {
  const injections = Array.from({ length: 30 }, (_, index) => ({ at: index, kind: 'inject', source: 'skill-catalog', chars: 100, label: '注入 ' + index }))
  const compactions = Array.from({ length: 20 }, (_, index) => ({ at: index, kind: 'compact', chars: 0, label: '压缩 ' + index }))
  const list = condenseEvents([...injections, ...compactions], 24)
  assert.equal(list.filter(item => item.kind === 'compact').length, 4, '压缩点最多 4 条')
  assert.equal(list.filter(item => item.kind !== 'compact').length, 20, '剩下的名额都给真实注入')
})
