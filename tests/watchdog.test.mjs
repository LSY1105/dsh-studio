// p5 watchdog：巡检判定的单测（纯函数层）。
// 口径来自定案 d-v1 + 强制修订 v1.1；负控与主用例一一对应。
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { SecretStore, StudioStore } from '../src/host/store.js'
import { scanWatchdog } from '../src/host/watchdog-run.js'
import {
  alreadyIntervened,
  appendWatchdogLedger,
  bindingCasOk,
  classifyTask,
  detectRecovery,
  isWorkerBinding,
  sanitizeWatchdog,
  sanitizeWatchdogLedger,
  staleKey,
  WATCHDOG_BLOCK_PREFIX,
} from '../src/host/watchdog.js'

const NOW = 1_800_000_000_000
const CFG = sanitizeWatchdog({
  enabled: true,
  intervalMs: 1000,
  launchGraceMs: 30_000,
  zeroProgressWindowMs: 1_800_000,
  zeroProgressRounds: 3,
  offDutyConfirmRounds: 2,
  timeoutMs: 0,
})

const runningTask = { id: 't-1', status: 'dev', dispatch: { state: 'running', at: NOW - 600_000, sessionId: 's-1' } }
const workerBinding = { state: 'active', sessionId: 's-1', boundAt: 'b-1', bindingKind: 'worker' }
const humanBinding = { state: 'active', sessionId: 's-1', boundAt: 'b-1', bindingKind: 'human' }

test('watchdog: 配置清洗 —— 默认关闭、阈值钳位', () => {
  const cfg = sanitizeWatchdog({ enabled: 'yes', intervalMs: 5, zeroProgressRounds: 999, timeoutMs: -1 })
  assert.equal(cfg.enabled, false, '只有显式 true 才开')
  assert.equal(cfg.intervalMs, 1000)
  assert.equal(cfg.zeroProgressRounds, 100)
  assert.equal(cfg.timeoutMs, 0)
  assert.equal(sanitizeWatchdog({ enabled: true }).enabled, true)
})

test('watchdog: K1 掉线 —— 第一轮只观察，第二轮才介入（双周期确认）', () => {
  const first = classifyTask(runningTask, { now: NOW, live: false, binding: workerBinding, deadRounds: 1 }, CFG)
  const off1 = first.findings.find(item => item.kind === 'off-duty')
  assert.equal(off1.level, 'warn')
  assert.equal(off1.action, 'none')

  const second = classifyTask(runningTask, { now: NOW, live: false, binding: workerBinding, deadRounds: 2 }, CFG)
  const off2 = second.findings.find(item => item.kind === 'off-duty')
  assert.equal(off2.level, 'error')
  assert.equal(off2.action, 'stale')
  assert.equal(off2.key, `stale:t-1:s-1:b-1`, '幂等键用 sessionId + boundAt（修订 A2）')
  assert.ok(!off2.key.includes('updatedAt'), '幂等键不含不存在的 binding.updatedAt')
})

test('watchdog: K1 负控 —— 启动宽限内不判掉线', () => {
  const task = { id: 't-2', status: 'dev', dispatch: { state: 'running', at: NOW - 5_000, sessionId: 's-2' } }
  const result = classifyTask(task, { now: NOW, live: false, binding: workerBinding, deadRounds: 5 }, CFG)
  const off = result.findings.find(item => item.kind === 'off-duty')
  assert.equal(off.level, 'info')
  assert.equal(off.action, 'none')
})

test('watchdog: K1 负控 —— 活会话即使很久没更新也不接管', () => {
  const task = { id: 't-3', status: 'dev', dispatch: { state: 'running', at: NOW - 7_200_000, sessionId: 's-3' } }
  const result = classifyTask(task, { now: NOW, live: true, binding: workerBinding, deadRounds: 0, progressAt: NOW }, CFG)
  assert.equal(result.findings.some(item => item.kind === 'off-duty'), false)
  assert.equal(result.findings.some(item => item.kind === 'progress'), true)
})

