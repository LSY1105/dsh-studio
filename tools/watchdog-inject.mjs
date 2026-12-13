/* p5 watchdog 故障注入探针：在临时 StudioStore + 假 dispatcher 上跑出
 * 「异常 → 介入 → 恢复」的完整可查记录，并跑负控 N1–N6。
 *
 * 不碰生产库、不启动 dsh、不发真实通知。
 * 输出：报告 JSON（stdout）+ tmp/watchdog-inject-report.json（留证）。
 * 退出码：0 = 全部断言为 true；非 0 = 有断言不成立（报告里有 false 项）。
 */
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { flushEvents } from '../src/host/events.js'
import { SecretStore, StudioStore } from '../src/host/store.js'
import { scanWatchdog } from '../src/host/watchdog-run.js'
import { WATCHDOG_LEDGER_KEY } from '../src/host/watchdog.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPORT_PATH = join(HERE, '..', 'tmp', 'watchdog-inject-report.json')

const assertions = []
const check = (name, value) => {
  assertions.push({ name, ok: value === true })
  return value === true
}

const NOW = Date.now()
const CFG = {
  enabled: true,
  intervalMs: 1000,
  launchGraceMs: 30_000,
  zeroProgressWindowMs: 60_000,
  zeroProgressRounds: 1,
  offDutyConfirmRounds: 2,
  timeoutMs: 0,
  maxLedger: 200,
  notifyEnabled: true,
}

/** 假绑定存储：p2 的 thread-binding 模块不在本树，这里用同形状的假实现（含 CAS）。 */
function makeBindingStore() {
  const bindings = new Map()
  const transitions = []
  return {
    bindings,
    transitions,
    set(taskId, binding) { bindings.set(taskId, { ...binding }) },
    get(taskId) { return bindings.get(taskId) ?? null },
    async setBindingStale(taskId, binding, key) {
      const current = bindings.get(taskId) ?? null
      const same = current !== null
        && String(current.state) === 'active'
        && String(current.sessionId) === String(binding.sessionId)
        && String(current.boundAt) === String(binding.boundAt)
      if (!same) return { ok: false, reason: `CAS 不符：state=${current?.state} sessionId=${current?.sessionId} boundAt=${current?.boundAt}` }
      const next = { ...current, state: 'stale' }
      bindings.set(taskId, next)
      transitions.push({ taskId, key, at: NOW })
      return { ok: true, binding: next }
    },
  }
}

function makeTask(id, extra = {}) {
  return {
    id,
    title: `注入卡 ${id}`,
    status: 'dev',
    role: 'dev',
    priority: 'normal',
    blocked: null,
    blockedReason: '',
    checklist: [],
    comments: [],
    history: [],
    cases: [],
    artifacts: [],
    updatedAt: NOW - 600_000,
    dispatch: { state: 'running', at: NOW - 600_000, sessionId: `s-${id}` },
    ...extra,
  }
}

async function makeStore(dir, name, tasks, cfg) {
  const store = new StudioStore(join(dir, `${name}.json`), {
    dbFile: join(dir, `${name}.db`),
    secrets: new SecretStore(join(dir, `${name}.secrets.json`)),
  })
  await store.ready
  await store.mutate(state => {
    state.config.watchdog = cfg
    state.tasks = tasks
  })
  return store
}

const dir = await mkdtemp(join(tmpdir(), 'dsh-studio-watchdog-inject-'))
const report = { at: new Date().toISOString(), assertions, scenarios: {}, notes: [] }

