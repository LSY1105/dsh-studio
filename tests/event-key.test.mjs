// 事件幂等键（eventKey）：同一个键再次建卡返回既有卡，而不是新建一张。
// 卡：DEV-002 / REQ-2026-002（req-7b92eb）功能点 p8「C2 Studio 侧幂等建卡」；
// 口径来源：REQ-2026-001 p1《事件信封 v1 与物化规则 v1 ＋ 落地实施方案 v2》§4.10 研发开工包 C2。
//
// 为什么要这一层：信封去重算出来的 dedupKey 在重试时必须落到同一张卡上，
// 否则一次重试就在看板上多出一张重复卡，评审和测试都得再跑一遍。
// 口径：eventKey = 信封 dedupKey（主键 = 原型内容哈希；时间窗桶只是「同哈希同窗内合并」的附加维度）。
//
// 三层判据（缺一层就会出现「纯函数全绿、接口根本没接线」的真空绿）：
//   ① 纯函数口径：sanitizeEventKey / findTaskByEventKey
//   ② 源码接线守卫：函数写了但没接到建卡路径上 ⇒ 必须红
//   ③ 真 HTTP 端到端：自己起插件（临时 DSH_HOME + 假 ctx + http.Server），打真 /studio-api 接口
//
// 测试名带 ASCII 标签（unit[U1..U4] / integration[I1..I3]）：看板用例要按层挑单条跑，
// 而 Windows 的 shell 用例走 cmd.exe，命令行里带中文/竖线会被 cmd 当语法截断（cmd-args.js）。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after, before } from 'node:test'

import { EVENT_KEY_MAX, findTaskByEventKey, sanitizeEventKey } from '../src/host/event-key.js'

/* ── 一、纯函数口径 ──────────────────────────────────────────────────── */

test('unit[U1] sanitizeEventKey：只认字符串/数字，别的形态一律当作没有键', () => {
  assert.equal(sanitizeEventKey(undefined), '')
  assert.equal(sanitizeEventKey(null), '')
  assert.equal(sanitizeEventKey(''), '')
  assert.equal(sanitizeEventKey('   '), '')
  assert.equal(sanitizeEventKey({}), '', '对象不参与去重（否则不同对象会撞成同一个键）')
  assert.equal(sanitizeEventKey(['k-1']), '', '数组同上')
  assert.equal(sanitizeEventKey(true), '')
  assert.equal(sanitizeEventKey(123), '123')
})

test('unit[U2] sanitizeEventKey：去控制字符、去首尾空白、超长截断', () => {
  assert.equal(sanitizeEventKey('  k-1  '), 'k-1')
  assert.equal(sanitizeEventKey('a\u0000b\u001fc'), 'abc')
  assert.equal(sanitizeEventKey('x'.repeat(EVENT_KEY_MAX + 50)).length, EVENT_KEY_MAX)
  assert.ok(EVENT_KEY_MAX > 0, '上限必须是正数')
})

test('unit[U3] findTaskByEventKey：命中返回那张卡；空键/旧卡/无匹配都不命中', () => {
  const cards = [{ id: 't-1', eventKey: 'k-1' }, { id: 't-2' }, { id: 't-3', eventKey: 'k-2' }]
  assert.equal(findTaskByEventKey(cards, 'k-1')?.id, 't-1')
  assert.equal(findTaskByEventKey(cards, ' k-1 ')?.id, 't-1', '查的键两边都要归一')
  assert.equal(findTaskByEventKey(cards, 'k-2')?.id, 't-3')
  assert.equal(findTaskByEventKey(cards, ''), null, '空键不参与去重')
  assert.equal(findTaskByEventKey(cards, undefined), null)
  assert.equal(findTaskByEventKey(cards, 'nope'), null)
  assert.equal(findTaskByEventKey([], 'k-1'), null)
  assert.equal(findTaskByEventKey(undefined, 'k-1'), null)
  assert.equal(findTaskByEventKey([{ id: 't-4' }], 'k-1'), null, '旧卡没有 eventKey ⇒ 不参与去重')
  assert.equal(findTaskByEventKey([null, 'x', { id: 't-5', eventKey: 'k-1' }], 'k-1')?.id, 't-5', '脏数据不许把遍历打断')
  /* 卡上存的键也要归一后才比：历史数据（别的入口写进去的）可能带空格/控制字符。 */
  assert.equal(findTaskByEventKey([{ id: 't-6', eventKey: ' k-9 ' }], 'k-9')?.id, 't-6', '卡上的键也要归一后才比')
})

/* ── 二、源码接线守卫（函数写了没接上也必须红） ───────────────────────── */