test('watchdog: 第 6 闸 —— 人工绑定永不接管（修订 A1 用 bindingKind）', () => {
  const result = classifyTask(runningTask, { now: NOW, live: false, binding: humanBinding, deadRounds: 3 }, CFG)
  const off = result.findings.find(item => item.kind === 'off-duty')
  assert.equal(off.action, 'none')
  assert.equal(isWorkerBinding(humanBinding), false)
  assert.equal(isWorkerBinding(workerBinding), true)
  assert.equal(isWorkerBinding({ kind: 'worker' }), false, '全仓没有 binding.kind 这个字段')
})

test('watchdog: K3 超时 —— v1 不启用处置，但照样出 info 记录', () => {
  const result = classifyTask(runningTask, { now: NOW, live: true, progressAt: NOW }, CFG)
  const timeout = result.findings.find(item => item.kind === 'timeout')
  assert.equal(timeout.level, 'info')
  assert.equal(timeout.action, 'none')
})

test('watchdog: K4 无进展 —— 连续轮数够了才建议挂阻塞', () => {
  const warn = classifyTask(runningTask, { now: NOW, live: true, progressAt: NOW - 3_600_000, noProgressRounds: 1 }, CFG)
  const np1 = warn.findings.find(item => item.kind === 'no-progress')
  assert.equal(np1.level, 'warn')
  assert.equal(np1.action, 'none')

  const bad = classifyTask(runningTask, { now: NOW, live: true, progressAt: NOW - 3_600_000, noProgressRounds: 3 }, CFG)
  const np3 = bad.findings.find(item => item.kind === 'no-progress')
  assert.equal(np3.level, 'error')
  assert.equal(np3.action, 'block')
})

test('watchdog: CAS —— state / sessionId / boundAt 三者都要一致', () => {
  assert.equal(bindingCasOk(workerBinding, { sessionId: 's-1', boundAt: 'b-1' }), true)
  assert.equal(bindingCasOk({ ...workerBinding, state: 'stale' }, { sessionId: 's-1', boundAt: 'b-1' }), false)
  assert.equal(bindingCasOk({ ...workerBinding, sessionId: 's-2' }, { sessionId: 's-1', boundAt: 'b-1' }), false)
  assert.equal(bindingCasOk({ ...workerBinding, boundAt: 'b-2' }, { sessionId: 's-1', boundAt: 'b-1' }), false)
})

test('watchdog: 幂等 —— 同一个 key 介入过就不再介入（不看 changed）', () => {
  const key = staleKey('t-1', workerBinding)
  const ledger = appendWatchdogLedger(null, [{ taskId: 't-1', kind: 'off-duty', level: 'error', action: 'stale', key }]).ledger
  assert.equal(alreadyIntervened(ledger, key), true)
  assert.equal(alreadyIntervened(ledger, staleKey('t-2', workerBinding)), false)
})

test('watchdog: 账本 —— seq 单调、只留最近 cap 条', () => {
  const first = appendWatchdogLedger(null, [{ taskId: 'a', action: 'none' }, { taskId: 'b', action: 'none' }])
  assert.deepEqual(first.stamped.map(item => item.seq), [1, 2])
  const second = appendWatchdogLedger(first.ledger, [{ taskId: 'c', action: 'none' }])
  assert.equal(second.ledger.seq, 3)
  const capped = appendWatchdogLedger(second.ledger, [{ taskId: 'd', action: 'none' }], 3)
  assert.equal(capped.ledger.events.length, 3)
  assert.equal(sanitizeWatchdogLedger(null).events.length, 0)
})

test('watchdog: 恢复 —— 只解除看门狗自己挂的阻塞，且要「活着 + 有进展」', () => {
  const blocked = { blocked: { by: '系统', at: NOW, reason: `${WATCHDOG_BLOCK_PREFIX}连续 3 轮没有进展，已停下等人处理` } }
  const fresh = { live: true, progressAt: NOW - 1000, now: NOW, windowMs: 1_800_000 }
  assert.equal(detectRecovery(blocked, fresh) !== null, true)
  assert.equal(detectRecovery(blocked, { ...fresh, live: false }), null)
  assert.equal(detectRecovery(blocked, { ...fresh, progressAt: NOW - 3_600_000 }), null, '活着但没进展不算恢复')
  assert.equal(detectRecovery({ blocked: { by: '系统', reason: '别人挂的阻塞' } }, fresh), null)
})

