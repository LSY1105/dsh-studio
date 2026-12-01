// 「默认角色」以前只写进面板、没人读（2026-12-01 配置扫描）。现在 LDAP 首次登录会按它登记成成员。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { configureAuthRoutes, handleAuthRoute } from '../src/host/routes/auth.js'
import { SecretStore, StudioStore } from '../src/host/store.js'

const login = async (setup, ldapUser = { id: 'u1', name: '张三', role: '', source: 'ldap' }) => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-studio-ldap-'))
  const store = new StudioStore(join(dir, 'state.json'), { dbFile: join(dir, 'state.db'), secrets: new SecretStore(join(dir, 'secrets.json')) })
  let sent = null
  const audits = []
  try {
    await store.ready
    await store.mutate(state => setup(state))
    configureAuthRoutes({
      readJsonBody: async () => ({ username: '张三', password: 'pw', mode: 'ldap' }),
      ldapAuthenticate: async () => ({ ok: true, user: ldapUser }),
      recordLogin: async () => {},
      issueSession: () => ({ token: 't', expiresAt: 1 }),
      recordAudit: async (target, entry) => { audits.push(entry) },
      sendJson: (res, status, body) => { sent = { status, body } },
      publicState: () => ({}),
    })
    await handleAuthRoute({ method: 'POST', route: '/auth/login', req: { socket: {} }, res: {}, store })
    return { store, sent, audits }
  } finally {
    try { store.db?.close?.() } catch { /* already closed */ }
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  }
}

test('成员权限开着：LDAP 首次登录按「默认角色」自动登记成成员', async () => {
  const { store, sent, audits } = await login(state => {
    state.config.access = { enabled: true, agents: 'inherit', members: [] }
    state.config.ldap = { ...(state.config.ldap ?? {}), enabled: true, defaultRole: 'viewer' }
  })
  assert.equal(sent?.status, 200, '登录要成功')
  const members = store.snapshot().config.access.members ?? []
  assert.ok(members.some(item => item.name === '张三' && item.role === 'viewer'), JSON.stringify(members))
  assert.ok(audits.some(item => String(item.summary ?? '').includes('默认角色')), '审计要记一条自动登记')
})

test('名单里已经有的 LDAP 用户：不改他的角色', async () => {
  const { store } = await login(state => {
    state.config.access = { enabled: true, agents: 'inherit', members: [{ name: '张三', role: 'admin' }] }
    state.config.ldap = { ...(state.config.ldap ?? {}), enabled: true, defaultRole: 'member' }
  })
  const members = store.snapshot().config.access.members ?? []
  assert.equal(members.filter(item => item.name === '张三').length, 1, '不能重复登记')
  assert.equal(members.find(item => item.name === '张三').role, 'admin', '已有角色不被默认角色覆盖')
})

test('成员权限关着：不登记（谁都是管理员，登记没意义）', async () => {
  const { store } = await login(state => {
    state.config.access = { enabled: false, agents: 'inherit', members: [] }
    state.config.ldap = { ...(state.config.ldap ?? {}), enabled: true, defaultRole: 'viewer' }
  })
  assert.deepEqual(store.snapshot().config.access.members ?? [], [])
})
