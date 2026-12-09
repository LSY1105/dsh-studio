// 从 dsh 的会话日志里读用量：<home>/.dsh/sessions/<ws>/studio-<taskId>-<expert>/session.v4.jsonl.zstd
// 用 zstd 解压（宿主上本来就有），按 mtime 缓存，避免每刷新一次效能页都重解一遍。
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { open, readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isSubscriptionModel, parseUsageLines, priceOf as priceOfModel, summarizeUsage } from './usage.js'
import { decodeZstdLog } from './zstd-log.js'
import { profileSession } from './context-profile.js'
import { settlementFromLog } from './dispatch-observability.js'

const run = promisify(execFile)
const CACHE = new Map()
const PROFILE_CACHE = new Map()
const PROFILE_CACHE_LIMIT = 4

/**
 * 解一份会话日志。
 * 优先用 Node 自带的 zstd（v22.15+）：日志是多帧追加写，Node 的同步接口只解第一帧，
 * 所以先按帧切开再逐帧解（切帧逻辑在 zstd-log.js，纯 JS）。
 * Node 太老没有 zstd 时退回命令行 `zstd -dc`（目标机一直装着）。
 */
async function readLogText(file) {
  try {
    const zlib = await import('node:zlib')
    if (typeof zlib.zstdDecompressSync === 'function') {
      return decodeZstdLog(await readFile(file), zlib.zstdDecompressSync)
    }
  } catch {
    // 落到命令行：node 没有 zstd，或者这个文件不是 zstd
  }
  const { stdout } = await run('zstd', ['-dc', file], { maxBuffer: 256 * 1024 * 1024 })
  return stdout
}

/**
 * 会话日志在哪：\`DSH_HOME\` 指到哪就跟着去哪（和 index.js 的 dshHomePath 一致），
 * 没设才是 \`~/.dsh/sessions\`。以前这里只认 homedir：把 DSH_HOME 指到临时目录做隔离的探针/测试，
 * 库是隔离的、会话却还在读用户的真目录 —— 两边口径不一致。
 */
export function sessionsRoot() {
  const override = String(process.env.DSH_HOME ?? '').trim()
  const home = override === '' ? join(homedir(), '.dsh') : override
  return join(home, 'sessions')
}

/**
 * studio-<taskId>-<expertId>：taskId 形如 t-01a3c8d3，剩下都算专家。
 * 无卡会话 `studio-chat-<expert>-<hex>` 也解析：taskId 为空 + adHoc 标记，
 * 用量算进总量与按专家，但不冒充某张卡的消耗（issue #148）。
 */
export function parseSessionName(name) {
  const text = String(name ?? '')
  const chat = /^studio-chat-(.+?)-[0-9a-f]{6,}$/.exec(text)
  if (chat !== null) return { taskId: '', expert: chat[1], adHoc: true }
  const match = /^studio-(t-[a-z0-9]+)-(.+)$/.exec(text)
  if (match === null) return null
  return { taskId: match[1], expert: match[2] }
}