test('watchdog: 巡检执行侧 —— 关闭时零写；开启时只挂阻塞、不推进列', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-studio-watchdog-'))
  let store
  try {
    store = new StudioStore(join(dir, 'dsh-studio.json'), {
      dbFile: join(dir, 'dsh-studio.db'),
      secrets: new SecretStore(join(dir, '.secrets.json')),
    })
    await store.ready
    await store.mutate(state => {
      state.config.watchdog = { enabled: false }
      state.tasks.push({ id: 't-off', title: '关着的卡', status: 'dev', blocked: null, blockedReason: '', history: [], comments: [], checklist: [], cases: [], artifacts: [], tags: [], dispatch: { state: 'running', at: Date.now() - 600_000, sessionId: 's-off' } })
    })

    const off = await scanWatchdog(store, { isLive: () => false })
    assert.equal(off.skipped, 'disabled')
    assert.equal(off.writes, 0)
    assert.equal((await store.readSide('watchdog-ledger').catch(() => null)), null, '关闭时不写账本')

    await store.mutate(state => {
      state.config.watchdog = { enabled: true, intervalMs: 1000, zeroProgressWindowMs: 1000, zeroProgressRounds: 1 }
      state.tasks[0].updatedAt = Date.now() - 3_600_000
      state.tasks[0].history = [{ at: Date.now() - 3_600_000, by: '系统', note: '很久以前' }]
    })
    const on = await scanWatchdog(store, { now: Date.now(), isLive: () => true })
    assert.equal(on.ok, true)
    const task = store.snapshot().tasks[0]
    assert.equal(task.status, 'dev', '不推进列')
    assert.equal(task.blocked.by, '系统', '只挂阻塞')
    assert.ok(String(task.blocked.reason).startsWith(WATCHDOG_BLOCK_PREFIX))
    assert.ok(!/子卡|人工签字|AI 签字|准出/.test(task.blocked.reason), '阻塞理由不得命中条件型阻塞的关键词')
    const ledger = sanitizeWatchdogLedger(await store.readSide('watchdog-ledger'))
    assert.ok(ledger.events.length > 0, '介入有账本记录')
  } finally {
    try { store?.db?.close?.() } catch { /* already closed */ }
    await rm(dir, { recursive: true, force: true })
  }
})