test('unit[U4] 接线守卫：建卡路径真的用上了 eventKey', () => {
  const index = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  assert.match(index, /import \{ findTaskByEventKey, sanitizeEventKey \} from '\.\/src\/host\/event-key\.js'/, 'index.js 要引入事件键模块')
  assert.match(index, /eventKey: sanitizeEventKey\(input\.eventKey\)/, '卡上要落归一后的键')
  assert.match(index, /if \(findTaskByEventKey\(state\.tasks, task\.eventKey\) === null\) state\.tasks\.unshift\(task\)/, '同键必须不新建')
  assert.match(index, /return findTaskByEventKey\(store\.snapshot\(\)\.tasks, task\.eventKey\) \?\? task/, '重复建卡要返回既有那张')
  const tools = readFileSync(new URL('../src/host/tools.js', import.meta.url), 'utf8')
  assert.match(tools, /eventKey: \{ type: 'string'/, '工具参数白名单里要有 eventKey')
})

/* ── 三、进程内真 HTTP：同键建两次只出一张卡 ─────────────────────────── */

const home = mkdtempSync(join(tmpdir(), 'dsh-event-key-'))
process.env.DSH_HOME = home
let server
let base
let requirementId = ''
const disposers = []

const api = async (path, body) => {
  const init = body === undefined
    ? { method: 'GET', headers: { 'x-studio-user': 'event-key-test' } }
    : { method: 'POST', headers: { 'x-studio-user': 'event-key-test', 'content-type': 'application/json' }, body: JSON.stringify(body) }
  const response = await fetch(base + path, init)
  let payload = {}
  try { payload = await response.json() } catch {}
  return { status: response.status, body: payload }
}
const createCard = async payload => api('/task/create', payload)
const allCards = async () => (await api('/state')).body?.state?.tasks ?? []

before(async () => {
  const handlers = []
  /* 假 ctx：只提供 index.js apply 需要的钩子，绝不碰 ~/.dsh 活库（DSH_HOME 已指向临时目录）。 */
  const ctx = {
    tools: { register: () => () => {} },
    systemPrompt: { section: () => () => {} },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose) },
    inject(deps, cb) {
      if (deps.includes('webServer')) {
        cb({ webServer: { register(route) { handlers.push(route); return () => {} } } })
      } else if (deps.includes('agents')) {
        try {
          cb({
            on: () => () => {},
            sessionController: {},
            workspaceRegistry: { list: () => [] },
            permissionPresets: {},
            agentDefaultModel: { currentSelection: () => undefined },
            sessionProjections: {},
          })
        } catch { /* 派单器起不来不影响建卡判据 */ }
      }
      return () => {}
    },
    get() { return undefined },
    provide() {},
    log() {},
  }
  const mod = await import('../index.js')
  mod.apply(ctx)
  assert.ok(handlers.length > 0 && typeof handlers[0]?.handler === 'function', '没拿到 /studio-api 路由处理器')
  server = createServer((req, res) => handlers[0].handler(req, res))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}/studio-api`
  const requirement = await api('/requirement/save', { title: '事件幂等键验证' })
  assert.equal(requirement.status, 200, '建需求失败：' + JSON.stringify(requirement.body).slice(0, 300))
  requirementId = requirement.body.requirement.id
  assert.ok(requirementId !== '', '需求 id 拿到了')
})

after(async () => {
  if (server !== undefined) await new Promise(resolve => server.close(resolve))
  for (const dispose of disposers.reverse()) { try { dispose() } catch {} }
  try { rmSync(home, { recursive: true, force: true }) } catch {}
})

test('integration[I1] 真 HTTP：同一个 eventKey 建两次 ⇒ 同一张卡，看板上不多一张（a1）', async () => {
  const key = 'dedup-alpha'
  const first = await createCard({ title: '幂等建卡（第一次）', requirementId, type: 'dev', role: 'dev', eventKey: key })
  assert.equal(first.status, 200, JSON.stringify(first.body).slice(0, 300))
  const second = await createCard({ title: '幂等建卡（重试）', requirementId, type: 'dev', role: 'dev', eventKey: key })
  assert.equal(second.status, 200)
  assert.equal(second.body.task.id, first.body.task.id, '同键 ⇒ 同一张卡')
  assert.equal(second.body.task.title, '幂等建卡（第一次）', '返回的是既有那张，不是新那张')
  const cards = await allCards()
  assert.equal(cards.filter(card => card.eventKey === key).length, 1, '同键只落一张卡')
})

test('integration[I2] 真 HTTP：卡上落 eventKey 字段，下发的 /state 里能看见（a2）', async () => {
  const key = 'dedup-beta'
  const res = await createCard({ title: '幂等建卡（落键）', requirementId, type: 'dev', role: 'dev', eventKey: key })
  assert.equal(res.status, 200, JSON.stringify(res.body).slice(0, 300))
  assert.equal(res.body.task.eventKey, key, '建卡回执里带 eventKey')
  const card = (await allCards()).find(item => item.id === res.body.task.id)
  assert.ok(card !== undefined, '卡在库里')
  assert.equal(card.eventKey, key, '/state 下发的卡上也有 eventKey')
})

test('integration[I3] 真 HTTP 负控：换了 eventKey ⇒ 另一张卡；不传 eventKey ⇒ 旧路径照旧新建（a3）', async () => {
  const one = await createCard({ title: '负控一', requirementId, type: 'dev', role: 'dev', eventKey: 'dedup-gamma' })
  const two = await createCard({ title: '负控二', requirementId, type: 'dev', role: 'dev', eventKey: 'dedup-delta' })
  assert.equal(one.status, 200)
  assert.equal(two.status, 200)
  assert.notEqual(one.body.task.id, two.body.task.id, '不同键 ⇒ 不同卡')
  const plainA = await createCard({ title: '没带键一', requirementId, type: 'dev', role: 'dev' })
  const plainB = await createCard({ title: '没带键二', requirementId, type: 'dev', role: 'dev' })
  assert.equal(plainA.status, 200)
  assert.notEqual(plainA.body.task.id, plainB.body.task.id, '不传键 ⇒ 照旧每次新建（旧路径不变）')
  assert.equal(plainA.body.task.eventKey, '', '没带键时卡上的键是空串')
})
