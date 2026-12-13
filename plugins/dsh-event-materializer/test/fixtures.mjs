// 测试夹具：两个真实形状的信封（单次事件族 issue / 重复事件族 schedule）。
export const SAMPLE = Object.freeze({
  schemaVersion: 1,
  eventId: 'github:owner/repo:issue:42',
  channel: 'github',
  repo: 'owner/repo',
  cause: 'issue',
  subject: 'channel:github repo:owner/repo cause:issue',
  labels: ['bug', 'p1'],
  internalTags: ['triage'],
  actor: 'alice',
  title: '示例事件：登录接口 500',
  payload: { number: 42, state: 'open' },
  sourceRef: 'https://github.com/owner/repo/issues/42',
  occurredAt: '2026-12-11T01:00:00.000Z',
  receivedAt: '2026-12-11T01:00:05.000Z',
  threadKey: 'github:owner/repo#42',
  attempt: 1
})

export function scheduleSample(overrides = {}) {
  return {
    schemaVersion: 1,
    eventId: 'schedule:owner/repo:schedule:E_TIMEOUT:1',
    channel: 'schedule',
    repo: 'owner/repo',
    cause: 'schedule',
    subject: 'channel:schedule repo:owner/repo cause:repo',
    labels: [],
    internalTags: ['nightly'],
    actor: 'ci',
    title: '定时任务失败',
    payload: { errorCode: 'E_TIMEOUT', message: 'timeout' },
    sourceRef: 'schedule://owner/repo/job/nightly',
    occurredAt: '2026-12-11T09:07:00.000Z',
    receivedAt: '2026-12-11T09:07:02.000Z',
    project: 'superagent',
    attempt: 1,
    ...overrides
  }
}