async function readFileUsage(file) {
  let mtimeMs = 0
  try { mtimeMs = (await stat(file)).mtimeMs } catch { return null }
  const cached = CACHE.get(file)
  // 缓存命中也要带上 at：漏了它，界面上的「最近一次会话」会显示成 —
  if (cached !== undefined && cached.mtimeMs === mtimeMs) return { ...cached, at: cached.mtimeMs }
  let usage = []
  let counts = { turns: 0, toolCalls: 0, retries: 0, contextWindow: 0, model: '', title: '' }
  const volume = { user: 0, assistant: 0, tool: 0, other: 0 }
  try {
    const stdout = await readLogText(file)
    const lines = stdout.split('\n')
    usage = parseUsageLines(lines)
    // 顺手数一下回合/工具/重试：上下文洞察要用，不额外解压一遍
    for (const line of lines) {
      if (line.includes('"type":"step/start"')) counts.turns += 1
      else if (line.includes('"type":"tool-call"')) counts.toolCalls += 1
      else if (line.includes('"type":"llm/retry"')) counts.retries += 1
      // 会话名（宿主补的 session/title）：列表里「哪个会话」靠它认，别只给一串 studio-t-xxxx
      else if (line.includes('"type":"session/title"')) {
        try {
          const parsed = JSON.parse(line)?.data ?? {}
          if (String(parsed.title ?? '') !== '') counts.title = String(parsed.title)
        } catch { /* 半行/坏行忽略 */ }
      }
      // request/context 里有引擎真实的上下文窗口（实测 1,000,000）：占用率要用它算，不能猜
      else if (line.includes('"type":"request/context"')) {
        try {
          const parsed = JSON.parse(line)?.data ?? {}
          if (Number(parsed.contextWindow) > 0) { counts.contextWindow = Number(parsed.contextWindow); if (parsed.model) counts.model = String(parsed.model) }
        } catch { /* 半行/坏行忽略 */ }
      }
      // 上下文构成按「日志里各类事件的文本体积」估算：宿主不暴露真实 token 分配，这是能拿到的最好近似
      const kind = /"type":"([a-z-]+)\/?([a-z-]*)"/.exec(line)
      if (kind !== null) {
        const name = kind[1] + (kind[2] === '' ? '' : '/' + kind[2])
        if (name.startsWith('tool')) volume.tool += line.length
        else if (name.startsWith('assistant')) volume.assistant += line.length
        else if (name.startsWith('user') || name.startsWith('inbox')) volume.user += line.length
        else volume.other += line.length
      }
    }
  } catch {
    // 没装 zstd 或者文件坏了：当作读不到，不抛，页面上显示未知
    usage = []
  }
  CACHE.set(file, { mtimeMs, usage, counts, volume })
  return { usage, counts, volume, at: mtimeMs }
}

/** 扫一遍所有 studio-* 会话，返回 [{ taskId, expert, at, usage }]。 */
export async function collectSessionUsage(root = sessionsRoot()) {
  const out = []
  let workspaces = []
  try { workspaces = await readdir(root) } catch { return out }
  for (const workspace of workspaces) {
    const dir = join(root, workspace)
    let entries = []
    try { entries = await readdir(dir) } catch { continue }
    for (const entry of entries) {
      const parsed = parseSessionName(entry)
      if (parsed === null) continue
      const read = await readFileUsage(join(dir, entry, 'session.v4.jsonl.zstd'))
      if (read === null || read.usage.length === 0) continue
      out.push({ taskId: parsed.taskId, expert: parsed.expert, adHoc: parsed.adHoc === true, at: read.at, title: read.counts.title, usage: read.usage, counts: read.counts, volume: read.volume, file: join(dir, entry, 'session.v4.jsonl.zstd') })
    }
  }
  return out
}

/**
 * 单个会话的完整上下文画像（效能页「上下文」里点开一个专家看的就是它）。
 * 会把整份日志解成事件再算一遍：一份 2 MB 的日志约 0.2 秒，按 mtime 缓存，
 * 同一个会话重复点开不会再解压。只留最近几份 —— 日志解出来的对象很大。
 */
export async function readSessionProfile(file) {
  const path = String(file ?? '')
  if (path === '') return null
  let mtimeMs = 0
  try { mtimeMs = (await stat(path)).mtimeMs } catch { return null }
  const cached = PROFILE_CACHE.get(path)
  if (cached !== undefined && cached.mtimeMs === mtimeMs) return cached.profile
  let text = ''
  try { text = await readLogText(path) } catch { return null }
  const entries = []
  for (const line of text.split('\n')) {
    if (line.startsWith('{') === false) continue
    try { entries.push(JSON.parse(line)) } catch { /* 半行/坏行忽略 */ }
  }
  const profile = profileSession(entries)
  PROFILE_CACHE.set(path, { mtimeMs, profile })
  while (PROFILE_CACHE.size > PROFILE_CACHE_LIMIT) {
    const oldest = PROFILE_CACHE.keys().next().value
    PROFILE_CACHE.delete(oldest)
  }
  return profile
}

