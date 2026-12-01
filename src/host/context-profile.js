// 每个专家会话的「上下文画像」：把 dsh 的 session.v4 日志摊成效能页要的那几块统计。
//
// 口径（和宿主「Token 统计 / 当前上下文」面板一致，能对上就用真实数字）：
//   · token 统计是**累计发送量**：每一轮请求都会重发系统提示词、工具定义与之前的消息，
//     所以「系统提示词」= 每次请求的体积 × 请求次数，而不是它的大小本身；
//   · 「当前上下文」是**最后一次请求**的组成：系统提示词 + 工具定义 + 消息历史（按类别）；
//   · 类别体积按字符估算（中英混排约 3 字符/token）—— 宿主不暴露逐类 token 分配，
//     但总占用是实测的（usage.input + usage.cacheRead），所以两者都给出来、不混成一个数；
//   · 耗时用日志里的事件时间：stream 块时间给等待/思考/回复/参数，job/registered→settled 给工具执行。
//
// 纯函数：入参是已经解析好的日志事件数组，不读盘、不解析 zstd（那部分在 session-usage.js）。

/** token 统计的类别（顺序照宿主面板：系统提示词 → 工具定义 → … → 模型回复）。 */
export const TOKEN_PARTS = [
  { key: 'system', label: '系统提示词' },
  { key: 'tools', label: '工具定义' },
  { key: 'user', label: '用户消息' },
  { key: 'inject', label: '注入内容' },
  { key: 'skill', label: '技能注入' },
  { key: 'toolCall', label: '工具调用' },
  { key: 'reasoning', label: '模型思考' },
  { key: 'assistant', label: '模型回复' },
]

/** 当前上下文的类别（助手消息合并思考与回复，和宿主的面板一致）。 */
export const CONTEXT_PARTS = [
  { key: 'system', label: '系统提示词' },
  { key: 'tools', label: '工具定义' },
  { key: 'user', label: '用户消息' },
  { key: 'inject', label: '注入内容' },
  { key: 'skill', label: '技能注入' },
  { key: 'assistant', label: '助手消息' },
  { key: 'toolResult', label: '工具结果' },
]

/** 耗时分解（宿主面板的六段）。 */
export const TIMING_PARTS = [
  { key: 'wait', label: '模型等待' },
  { key: 'think', label: '模型思考' },
  { key: 'reply', label: '模型回复' },
  { key: 'params', label: '工具参数' },
  { key: 'tool', label: '工具执行' },
  { key: 'other', label: '其他开销' },
]

/** 字符 → token 的粗略换算（中英混排约 3 字符/token）；只用于比例与排序。 */
export function charsToTokens(chars) {
  return Math.round(Number(chars ?? 0) / 3)
}

/** 多块内容里正文的字符数（图片等非文本块不算）。 */
export function textChars(content) {
  if (!Array.isArray(content)) return 0
  let total = 0
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    if (typeof block.text === 'string') total += block.text.length
  }
  return total
}

/** 用户消息按来源归类：技能目录 → 技能注入，真人/派单 → 用户消息，其余（状态快照等）→ 注入内容。 */
export function userCategoryOf(kind) {
  const name = String(kind ?? '')
  if (name === 'skill-catalog') return 'skill'
  if (name === 'user') return 'user'
  return 'inject'
}

const emptyChars = () => ({ system: 0, tools: 0, user: 0, inject: 0, skill: 0, assistant: 0, reasoning: 0, toolCall: 0, toolResult: 0 })
const emptyCounts = () => ({ system: 0, tools: 0, user: 0, inject: 0, skill: 0, assistant: 0, reasoning: 0, toolCall: 0, toolResult: 0 })

