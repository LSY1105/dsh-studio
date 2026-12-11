// 线程绑定的 IO 层：绑定 / 解绑 / 投递 / 编号展开 / 溢出落盘 / 锚点回读。
//
// 判定全在 thread-binding.js（纯函数），这里只做 IO：
//   · 落卡（store.mutate）、落事件账本（events.js，先落账再投递）
//   · 直投会话 / 回落会话（走 thread-send.js 的中性框架）
//   · 读会话 transcript（多帧 zstd）、写溢出文件
//
// 口径提醒（评审硬口径）：
//   · 重复投递（同 dedupKey 已成功）⇒ 返回 duplicate，**不再写 deliveries**。
//   · 连续失败 ≥3 次 ⇒ 解绑，后续一律回 ROUTER（reason R8）。
//   · 直投成功 ⇒ 回落计数归零。
//   · 找不到回落目标时**不猜**：记 target='ROUTER'、ok=false，并把内容落进事件账本等人处理。
//   · 回落是**换目标**不是加目标：框架已注入、正文没发出去（部分注入）时**不回落**。
//
// 并发口径（返工 F2）：
//   编号分配、幂等判定、投递记录追加**全部在 store.mutate 闭包内**基于当次读到的
//   task.thread 重算，写盘 IO 放在 mutate 之外。原来是「snapshot 读 → 拷贝 → IO →
//   mutate 里写回拷贝」，两个并发投递会各拿同一个编号、只落一条记录。

import { mkdir, readFile, writeFile } from 'node:fs/promises'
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
import { sendThreadMessage } from './thread-send.js'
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

/**
 * 取一个活着的会话对象（直投要用它发消息）。
 * 生产取法是 ctx.agents.get（dispatcher.js:1147 判定会话是否活着用的就是它）；
 * agentFor 只在测试桩里存在，留作兜底。
 */
function agentOf(dispatcher, sessionId) {
  try {
    const live = dispatcher?.ctx?.agents?.get?.(sessionId)
    if (live !== undefined && live !== null) return live
  } catch { /* 下面再试兜底取法 */ }
  if (typeof dispatcher?.agentFor === 'function') {
    try { return dispatcher.agentFor(sessionId) } catch { return undefined }
  }
  return undefined
}

/** 线程对象（卡上的 task.thread）：绑定 + 投递记录 + 笔记 + 溢出 + 计数。 */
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
 * 在 store.mutate 闭包内改一张卡的线程对象。
 * fn(found, thread) 的返回值会原样返回；返回 { write: false } 表示这一趟不改线程。
 */
async function mutateThread(store, taskId, fn) {
  let result = null
  await store.mutate(state => {
    const found = state.tasks.find(item => item.id === taskId)
    if (found === undefined) throw new Error(`no task ${taskId}`)
    const thread = threadOf(found)
    result = fn(found, thread)
    if (result === null || result === undefined || result.write !== false) writeThread(found, thread)
  })
  return result
}

/**
 * 绑定一个会话到卡。准入判定在 bindDecision 里（这里不重复判）。
 * 同卡同会话重复绑定 ⇒ 幂等返回原绑定，不重写 boundAt/boundBy。
 * 判定在 mutate 闭包内做（返工 F2：并发建绑不会各拿一份旧绑定互相覆盖）。
 */
