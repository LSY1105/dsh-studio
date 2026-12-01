// issue #251：autoStatuses 的「历史默认值」校正以前锁在 schema < 8 里，
// 已经迁到 8/9 的库永远吃不到 —— 值恰好等于老默认，但判据一次都不会再跑。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { SecretStore, StudioStore } from '../src/host/store.js'
import { STATUS_IDS } from '../src/host/domain.js'

test('schema 已经是 9、autoStatuses 还是 4 值老默认：加载时要被校正（issue #251）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-studio-autostatus-'))
  const dbFile = join(dir, 'dsh-studio.db')
  const secrets = () => new SecretStore(join(dir, '.secrets.json'))
  const open = () => new StudioStore(join(dir, 'dsh-studio.json'), { dbFile, secrets: secrets() })
  try {
    const first = open()
    await first.ready
    // 模拟「迁移早就走到 9、autoStatuses 是当年手工调成的 4 值老默认」
    await first.mutate(state => {
      state.config.schema = 9
      state.config.agents = { ...(state.config.agents ?? {}), autoStatuses: ['clarify', 'design', 'dev_ready', 'test'] }
    })
    const before = first.snapshot().config.agents.autoStatuses
    assert.deepEqual(before, ['clarify', 'design', 'dev_ready', 'test'], '先确认写进去了')
    first.db?.close?.()

    const second = open()
    await second.ready
    const after = second.snapshot().config.agents.autoStatuses
    assert.deepEqual(after, STATUS_IDS.filter(id => id !== 'done'), '加载后要换成当前默认（不含 done）')
    second.db?.close?.()
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  }
})

test('用户自己收窄过的白名单不动（只认「值等于历史默认」）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-studio-autostatus-keep-'))
  const dbFile = join(dir, 'dsh-studio.db')
  const secrets = () => new SecretStore(join(dir, '.secrets.json'))
  const open = () => new StudioStore(join(dir, 'dsh-studio.json'), { dbFile, secrets: secrets() })
  try {
    const first = open()
    await first.ready
    const custom = ['dev', 'review']
    await first.mutate(state => {
      state.config.schema = 9
      state.config.agents = { ...(state.config.agents ?? {}), autoStatuses: custom }
    })
    first.db?.close?.()
    const second = open()
    await second.ready
    assert.deepEqual(second.snapshot().config.agents.autoStatuses, custom, '自定义白名单不能被覆盖')
    second.db?.close?.()
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  }
})
