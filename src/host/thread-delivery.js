// 线程绑定的 IO 层：绑定 / 解绑 / 投递 / 编号展开 / 溢出落盘 / 锚点回读。
//
// 判定全在 thread-binding.js（纯函数），这里只做 IO：
//   · 落卡（store.mutate）、落事件账本（events.js，先落账再投递）
//   · 直投会话（dispatcher.deliver）、回落会话
//   · 读会话 transcript（多帧 zstd）、写溢出文件
//
// 口径提醒（评审硬口径）：
//   · 重复投递（同 dedupKey 已成功）⇒ 返回 duplicate，**不再写 deliveries**。
//   · 连续失败 ≥3 次 ⇒ 解绑，后续一律回 ROUTER（reason R8）。
//   · 直投成功 ⇒ 回落计数归零。
//   · 找不到回落目标时**不猜**：记 target='ROUTER'、ok=false，并把内容落进事件账本等人处理。

import { mkdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import {
  sanitizeThreadBinding,
  bindDecision,
  transitionBinding,
  decideDelivery,
  nextNoteId,
  resolveChain,
  spillPlan,
  MAX_NOTES,
  MAX_SPILLS,
  MAX_DELIVERIES,
  FALLBACK_LIMIT,
  MAX_SUMMARY,
} from './thread-binding.js'
import { emitEvent, flushEvents } from './events.js'
import { decodeZstdLog } from './zstd-log.js'
import { sessionDirOf } from './model-drift.js'

function text(value, max) {
  if (value === undefined || value === null) return ''
  return String(value).trim().slice(0, max)
}

function nowMs() {
  return Date.now()
}

function liveChecker(dispatcher) {
  return sessionId => {
    try { return dispatcher?.hasLiveSession?.(sessionId) === true } catch { return false }
  }
}

/** 取一个活着的会话对象（直投要用它发消息）；取不到就是会话没了。 */
function agentOf(dispatcher, sessionId) {
  if (typeof dispatcher?.agentFor === 'function') {
    try { return dispatcher.agentFor(sessionId) } catch { return undefined }
  }
  try { return dispatcher?.ctx?.agents?.get?.(sessionId) } catch { return undefined }
}

/** 线程对象（卡上的 task.thread）：绑定 + 投递记录 + 笔记 + 溢出 + 计数。 */
function emptyThread() {
  return { threadKey: '', binding: null, deliveries: [], notes: [], spills: [], nextSeq: 1 }
}

function threadOf(task) {
  const thread = task?.thread && typeof task.thread === 'object' ? task.thread : {}
  return {
    threadKey: text(thread.threadKey, 96),
    binding: thread.binding ?? null,
    deliveries: Array.isArray(thread.deliveries) ? thread.deliveries : [],
    notes: Array.isArray(thread.notes) ? thread.notes : [],
    spills: Array.isArray(thread.spills) ? thread.spills : [],
    nextSeq: Number.isInteger(thread.nextSeq) && thread.nextSeq >= 1 ? thread.nextSeq : 1,
  }
}

function writeThread(task, thread) {
  task.thread = {
    threadKey: thread.threadKey,
    binding: thread.binding,
    deliveries: thread.deliveries.slice(-MAX_DELIVERIES),
    notes: thread.notes.slice(-MAX_NOTES),
    spills: thread.spills.slice(-MAX_SPILLS),
    nextSeq: thread.nextSeq,
  }
}

function pushHistory(task, by, note, now) {
  task.history = [...(Array.isArray(task.history) ? task.history : []), {
    at: now,
    by: text(by, 60) || '平台',
    status: task.status,
    note: text(note, 400),
  }].slice(-100)
}

/**
 * 绑定一个会话到卡。准入判定在 bindDecision 里（这里不重复判）。
 * 同卡同会话重复绑定 ⇒ 幂等返回原绑定，不重写 boundAt/boundBy。
 */
export async function bindThread({
  store,
  dispatcher,
  taskId,
  sessionId = '',
  bindingKind = 'dispatch',
  replace = false,
  by = '',
  role = '',
  routerSessionId = '',
  now = nowMs(),
} = {}) {
  const id = text(taskId, 64)
  const task = store.snapshot().tasks.find(item => item.id === id)
  if (task === undefined) throw new Error(`no task ${id}`)
  const decision = bindDecision({
    task,
    sessionId,
    replace,
    live: liveChecker(dispatcher),
    now,
    by,
    role,
    routerSessionId,
    bindingKind,
  })
  if (decision.ok !== true) {
    throw new Error(`not eligible: ${decision.reason}`)
  }
  if (decision.idempotent === true) {
    return { ok: true, idempotent: true, binding: decision.binding }
  }
  const thread = threadOf(task)
  thread.threadKey = decision.binding.threadKey
  thread.binding = decision.binding
  await store.mutate(state => {
    const found = state.tasks.find(item => item.id === id)
    if (found === undefined) throw new Error(`no task ${id}`)
    writeThread(found, thread)
    pushHistory(found, by, `绑定会话 ${decision.binding.sessionId} → 线程 ${decision.binding.threadKey}`, now)
  })
  emitEvent('thread/bound', {
    taskId: id,
    code: task.code ?? '',
    threadKey: decision.binding.threadKey,
    sessionId: decision.binding.sessionId,
    bindingKind: decision.binding.bindingKind,
  })
  await flushEvents()
  return { ok: true, idempotent: false, binding: decision.binding }
}

/** 解绑：会话没了、卡作废了，人工换绑之前先解开。 */
export async function releaseThread({ store, taskId, by = '', now = nowMs() } = {}) {
  const id = text(taskId, 64)
  const task = store.snapshot().tasks.find(item => item.id === id)
  if (task === undefined) throw new Error(`no task ${id}`)
  const thread = threadOf(task)
  if (thread.binding === null) throw new Error('not bound')
  const released = transitionBinding(thread.binding, 'release', now)
  thread.binding = released.binding
  await store.mutate(state => {
    const found = state.tasks.find(item => item.id === id)
    if (found === undefined) throw new Error(`no task ${id}`)
    writeThread(found, thread)
    pushHistory(found, by, `解绑线程 ${thread.threadKey}`, now)
  })
  emitEvent('thread/released', { taskId: id, code: task.code ?? '', threadKey: thread.threadKey })
  await flushEvents()
  return { ok: true, binding: thread.binding }
}

/**
 * 往绑定的会话投递一条消息。
 * 返回 {ok, path: 'direct'|'router'|'duplicate', reason, noteId, fallbackCount}。
 */
export async function deliverToThread({
  store,
  dispatcher,
  taskId,
  body = '',
  dedupKey = '',
  requiredRole = '',
  now = nowMs(),
} = {}) {
  const id = text(taskId, 64)
  const task = store.snapshot().tasks.find(item => item.id === id)
  if (task === undefined) throw new Error(`no task ${id}`)
  const thread = threadOf(task)
  if (thread.binding === null) throw new Error('not bound')
  const live = liveChecker(dispatcher)
  const decision = decideDelivery({
    binding: thread.binding,
    threadKey: thread.threadKey || thread.binding.threadKey,
    dedupKey: text(dedupKey, 160),
    requiredRole: text(requiredRole, 60),
    live,
    delivered: thread.deliveries,
  })

  /* 幂等层：同 dedupKey 已成功投递过 ⇒ 不重复发，也不写 deliveries。 */
  if (decision.path === 'duplicate') {
    return {
      ok: true,
      path: 'duplicate',
      reason: decision.reason,
      noteId: decision.noteId ?? '',
      fallbackCount: thread.binding?.fallback?.fallbackCount ?? 0,
    }
  }

  /* 直投失败时的理由：会话取不到=R4，发送报错=R5（覆盖 decideDelivery 的 'ok'）。 */
  let sendFailureReason = ''
  if (decision.path === 'direct') {
    const agent = agentOf(dispatcher, decision.target)
    if (agent !== undefined && agent !== null) {
      try {
        await dispatcher.deliver(agent, decision.target, body)
        const allocated = nextNoteId(thread, 'msg')
        const note = {
          id: allocated.id,
          at: now,
          summary: text(body, MAX_SUMMARY),
          sessionId: decision.target,
          seq: allocated.seq,
        }
        thread.nextSeq = allocated.nextSeq
        thread.notes = [...thread.notes, note]
        thread.deliveries = [...thread.deliveries, {
          at: now,
          path: 'direct',
          target: decision.target,
          dedupKey: text(dedupKey, 160),
          ok: true,
          reason: 'ok',
          noteId: note.id,
        }]
        /* 直投成功 ⇒ 回落计数归零。 */
        thread.binding = sanitizeThreadBinding({
          ...thread.binding,
          fallback: { ...(thread.binding.fallback ?? {}), fallbackCount: 0 },
        }, { now })
        await store.mutate(state => {
          const found = state.tasks.find(item => item.id === id)
          if (found === undefined) throw new Error(`no task ${id}`)
          writeThread(found, thread)
        })
        emitEvent('thread/delivered', {
          taskId: id,
          code: task.code ?? '',
          path: 'direct',
          target: decision.target,
          dedupKey: text(dedupKey, 160),
          reason: 'ok',
          noteId: note.id,
        })
        await flushEvents()
        return { ok: true, path: 'direct', reason: 'ok', noteId: note.id, fallbackCount: 0 }
      } catch {
        /* 发送侧报错 ⇒ 走回落，理由 R5。 */
        sendFailureReason = 'R5'
      }
    } else {
      /* 会话取不到（已死）⇒ 回落，理由 R4。 */
      sendFailureReason = 'R4'
    }
  }

  /* 回落路径：R1–R8。 */
  const baseReason = sendFailureReason || decision.reason
  const isSendFailure = baseReason === 'R4' || baseReason === 'R5'
  const fallbackRaw = thread.binding?.fallback ?? {}
  const routerSession = text(fallbackRaw.routerSessionId, 160)
  let routerOk = false
  let routerTarget = 'ROUTER'
  if (routerSession !== '' && live(routerSession) === true) {
    const routerAgent = agentOf(dispatcher, routerSession)
    if (routerAgent !== undefined && routerAgent !== null) {
      try {
        await dispatcher.deliver(routerAgent, routerSession, body)
        routerOk = true
        routerTarget = routerSession
      } catch {
        routerOk = false
      }
    }
  }
  const failureCount = (Number.isInteger(fallbackRaw.fallbackCount) ? fallbackRaw.fallbackCount : 0) + (isSendFailure ? 1 : 0)
  /* 连续失败才计次；绑定已经不是 active（R3）时不计次，也不重复解绑。 */
  const reached = isSendFailure && failureCount >= FALLBACK_LIMIT
  const reason = reached ? 'R8' : baseReason
  let binding = sanitizeThreadBinding({
    ...thread.binding,
    fallback: { ...fallbackRaw, fallbackCount: failureCount, lastFallbackAt: now },
  }, { now })
  if (reached) binding = transitionBinding(binding, 'fail', now).binding
  thread.binding = binding
  thread.deliveries = [...thread.deliveries, {
    at: now,
    path: 'router',
    target: routerTarget,
    dedupKey: text(dedupKey, 160),
    ok: routerOk,
    reason,
    attemptNo: thread.deliveries.length + 1,
  }]
  await store.mutate(state => {
    const found = state.tasks.find(item => item.id === id)
    if (found === undefined) throw new Error(`no task ${id}`)
    writeThread(found, thread)
  })
  emitEvent('thread/delivered', {
    taskId: id,
    code: task.code ?? '',
    path: 'router',
    target: routerTarget,
    dedupKey: text(dedupKey, 160),
    reason,
    ok: routerOk,
    fallbackCount: failureCount,
  })
  if (!routerOk) {
    /* 找不到回落目标：内容落进事件账本，等人处理——不猜目标、不静默丢。 */
    emitEvent('thread/router-inbox', {
      taskId: id,
      code: task.code ?? '',
      threadKey: thread.threadKey,
      dedupKey: text(dedupKey, 160),
      reason,
      body: text(body, 2000),
    })
  }
  await flushEvents()
  return {
    ok: routerOk,
    path: 'router',
    reason,
    target: routerTarget,
    fallbackCount: failureCount,
    unbound: reached,
  }
}

/** 编号展开：给一串 msg#/spill#，展开成按时间排的条目链。 */
export function resolveThreadIds(task, ids = []) {
  const thread = threadOf(task)
  const { chain } = resolveChain(thread, ids)
  return { chain }
}

/** 溢出：把若干条笔记的摘要写成一个文件，编号 s<key>#<seq>。 */
export async function spillThread({ store, taskId, ids = [], budget = 4000, now = nowMs() } = {}) {
  const id = text(taskId, 64)
  const task = store.snapshot().tasks.find(item => item.id === id)
  if (task === undefined) throw new Error(`no task ${id}`)
  const thread = threadOf(task)
  const plan = spillPlan(thread, ids, budget)
  if (plan.ok !== true) {
    throw new Error(`budget exceeded: ${plan.used}/${plan.budget}`)
  }
  const allocated = nextNoteId(thread, 'spill')
  const root = text(task.worktree?.path, 400) || process.cwd()
  const key = thread.threadKey || thread.binding?.threadKey || 'thread'
  const relative = path.join('docs', 'threads', key, `${allocated.id}.md`)
  const file = path.join(root, relative)
  const body = [
    `# 线程 ${key} 溢出记录 ${allocated.id}`,
    '',
    `生成时间：${new Date(now).toISOString()}`,
    `覆盖编号：${plan.covers.join(' / ')}`,
    `预算：${plan.used}/${plan.budget}`,
    '',
    ...plan.summaries.map(item => `- ${item.id}：${item.summary}`),
    '',
  ].join('\n')
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, body, 'utf8')
  thread.nextSeq = allocated.nextSeq
  thread.spills = [...thread.spills, {
    id: allocated.id,
    at: now,
    file: relative,
    covers: plan.covers,
    budget: plan.budget,
    used: plan.used,
  }]
  await store.mutate(state => {
    const found = state.tasks.find(item => item.id === id)
    if (found === undefined) throw new Error(`no task ${id}`)
    writeThread(found, thread)
  })
  emitEvent('thread/spilled', { taskId: id, code: task.code ?? '', spillId: allocated.id, file: relative, covers: plan.covers })
  await flushEvents()
  return { ok: true, spillId: allocated.id, file: relative, covers: plan.covers, used: plan.used, budget: plan.budget }
}