export async function bindThread({
  store,
  dispatcher,
  taskId,
  sessionId = '',
  bindingKind = 'worker',
  replace = false,
  by = '',
  role = '',
  routerSessionId = '',
  now = nowMs(),
} = {}) {
  const id = text(taskId, 64)
  const task = store.snapshot().tasks.find(item => item.id === id)
  if (task === undefined) throw new Error(`no task ${id}`)
  const outcome = await mutateThread(store, id, (found, thread) => {
    const decision = bindDecision({
      task: found,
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
      return { write: false, idempotent: true, binding: decision.binding }
    }
    thread.threadKey = decision.binding.threadKey
    thread.binding = decision.binding
    pushHistory(found, by, `绑定会话 ${decision.binding.sessionId} → 线程 ${decision.binding.threadKey}`, now)
    return { write: true, idempotent: false, binding: decision.binding }
  })
  if (outcome.idempotent !== true) {
    emitEvent('thread/bound', {
      taskId: id,
      code: task.code ?? '',
      threadKey: outcome.binding.threadKey,
      sessionId: outcome.binding.sessionId,
      bindingKind: outcome.binding.bindingKind,
    })
    await flushEvents()
  }
  return { ok: true, idempotent: outcome.idempotent, binding: outcome.binding }
}

/** 解绑：会话没了、卡作废了，人工换绑之前先解开。 */
export async function releaseThread({ store, taskId, by = '', now = nowMs() } = {}) {
  const id = text(taskId, 64)
  const task = store.snapshot().tasks.find(item => item.id === id)
  if (task === undefined) throw new Error(`no task ${id}`)
  const outcome = await mutateThread(store, id, (found, thread) => {
    if (thread.binding === null) throw new Error('not bound')
    const released = transitionBinding(thread.binding, 'release', now)
    thread.binding = released.binding
    pushHistory(found, by, `解绑线程 ${thread.threadKey}`, now)
    return { write: true, binding: released.binding }
  })
  emitEvent('thread/released', { taskId: id, code: task.code ?? '', threadKey: outcome.binding.threadKey })
  await flushEvents()
  return { ok: true, binding: outcome.binding }
}

/**
 * 回落路径：把消息投给绑定里登记的回落会话（fallback.routerSessionId）。
 *
 * 找不到回落目标时**不猜**：记 target='ROUTER'、ok=false，并把内容落进事件账本等人处理。
 * 失败计数只对 R4/R5（发送侧失败）递增；累计到 FALLBACK_LIMIT ⇒ 解绑（reason R8）。
 */
async function deliverViaRouter({
  store,
  id,
  dispatcher,
  body,
  dedupKey,
  reason,
  live,
  now,
  timeoutMs,
  code,
} = {}) {
  /* 阶段 A：读回落目标 + 写占位记录（都在 mutate 内）。 */
  const phase = await mutateThread(store, id, (found, thread) => {
    const fallbackRaw = thread.binding?.fallback ?? {}
    const routerSession = text(fallbackRaw.routerSessionId, 160)
    const token = `r${thread.nextSeq}-${now}`
    thread.deliveries = [...thread.deliveries, {
      at: now,
      path: 'router',
      target: 'ROUTER',
      dedupKey: text(dedupKey, 160),
      ok: false,
      reason,
      deliveryState: 'pending',
      attemptNo: thread.deliveries.length + 1,
      token,
    }]
    return { write: true, routerSession, token }
  })

  /* 阶段 B：IO（mutate 之外）。 */
  let routerOk = false
  let routerTarget = 'ROUTER'
  let routerState = 'failed'
  if (phase.routerSession !== '' && live(phase.routerSession) === true) {
    const routerAgent = agentOf(dispatcher, phase.routerSession)
    if (routerAgent !== undefined && routerAgent !== null) {
      const result = await sendThreadMessage({
        agent: routerAgent,
        sessionId: phase.routerSession,
        body,
        timeoutMs,
      })
      routerOk = result.state === 'sent' || result.state === 'queued'
      routerState = result.state
      if (routerOk) routerTarget = phase.routerSession
    }
  }

  /* 阶段 C：落 ok / 计数 / 解绑（mutate 内）。 */
  const out = await mutateThread(store, id, (found, thread) => {
    const delivery = thread.deliveries.find(item => item && item.token === phase.token)
    const fallbackRaw = thread.binding?.fallback ?? {}
    const isSendFailure = reason === 'R4' || reason === 'R5'
    const failureCount = (Number.isInteger(fallbackRaw.fallbackCount) ? fallbackRaw.fallbackCount : 0)
      + (isSendFailure ? 1 : 0)
    const reached = isSendFailure && failureCount >= FALLBACK_LIMIT
    const finalReason = reached ? 'R8' : reason
    if (delivery !== undefined) {
      delivery.ok = routerOk
      delivery.target = routerTarget
      delivery.reason = finalReason
      delivery.deliveryState = routerOk ? routerState : 'failed'
    }
    if (thread.binding !== null && thread.binding !== undefined) {
      let binding = sanitizeThreadBinding({
        ...thread.binding,
        fallback: { ...fallbackRaw, fallbackCount: failureCount, lastFallbackAt: now },
      }, { now })
      if (reached) binding = transitionBinding(binding, 'fail', now).binding
      thread.binding = binding
    }
    return { write: true, failureCount, reached, finalReason }
  })

  emitEvent('thread/delivered', {
    taskId: id,
    code,
    path: 'router',
    target: routerTarget,
    dedupKey: text(dedupKey, 160),
    reason: out.finalReason,
    ok: routerOk,
    deliveryState: routerState,
    fallbackCount: out.failureCount,
  })
  if (!routerOk) {
    /* 找不到回落目标：内容落进事件账本，等人处理——不猜目标、不静默丢。 */
    emitEvent('thread/router-inbox', {
      taskId: id,
      code,
      dedupKey: text(dedupKey, 160),
      reason: out.finalReason,
      body: text(body, 2000),
    })
  }
  await flushEvents()
  return {
    ok: routerOk,
    path: 'router',
    reason: out.finalReason,
    target: routerTarget,
    deliveryState: routerState,
    fallbackCount: out.failureCount,
    unbound: out.reached,
  }
}

/**
 * 往绑定的会话投递一条消息。
 * 返回 {ok, path: 'direct'|'router'|'duplicate', reason, noteId, fallbackCount, deliveryState}。
 *
 * 送达口径（返工 F5）：deliveries[].deliveryState 区分
 *   sent = followup 已回执（宿主受理了这一轮）；queued = 已入队但没回执（**不能说送达**）；
 *   failed = 没发出去；uncertain = 框架已注入、正文没发出去（不回落补发）。
 */
export async function deliverToThread({
  store,
  dispatcher,
  taskId,
  body = '',
  dedupKey = '',
  requiredRole = '',
  now = nowMs(),
  timeoutMs = 1500,
} = {}) {
  const id = text(taskId, 64)
  const task = store.snapshot().tasks.find(item => item.id === id)
  if (task === undefined) throw new Error(`no task ${id}`)
  const key = text(dedupKey, 160)
  const live = liveChecker(dispatcher)

  /* 阶段 1：判定 + 编号分配 + 占位记录（全部在 mutate 闭包内 ⇒ 并发安全）。 */
  const plan = await mutateThread(store, id, (found, thread) => {
    /* 没绑定 ⇒ 400 not bound。R2 在这个端点不可达（口径见 F10）：
       R2 只在 decideDelivery 层（绑定失效 / 没有 active 订阅者）出现，
       端点层「卡压根没绑过」是另一种错误，不是 R2。 */
    if (thread.binding === null) {
      throw new Error('not bound（这张卡还没有线程绑定；本端点不产生 R2 —— R2 只在绑定失效/没有 active 订阅者时出现）')
    }
    const decision = decideDelivery({
      binding: thread.binding,
      threadKey: thread.threadKey || thread.binding.threadKey,
      dedupKey: key,
      requiredRole: text(requiredRole, 60),
      live,
      delivered: thread.deliveries,
    })
    /* 幂等层：同 dedupKey 已成功投递过 ⇒ 不重复发，也不写 deliveries。 */
    if (decision.path === 'duplicate') {
      return {
        write: false,
        duplicate: true,
        decision,
        fallbackCount: thread.binding?.fallback?.fallbackCount ?? 0,
      }
    }
    if (decision.path !== 'direct') {
      return { write: false, direct: false, decision }
    }
    const allocated = nextNoteId(thread, 'msg')
    thread.nextSeq = allocated.nextSeq
    const note = {
      id: allocated.id,
      at: now,
      summary: text(body, MAX_SUMMARY),
      sessionId: decision.target,
      seq: allocated.seq,
      messageId: '',
      deliveryState: 'pending',
    }
    thread.notes = [...thread.notes, note]
    const token = `d${allocated.seq}-${now}`
    thread.deliveries = [...thread.deliveries, {
      at: now,
      path: 'direct',
      target: decision.target,
      dedupKey: key,
      ok: false,
      reason: 'pending',
      deliveryState: 'pending',
      noteId: note.id,
      attemptNo: thread.deliveries.length + 1,
      token,
    }]
    return { write: true, direct: true, decision, note, token }
  })

  if (plan.duplicate === true) {
    return {
      ok: true,
      path: 'duplicate',
      reason: plan.decision.reason,
      noteId: plan.decision.noteId ?? '',
      fallbackCount: plan.fallbackCount,
    }
  }
  if (plan.direct !== true) {
    return await deliverViaRouter({
      store,
      id,
      dispatcher,
      body,
      dedupKey: key,
      reason: plan.decision.reason,
      live,
      now,
      timeoutMs,
      code: task.code ?? '',
    })
  }

  /* 阶段 2：直投的 IO（mutate 之外）。 */
  const agent = agentOf(dispatcher, plan.decision.target)
  const sent = agent === undefined || agent === null
    ? { id: '', state: 'failed', injected: false, reason: 'no agent' }
    : await sendThreadMessage({
      agent,
      sessionId: plan.decision.target,
      body,
      timeoutMs,
    })

  /* 阶段 3：落结果（mutate 内）。 */
  if (sent.state === 'sent' || sent.state === 'queued') {
    const out = await mutateThread(store, id, (found, thread) => {
      const delivery = thread.deliveries.find(item => item && item.token === plan.token)
      if (delivery !== undefined) {
        delivery.ok = true
        delivery.reason = 'ok'
        delivery.deliveryState = sent.state
        delivery.messageId = sent.id
      }
      const note = thread.notes.find(item => item && item.id === plan.note.id)
      if (note !== undefined) {
        note.messageId = sent.id
        note.deliveryState = sent.state
      }
      /* 直投成功 ⇒ 回落计数归零。 */
      if (thread.binding !== null && thread.binding !== undefined) {
        thread.binding = sanitizeThreadBinding({
          ...thread.binding,
          fallback: { ...(thread.binding.fallback ?? {}), fallbackCount: 0 },
        }, { now })
      }
      return { write: true, fallbackCount: 0 }
    })
    emitEvent('thread/delivered', {
      taskId: id,
      code: task.code ?? '',
      path: 'direct',
      target: plan.decision.target,
      dedupKey: key,
      reason: 'ok',
      ok: true,
      deliveryState: sent.state,
      noteId: plan.note.id,
    })
    await flushEvents()
    return {
      ok: true,
      path: 'direct',
      reason: 'ok',
      noteId: plan.note.id,
      deliveryState: sent.state,
      fallbackCount: out.fallbackCount,
    }
  }

  /* 直投失败：区分「什么都没发出去」与「部分注入」。 */
  if (sent.injected === true) {
    /* 框架已注入、正文没发出去 ⇒ 消息可能已经进了目标会话。
       回落补发 = 双派，违反「回落是换目标不是加目标」⇒ 不回落，记 uncertain。 */
    const out = await mutateThread(store, id, (found, thread) => {
      const delivery = thread.deliveries.find(item => item && item.token === plan.token)
      if (delivery !== undefined) {
        delivery.ok = false
        delivery.reason = 'R5'
        delivery.deliveryState = 'uncertain'
        delivery.detail = sent.reason ?? 'followup failed'
      }
      const note = thread.notes.find(item => item && item.id === plan.note.id)
      if (note !== undefined) note.deliveryState = 'uncertain'
      return { write: true, fallbackCount: thread.binding?.fallback?.fallbackCount ?? 0 }
    })
    emitEvent('thread/delivered', {
      taskId: id,
      code: task.code ?? '',
      path: 'direct',
      target: plan.decision.target,
      dedupKey: key,
      reason: 'R5',
      ok: false,
      deliveryState: 'uncertain',
    })
    await flushEvents()
    return {
      ok: false,
      path: 'direct',
      reason: 'R5',
      deliveryState: 'uncertain',
      detail: sent.reason ?? 'followup failed',
      noteId: plan.note.id,
      fallbackCount: out.fallbackCount,
    }
  }

  /* 什么都没发出去：会话取不到（已死）= R4；inject 抛错 = R5。允许回落。 */
  const failureReason = sent.reason === 'no agent' ? 'R4' : 'R5'
  await mutateThread(store, id, (found, thread) => {
    const delivery = thread.deliveries.find(item => item && item.token === plan.token)
    if (delivery !== undefined) {
      delivery.ok = false
      delivery.reason = failureReason
      delivery.deliveryState = 'failed'
    }
    return { write: true }
  })
  return await deliverViaRouter({
    store,
    id,
    dispatcher,
    body,
    dedupKey: key,
    reason: failureReason,
    live,
    now,
    timeoutMs,
    code: task.code ?? '',
  })
}

/** 编号展开：给一串 msg#/spill#，展开成按时间排的条目链。 */
export function resolveThreadIds(task, ids = []) {
  const thread = threadOf(task)
  const { chain } = resolveChain(thread, ids)
  return { chain }
}

/** 文件名/目录名的字符白名单：只留 A-Za-z0-9 . _ -，其余一律换下划线。 */
function safeKey(raw, max = 80) {
  const value = String(raw ?? '').trim().replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '_')
  return value === '' ? 'thread' : value.slice(0, max)
}