try {
  /* ---------- 主链：掉线 → 标 stale；无进展 → 挂阻塞 → 恢复 ---------- */
  const bindingStore = makeBindingStore()
  const live = new Set(['s-t-block', 's-t-stale-live'])
  const notified = []

  const mainTasks = [
    makeTask('t-stale'),
    makeTask('t-block', { updatedAt: NOW - 3_600_000, history: [{ at: NOW - 3_600_000, by: '系统', note: '很久以前' }] }),
    makeTask('t-human'),
    makeTask('t-grace', { dispatch: { state: 'running', at: NOW - 5_000, sessionId: 's-t-grace' } }),
    makeTask('t-cas'),
    makeTask('t-stale-live', { updatedAt: NOW }),
  ]
  bindingStore.set('t-stale', { state: 'active', sessionId: 's-t-stale', boundAt: 'b-1', bindingKind: 'worker' })
  bindingStore.set('t-human', { state: 'active', sessionId: 's-t-human', boundAt: 'b-2', bindingKind: 'human' })
  bindingStore.set('t-grace', { state: 'active', sessionId: 's-t-grace', boundAt: 'b-3', bindingKind: 'worker' })
  bindingStore.set('t-cas', { state: 'active', sessionId: 's-t-cas', boundAt: 'b-4', bindingKind: 'worker' })
  bindingStore.set('t-stale-live', { state: 'stale', sessionId: 's-t-stale-live', boundAt: 'b-5', bindingKind: 'worker' })

  const store = await makeStore(dir, 'main', mainTasks, CFG)
  const deps = {
    now: NOW,
    isLive: id => live.has(id),
    getBinding: id => bindingStore.get(id),
    setBindingStale: (id, binding, key) => {
      if (id === 't-cas') return Promise.resolve({ ok: false, reason: '模拟 CAS 不符（绑定已被别人改动）' })
      return bindingStore.setBindingStale(id, binding, key)
    },
    notify: text => { notified.push(text) },
  }

  /* N4：enabled=false 零写 */
  await store.mutate(state => { state.config.watchdog = { ...CFG, enabled: false } })
  const off = await scanWatchdog(store, deps)
  check('N4 enabled=false 时跳过巡检（skipped=disabled）', off.skipped === 'disabled')
  check('N4 enabled=false 时零写（writes=0）', off.writes === 0)
  check('N4 enabled=false 时账本为空', (await store.readSide(WATCHDOG_LEDGER_KEY).catch(() => null)) === null)
  await store.mutate(state => { state.config.watchdog = CFG })

  /* 第 1 轮：双周期确认的第一轮（只观察） */
  const scan1 = await scanWatchdog(store, { ...deps, force: true })
  const staleOff1 = scan1.findings.find(item => item.taskId === 't-stale' && item.kind === 'off-duty')
  check('A1 第 1 轮掉线只观察（warn，不介入）', staleOff1?.level === 'warn' && staleOff1?.action === 'none')
  check('A1 第 1 轮没有标 stale 的写入', bindingStore.transitions.length === 0)
  const graceOff = scan1.findings.find(item => item.taskId === 't-grace' && item.kind === 'off-duty')
  check('N2 启动宽限（30s）内不判掉线（info）', graceOff?.level === 'info' && graceOff?.action === 'none')
  const humanOff = scan1.findings.find(item => item.taskId === 't-human' && item.kind === 'off-duty')
  check('N-人工 人工绑定不接管（warn，动作不是 stale）', humanOff !== undefined && humanOff.action !== 'stale')

  /* 第 2 轮：连续两轮判死 ⇒ 介入 */
  const scan2 = await scanWatchdog(store, { ...deps, force: true, now: NOW + 2000 })
  const staleOff2 = scan2.findings.find(item => item.taskId === 't-stale' && item.kind === 'off-duty' && item.action === 'stale')
  check('A2 第 2 轮介入：标 stale', staleOff2 !== undefined)
  check('A2 幂等键格式 stale:<taskId>:<sessionId>:<boundAt>', staleOff2?.key === 'stale:t-stale:s-t-stale:b-1')
  check('A2 绑定状态已改为 stale', bindingStore.get('t-stale').state === 'stale')
  const casFinding = scan2.findings.find(item => item.taskId === 't-cas' && item.kind === 'off-duty')
  check('N5 CAS 不符 ⇒ 丢弃不写（action=cas-mismatch）', casFinding?.action === 'cas-mismatch')
  check('N5 CAS 不符时绑定保持 active', bindingStore.get('t-cas').state === 'active')
  const staleLiveFinding = scan2.findings.find(item => item.taskId === 't-stale-live' && item.kind === 'off-duty')
  check('N6 stale 且 live=true ⇒ 不接管（不写 stale）', staleLiveFinding === undefined || staleLiveFinding.action !== 'stale')
  check('N6 stale 且 live=true ⇒ 绑定不被自动复活', bindingStore.get('t-stale-live').state === 'stale')

  /* 第 3 轮：重复巡检只 1 条介入（幂等） */
  const scan3 = await scanWatchdog(store, { ...deps, force: true, now: NOW + 4000 })
  const dedup = scan3.findings.find(item => item.taskId === 't-stale' && item.action === 'dedup')
  check('N3 重复巡检不再重复介入（dedup）', dedup !== undefined)
  check('N3 标 stale 的写入仍然只有 1 次', bindingStore.transitions.length === 1)

  /* 无进展 ⇒ 挂阻塞（只停不前进） */
  const blockedTask = store.snapshot().tasks.find(item => item.id === 't-block')
  check('A2 无进展 ⇒ 卡被挂阻塞（by=系统）', blockedTask?.blocked?.by === '系统')
  check('A2 挂阻塞不推进列（status 仍为 dev）', blockedTask?.status === 'dev')
  check('A2 阻塞理由带账本 seq（可对账）', /账本 seq \d+/.test(String(blockedTask?.blockedReason ?? '')))
  check('C3 阻塞理由不含条件型阻塞关键词', !/子卡|人工签字|AI 签字|准出/.test(String(blockedTask?.blockedReason ?? '')))

  /* 恢复：会话恢复且重新有进展 ⇒ 解除 */
  await store.mutate(state => {
    const found = state.tasks.find(item => item.id === 't-block')
    found.updatedAt = NOW + 6000
    found.history = [...(found.history ?? []), { at: NOW + 6000, by: '系统', note: '又跑起来了' }]
  })
  const scan4 = await scanWatchdog(store, { ...deps, force: true, now: NOW + 6500 })
  const recovered = scan4.findings.find(item => item.taskId === 't-block' && item.kind === 'recovered')
  check('A3 恢复：会话恢复且有进展 ⇒ 解除阻塞', recovered !== undefined)
  const recoveredTask = store.snapshot().tasks.find(item => item.id === 't-block')
  check('A3 恢复后卡不再挂阻塞', recoveredTask?.blocked === null)

  await flushEvents()

  /* 账本与事件账本 */
  const ledger = await store.readSide(WATCHDOG_LEDGER_KEY)
  check('A2 账本有记录', Array.isArray(ledger?.events) && ledger.events.length > 0)
  const seqs = (ledger?.events ?? []).map(item => item.seq)
  check('A2 账本 seq 连续（无跳号）', seqs.every((value, index) => index === 0 || value === seqs[index - 1] + 1))
  const eventLedger = await store.readSide('event-ledger')
  const types = (eventLedger?.events ?? []).map(item => item.type)
  check('A2 事件账本含 watchdog/off-duty', types.includes('watchdog/off-duty'))
  check('A2 事件账本含 watchdog/intervened', types.includes('watchdog/intervened'))
  check('A3 事件账本含 watchdog/recovered', types.includes('watchdog/recovered'))

  const history = recoveredTask?.history ?? []
  const watchdogLines = history.filter(item => String(item.note ?? '').startsWith('watchdog：'))
  check('A3 卡 history 有看门狗介入/恢复记录（≥2 行，带 seq）', watchdogLines.length >= 2 && watchdogLines.every(item => /账本 seq \d+/.test(String(item.note))))

  report.scenarios.main = {
    scan1: scan1.findings.map(item => ({ taskId: item.taskId, kind: item.kind, level: item.level, action: item.action })),
    scan2: scan2.findings.map(item => ({ taskId: item.taskId, kind: item.kind, level: item.level, action: item.action, key: item.key ?? '' })),
    scan3: scan3.findings.map(item => ({ taskId: item.taskId, kind: item.kind, level: item.level, action: item.action })),
    scan4: scan4.findings.map(item => ({ taskId: item.taskId, kind: item.kind, level: item.level, action: item.action })),
    bindings: Object.fromEntries([...bindingStore.bindings.entries()]),
    transitions: bindingStore.transitions,
    notified,
    ledgerSeqs: seqs,
    eventTypes: types,
    history: history.map(item => ({ at: item.at, by: item.by, note: item.note })),
  }

  /* ---------- 负控 N1：活会话（updatedAt 旧）不接管 ---------- */
  const ctrlStore = await makeStore(dir, 'ctrl', [
    makeTask('t-live', { updatedAt: NOW - 7_200_000, history: [{ at: NOW - 7_200_000, by: '系统', note: '很久以前' }] }),
  ], { ...CFG, zeroProgressWindowMs: 86_400_000 })
  const ctrlLive = new Set(['s-t-live'])
  const ctrlScan = await scanWatchdog(ctrlStore, {
    now: NOW,
    force: true,
    isLive: id => ctrlLive.has(id),
    getBinding: () => ({ state: 'active', sessionId: 's-t-live', boundAt: 'b-x', bindingKind: 'worker' }),
    setBindingStale: async () => ({ ok: false, reason: '不应被调用' }),
    notify: () => {},
  })
  const ctrlOff = ctrlScan.findings.find(item => item.taskId === 't-live' && item.kind === 'off-duty')
  check('N1 活会话（updatedAt 很旧）不判掉线', ctrlOff === undefined)
  check('N1 活会话不产生 stale 介入', ctrlScan.actions.every(item => item.action !== 'stale'))
  check('N1 活会话不产生阻塞', ctrlScan.actions.every(item => item.action !== 'block'))
  report.scenarios.ctrl = {
    findings: ctrlScan.findings.map(item => ({ taskId: item.taskId, kind: item.kind, level: item.level, action: item.action })),
    actions: ctrlScan.actions,
  }

  await flushEvents()
  report.ok = assertions.every(item => item.ok === true)
  report.failed = assertions.filter(item => item.ok !== true)
  await mkdir(dirname(REPORT_PATH), { recursive: true })
  await writeFile(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  console.log(JSON.stringify(report, null, 2))
  process.exitCode = report.ok ? 0 : 1
} catch (error) {
  report.ok = false
  report.error = String(error?.stack ?? error)
  await mkdir(dirname(REPORT_PATH), { recursive: true })
  await writeFile(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  console.error(report.error)
  process.exitCode = 1
} finally {
  await rm(dir, { recursive: true, force: true }).catch(() => {})
}
