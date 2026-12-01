// 设计评审打回 = 回到「待评审」（2026-12-01 用户拍板）：卡退回设计列，方案状态不能停在「要求修改」。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { saveTaskDesign } from '../src/host/reviews.js'
import { SecretStore, StudioStore } from '../src/host/store.js'

const withStore = async fn => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-studio-design-reject-'))
  const store = new StudioStore(join(dir, 'dsh-studio.json'), { dbFile: join(dir, 'dsh-studio.db'), secrets: new SecretStore(join(dir, '.secrets.json')) })
  try {
    await store.ready
    await store.mutate(state => {
      state.tasks.push({
        id: 't-1', code: 'DEV-001', title: '带方案的卡', status: 'dev', type: 'dev',
        createdAt: Date.now(), updatedAt: Date.now(), history: [], cases: [], checklist: [], artifacts: [],
        design: { status: 'approved', drafts: [{ id: 'd1', name: 'A 稿', link: 'https://example.com/a' }], chosenId: 'd1', note: '' },
      })
    })
    await fn(store)
  } finally {
    try { store.db?.close?.() } catch { /* already closed */ }
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  }
}

test('设计评审打回：状态回到「待评审」，理由留在 note 与历史里，卡退回设计列', async () => {
  await withStore(async store => {
    await saveTaskDesign(store, 't-1', { status: 'changes_requested', note: '间距和栅格对不上，改完再看' }, '架构师')
    const task = store.snapshot().tasks.find(item => item.id === 't-1')
    assert.equal(task.design.status, 'pending', '打回后回到待评审，不再停在「要求修改」')
    assert.match(String(task.design.note ?? ''), /间距和栅格/, '打回理由要留在 design.note')
    assert.equal(task.status, 'design', '卡退回设计列（复用设计退回规则）')
    const notes = (task.history ?? []).map(entry => String(entry.note ?? ''))
    assert.ok(notes.some(note => note.includes('设计评审打回')), '历史里要有一条打回记录：' + notes.join(' / '))
    assert.ok(notes.some(note => note.includes('设计退回')), '历史里要有退回设计列那条')
  })
})

test('设计闸门关着时，显式打回同样把卡退回设计列（闸门关≠打回了还能进开发）', async () => {
  await withStore(async store => {
    await store.mutate(state => { state.config.design = { ...(state.config.design ?? {}), enabled: false } })
    await saveTaskDesign(store, 't-1', { status: 'changes_requested', note: '方案要改' }, '架构师')
    const task = store.snapshot().tasks.find(item => item.id === 't-1')
    assert.equal(task.design.status, 'pending')
    assert.equal(task.status, 'design', '闸门关着也要退回设计列')
  })
})

test('设计评审通过：状态保持 approved，卡不动', async () => {
  await withStore(async store => {
    await store.mutate(state => { state.tasks[0].status = 'design' })
    await saveTaskDesign(store, 't-1', { status: 'approved' }, '架构师')
    const task = store.snapshot().tasks.find(item => item.id === 't-1')
    assert.equal(task.design.status, 'approved')
    assert.equal(task.status, 'design')
  })
})
