/* 派单前的状态纠偏。
 *
 * 2026-12-01 真机：卡停在「开发中」，架构师那一棒写着「方案待评审 · 要求修改」，研发那一棒
 * 「评审要改」，两边互相指向，谁也没动 —— 因为设计闸门只管「推进那一刻」，方案事后被退回时
 * 卡不会自己退回来。这里在每轮派单前兜一次：设计没定案就别让研发在错的前提上开工。
 */
import { designPullBack } from './design.js'

/** 需要退回就改库并返回退回的列名，否则返回 ''。 */
export async function pullBackUnapprovedDesign(store, task, config) {
  const target = designPullBack(config, task)
  if (target === '') return ''
  let moved = ''
  await store.mutate(state => {
    const entry = state.tasks.find(item => item.id === task.id)
    if (entry === undefined || entry.status === target) return
    moved = target
    entry.status = target
    entry.updatedAt = Date.now()
    entry.history = [...(entry.history ?? []), { at: entry.updatedAt, by: '系统', status: target, note: '设计退回：方案没定案，先把方案定案再进开发' }]
  })
  return moved
}
