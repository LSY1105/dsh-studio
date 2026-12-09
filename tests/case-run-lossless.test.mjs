// 跑完用例之后，卡上不能留 undefined —— 否则整张卡读不出来。
//
// 现象（2026-12-10 真机，本卡 t-c0f95dd6 撞上）：跑完 6 条用例后
// studio_task_get 直接报 `value is not lossless JSON`，下一棒（评审）读不到卡。
// 宿主校验 walkJsonValue 只拒 undefined / 非有限数 / -0 / 非纯对象原型 / 环状 /
// accessor；/state 是 JSON.stringify 出来的，undefined 被悄悄丢掉，所以**从任何
// 落盘数据里都看不到坏值** —— 只能直接看内存态（这正是本测试做的事）。
//
// 这里用真 StudioStore + 真 http.Server 跑一遍 runTaskCases，再逐字段扫 undefined。
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

/** 宿主 walkJsonValue 的口径（简化版）：把值里所有「不该出现在 JSON 里」的东西揪出来。 */
export function findBadJsonPaths(value, path = '$', out = []) {
  if (value === undefined) { out.push(`${path}=undefined`); return out }
  if (typeof value === 'number') {
    if (Number.isFinite(value) === false) out.push(`${path}=${value}`)
    else if (Object.is(value, -0)) out.push(`${path}=-0`)
    return out
  }
  if (value === null || typeof value !== 'object') return out
  if (Array.isArray(value)) {
    value.forEach((item, index) => findBadJsonPaths(item, `${path}[${index}]`, out))
    return out
  }
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) {
    out.push(`${path}=非纯对象原型(${String(proto)})`)
    return out
  }
  for (const key of Object.keys(value)) findBadJsonPaths(value[key], `${path}.${key}`, out)
  return out
}

test('跑完用例后卡上不留 undefined：否则整张卡读不出来（lossless JSON）', async () => {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"ok":true}')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const { SecretStore, StudioStore } = await import('../src/host/store.js')
  const { configureExecutor, runTaskCases } = await import('../src/host/executor.js')
  configureExecutor(new Proxy({}, { get: () => () => undefined }))
  const dir = mkdtempSync(join(tmpdir(), 'dsh-case-lossless-'))
  const store = new StudioStore(join(dir, 'state.json'), { dbFile: join(dir, 'state.db'), secrets: new SecretStore(join(dir, '.secrets.json')) })
  try {
    await store.ready
    await store.mutate(state => {
      state.config.testing = {
        ...state.config.testing,
        allowHosts: ['127.0.0.1'],
        envs: [{ id: 'e1', name: '本地', baseUrl: `http://127.0.0.1:${port}`, headers: {} }],
        defaultEnv: 'e1',
      }
      state.tasks.push({
        id: 't-l1', code: 'TEST-L1', title: '（自检）跑完用例后卡上不留 undefined', type: 'test', status: 'test', role: 'qa',
        requirementId: '', checklist: [], artifacts: [], comments: [], history: [], blocked: null,
        cases: [{
          id: 'c-l1', title: 'GET 一个真接口', expected: '200', result: 'pending',
          /* 不写 expectContains：缺省就是「不比对正文」，不能拿 undefined 当字面量去匹配 */
          http: { method: 'GET', url: `http://127.0.0.1:${port}/x`, expectStatus: 200 },
        }],
      })
    })
    const result = await runTaskCases(store, 't-l1', { by: '测试' })
    assert.equal(result.run.total, 1, '这条用例要真的被跑到')
    const snapshot = store.snapshot()
    const bad = []
    for (const card of snapshot.tasks) findBadJsonPaths(card, `task(${card.id})`, bad)
    assert.deepEqual(bad, [], `卡上不能有 undefined（宿主 walkJsonValue 会拒，整张卡就读不出来）：${bad.join(' / ')}`)
    const card = snapshot.tasks.find(entry => entry.id === 't-l1')
    assert.equal(typeof card.cases[0].lastRun.preview, 'string', 'lastRun.preview 必须是字符串（sanitizeCaseRun 归一过）')
    assert.equal(card.cases[0].lastRun.ok, true, `这条用例要真的跑通：${card.cases[0].lastRun.error ?? ''}`)
  } finally {
    store.db?.close?.()
    rmSync(dir, { recursive: true, force: true })
    server.close()
  }
})

/* 负控：写一个 undefined 进去，store 必须自己清掉。
   没有这道闸，任何写入方（派单器/用例执行/播报…）留一个 undefined，整张卡就废了，
   而落盘快照里看不出来（JSON.stringify 早把它丢了）——2026-12-10 真机。 */
test('store 写完就把 undefined 清掉：卡永远是「JSON 无损」的', async () => {
  const { SecretStore, StudioStore } = await import('../src/host/store.js')
  const dir = mkdtempSync(join(tmpdir(), 'dsh-lossless-guard-'))
  const store = new StudioStore(join(dir, 'state.json'), { dbFile: join(dir, 'state.db'), secrets: new SecretStore(join(dir, '.secrets.json')) })
  try {
    await store.ready
    await store.mutate(state => {
      state.tasks.push({
        id: 't-l2', title: '（自检）写入方留了 undefined', type: 'dev', status: 'dev', role: 'dev',
        checklist: [], artifacts: [], comments: [], history: [], blocked: null,
        /* 三个典型的坏值：对象上的 undefined、数组里的 undefined、非有限数 */
        dispatch: { status: 'dev', error: undefined, nested: { keep: '好', gone: undefined } },
        tags: ['ok', undefined],
        quality: { exitCode: Number.NaN },
      })
    })
    const card = store.snapshot().tasks.find(entry => entry.id === 't-l2')
    const bad = []
    findBadJsonPaths(card, 'task(t-l2)', bad)
    assert.deepEqual(bad, [], `store 写完必须把坏值清干净：${bad.join(' / ')}`)
    assert.equal('error' in card.dispatch, false, '值为 undefined 的键要被删掉（JSON 落盘本来也会丢）')
    assert.equal('gone' in card.dispatch.nested, false, '嵌套对象里的 undefined 也要清')
    assert.deepEqual(card.tags, ['ok', null], '数组里的 undefined 位置变 null（与 JSON.stringify 一致）')
    assert.equal(card.quality.exitCode, null, '非有限数变 null（与 JSON.stringify 一致）')
    /* 负控：清完之后仍然是 JSON 无损的 —— 这正是宿主 walkJsonValue 的判据 */
    assert.deepEqual(JSON.parse(JSON.stringify(card)), JSON.parse(JSON.stringify(store.snapshot().tasks.find(entry => entry.id === 't-l2'))), '落盘与内存态一致')
  } finally {
    store.db?.close?.()
    rmSync(dir, { recursive: true, force: true })
  }
})
