// 卡 ↔ 会话线程绑定的纯逻辑。
//
// 为什么单独一个模块：绑定准入、投递路由、编号、溢出这些判定如果写在路由里，
// 就只能靠真机点一次才能验。这里全部写成纯函数（无 IO、无 Date.now 依赖），
// IO 在 thread-delivery.js，判定在这里，两边都能单独跑用例。
//
// 口径（与设计稿 §3、§4 一致，评审硬口径不得放宽）：
//   · 准入：卡存在 / 卡不在终态 / 派单已推进（dispatch.state==='done' && advanced===true）
//     / 会话活着 / 绑定不冲突（replace 才允许换绑）。
//   · 投递路径：direct（绑着的会话活着）→ router（回落，见 §4 的 R1–R8）。
//   · 幂等：同一个 dedupKey 已经成功投递过 ⇒ 返回 duplicate，**不再写 deliveries**。
//   · 连续失败 ≥3 次 ⇒ 解绑（state='failed'），后续一律回 ROUTER。
//   · 直投成功 ⇒ 回落计数归零。

export const MAX_SUBSCRIBERS = 10
/** v1 只允许 1 个 active 订阅者（稿 §11 未决①）：多订阅者**显式拒绝**，不静默取第一个。 */
export const MAX_ACTIVE_SUBSCRIBERS = 1
export const MAX_NOTES = 200
export const MAX_SPILLS = 50
export const MAX_DELIVERIES = 50
export const FALLBACK_LIMIT = 3
export const MAX_SUMMARY = 120

const BINDING_STATES = ['active', 'released', 'failed', 'stale']
/* 稿 §3 的三类：worker（被派单干活的会话）/ router（回落会话）/ human（人手动绑的会话）。 */
const BINDING_KINDS = ['worker', 'router', 'human']
const SUBSCRIBER_STATES = ['active', 'stale', 'released']

function text(value, max) {
  if (value === undefined || value === null) return ''
  return String(value).trim().slice(0, max)
}

function nonNegInt(value, fallback = 0) {
  return Number.isInteger(value) && value >= 0 ? value : fallback
}

/** 订阅者：一条线程上可以有多个会话，但角色要认得出。 */
export function sanitizeSubscriber(raw, now = 0) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const state = SUBSCRIBER_STATES.includes(source.state) ? source.state : 'active'
  return {
    sessionId: text(source.sessionId, 160),
    role: text(source.role, 60),
    subscribedAt: nonNegInt(source.subscribedAt, now),
    lastSeenAt: nonNegInt(source.lastSeenAt, now),
    state,
  }
}

/**
 * 绑定对象的完整形状。ctx 提供默认值（卡号、线程键、当前时间），
 * 这样调用方只要给残缺的输入也能得到一份合法绑定，不会半路炸。
 */
export function sanitizeThreadBinding(raw, ctx = {}) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const cardId = text(source.cardId, 64) || text(ctx.cardId, 64)
  const cardCode = text(source.cardCode, 64) || text(ctx.cardCode, 64)
  const threadKey = text(source.threadKey, 96) || text(ctx.threadKey, 96) || cardCode || cardId
  const kind = BINDING_KINDS.includes(source.bindingKind) ? source.bindingKind
    : BINDING_KINDS.includes(ctx.bindingKind) ? ctx.bindingKind : 'worker'
  /* 状态非法/缺失 ⇒ 保守落 'stale'（稿 §3）：拿不明状态去直投是危险的，
     stale 会走回落（R3），不会把消息投给一个不知道还活不活着的会话。 */
  const state = BINDING_STATES.includes(source.state) ? source.state : 'stale'
  const subscribers = (Array.isArray(source.subscribers) ? source.subscribers : [])
    .slice(0, MAX_SUBSCRIBERS)
    .map(item => sanitizeSubscriber(item, nonNegInt(ctx.now, 0)))
    .filter(item => item.sessionId !== '')
  const fallbackRaw = source.fallback && typeof source.fallback === 'object' ? source.fallback : {}
  return {
    cardId,
    cardCode,
    threadKey,
    sessionId: text(source.sessionId, 160),
    boundAt: nonNegInt(source.boundAt, nonNegInt(ctx.now, 0)),
    boundBy: text(source.boundBy, 60),
    bindingKind: kind,
    state,
    subscribers,
    fallback: {
      routerSessionId: text(fallbackRaw.routerSessionId, 160),
      lastFallbackAt: nonNegInt(fallbackRaw.lastFallbackAt, 0),
      fallbackCount: nonNegInt(fallbackRaw.fallbackCount, 0),
    },
  }
}