/** 溢出：把若干条笔记的摘要写成一个文件，编号 s<key>#<seq>。
 *  落盘位置在用户目录（~/.dsh/dsh-studio-threads/…），**不落进卡的 worktree**
 *  （返工 F8：原来落在 worktree/docs/threads 下会污染工作树）。
 */
export async function spillThread({
  store,
  taskId,
  ids = [],
  budget = 4000,
  now = nowMs(),
  home = os.homedir(),
} = {}) {
  const id = text(taskId, 64)
  const task = store.snapshot().tasks.find(item => item.id === id)
  if (task === undefined) throw new Error(`no task ${id}`)
  /* 阶段 1：在 mutate 内算计划 + 分配编号 + 写占位记录（并发安全）。 */
  const phase = await mutateThread(store, id, (found, thread) => {
    const plan = spillPlan(thread, ids, budget)
    if (plan.ok !== true) {
      throw new Error(`budget exceeded: ${plan.used}/${plan.budget}`)
    }
    const allocated = nextNoteId(thread, 'spill')
    thread.nextSeq = allocated.nextSeq
    const key = safeKey(thread.threadKey || thread.binding?.threadKey || 'thread')
    const fileName = `${safeKey(allocated.id)}.md`
    const relative = path.join('.dsh', 'dsh-studio-threads', key, fileName).split(path.sep).join('/')
    const file = path.join(home, ...relative.split('/'))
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
    thread.spills = [...thread.spills, {
      id: allocated.id,
      at: now,
      file: relative,
      covers: plan.covers,
      budget: plan.budget,
      used: plan.used,
    }]
    return { write: true, allocated, relative, file, body }
  })
  /* 阶段 2：写盘（mutate 之外）。失败就把占位记录撤掉，不留「有记录没文件」的假账。 */
  try {
    await mkdir(path.dirname(phase.file), { recursive: true })
    await writeFile(phase.file, phase.body, 'utf8')
  } catch (error) {
    await mutateThread(store, id, (found, thread) => {
      thread.spills = thread.spills.filter(item => item && item.id !== phase.allocated.id)
      return { write: true }
    })
    throw error
  }
  emitEvent('thread/spilled', {
    taskId: id,
    code: task.code ?? '',
    spillId: phase.allocated.id,
    file: phase.relative,
    covers: phase.covers ?? [],
  })
  await flushEvents()
  return {
    ok: true,
    spillId: phase.allocated.id,
    file: phase.relative,
    covers: phase.covers ?? [],
    used: phase.used ?? 0,
    budget: phase.budget ?? budget,
  }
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

/**
 * 从一行 JSON 里认出「一条用户/助手消息」；认不出就返回 null。
 *
 * 真实 v4 transcript 的形状是：
 *   { type: 'user/message' | 'assistant/message', seq, time,
 *     data: { id, role, content: [{ type: 'text', text }], source } }
 * 早期形状（{ role, content, at }）仍然认，两种都能用。
 */
export function messageFromLine(line) {
  let obj = null
  try { obj = JSON.parse(line) } catch { return null }
  if (obj === null || typeof obj !== 'object') return null
  const type = String(obj.type ?? '')
  if (type === 'user/message' || type === 'assistant/message') {
    const data = obj.data !== null && typeof obj.data === 'object' ? obj.data : {}
    const role = String(data.role ?? '')
    if (role !== 'user' && role !== 'assistant') return null
    const body = extractText(data.content)
    if (body === '') return null
    return {
      id: text(data.id, 200),
      role,
      at: timestampOf(obj.time ?? obj.at ?? obj.timestamp ?? data.time ?? 0),
      text: body,
    }
  }
  const role = String(obj.role ?? obj.message?.role ?? '')
  if (role !== 'user' && role !== 'assistant') return null
  const body = extractText(obj.content ?? obj.message?.content)
  if (body === '') return null
  return {
    id: text(obj.id ?? obj.message?.id ?? '', 200),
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
    buffer = await readFile(file)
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
 *
 * 锚点按**消息 id 精确匹配**（返工 F1）：原来按「最近时间戳」猜，
 * 全部消息 at=0 时会错锚到第一条、把全文当锚点返回。现在：
 *   · 笔记上没有 messageId ⇒ 直接判失败（不猜）
 *   · transcript 里找不到这个 id ⇒ 判失败（不猜）
 */
export async function recallThread({ store, taskId, anchorId = '', window = 3, cwd = '', home = os.homedir() } = {}) {
  const id = text(taskId, 64)
  const task = store.snapshot().tasks.find(item => item.id === id)
  if (task === undefined) throw new Error(`no task ${id}`)
  const thread = threadOf(task)
  const anchor = text(anchorId, 160)
  const note = thread.notes.find(item => item && item.id === anchor)
  if (note === undefined) throw new Error(`unknown anchor ${anchor}`)
  const messageId = text(note.messageId, 200)
  if (messageId === '') {
    return { ok: false, reason: 'no message id recorded', anchor: note.id, summary: note.summary }
  }
  const sessionId = text(note.sessionId, 160) || text(thread.binding?.sessionId, 160)
  const transcript = await readTranscript({
    sessionId,
    cwd: text(cwd, 400) || text(task.worktree?.path, 400) || process.cwd(),
    home,
  })
  if (transcript.ok !== true) {
    return { ok: false, reason: transcript.reason, anchor: note.id, summary: note.summary }
  }
  const messages = transcript.messages
  if (messages.length === 0) {
    return { ok: false, reason: 'no messages in transcript', anchor: note.id, summary: note.summary }
  }
  const best = messages.findIndex(item => item.id === messageId)
  if (best < 0) {
    return { ok: false, reason: 'anchor not found in transcript', anchor: note.id, summary: note.summary }
  }
  const from = Math.max(0, best - window)
  const to = Math.min(messages.length - 1, best + window)
  return {
    ok: true,
    anchor: {
      id: note.id,
      messageId,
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
