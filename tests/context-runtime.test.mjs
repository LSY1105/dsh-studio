// 上下文闸门的执行侧：调用宿主 compaction 的时机、触发词、以及写卡历史。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { compactStoredSession, compactTight, compactionAvailability, dispatcherDeps, healContexts } from '../src/host/context-runtime.js'

const makeCtx = ({ ratio = 0.5, compactionResult = { shadowedTokenCount: 42_000, summary: [{ type: 'text' }] }, compactionThrows = false } = {}) => {
  const calls = []
  const ctx = {
    get: name => {
      if (name === 'tokenMeter') return { contextPressure: () => ({ pressureTokens: Math.round(ratio * 100_000), contextWindow: 100_000 }) }
      if (name === 'compaction') {
        return {
          /* 闸门在 turn 外面调用，只能用 compactNow；compactIfNeeded 会报「no open turn」。 */
          compactNow: async (agentContext, signal) => {
            calls.push({ trigger: 'compactNow', session: agentContext.session?.id, options: agentContext.options, hasSignal: signal !== undefined, hasMaintenance: typeof agentContext.runMaintenance === 'function' })
            if (compactionThrows) throw new Error('boom')
            return compactionResult
          },
        }
      }
      return undefined
    },
    agents: {
      list: () => [
        { session: { id: 'studio-t-1-dev' } },
        { session: { id: 'studio-chat-x' } },
        { session: { id: 'human-session' } },
      ],
    },
  }
  return { ctx, calls }
}

const deps = (ctx, extra = {}) => {
  const notes = []
  const history = []
  return {
    deps: { ctx, note: text => notes.push(text), modelFor: () => ({ provider: 'acme', model: 'flash' }), appendHistory: async (taskId, text) => history.push({ taskId, text }), ...extra },
    notes,
    history,
  }
}

test('压力没到线：不调用宿主压缩', async () => {
  const { ctx, calls } = makeCtx({ ratio: 0.5 })
  const { deps: d } = deps(ctx)
  const result = await compactTight(d, { session: { id: 's1' } }, { taskId: 't-1' })
  assert.equal(result, null)
  assert.equal(calls.length, 0)
})

test('85% 以上用 pressure 触发，并写进卡历史', async () => {
  const { ctx, calls } = makeCtx({ ratio: 0.9 })
  const { deps: d, notes, history } = deps(ctx)
  const result = await compactTight(d, { session: { id: 's1' } }, { taskId: 't-1' })
  assert.ok(result !== null)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].trigger, 'compactNow', '闸门走 compactNow（外面没有 turn）')
  assert.equal(calls[0].hasMaintenance, true, 'compactNow 需要 runMaintenance')
  assert.equal(calls[0].options.provider, 'acme', '要把模型选择传给宿主，实现才压得动')
  assert.match(notes[0], /90%/)
  assert.equal(history.length, 1)
  assert.match(history[0].text, /自动压缩/)
})

test('97% 以上算溢出，用 context-overflow；压缩失败不抛', async () => {
  const { ctx, calls } = makeCtx({ ratio: 1.02 })
  const { deps: d, notes } = deps(ctx)
  await compactTight(d, { session: { id: 's1' } }, undefined)
  assert.equal(calls[0].trigger, 'compactNow')
  assert.match(notes[0] ?? '', /已到窗口上限/)

  const broken = makeCtx({ ratio: 0.99, compactionThrows: true })
  const bundle = deps(broken.ctx)
  const result = await compactTight(bundle.deps, { session: { id: 's2' } }, undefined)
  assert.equal(result.ok, false, '失败返回结构化失败（issue #243：不能只回 null，接口要能说出为什么）')
  assert.equal(result.code, 'compact_failed')
  assert.match(bundle.notes.join(' '), /压缩失败/)
})

test('压出 0 token（等于没压）：不写历史、不报成功', async () => {
  const { ctx } = makeCtx({ ratio: 0.9, compactionResult: { shadowedTokenCount: 0, summary: [] } })
  const { deps: d, history } = deps(ctx)
  const result = await compactTight(d, { session: { id: 's1' } }, { taskId: 't-1' })
  assert.equal(result, null)
  assert.equal(history.length, 0)
})

