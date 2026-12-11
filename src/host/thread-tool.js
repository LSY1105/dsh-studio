/**
 * `studio_thread` 工具的定义（卡 ↔ 会话线程绑定）。
 *
 * 为什么单独成文件：tools.js 贴着 2000 行上限（仓库契约会拦），
 * 新工具的定义不该继续往那个文件里堆。口径都在 thread-delivery.js / thread-binding.js 里。
 */
import { defineStudioTool } from './domain.js'
import { bindThread, deliverToThread, recallThread, releaseThread, resolveThreadIds, spillThread } from './thread-delivery.js'

/**
 * @param {{host: () => object, store: object}} deps
 * @returns {object} defineStudioTool 编译后的工具定义
 */
export function threadToolSpec({ host, store }) {
  return defineStudioTool({
    name: 'studio_thread',
    description: '线程绑定：把一张卡绑到一个活的会话上，让后续消息直接投进那个会话。'
      + 'action=bind 绑定（准入：卡不在终态、派单已推进、会话活着、不与现有绑定冲突）；'
      + 'release 解绑；deliver 往绑定的会话投一条消息（同 dedupKey 重复投递会被幂等挡掉）；'
      + 'resolve 展开 msg#/spill# 编号链；spill 把若干条笔记摘要写成溢出文件；'
      + 'recall 从会话 transcript 里回读某条消息的全文。',
    parameters: {
      id: { type: 'string', required: true, description: 'Task id.' },
      action: { type: 'string', required: true, description: 'bind | release | deliver | resolve | spill | recall' },
      sessionId: { type: 'string', description: 'bind: 要绑定的会话 id' },
      body: { type: 'string', description: 'deliver: 要投进会话的正文' },
      dedupKey: { type: 'string', description: 'deliver: 幂等键（同一个键只投一次）' },
      requiredRole: { type: 'string', description: 'deliver: 订阅者角色不对就回 ROUTER' },
      ids: { type: 'array', description: 'resolve/spill: 编号列表（msg# / spill#）' },
      anchorId: { type: 'string', description: 'recall: 锚点编号' },
      budget: { type: 'number', description: 'spill: 摘要预算（字符数），超出就报错不做部分交付' },
      replace: { type: 'boolean', description: 'bind: 允许换绑（默认不换）' },
      role: { type: 'string', description: 'bind: 订阅者角色' },
      routerSessionId: { type: 'string', description: 'bind: 回落会话 id（绑定失效时消息投给它）' },
      by: { type: 'string', description: '谁触发的。' },
    },
    async execute(args) {
      const dispatcher = host().getActiveDispatcher()
      if (dispatcher === undefined) throw new Error('派单引擎还没就绪（刚启动时会有几秒），稍后再试')
      const taskId = String(args.id ?? '')
      const action = String(args.action ?? '')
      const by = String(args.by ?? 'agent').slice(0, 40)
      if (action === 'bind') {
        const out = await bindThread({
          store,
          dispatcher,
          taskId,
          sessionId: String(args.sessionId ?? ''),
          bindingKind: 'human',
          replace: args.replace === true,
          by,
          role: String(args.role ?? ''),
          routerSessionId: String(args.routerSessionId ?? ''),
        })
        return `绑定${out.idempotent === true ? '（幂等，原绑定不变）' : ''}：线程 ${out.binding.threadKey} → 会话 ${out.binding.sessionId}`
      }
      if (action === 'release') {
        const out = await releaseThread({ store, taskId, by })
        return `已解绑线程 ${out.binding.threadKey}`
      }
      if (action === 'deliver') {
        const out = await deliverToThread({
          store,
          dispatcher,
          taskId,
          body: String(args.body ?? ''),
          dedupKey: String(args.dedupKey ?? ''),
          requiredRole: String(args.requiredRole ?? ''),
        })
        if (out.path === 'duplicate') return `重复投递已幂等挡掉（${out.reason}），没有再发`
        if (out.path === 'direct') {
          if (out.deliveryState === 'uncertain') {
            return `消息框架已进会话 ${out.target} 但正文没发出去（${out.detail ?? 'followup failed'}）：`
              + '按「不双派」口径**没有**再投回落会话，请人工确认该会话是否已收到'
          }
          return `已投进会话 ${out.target}（编号 ${out.noteId}，送达状态 ${out.deliveryState ?? 'sent'}）`
        }
        return `没能直投，已回落到 ${out.target}（${out.reason}，连续失败 ${out.fallbackCount} 次，送达状态 ${out.deliveryState ?? 'failed'}）`
      }
      const task = store.snapshot().tasks.find(item => item.id === taskId)
      if (task === undefined) throw new Error(`no task ${taskId}`)
      if (action === 'spill') {
        const out = await spillThread({
          store,
          taskId,
          ids: Array.isArray(args.ids) ? args.ids.map(String) : [],
          budget: Number.isInteger(args.budget) ? args.budget : 4000,
        })
        return `溢出文件 ${out.file}（${out.spillId}，覆盖 ${out.covers.length} 条，用了 ${out.used}/${out.budget}）`
      }
      if (action === 'recall') {
        const out = await recallThread({ store, taskId, anchorId: String(args.anchorId ?? '') })
        if (out.ok !== true) return `回读失败（${out.reason}）：${out.summary ?? ''}`
        return [
          `锚点 ${out.anchor.id}（${out.anchor.role}）全文：`,
          out.anchor.text,
          '窗口：',
          ...out.around.map(item => `- ${item.role}：${item.summary}`),
        ].join('\n')
      }
      const out = resolveThreadIds(task, Array.isArray(args.ids) ? args.ids.map(String) : [])
      if (out.chain.length === 0) return '这些编号还没收录（先投递几条消息再展开）'
      return out.chain.map(item => `${item.id}${item.kind === 'spill' ? `（溢出文件 ${item.file}）` : ''}：${item.summary ?? ''}`).join('\n')
    },
  })
}
