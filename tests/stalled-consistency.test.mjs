// 停摆口径一致性：工作台 KPI（/dashboard）与看板（/state 的 task.stalled）必须是同一个数，
// 否则会出现「KPI 说停摆 1 张、点进看板一张都没有」（2026-12-01 真机）。
import assert from 'node:assert/strict'
import test from 'node:test'

import { configureExecutor } from '../src/host/executor.js'
import { isStalled } from '../src/host/dispatch-state.js'
import { configureInsightsRoutes, handleInsightsRoute } from '../src/host/routes/insights.js'

configureExecutor({
  dispatcher: { status: () => ({ running: [], stopped: [], failed: [] }) },
  activeRunCount: () => 0,
  runLog: () => ({}),
  healthReport: () => ({ ok: true, items: [] }),
})

const now = Date.now()
/** 派单印记还挂在「开发中」、会话早没了 —— 就是停摆的形状。 */
const stalledTask = {
  id: 't-1', code: 'DEV-001', title: '停摆的卡', status: 'dev', type: 'dev',
  createdAt: now - 3600_000, updatedAt: now - 60_000, dueAt: 0, blocked: null,
  dispatch: { status: 'dev', state: 'running', sessionId: 'session-dead', at: now - 600_000 },
  history: [], cases: [], checklist: [], artifacts: [],
}
const idleTask = { ...stalledTask, id: 't-2', code: 'DEV-002', dispatch: { status: 'dev', state: 'stopped', sessionId: 's', at: now } }

const storeWith = tasks => ({
  snapshot: () => ({ tasks, config: { experts: [] }, requirements: [], experts: [], releases: [], revision: 1, updatedAt: now }),
  readSide: async () => null,
})

test('工作台 KPI 的停摆数 = 看板筛选（task.stalled）的张数', async () => {
  let sent = null
  configureInsightsRoutes({
    sendJson: (res, status, body) => { sent = body },
    stalledCtx: () => ({ isLive: () => false }),
  })
  await handleInsightsRoute({ method: 'GET', route: '/dashboard', req: {}, res: {}, store: storeWith([stalledTask, idleTask]), url: new URL('http://x/') })
  const ctx = { isLive: () => false }
  const forBoard = [stalledTask, idleTask].filter(task => isStalled(task, ctx)).length
  assert.equal(forBoard, 1, '停摆的只有第一张（stopped 是人主动停的，不算）')
  assert.equal(sent?.dashboard?.risks?.stalled, forBoard, 'KPI 必须与看板同数')
  assert.equal(sent?.dashboard?.list?.stalled?.length, forBoard, '清单条数也要一致')
})