/**
 * 绑定准入判定。返回 {ok, reason, binding?, idempotent?}。
 * reason 用固定短码，路由层再翻成 400 的文案。
 */
export function bindDecision({
  task,
  sessionId = '',
  replace = false,
  live = () => false,
  now = 0,
  by = '',
  role = '',
  routerSessionId = '',
  bindingKind = 'worker',
} = {}) {
  if (task === undefined || task === null || typeof task !== 'object') {
    return { ok: false, reason: 'no task' }
  }
  if (String(task.status ?? '') === 'done') {
    return { ok: false, reason: 'task is done' }
  }
  const dispatch = task.dispatch && typeof task.dispatch === 'object' ? task.dispatch : {}
  const target = text(sessionId, 160) || text(dispatch.sessionId, 160)
  if (target === '') {
    return { ok: false, reason: 'no session id' }
  }
  const thread = task.thread && typeof task.thread === 'object' ? task.thread : {}
  const existing = sanitizeThreadBinding(thread.binding, {
    cardId: text(task.id, 64),
    cardCode: text(task.code, 64),
    threadKey: text(thread.threadKey, 96) || text(task.code, 64) || text(task.id, 64),
    now,
  })
  /* 幂等层：同一张卡 + 同一个会话已经绑着 ⇒ 原样返回，不重写 boundAt/boundBy。 */
  const activeSubscribers = existing.subscribers.filter(item => item.state === 'active')
  if (existing.state === 'active' && existing.sessionId === target && activeSubscribers.length <= MAX_ACTIVE_SUBSCRIBERS) {
    return { ok: true, idempotent: true, binding: existing, reason: 'idempotent' }
  }
  if (String(dispatch.state ?? '') !== 'done' || dispatch.advanced !== true) {
    return {
      ok: false,
      reason: 'dispatch not advanced',
      dispatch: { state: String(dispatch.state ?? ''), advanced: dispatch.advanced === true },
    }
  }
  const dispatchSession = text(dispatch.sessionId, 160)
  if (dispatchSession !== '' && live(dispatchSession) !== true) {
    return { ok: false, reason: 'dispatch session is not live' }
  }
  if (live(target) !== true) {
    return { ok: false, reason: 'session is not live' }
  }
  if (existing.state === 'active' && existing.sessionId !== '' && replace !== true) {
    return { ok: false, reason: 'binding conflict', binding: existing }
  }
  /* v1 只允许 1 个 active 订阅者：已有活跃订阅者又没让换绑 ⇒ 显式拒绝，
     不静默把新的塞进 subscribers 里。 */
  if (activeSubscribers.length >= MAX_ACTIVE_SUBSCRIBERS && replace !== true) {
    return {
      ok: false,
      reason: 'too many subscribers',
      detail: `v1 只允许 ${MAX_ACTIVE_SUBSCRIBERS} 个 active 订阅者；要换绑请显式 replace`,
      binding: existing,
    }
  }
  const binding = sanitizeThreadBinding({
    cardId: text(task.id, 64),
    cardCode: text(task.code, 64) || existing.cardCode,
    threadKey: text(thread.threadKey, 96) || existing.threadKey,
    sessionId: target,
    boundAt: now,
    boundBy: by,
    bindingKind,
    state: 'active',
    subscribers: [{
      sessionId: target,
      role: role || text(task.expert, 60),
      subscribedAt: now,
      lastSeenAt: now,
      state: 'active',
    }],
    fallback: {
      routerSessionId: routerSessionId || existing.fallback.routerSessionId,
      lastFallbackAt: 0,
      fallbackCount: 0,
    },
  }, { now })
  return { ok: true, idempotent: false, binding, reason: 'ok' }
}