/* ---- 锚点回读：从会话 transcript 里找出某条消息的全文 ---- */

function extractText(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map(part => (typeof part === 'string' ? part : (part?.text ?? ''))).join('\n')
  }
  if (content !== null && typeof content === 'object' && typeof content.text === 'string') return content.text
  return ''
}

function timestampOf(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

/** 从一行 JSON 里认出「一条用户/助手消息」；认不出就返回 null。 */
export function messageFromLine(line) {
  let obj = null
  try { obj = JSON.parse(line) } catch { return null }
  if (obj === null || typeof obj !== 'object') return null
  const role = String(obj.role ?? obj.message?.role ?? '')
  if (role !== 'user' && role !== 'assistant') return null
  const body = extractText(obj.content ?? obj.message?.content)
  if (body === '') return null
  return {
    role,
    at: timestampOf(obj.at ?? obj.timestamp ?? obj.time ?? obj.createdAt ?? 0),
    text: body,
  }
}

/** 读会话 transcript（多帧 zstd），返回消息列表。 */
export async function readTranscript({ sessionId, cwd = '', home = os.homedir() } = {}) {
  const dir = sessionDirOf(home, cwd, text(sessionId, 160))
  if (dir === '') return { ok: false, reason: 'no session dir', messages: [] }
  const file = path.join(dir, 'session.v4.jsonl.zstd')
  let buffer
  try {
    buffer = await (await import('node:fs/promises')).readFile(file)
  } catch {
    return { ok: false, reason: 'transcript not found', messages: [] }
  }
  const decompress = typeof zlib.zstdDecompressSync === 'function' ? zlib.zstdDecompressSync : null
  if (decompress === null) return { ok: false, reason: 'zstd unavailable', messages: [] }
  const raw = decodeZstdLog(buffer, decompress)
  const messages = []
  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue
    const message = messageFromLine(line)
    if (message !== null) messages.push(message)
  }
  return { ok: true, messages }
}