test('没有 compaction 服务或没有 session：安全跳过（不抛）', async () => {
  const noService = { get: () => undefined }
  const noBackend = await compactTight({ ctx: noService }, { session: { id: 's' } }, undefined)
  assert.equal(noBackend.ok, false)
  assert.equal(noBackend.code, 'no_backend', '没有压缩后端要明说，不能静默')
  const { ctx } = makeCtx()
  assert.equal(await compactTight(deps(ctx).deps, undefined, undefined), null)
  assert.equal(await compactTight(deps(ctx).deps, { session: null }, undefined), null)
})

test('启动自愈：只扫 studio- 会话，且强制用 context-overflow', async () => {
  const { ctx, calls } = makeCtx({ ratio: 0.99 })
  const { deps: d } = deps(ctx)
  const healed = await healContexts(d)
  assert.equal(healed, 2, '两个 studio- 会话被压；人类会话不碰')
  assert.deepEqual(calls.map(call => call.session).sort(), ['studio-chat-x', 'studio-t-1-dev'])
  assert.ok(calls.every(call => call.trigger === 'compactNow'))
})

test('dispatcherDeps：把 ctx / note / modelFor / appendHistory 打包给 runtime', () => {
  const dispatcher = {
    ctx: { marker: true },
    note: text => text,
    modelFor: () => ({ provider: 'p', model: 'm' }),
    appendHistory: async () => {},
  }
  const packed = dispatcherDeps(dispatcher)
  assert.equal(packed.ctx, dispatcher.ctx)
  assert.equal(packed.note('x'), 'x')
  assert.deepEqual(packed.modelFor(), { provider: 'p', model: 'm' })
})

test('派单确实接了三处闸门（挂载后 / 每轮前 / 每轮后）', () => {
  const source = readFileSync(new URL('../src/host/dispatcher.js', import.meta.url), 'utf8')
  assert.match(source, /compactTight\(dispatcherDeps\(this\), handle\?\.agent/, '挂上会话后要过闸门（resume 回来的老会话可能已经满了）')
  assert.match(source, /await compactTight\(dispatcherDeps\(this\), agent, undefined\)/, '每轮 followup 前要过闸门')
  assert.match(source, /compactTight\(dispatcherDeps\(this\), idleAgent, info\)/, '每轮结束后要过闸门')
  assert.match(source, /await this\.healContexts\(\)/, '启动时要自愈已快满的会话')
})
test('启动自愈②：没有活会话时，resume 在推进的卡的会话、压完释放；已完成卡不动', async () => {
  const calls = []
  const resumes = []
  const disposed = []
  const ctx = {
    get: name => {
      if (name === 'tokenMeter') return { contextPressure: () => ({ pressureTokens: 99_000, contextWindow: 100_000 }) }
      if (name === 'compaction') {
        return {
          compactNow: async agentContext => {
            calls.push({ session: agentContext.session?.id, trigger: 'compactNow' })
            return { shadowedTokenCount: 12_000, summary: [{ type: 'text' }] }
          },
        }
      }
      return undefined
    },
    agents: { list: () => [] },
  }
  const deps = {
    ctx,
    store: {
      snapshot: () => ({
        tasks: [
          { id: 't-dev', status: 'dev', dispatch: { sessionId: 'studio-t-dev-dev' } },
          { id: 't-done', status: 'done', dispatch: { sessionId: 'studio-t-done-dev' } },
        ],
      }),
    },
    note: () => {},
    modelFor: () => ({ provider: 'acme', model: 'flash' }),
    resumeSession: async sessionId => {
      resumes.push(sessionId)
      return { agent: { session: { id: sessionId } }, dispose: async () => { disposed.push(sessionId) } }
    },
  }

  const healed = await healContexts(deps)
  assert.equal(healed, 1, '只有「开发中」那张会被压')
  assert.deepEqual(resumes, ['studio-t-dev-dev'], '已完成卡的会话不 resume（省一次模型调用）')
  assert.deepEqual(disposed, ['studio-t-dev-dev'], '压完要释放，别把会话挂在内存里')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].trigger, 'compactNow', '步骤②也走 compactNow')
})

