// 成员权限（issue #241）：超管身份对齐、自锁配置的识别与兜底、文案不再指向不存在的控件。
import assert from 'node:assert/strict'
import test from 'node:test'

import { SUPER_ADMIN_NAMES, accessAdmins, accessLockedOut, checkAccess, withAdminFallback } from '../src/host/access.js'

const config = (access) => ({ access })

test('关掉成员权限时一律放行（单机用法）', () => {
  assert.equal(checkAccess(config({ enabled: false, members: [] }), '任何人', 'admin', false), null)
  assert.equal(checkAccess({}, '任何人', 'admin', true), null)
})

test('名单外的人只能读；成员能写不能管；管理员全放行', () => {
  const cfg = config({ enabled: true, members: [{ name: '架构师', role: 'member' }, { name: '老板', role: 'admin' }] })
  assert.equal(checkAccess(cfg, '路人', 'read', true), null, '名单外的人还能看')
  assert.match(String(checkAccess(cfg, '路人', 'write', true)), /不在成员名单里/)
  assert.equal(checkAccess(cfg, '架构师', 'write', true), null)
  assert.match(String(checkAccess(cfg, '架构师', 'admin', true)), /需要管理员权限/)
  assert.equal(checkAccess(cfg, '老板', 'admin', true), null)
})

test('本地超管的两个名字都豁免，但只认服务端认定的身份', () => {
  const cfg = config({ enabled: true, members: [] })
  for (const name of SUPER_ADMIN_NAMES) {
    assert.equal(checkAccess(cfg, name, 'admin', true), null, name + ' 应豁免')
    assert.match(String(checkAccess(cfg, name, 'admin', false)), /不在成员名单里/, name + ' 不可信时不能豁免')
  }
  assert.ok(SUPER_ADMIN_NAMES.has('超管 admin'), '未锁门时的默认身份要认得出来（issue #241 的根因之一）')
})

test('自锁判定：启用 + 没有任何管理员', () => {
  assert.equal(accessLockedOut(config({ enabled: true, members: [{ name: 'a', role: 'member' }] })), true)
  assert.equal(accessLockedOut(config({ enabled: true, members: [] })), true)
  assert.equal(accessLockedOut(config({ enabled: true, members: [{ name: 'a', role: 'admin' }] })), false)
  assert.equal(accessLockedOut(config({ enabled: false, members: [] })), false, '没启用不算自锁')
  assert.deepEqual(accessAdmins({ members: [{ role: 'admin' }, { role: 'member' }] }).length, 1)
})

test('开启时兜一个管理员：没有管理员就把操作者放进去', () => {
  const filled = withAdminFallback([{ name: '架构师', role: 'member' }], '超管 admin')
  assert.equal(filled.length, 2)
  assert.deepEqual(filled[1], { name: '超管 admin', role: 'admin' })
  const withAdmin = [{ name: '老板', role: 'admin' }]
  assert.equal(withAdminFallback(withAdmin, '超管 admin'), withAdmin, '已有管理员就不动（返回同一份）')
  assert.deepEqual(withAdminFallback([], ''), [{ name: '超级管理员', role: 'admin' }], '没有身份时用兜底名字')
})

test('403 文案不再指向产品里不存在的「我是…」', () => {
  const denied = String(checkAccess(config({ enabled: true, members: [] }), '路人', 'write', false))
  assert.ok(!denied.includes('我是'), denied)
  assert.match(denied, /本机打开面板可以直接关闭/)
})
