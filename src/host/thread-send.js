// 线程消息的发送通道（中性框架 + 可判定的送达状态）。
//
// 为什么单独一个模块：
//   1. 派单框架不能用于线程消息。dispatcher.deliver（dispatcher.js:1724-1742）注入的是
//      「【需求&任务工作空间派单】…完成后必须调用 studio_task_comment…studio_task_update…
//      推进下一列」——订阅者会话收到后会当成派单去改卡片。线程消息是事件/通知，
//      必须是中性框架。
//   2. 送达要能判定。dispatcher.deliver 里 inject/followup 都没 await，
//      「调用过」不等于「送达」。这里 await followup（有界），
//      并把结果分成 sent / queued / failed 三态，由投递记录落库。
//   3. dispatcher.js 贴着 2000 行上限（仓库契约 tests/repo.test.mjs 会拦），
//      所以不在那儿加方法，另起一个模块。
//
// 状态口径（写进 deliveries[].deliveryState）：
//   sent    —— followup 的 promise 已 resolve，宿主已受理这一轮。
//   queued  —— followup 已提交但有界时间内没回执（宿主仍在处理）：**只能说「已入队」**，
//              不能说「已送达」。
//   failed  —— inject 抛错（什么都没发出去）或 followup 明确失败。
//              其中 inject 成功、followup 失败的算「部分注入」（injected=true）：
//              消息可能已经进了目标会话，**不许再投一次**（回落补发 = 双派）。

/** 线程消息的中性框架：明确「不是派单工单」，避免订阅者会话误当成工单去改看板。 */
export const THREAD_FRAME = '【需求&任务工作空间 · 线程消息】下面是一条线程消息（事件/通知），'
  + '不是看板派单任务：除非正文明确要求，否则不要写卡片评论、不要推进卡片状态、不要改代码。'

/** 消息 id：和 DSH transcript 里 user/message 的 data.id 同形，锚点回读按它精确匹配。 */
export function threadMessageId(sessionId, stamp = Date.now()) {
  return `studio:${String(sessionId ?? '')}:${stamp}:body`
}

/**
 * 往一个会话投一条线程消息。
 *
 * @param {{agent?: object, sessionId?: string, body?: string, messageId?: string, timeoutMs?: number}} options
 * @returns {Promise<{id: string, state: 'sent'|'queued'|'failed', injected: boolean, reason?: string}>}
 */
export async function sendThreadMessage({
  agent = undefined,
  sessionId = '',
  body = '',
  messageId = '',
  timeoutMs = 1500,
} = {}) {
  const stamp = Date.now()
  const id = String(messageId ?? '') !== '' ? String(messageId) : threadMessageId(sessionId, stamp)
  if (agent === undefined || agent === null) {
    return { id, state: 'failed', injected: false, reason: 'no agent' }
  }
  /* 注入中性框架（不是派单框架）。 */
  try {
    if (typeof agent.inject === 'function') {
      agent.inject({
        id: `studio:${String(sessionId ?? '')}:${stamp}:frame`,
        role: 'user',
        content: [{ type: 'text', text: THREAD_FRAME }],
        source: { kind: 'user' },
      })
    }
  } catch {
    /* inject 抛错 ⇒ 什么都没发出去 ⇒ 可以回落。 */
    return { id, state: 'failed', injected: false, reason: 'inject failed' }
  }
  let promise
  try {
    if (typeof agent.followup !== 'function') {
      /* 没有 followup 的桩（老测试的 agent 形状）：按已受理处理。 */
      return { id, state: 'sent', injected: true }
    }
    promise = agent.followup({
      id,
      role: 'user',
      content: [{ type: 'text', text: String(body ?? '') }],
      source: { kind: 'user' },
    })
  } catch {
    /* 框架已注入、正文没发出去：**不能算送达**，也不能当作「什么都没发生」——
       目标会话可能已经看到框架，所以标部分注入，不许回落补发。 */
    return { id, state: 'failed', injected: true, reason: 'followup failed' }
  }
  if (promise === undefined || promise === null || typeof promise.then !== 'function') {
    return { id, state: 'sent', injected: true }
  }
  /* 有 promise：有界等待。回执没来只能说「已入队」，不能说「已送达」。 */
  let timer = null
  const timeout = new Promise(settle => {
    timer = setTimeout(() => settle('queued'), Math.max(1, Number(timeoutMs) || 1500))
  })
  try {
    const outcome = await Promise.race([
      promise.then(() => 'sent', () => 'failed'),
      timeout,
    ])
    return { id, state: outcome, injected: true }
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}
