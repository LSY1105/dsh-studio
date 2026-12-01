/* README 截图（npm run shots）与上下文探针共用的「演示会话」。
 *
 * 合成一份 3 轮 × 6 步的会话日志事件：每轮注入技能目录与状态快照，第 2 轮中途压缩一次。
 * 全部是假数据（演示· 开头），用来让「效能 → 上下文」的六块统计卡有东西可画，
 * 又不把任何真实项目的会话名带进截图。
 */

export function demoSessionEntries(id = 'studio-t-demo-architect', title = '[架构师] 演示·抵扣技术方案') {
  const entries = [
    { type: 'session', version: 4, id, createdAt: 1795655805000 },
    { type: 'session/title', time: 1795655805004, data: { title, messageSeqs: [], source: { kind: 'user' } } },
    { type: 'permission/preset', time: 1795655805000, data: { preset: 'workspace-write' } },
    { type: 'request/context', time: 1795655805001, data: { provider: 'probe', model: 'demo-model', contextWindow: 200000 } },
    { type: 'request/header', time: 1795655805002, data: { header: { config: { provider: 'probe', model: 'demo-model' }, tools: Array.from({ length: 24 }, (_, index) => ({ name: 'tool_' + index, description: 'd'.repeat(400) })) } } },
    { type: 'system/message', time: 1795655805003, data: { message: { role: 'system', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 's'.repeat(3000) }] } } },
  ]
  let time = 1795655805000
  for (let turn = 1; turn <= 3; turn += 1) {
    entries.push({ type: 'turn/start', time, data: { turn } })
    for (let step = 1; step <= 6; step += 1) {
      time += 100
      const start = time
      entries.push({ type: 'step/start', time: start, data: { turn, step } })
      if (step === 1) entries.push({ type: 'user/message', time: start + 1, data: { content: [{ type: 'text', text: 'u'.repeat(1200) }], source: { kind: 'user' } } })
      if (step === 2) entries.push({ type: 'user/message', time: start + 2, data: { content: [{ type: 'text', text: 'k'.repeat(2400) }], source: { kind: 'skill-catalog' } } })
      if (step === 3) entries.push({ type: 'user/message', time: start + 3, data: { content: [{ type: 'text', text: 'r'.repeat(240) }], source: { kind: 'runtime-context' } } })
      // 第 2 轮第 3 步压缩：上下文掉到原来的三成，时间线上会画一个虚线框
      const cacheRead = turn === 2 && step === 3 ? 20000 : 60000 + turn * 8000 + step * 4000
      entries.push({
        type: 'assistant/message', time: start + 40,
        data: {
          turn, step,
          message: { role: 'assistant', content: [{ type: 'reasoning', text: 'z'.repeat(600) }, { type: 'text', text: 'a'.repeat(200) }] },
          usage: { inputTokens: 4000, cacheReadTokens: cacheRead, cacheWriteTokens: 0, outputTokens: 300, totalTokens: 4000 + cacheRead + 300 },
          stream: [
            { type: 'chunk', time: start + 10, chunk: { type: 'block-start', index: 0, blockType: 'reasoning' } },
            { type: 'chunk', time: start + 30, chunk: { type: 'block-end', index: 0 } },
            { type: 'chunk', time: start + 32, chunk: { type: 'block-start', index: 1, blockType: 'tool-call' } },
            { type: 'chunk', time: start + 36, chunk: { type: 'block-end', index: 1 } },
            { type: 'chunk', time: start + 38, chunk: { type: 'block-start', index: 2, blockType: 'text' } },
            { type: 'chunk', time: start + 40, chunk: { type: 'block-end', index: 2 } },
          ],
        },
      })
      entries.push({ type: 'tool/call', time: start + 41, data: { turn, step, name: 'studio_task_get', arguments: '{"id":"t-demo"}'.repeat(10) } })
      entries.push({ type: 'tool/result', time: start + 45, data: { turn, step, message: { role: 'tool', content: [{ type: 'text', text: 'o'.repeat(2400) }] } } })
      entries.push({ type: 'job/settled', time: start + 46, data: { jobId: 'j' + turn + step, startedAt: start + 41, finishedAt: start + 46 } })
      time += 50
      entries.push({ type: 'step/end', time, data: { turn, step } })
    }
    entries.push({ type: 'turn/end', time, data: { turn, reason: { kind: 'completed' } } })
  }
  return entries
}