/** 绑定状态迁移：解绑 / 标失效 / 失败。 */
export function transitionBinding(binding, event, now = 0) {
  const current = sanitizeThreadBinding(binding, { now })
  if (event === 'release') {
    current.state = 'released'
    current.sessionId = ''
    current.subscribers = current.subscribers.map(item => ({ ...item, state: 'released', lastSeenAt: now }))
    return { binding: current, changed: true, note: 'released' }
  }
  if (event === 'stale') {
    current.state = 'stale'
    current.subscribers = current.subscribers.map(item => ({ ...item, state: 'stale', lastSeenAt: now }))
    return { binding: current, changed: true, note: 'stale' }
  }
  if (event === 'fail') {
    current.state = 'failed'
    current.sessionId = ''
    current.subscribers = current.subscribers.map(item => ({ ...item, state: 'stale', lastSeenAt: now }))
    return { binding: current, changed: true, note: 'failed' }
  }
  return { binding: current, changed: false, note: 'noop' }
}

/**
 * 投递路径判定。R1–R8 的含义：
 *   R1 查不到卡（没有线程键）      R2 查不到绑定 / 没有活着的订阅者
 *   R3 绑定已解绑                    R4 绑着的会话死了
 *   R5 投递报错（发送侧失败）        R6 重复投递（同 dedupKey 已成功）
 *   R7 订阅者角色不对                R8 连续失败 ≥3 次（解绑后回 ROUTER）
 */
export function decideDelivery({
  binding = null,
  threadKey = '',
  dedupKey = '',
  requiredRole = '',
  live = () => false,
  delivered = [],
} = {}) {
  const key = text(threadKey, 96)
  if (key === '') {
    return { path: 'router', reason: 'R1', target: 'ROUTER', countsAsFailure: false }
  }
  const bound = binding === null || binding === undefined ? null : sanitizeThreadBinding(binding, {})
  /* 状态先判：解绑 / 失败 / 失效的绑定一律 R3，别退化成 R2。 */
  if (bound !== null && bound.state !== 'active') {
    return { path: 'router', reason: 'R3', target: 'ROUTER', countsAsFailure: false }
  }
  if (bound === null || bound.sessionId === '') {
    return { path: 'router', reason: 'R2', target: 'ROUTER', countsAsFailure: false }
  }
  if (dedupKey !== '') {
    const seen = (Array.isArray(delivered) ? delivered : [])
      .find(item => item && item.dedupKey === dedupKey && item.ok === true)
    if (seen !== undefined) {
      return { path: 'duplicate', reason: 'R6', target: text(seen.target, 160), noteId: text(seen.noteId, 160), countsAsFailure: false }
    }
  }
  const subscriber = bound.subscribers.find(item => item.state === 'active')
  if (subscriber === undefined) {
    return { path: 'router', reason: 'R2', target: 'ROUTER', countsAsFailure: false }
  }
  /* v1 只允许 1 个 active 订阅者：多于一个 ⇒ 显式回 ROUTER 并说明，
     **不静默取第一个**（否则同一条消息会投给谁取决于数组顺序）。 */
  if (bound.subscribers.filter(item => item.state === 'active').length > MAX_ACTIVE_SUBSCRIBERS) {
    return {
      path: 'router',
      reason: 'R2',
      detail: 'multiple active subscribers',
      target: 'ROUTER',
      countsAsFailure: false,
    }
  }
  if (requiredRole !== '' && subscriber.role !== requiredRole) {
    return { path: 'router', reason: 'R7', target: 'ROUTER', countsAsFailure: false }
  }
  if (live(subscriber.sessionId) !== true) {
    return { path: 'router', reason: 'R4', target: 'ROUTER', countsAsFailure: false, deadSession: subscriber.sessionId }
  }
  return { path: 'direct', reason: 'ok', target: subscriber.sessionId, countsAsFailure: false }
}