/** 从 stream 块里量四段生成耗时：首块（等待）、思考块、正文块、工具参数块。 */
export function streamTimings(entry) {
  const stream = entry?.data?.stream
  const out = { first: 0, think: 0, reply: 0, params: 0 }
  if (!Array.isArray(stream) || stream.length === 0) return out
  const starts = new Map()
  for (const chunk of stream) {
    if (chunk === null || typeof chunk !== 'object') continue
    const at = Number(chunk.time ?? 0)
    if (out.first === 0 && at > 0) out.first = at
    const inner = chunk.chunk ?? {}
    if (inner.type === 'block-start') starts.set(inner.index, { at, blockType: String(inner.blockType ?? '') })
    else if (inner.type === 'block-end') {
      const start = starts.get(inner.index)
      if (start === undefined || at <= 0 || start.at <= 0) continue
      const span = Math.max(0, at - start.at)
      if (start.blockType === 'reasoning') out.think += span
      else if (start.blockType === 'text') out.reply += span
      else if (start.blockType === 'tool-call') out.params += span
    }
  }
  return out
}

/**
 * 会话日志 → 上下文画像。
 * @param entries 已解析的日志事件（按文件顺序）
 */
export function profileSession(entries) {
  const list = Array.isArray(entries) ? entries : []
  const chars = emptyChars()
  const counts = emptyCounts()
  const sent = emptyChars() // 累计发送量（每轮重发都算）
  const usage = { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  const timeline = []
  const events = []
  const steps = new Map()
  let startedAt = 0
  let endedAt = 0
  let contextWindow = 0
  let model = ''
  let provider = ''
  let sessionId = ''
  let title = ''
  let cwd = ''
  let turns = 0
  let toolCallCount = 0
  let retries = 0
  const streamTotals = { wait: 0, think: 0, reply: 0, params: 0 }
  let toolMs = 0
  let lastUsed = 0
  let turn = 0
  let step = 0

  const touch = (at) => {
    const time = Number(at ?? 0)
    if (time <= 0) return
    if (startedAt === 0 || time < startedAt) startedAt = time
    if (time > endedAt) endedAt = time
  }

  for (const entry of list) {
    if (entry === null || typeof entry !== 'object') continue
    const type = String(entry.type ?? '')
    const data = entry.data ?? {}
    const at = Number(entry.time ?? 0)
    touch(at)
    if (type === 'session') {
      sessionId = String(entry.id ?? data.id ?? '')
      cwd = String(data.cwd ?? '')
      continue
    }
    /* 会话名：宿主在会话头之后会补一条 session/title（形如「[架构师] p3 项目级 provider 覆盖」）。
       界面上一行「专家 + 会话名」比一串 studio-t-xxxx-architect 好认，所以画像里带上它。 */
    if (type === 'session/title') {
      const name = String(data.title ?? '').trim()
      if (name !== '') title = name
      continue
    }
    if (type === 'turn/start') { turns += 1; turn = Number(data.turn ?? turn); continue }
    if (type === 'turn/end') { turn = Number(data.turn ?? turn); continue }
    if (type === 'step/start') {
      turn = Number(data.turn ?? turn)
      step = Number(data.step ?? step)
      steps.set(turn + ':' + step, { turn, step, start: at, end: 0 })
      continue
    }
    if (type === 'step/end') {
      const key = Number(data.turn ?? turn) + ':' + Number(data.step ?? step)
      const row = steps.get(key)
      if (row !== undefined && row.end === 0) row.end = at
      continue
    }
    if (type === 'llm/retry') { retries += 1; continue }
    if (type === 'request/context') {
      if (Number(data.contextWindow ?? 0) > 0) contextWindow = Number(data.contextWindow)
      if (String(data.model ?? '') !== '') model = String(data.model)
      if (String(data.provider ?? '') !== '') provider = String(data.provider)
      continue
    }
    if (type === 'request/header') {
      const header = data.header ?? {}
      if (String(header.config?.model ?? '') !== '') model = String(header.config.model)
      if (String(header.config?.provider ?? '') !== '') provider = String(header.config.provider)
      const tools = Array.isArray(header.tools) ? header.tools : []
      // 工具定义是「每次请求都重发」的那部分：当前上下文取它，累计发送量按请求次数摊
      chars.tools = JSON.stringify(tools).length
      counts.tools = tools.length
      continue
    }
    if (type === 'system/message') {
      const body = textChars(data.message?.content ?? data.content)
      const kind = String(data.message?.source?.kind ?? data.source?.kind ?? '')
      if (kind === 'system-prompt') {
        chars.system = body
        counts.system = 1
      } else {
        chars.inject += body
        counts.inject += 1
        events.push({ at, turn, step, kind: 'inject', key: 'inject', source: kind === '' ? 'system-prompt' : kind, label: '系统提示更新·' + (kind === '' ? 'system' : kind), chars: body })
      }
      continue
    }
    if (type === 'user/message') {
      const body = textChars(data.content)
      const kind = String(data.source?.kind ?? '')
      const key = userCategoryOf(kind)
      chars[key] += body
      counts[key] += 1
      if (key === 'skill') events.push({ at, turn, step, kind: 'inject', key: 'skill', source: 'skill-catalog', label: '目录更新·skill-catalog', chars: body })
      else if (key === 'inject') events.push({ at, turn, step, kind: 'inject', key: 'inject', source: kind === '' ? 'runtime-context' : kind, label: '状态快照·' + (kind === '' ? 'context' : kind), chars: body })
      continue
    }
    if (type === 'agent/inbox/spliced') {
      // 注入帧：真正的正文在随后的 user/message 里，这里只记事件（避免重复计数）
      const inserted = Array.isArray(data.inserted) ? data.inserted : []
      for (const item of inserted) {
        const kind = String(item?.source?.kind ?? '')
        if (kind === '' || kind === 'user') continue
        events.push({ at, turn, step, kind: 'inject', key: 'inject', source: kind, label: '注入·' + kind, chars: textChars(item?.content) })
      }
      continue
    }
    if (type === 'assistant/message') {
      const content = Array.isArray(data.message?.content) ? data.message.content : []
      let reasoning = 0
      let text = 0
      for (const block of content) {
        if (block?.type === 'reasoning') reasoning += String(block.text ?? '').length
        else if (block?.type === 'text') text += String(block.text ?? '').length
      }
      // 这一次请求发出去的是「此刻已有的上下文」——先记累计发送量，再把自己加进历史
      for (const key of ['system', 'tools', 'user', 'inject', 'skill', 'assistant', 'toolResult', 'toolCall']) sent[key] += chars[key]
      sent.reasoning += reasoning
      sent.assistant += text
      usage.calls += 1
      const numbers = data.usage ?? {}
      const read = Number(numbers.inputTokens ?? 0)
      const cacheRead = Number(numbers.cacheReadTokens ?? 0)
      const cacheWrite = Number(numbers.cacheWriteTokens ?? 0)
      const output = Number(numbers.outputTokens ?? 0)
      usage.input += read
      usage.cacheRead += cacheRead
      usage.cacheWrite += cacheWrite
      usage.output += output
      const used = read + cacheRead
      const timing = streamTimings(entry)
      const key = Number(data.turn ?? turn) + ':' + Number(data.step ?? step)
      const stepRow = steps.get(key)
      // 注意：step/end 在日志里排在 assistant/message **之后**，所以这里算不出本步总时长，
      // 只能先累加 stream 里量到的四段；总时长等循环结束再按 steps 表求和（以前在这里求 span，
      // 读到的 end 还是 0，于是模型侧耗时永远是 0、全被算成「其他开销」）。
      const wait = timing.first > 0 && stepRow !== undefined && stepRow.start > 0 ? Math.max(0, timing.first - stepRow.start) : 0
      streamTotals.wait += wait
      streamTotals.think += timing.think
      streamTotals.reply += timing.reply
      streamTotals.params += timing.params
      timeline.push({
        index: timeline.length,
        turn: Number(data.turn ?? turn),
        step: Number(data.step ?? step),
        at,
        used,
        chars: { ...chars },
        compact: lastUsed > 0 && used > 0 && used < lastUsed * 0.7,
      })
      lastUsed = used
      chars.assistant += text
      chars.reasoning += reasoning
      counts.assistant += 1
      if (reasoning > 0) counts.reasoning += 1
      continue
    }
    if (type === 'tool/call') {
      toolCallCount += 1
      const args = typeof data.arguments === 'string' ? data.arguments : JSON.stringify(data.arguments ?? {})
      chars.toolCall += args.length
      counts.toolCall += 1
      continue
    }
    if (type === 'tool/result') {
      const body = textChars(data.message?.content ?? data.content)
      chars.toolResult += body
      counts.toolResult += 1
      continue
    }
    if (type === 'job/settled') {
      const span = Number(data.finishedAt ?? 0) - Number(data.startedAt ?? 0)
      if (span > 0) toolMs += span
      continue
    }
  }

  // 步骤总时长减去工具执行时长 = 模型侧耗时；不足时按 0 记，不造负数
  const elapsed = startedAt > 0 && endedAt > startedAt ? endedAt - startedAt : 0
  let stepMs = 0
  for (const row of steps.values()) {
    if (row.end > row.start) stepMs += row.end - row.start
  }
  const modelTotal = Math.max(0, stepMs - toolMs)
  const measured = streamTotals
  const measuredSum = measured.wait + measured.think + measured.reply + measured.params
  const scale = measuredSum > 0 && modelTotal > 0 ? Math.min(1, modelTotal / measuredSum) : 0
  /* 宿主那栏「耗时统计」的口径是**活跃时长**（各段相加），不是会话首尾墙钟：
     两次派单之间挂着等下一张卡的几十分钟不算「模型等待」。墙钟单独放 wall 里。 */
  const active = Math.max(0, Math.round(stepMs))
  const timing = {
    total: active,
    wall: elapsed,
    wait: Math.round(measured.wait * scale),
    think: Math.round(measured.think * scale),
    reply: Math.round(measured.reply * scale),
    params: Math.round(measured.params * scale),
    tool: Math.round(toolMs),
    other: 0,
  }
  timing.other = Math.max(0, active - timing.wait - timing.think - timing.reply - timing.params - timing.tool)

  const contextTokens = Object.fromEntries(CONTEXT_PARTS.map(part => [part.key, charsToTokens(chars[part.key])]))
  const estimated = Object.values(contextTokens).reduce((sum, value) => sum + value, 0)
  const contextParts = CONTEXT_PARTS.map(part => ({
    key: part.key,
    label: part.label,
    chars: chars[part.key],
    tokens: contextTokens[part.key],
    count: counts[part.key],
    percent: estimated === 0 ? 0 : Math.round((contextTokens[part.key] / estimated) * 100),
  }))
  const tokenParts = TOKEN_PARTS.map(part => ({
    key: part.key,
    label: part.label,
    tokens: charsToTokens(sent[part.key]),
    count: counts[part.key],
  }))
  const sentTotal = tokenParts.reduce((sum, part) => sum + part.tokens, 0)
  for (const part of tokenParts) part.percent = sentTotal === 0 ? 0 : Math.round((part.tokens / sentTotal) * 100)

  const contextUsed = lastUsed
  const cacheHit = usage.input + usage.cacheRead > 0 ? usage.cacheRead / (usage.input + usage.cacheRead) : null
  return {
    sessionId,
    title,
    cwd,
    model,
    provider,
    startedAt,
    endedAt,
    turns,
    steps: steps.size,
    calls: usage.calls,
    toolCalls: toolCallCount,
    retries,
    contextWindow,
    usage: { ...usage, total: usage.input + usage.output + usage.cacheRead + usage.cacheWrite },
    cacheHit,
    tokens: { total: sentTotal, parts: tokenParts },
    context: {
      used: contextUsed,
      estimated,
      window: contextWindow,
      percent: contextWindow > 0 ? Math.round((contextUsed / contextWindow) * 100) : 0,
      parts: contextParts,
    },
    timeline: sampleTimeline(timeline, 40),
    /* 事件是**样本**，统计在 inject 里：issue #250 实测 251 个注入只露 24 条（8%），
       而 24 个名额还被压缩点挤掉了 17 个 —— 真实注入只剩 7 条，skill-catalog 25 次只露 2 次。 */
    inject: injectSummary(events),
    events: condenseEvents([...events, ...compactionEvents(timeline)], 24),
    timing,
  }
}

/** 时间线最多留 maxPoints 个采样点（等距抽样，最后一点始终保留）。 */
export function sampleTimeline(points, maxPoints = 40) {
  const list = Array.isArray(points) ? points : []
  if (list.length <= maxPoints) return list
  const step = list.length / maxPoints
  return Array.from({ length: maxPoints }, (_, index) => {
    // 最后一点必须是「最近那一步」：等距取样算出来会落在倒数第二步，
    // 而用户最想看的就是现在的样子（和宿主面板的抽样一致）。
    if (index === maxPoints - 1) return list[list.length - 1]
    return list[Math.min(list.length - 1, Math.round(index * step))]
  })
}

/** 注入来源的固定名字：统计与事件样本共用，前端不用再切 `·` 后面的字符串。 */
export const INJECT_LABEL = {
  'skill-catalog': '技能目录',
  'runtime-context': '状态快照',
  'time-context': '时间上下文',
  'tool-jobs': '工具作业',
  'system-prompt': '系统提示',
  'system': '系统',
  context: '上下文注入',
}

/** 按来源聚合注入：次数 / 字符 / token / 占比。
 *  issue #250：面板原来是明细流水，回答不了「什么在吃我的上下文」——那本来是统计问题。 */
export function injectSummary(events, limit = 8) {
  const list = (Array.isArray(events) ? events : []).filter(item => item !== null && typeof item === 'object' && item.kind !== 'compact')
  const map = new Map()
  let totalChars = 0
  for (const item of list) {
    const source = String(item?.source ?? item?.key ?? 'other')
    const chars = Math.max(0, Number(item?.chars) || 0)
    totalChars += chars
    const entry = map.get(source) ?? { source, label: INJECT_LABEL[source] ?? source, count: 0, chars: 0 }
    entry.count += 1
    entry.chars += chars
    map.set(source, entry)
  }
  const rows = [...map.values()]
    .map(entry => ({ ...entry, tokens: charsToTokens(entry.chars) }))
    .sort((a, b) => b.tokens - a.tokens || b.count - a.count)
  const totalTokens = rows.reduce((sum, row) => sum + row.tokens, 0)
  for (const row of rows) row.percent = totalTokens === 0 ? 0 : Math.round((row.tokens / totalTokens) * 100)
  const totalCount = rows.reduce((sum, row) => sum + row.count, 0)
  return {
    total: { count: totalCount, chars: totalChars, tokens: totalTokens },
    chars: totalChars,
    rows: rows.slice(0, limit),
    hidden: Math.max(0, rows.length - limit),
  }
}

/** 事件只留最近 limit 条，并补上 token 估算与增量。
 *  压缩点单独限额（默认 4 条）：它有信息量，但不是「什么在吃上下文」的答案 ——
 *  以前压缩点挤进尾部，把真实注入整批挤出 24 条名额。 */
export function condenseEvents(events, limit = 24, compactLimit = 4) {
  const list = (Array.isArray(events) ? events : []).filter(item => Number(item?.chars ?? 0) > 0 || item?.kind === 'compact')
  const compacts = list.filter(item => item.kind === 'compact').slice(-Math.max(0, compactLimit))
  const rest = list.filter(item => item.kind !== 'compact')
  const budget = Math.max(0, limit - compacts.length)
  const picked = [...rest.slice(Math.max(0, rest.length - budget)), ...compacts]
    .sort((a, b) => Number(a?.at ?? 0) - Number(b?.at ?? 0))
  return picked.map(item => ({ ...item, tokens: charsToTokens(item.chars) })).reverse()
}

/** 压缩点：从时间线里用量掉下去的位置补事件（日志没有显式的压缩事件）。 */
export function compactionEvents(timeline) {
  const out = []
  const list = Array.isArray(timeline) ? timeline : []
  for (let index = 1; index < list.length; index += 1) {
    if (list[index]?.compact !== true) continue
    out.push({ at: Number(list[index].at ?? 0), turn: list[index].turn, step: list[index].step, kind: 'compact', key: 'old', label: '压缩：上下文被裁掉', chars: 0, tokens: 0, from: Number(list[index - 1]?.used ?? 0), to: Number(list[index]?.used ?? 0) })
  }
  return out
}