/**
 * 锚点回读：给定一个 msg# 编号，取它的全文 + 前后窗口的摘要。
 * 真源是会话 transcript（多帧 zstd），不是卡上的摘要。
 */
export async function recallThread({ store, taskId, anchorId = '', window = 3, cwd = '' } = {}) {
  const id = text(taskId, 64)
  const task = store.snapshot().tasks.find(item => item.id === id)
  if (task === undefined) throw new Error(`no task ${id}`)
  const thread = threadOf(task)
  const anchor = text(anchorId, 160)
  const note = thread.notes.find(item => item && item.id === anchor)
  if (note === undefined) throw new Error(`unknown anchor ${anchor}`)
  const sessionId = text(note.sessionId, 160) || text(thread.binding?.sessionId, 160)
  const transcript = await readTranscript({
    sessionId,
    cwd: text(cwd, 400) || text(task.worktree?.path, 400) || process.cwd(),
  })
  if (transcript.ok !== true) {
    return { ok: false, reason: transcript.reason, anchor: note.id, summary: note.summary }
  }
  const messages = transcript.messages
  let best = -1
  let bestGap = Number.POSITIVE_INFINITY
  for (let index = 0; index < messages.length; index += 1) {
    const gap = Math.abs(messages[index].at - (note.at ?? 0))
    if (gap < bestGap) { bestGap = gap; best = index }
  }
  if (best < 0) {
    return { ok: false, reason: 'no messages in transcript', anchor: note.id, summary: note.summary }
  }
  const from = Math.max(0, best - window)
  const to = Math.min(messages.length - 1, best + window)
  return {
    ok: true,
    anchor: {
      id: note.id,
      role: messages[best].role,
      at: messages[best].at,
      text: messages[best].text,
    },
    around: messages.slice(from, to + 1).map((item, offset) => ({
      id: `${note.id}#w${from + offset}`,
      role: item.role,
      at: item.at,
      summary: text(item.text, MAX_SUMMARY),
    })),
  }
}