test('watchdog: stale 写入 —— 走 p2 的 task.thread.binding，CAS 不符不写、人工绑定不接管', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-studio-watchdog-stale-'))
  let store
  try {
    store = new StudioStore(join(dir, 'dsh-studio.json'), {
      dbFile: join(dir, 'dsh-studio.db'),
      secrets: new SecretStore(join(dir, '.secrets.json')),
    })
    await store.ready
    const binding = {
      cardId: 't-stale',
      cardCode: 'DEV-009',
      threadKey: 'thread-1',
      sessionId: 's-dead',
      boundAt: 1700000000000,
      boundBy: 'dev',
      bindingKind: 'worker',
      state: 'active',
      subscribers: [],
      fallback: { routerSessionId: '', lastFallbackAt: 0, fallbackCount: 0 },
    }
    await store.mutate(state => {
      state.config.watchdog = { enabled: true, intervalMs: 1000, launchGraceMs: 1000, offDutyConfirmRounds: 1 }
      state.tasks.push({
        id: 't-stale',
        title: '派单印记说在跑的卡',
        status: 'dev',
        blocked: null,
        blockedReason: '',
        history: [],
        comments: [],
        checklist: [],
        cases: [],
        artifacts: [],
        tags: [],
        updatedAt: Date.now() - 600_000,
        dispatch: { state: 'running', at: Date.now() - 600_000, sessionId: 's-dead' },
        thread: { binding },
      })
    })

    // 会话已不在（isLive=false）、已过启动宽限、连续 1 轮就确认 ⇒ 走 stale 分支。
    const out = await scanWatchdog(store, { now: Date.now(), isLive: () => false })
    assert.equal(out.ok, true)
    const after = store.snapshot().tasks[0]
    assert.equal(after.thread.binding.state, 'stale', 'worker 绑定应被标 stale')
    assert.ok(after.history.some(row => String(row.note ?? '').startsWith('watchdog：')), '标 stale 要留历史行')

    // 负控：CAS 不符（读到的是旧快照、库里已被改过）⇒ 丢弃不写。
    const dir2 = await mkdtemp(join(tmpdir(), 'dsh-studio-watchdog-cas-'))
    let store2
    try {
      store2 = new StudioStore(join(dir2, 'dsh-studio.json'), {
        dbFile: join(dir2, 'dsh-studio.db'),
        secrets: new SecretStore(join(dir2, '.secrets.json')),
      })
      await store2.ready
      await store2.mutate(state => {
        state.config.watchdog = { enabled: true, intervalMs: 1000, launchGraceMs: 1000, offDutyConfirmRounds: 1 }
        state.tasks.push({
          id: 't-cas',
          title: 'CAS 不符的卡',
          status: 'dev',
          blocked: null,
          blockedReason: '',
          history: [],
          comments: [],
          checklist: [],
          cases: [],
          artifacts: [],
          tags: [],
          updatedAt: Date.now() - 600_000,
          dispatch: { state: 'running', at: Date.now() - 600_000, sessionId: 's-dead' },
          thread: { binding: { ...binding, cardId: 't-cas', boundAt: 1700000009999 } },
        })
      })
      // 注入一个「读到的是旧快照」的读法：boundAt 与库里现值不一致 ⇒ 写前 CAS 必须拦下。
      const out2 = await scanWatchdog(store2, {
        now: Date.now(),
        isLive: () => false,
        getBinding: () => ({ ...binding, cardId: 't-cas', boundAt: 1700000000000 }),
      })
      const task2 = store2.snapshot().tasks[0]
      assert.equal(task2.thread.binding.state, 'active', 'CAS 不符必须不写')
      const staleFinding = out2.findings.find(item => item.kind === 'off-duty' && item.level === 'error')
      assert.equal(staleFinding?.action, 'cas-mismatch')
    } finally {
      try { store2?.db?.close?.() } catch { /* already closed */ }
      await rm(dir2, { recursive: true, force: true })
    }

    // 负控：人工绑定永不接管。
    const dir3 = await mkdtemp(join(tmpdir(), 'dsh-studio-watchdog-human-'))
    let store3
    try {
      store3 = new StudioStore(join(dir3, 'dsh-studio.json'), {
        dbFile: join(dir3, 'dsh-studio.db'),
        secrets: new SecretStore(join(dir3, '.secrets.json')),
      })
      await store3.ready
      await store3.mutate(state => {
        state.config.watchdog = { enabled: true, intervalMs: 1000, launchGraceMs: 1000, offDutyConfirmRounds: 1 }
        state.tasks.push({
          id: 't-human',
          title: '人工绑定的卡',
          status: 'dev',
          blocked: null,
          blockedReason: '',
          history: [],
          comments: [],
          checklist: [],
          cases: [],
          artifacts: [],
          tags: [],
          updatedAt: Date.now() - 600_000,
          dispatch: { state: 'running', at: Date.now() - 600_000, sessionId: 's-dead' },
          thread: { binding: { ...binding, cardId: 't-human', bindingKind: 'human' } },
        })
      })
      const out3 = await scanWatchdog(store3, { now: Date.now(), isLive: () => false })
      assert.equal(store3.snapshot().tasks[0].thread.binding.state, 'active', '人工绑定不得被接管')
      assert.equal(out3.findings.some(item => item.action === 'stale'), false)
    } finally {
      try { store3?.db?.close?.() } catch { /* already closed */ }
      await rm(dir3, { recursive: true, force: true })
    }
  } finally {
    try { store?.db?.close?.() } catch { /* already closed */ }
    await rm(dir, { recursive: true, force: true })
  }
})
