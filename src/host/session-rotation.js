/* 派单会话换代（issue #243 ①）。
 *
 * 问题：一个 (卡, 专家) 一辈子复用同一个会话目录，没有轮转、没有体积上限、没有换代。
 * 真机案例：studio-t-52fd0b5f-architect 跑了 13 天 / 126 轮 / 189 万 token，
 * 压缩要回放的前缀比模型窗口还长，8 次尝试 8 次 400 —— 会话彻底救不回来，只能人删目录。
 *
 * 现在的做法：**记忆的载体是卡，不是会话**。压不动时把这一棒的印记收回（status 清空 → 下一轮重派），
 * 代际 +1，下一个会话 id 变成 `studio-<卡>-<专家>-g<N>`；老会话目录原样保留（审计用）。
 * 新会话的开场上下文本来就由卡生成（handoff + 交付物 + 最近评论），所以换代不丢结论。
 */

/** 这一棒的代际：0 = 第一代（老命名，无后缀），1 = `-g1`。
 *  存在**卡上**（`task.sessionGeneration`）而不是 dispatch 印记里：markDispatch 每次都用新对象
 *  覆盖印记，放里面会被清掉（换代一次就退回老会话）。 */
export function generationOf(task) {
  const value = Number(task?.sessionGeneration ?? task?.dispatch?.generation)
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0
}

/** 会话 id：第 N 代（N ≥ 1）加 `-gN` 后缀，第一代保持原样（老会话仍能被认出）。 */
export function sessionIdFor(task, expertId) {
  const base = `studio-${String(task?.id ?? '')}-${String(expertId ?? '')}`
  const generation = generationOf(task)
  return generation > 0 ? `${base}-g${generation}` : base
}

/**
 * 压不动就换代：收回本列印记（status 清空 → tick 会重派）、代际 +1、写一条历史。
 * 返回新的代际（0 表示没这条卡）。
 */
export async function markRotation(store, taskId, failure, by = '系统') {
  const reason = String(failure?.error ?? failure?.code ?? '上下文压不动')
  let generation = 0
  await store.mutate(state => {
    const task = state.tasks.find(item => item.id === String(taskId ?? ''))
    if (task === undefined) return
    const dispatch = task.dispatch !== null && typeof task.dispatch === 'object' ? task.dispatch : {}
    generation = generationOf(task) + 1
    const previous = String(dispatch.sessionId ?? '')
    task.sessionGeneration = generation
    task.dispatch = { ...dispatch, status: '', state: 'stopped', sessionId: '', rotate: true, at: Date.now() }
    task.history = [...(task.history ?? []), {
      at: Date.now(),
      by,
      status: task.status,
      note: `下轮换会话：${reason}${previous === '' ? '' : `（老会话 ${previous} 保留）`}`,
    }]
    task.updatedAt = Date.now()
  })
  return generation
}