test('启动自愈②：没有 resume 能力时安全跳过', async () => {
  const { healContexts: heal } = await import('../src/host/context-runtime.js')
  const healed = await heal({
    ctx: { get: () => undefined, agents: { list: () => [] } },
    store: { snapshot: () => ({ tasks: [{ id: 't1', status: 'dev', dispatch: { sessionId: 's' } }] }) },
    note: () => {},
  })
  assert.equal(healed, 0)
})
test('手动压历史会话：resume → 压 → 释放，并报出体积变化', async () => {
  const calls = []
  const disposed = []
  const ctx = {
    get: name => {
      if (name === 'tokenMeter') return { contextPressure: () => ({ pressureTokens: 99_000, contextWindow: 100_000 }) }
      if (name === 'compaction') {
        return {
          compactIfNeeded: async (agentContext, trigger) => {
            calls.push({ session: agentContext.session?.id, trigger })
            return { shadowedTokenCount: 88_000, summary: [{ type: 'text' }] }
          },
          /* 手动压缩走 compactNow（宿主允许低于阈值也压） */
          compactNow: async agentContext => {
            calls.push({ session: agentContext.session?.id, trigger: 'manual' })
            return { shadowedTokenCount: 88_000, summary: [{ type: 'text' }] }
          },
        }
      }
      return undefined
    },
  }
  const result = await compactStoredSession({
    ctx,
    note: () => {},
    modelFor: () => ({ provider: 'acme', model: 'flash' }),
    resumeSession: async sessionId => ({ agent: { session: { id: sessionId } }, dispose: async () => { disposed.push(sessionId) } }),
    sessionBytes: () => 1_450_000,
  }, 'studio-t-big', { force: true })

  assert.equal(result.sessionId, 'studio-t-big')
  assert.equal(result.compacted, true)
  assert.equal(result.shadowedTokenCount, 88_000)
  assert.deepEqual(disposed, ['studio-t-big'], '压完必须释放会话')
  assert.equal(calls[0].trigger, 'manual', 'force 走 compactNow（手动）')
  assert.equal(result.bytesBefore, 1_450_000)
  assert.equal(result.mode, 'compactNow')
})

test('手动压历史会话：resume 失败要给出可读原因，不吞异常', async () => {
  await assert.rejects(
    compactStoredSession({ ctx: { get: () => undefined }, resumeSession: async () => { throw new Error('session not found') } }, 'nope'),
    /resume nope 失败.*session not found/,
  )
  await assert.rejects(compactStoredSession({ ctx: {} }, ''), /sessionId is required/)
  await assert.rejects(compactStoredSession({ ctx: {} }, 'x'), /没有 agents.resume/)
})
test('话清楚「这台机器有没有压缩实现」：缺了要能被看见，而不是静默跳过', async () => {
  assert.deepEqual(compactionAvailability({ get: () => undefined }), { present: false, hasCompactNow: false, hasCompactIfNeeded: false })
  const full = { get: name => name === 'compaction' ? { compactNow: () => {}, compactIfNeeded: () => {} } : undefined }
  assert.deepEqual(compactionAvailability(full), { present: true, hasCompactNow: true, hasCompactIfNeeded: true })

  // 缺实现时自愈直接返回 0，并留下一条能查的说明（真机上就是这种情况：profile 没挂压缩实现）
  const notes = []
  const healed = await healContexts({ ctx: { get: () => undefined, agents: { list: () => [] } }, note: text => notes.push(text) })
  assert.equal(healed, 0)
  assert.ok(notes.some(text => /没装上下文压缩实现/.test(text)), '应该说明缺实现：' + notes.join(' | '))
})
