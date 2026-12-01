// issue #243 ①：会话换代 —— 压不动的会话下一轮换 `-g<N>`，老会话保留，记忆靠卡。
import assert from 'node:assert/strict'
import test from 'node:test'

import { generationOf, markRotation, sessionIdFor } from '../src/host/session-rotation.js'

test('第一代沿用老命名，换代后带 -g<N> 后缀', () => {
  const task = { id: 't-1' }
  assert.equal(sessionIdFor(task, 'architect'), 'studio-t-1-architect')
  assert.equal(sessionIdFor({ ...task, sessionGeneration: 1 }, 'architect'), 'studio-t-1-architect-g1')
  assert.equal(sessionIdFor({ ...task, sessionGeneration: 2 }, 'architect'), 'studio-t-1-architect-g2')
  assert.equal(generationOf(task), 0)
  assert.equal(generationOf({ ...task, sessionGeneration: 3 }), 3)
})

test('markRotation：收回本列印记、代际 +1、写历史，老会话 id 留在历史里', async () => {
  const state = {
    tasks: [{
      id: 't-1', status: 'dev', history: [], updatedAt: 1,
      dispatch: { status: 'dev', state: 'running', sessionId: 'studio-t-1-architect', at: 1, key: 'k' },
    }],
  }
  const store = { mutate: async fn => { fn(state); return state }, snapshot: () => state }
  const generation = await markRotation(store, 't-1', { code: 'compact_over_window', error: '要压缩的那段历史比模型窗口还长' })
  const task = state.tasks[0]
  assert.equal(generation, 1)
  assert.equal(task.sessionGeneration, 1)
  assert.equal(task.dispatch.status, '', '清掉列名，tick 才会重派')
  assert.equal(task.dispatch.state, 'stopped')
  assert.equal(task.dispatch.rotate, true)
  assert.match(task.history.at(-1).note, /下轮换会话/)
  assert.match(task.history.at(-1).note, /studio-t-1-architect/, '老会话 id 要留在历史里')
  assert.equal(sessionIdFor(task, 'architect'), 'studio-t-1-architect-g1', '下一轮用新代际')
})

test('markRotation：卡不存在时返回 0，不抛', async () => {
  const store = { mutate: async () => ({ tasks: [] }) }
  assert.equal(await markRotation(store, 'nope', { code: 'x' }), 0)
})