/** 按卡 / 按专家汇总 token 与钱；prices 来自 config.costs.prices。 */
export function aggregateUsage(sessions, tasks, prices, costOf, priceOf) {
  const unpriced = new Map()
  const byCard = new Map()
  const byExpert = new Map()
  const totals = { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
  // 会话（无卡）的消耗也要进总量：它不计入任何一张卡，但不能凭空消失。
  let costSum = 0
  let unknownSum = 0
  for (const session of sessions) {
    const summary = summarizeUsage(session.usage)
    const money = costOf(prices, session.usage)
    // 哪些模型还没配价目：直接告诉用户要补哪几行，比只说「719 次未知」有用
    for (const item of session.usage) {
      const model = String(item.model ?? '(未记录模型)')
      if (priceOfModel(prices, item.model) !== null) continue
      if (isSubscriptionModel(item.model)) continue
      unpriced.set(model, (unpriced.get(model) ?? 0) + 1)
    }
    for (const key of ['calls', 'input', 'output', 'cacheRead', 'cacheWrite', 'total']) totals[key] += summary[key]
    if (money.cost !== null) costSum += money.cost
    unknownSum += money.unknownCalls
    // 无卡会话（studio-chat-*）没有所属卡：只进总量与按专家，不冒充某张卡的消耗。
    if (session.adHoc !== true) {
      const card = byCard.get(session.taskId) ?? { taskId: session.taskId, ...{ calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0, unknownCalls: 0 }
      for (const key of ['calls', 'input', 'output', 'cacheRead', 'cacheWrite', 'total']) card[key] += summary[key]
      if (money.cost !== null) card.cost += money.cost
      card.unknownCalls += money.unknownCalls
      byCard.set(session.taskId, card)
    }
    const expert = byExpert.get(session.expert) ?? { expert: session.expert, calls: 0, total: 0, cost: 0, unknownCalls: 0 }
    expert.calls += summary.calls
    expert.total += summary.total
    if (money.cost !== null) expert.cost += money.cost
    expert.unknownCalls += money.unknownCalls
    byExpert.set(session.expert, expert)
  }
  const taskOf = new Map((Array.isArray(tasks) ? tasks : []).map((task) => [String(task.id ?? ''), task]))
  const cards = [...byCard.values()].map((card) => {
    const task = taskOf.get(card.taskId)
    return { ...card, code: String(task?.code ?? ''), title: String(task?.title ?? ''), project: String(task?.project ?? '') }
  }).sort((a, b) => b.total - a.total)
  const round = (value) => Math.round(value * 10000) / 10000
  return {
    totals: {
      ...totals,
      // 有算不出价的调用且一分钱都没算出来时，给 null（未知），不要报成 0
      cost: unknownSum > 0 && costSum === 0 ? null : round(costSum),
      unknownCalls: unknownSum,
    },
    cards: cards.slice(0, 50),
    unpricedModels: [...unpriced.entries()].map(([model, calls]) => ({ model, calls })).sort((a, b) => b.calls - a.calls).slice(0, 10),
    experts: [...byExpert.values()].map((row) => ({ ...row, cost: round(row.cost) })).sort((a, b) => b.total - a.total),
  }
}

/* ---------------------------------------------------------------------------
 * 派单结算的 IO 半边（方案 D1 · REQ-2026-002 p1）
 *
 * 「这一轮派单到底跑没跑」以前只能翻日志推断。现在 dispatcher 结算一轮时
 * 调 readSessionSettlement()，把结构化事件挂到卡上的 dispatch.runs。
 * ------------------------------------------------------------------------- */

/**
 * 找到某个 sessionId 的日志文件。
 * 会话换代后目录名带 -g<N> 后缀（issue #243），所以除同名外还认「同前缀 + 后缀」，
 * 取最近改动的那个。
 */
export async function findSessionLog(sessionId, root = sessionsRoot()) {
  const want = String(sessionId ?? '').trim()
  if (want === '') return ''
  let workspaces = []
  try { workspaces = await readdir(root) } catch { return '' }
  let best = { file: '', mtime: 0 }
  for (const workspace of workspaces) {
    let entries = []
    try { entries = await readdir(join(root, workspace)) } catch { continue }
    for (const entry of entries) {
      if (entry !== want && entry.startsWith(`${want}-`) === false) continue
      const file = join(root, workspace, entry, 'session.v4.jsonl.zstd')
      let mtimeMs = 0
      try { mtimeMs = (await stat(file)).mtimeMs } catch { continue }
      if (mtimeMs > best.mtime) best = { file, mtime: mtimeMs }
    }
  }
  return best.file
}

/** 计量侧的口径 C：~/.dsh/fast-mode-metrics.jsonl（每行一个 step 的计量）。 */
export function fastModeFile() {
  const override = String(process.env.DSH_HOME ?? '').trim()
  const home = override === '' ? join(homedir(), '.dsh') : override
  return join(home, 'fast-mode-metrics.jsonl')
}

const FAST_INDEX = { file: '', offset: 0, index: new Map() }

function parseFastRow(line) {
  const trimmed = String(line ?? '').trim()
  if (trimmed === '' || trimmed[0] !== '{') return null
  let row = null
  try { row = JSON.parse(trimmed) } catch { return null }
  const sid = String(row?.sid ?? '').trim()
  if (sid === '') return null
  const number = field => {
    const value = Number(row?.[field])
    return Number.isFinite(value) && value > 0 ? value : 0
  }
  return {
    sid,
    llmMs: number('llmMs'),
    calls: number('calls'),
    errors: number('errors'),
    input: number('input'),
    output: number('output'),
    cacheRead: number('cacheRead'),
    route: String(row?.route ?? '').trim(),
  }
}

/**
 * 增量读计量文件：只读新增的那一段（文件一直在长，全量扫每轮都太贵）。
 * 返回 sid → 累计量的 Map。
 */
async function fastModeIndex(file) {
  let size = 0
  try { size = (await stat(file)).size } catch { return FAST_INDEX.index }
  if (FAST_INDEX.file !== file) {
    FAST_INDEX.file = file
    FAST_INDEX.offset = 0
    FAST_INDEX.index = new Map()
  }
  if (size < FAST_INDEX.offset) {
    /* 文件被截断/换过：重来一遍。 */
    FAST_INDEX.offset = 0
    FAST_INDEX.index = new Map()
  }
  if (size === FAST_INDEX.offset) return FAST_INDEX.index
  const handle = await open(file, 'r')
  try {
    const length = size - FAST_INDEX.offset
    const buffer = Buffer.alloc(length)
    await handle.read(buffer, 0, length, FAST_INDEX.offset)
    const chunk = buffer.toString('utf8')
    const parts = chunk.split('\n')
    const tail = parts.pop() ?? ''   /* 最后一段可能还没写完：留着下次再读。 */
    for (const line of parts) {
      const row = parseFastRow(line)
      if (row === null) continue
      const previous = FAST_INDEX.index.get(row.sid) ?? { llmMs: 0, calls: 0, errors: 0, input: 0, output: 0, cacheRead: 0, route: '' }
      previous.llmMs += row.llmMs
      previous.calls += row.calls
      previous.errors += row.errors
      previous.input += row.input
      previous.output += row.output
      previous.cacheRead += row.cacheRead
      if (row.route !== '') previous.route = row.route
      FAST_INDEX.index.set(row.sid, previous)
    }
    FAST_INDEX.offset += Buffer.byteLength(chunk) - Buffer.byteLength(tail)
  } finally {
    await handle.close()
  }
  return FAST_INDEX.index
}

/** 某个 sid 的计量累计（口径 C）；读不到就返回 null。 */
export async function readFastModeFor(sid, options = {}) {
  const want = String(sid ?? '').trim()
  if (want === '') return null
  const file = options.file ?? fastModeFile()
  const index = await fastModeIndex(file)
  const row = index.get(want)
  if (row === undefined) return null
  return { ...row }
}

/**
 * 读一轮派单的结算（日志侧 + 计量侧）。
 * 读不到就返回 null —— 结算失败不该把派单本身弄挂。
 */
export async function readSessionSettlement(sessionId, options = {}) {
  const file = options.file ?? await findSessionLog(sessionId)
  if (file === '') return null
  let text = ''
  try { text = await readLogText(file) } catch { return null }
  const settlement = settlementFromLog(text, {
    sid: String(sessionId ?? ''),
    cardId: String(options.cardId ?? ''),
    expert: String(options.expert ?? ''),
    attempts: Number(options.attempts ?? 0) || 0,
    since: Number(options.since ?? 0) || 0,
    at: Date.now(),
  })
  const fast = await readFastModeFor(sessionId)
  if (fast !== null) {
    settlement.llmMs = fast.llmMs
    settlement.llmCalls = fast.calls
    settlement.errors = fast.errors
    if (settlement.model === '') settlement.model = fast.route
  }
  return settlement
}