/** 下一个编号：msg# m<key>#<seq>，spill# s<key>#<seq>。seq 单调递增，不回填。 */
export function nextNoteId(thread, kind = 'msg') {
  const source = thread && typeof thread === 'object' ? thread : {}
  const key = text(source.threadKey, 96)
    || text(source.binding?.threadKey, 96)
    || text(source.cardCode, 64)
    || 'thread'
  const seq = Number.isInteger(source.nextSeq) && source.nextSeq >= 1 ? source.nextSeq : 1
  const prefix = kind === 'spill' ? 's' : 'm'
  return { id: `${prefix}${key}#${seq}`, seq, nextSeq: seq + 1 }
}

/**
 * 编号链展开：给一串编号，展开成按时间排的条目链。
 * spill# 会把它覆盖的 msg# 一并带出来（溢出的内容在文件里，但索引要能顺着走）。
 */
export function resolveChain(thread, ids = []) {
  const source = thread && typeof thread === 'object' ? thread : {}
  const notes = Array.isArray(source.notes) ? source.notes : []
  const spills = Array.isArray(source.spills) ? source.spills : []
  const chain = []
  const seen = new Set()
  const push = entry => {
    if (entry === null || entry === undefined || seen.has(entry.id)) return
    seen.add(entry.id)
    chain.push(entry)
  }
  for (const raw of Array.isArray(ids) ? ids : []) {
    const id = text(raw, 160)
    if (id === '') continue
    const note = notes.find(item => item && item.id === id)
    if (note !== undefined) {
      push({ id: note.id, kind: 'msg', at: nonNegInt(note.at, 0), summary: text(note.summary, MAX_SUMMARY) })
      continue
    }
    const spill = spills.find(item => item && item.id === id)
    if (spill !== undefined) {
      push({ id: spill.id, kind: 'spill', at: nonNegInt(spill.at, 0), file: text(spill.file, 400) })
      for (const covered of Array.isArray(spill.covers) ? spill.covers : []) {
        const inner = notes.find(item => item && item.id === covered)
        if (inner !== undefined) {
          push({ id: inner.id, kind: 'msg', at: nonNegInt(inner.at, 0), summary: text(inner.summary, MAX_SUMMARY) })
        }
      }
      continue
    }
    push({ id, kind: 'unknown', at: 0, summary: '未收录的编号' })
  }
  chain.sort((a, b) => a.at - b.at || String(a.id).localeCompare(String(b.id)))
  return { chain }
}

/**
 * 溢出计划：把若干条笔记的摘要打包成一个文件（spill）。
 * 预算不够就明确报错，不做部分交付。
 */
export function spillPlan(thread, ids = [], budget = 4000) {
  const source = thread && typeof thread === 'object' ? thread : {}
  const notes = Array.isArray(source.notes) ? source.notes : []
  const covers = []
  const summaries = []
  let used = 0
  for (const raw of Array.isArray(ids) ? ids : []) {
    const id = text(raw, 160)
    const note = notes.find(item => item && item.id === id)
    if (note === undefined) continue
    const summary = text(note.summary, MAX_SUMMARY)
    const cost = summary.length + 8
    if (used + cost > budget) {
      return { ok: false, reason: 'budget exceeded', budget, used, covers, summaries }
    }
    used += cost
    covers.push(note.id)
    summaries.push({ id: note.id, summary })
  }
  return { ok: true, reason: 'ok', budget, used, covers, summaries }
}
