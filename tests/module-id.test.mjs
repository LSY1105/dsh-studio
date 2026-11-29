// 测试改成断言"运行时推导"这套做法（不再断言某个写死的 id）
import fs from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'

const root = new URL('../', import.meta.url)
const read = relative => fs.readFileSync(new URL(relative, root), 'utf8')
const pkg = JSON.parse(read('package.json'))

test('浏览器端注册 id 必须从自己的 script 地址推导，且能处理 ?? 多入口前缀（issue #3）', () => {
  const bundle = read('dist/client.js')
  const copy = read('client.js')
  for (const [name, source] of [['dist/client.js', bundle], ['client.js', copy]]) {
    assert.ok(source.includes('/plugins/'), `${name} 里应该有从 script 地址解析模块 id 的逻辑`)
    assert.ok(source.includes(pkg.name), `${name} 里应保留包名作为兜底`)
    // 写死短名就是 issue #3 的根因
    assert.ok(!/__ModuleLoader__\.load\(\{\s*id:\s*["']dsh-studio["']/.test(source), `${name} 不许把短名写死在 load() 上`)
  }
})

test('loader shim：id 由 wrap-client 生成，兜底用包名', () => {
  /* 2026-11-30：产物改成「CJS + React external」，模块 id 的解析跟着搬进生成的 loader shim。 */
  const wrap = read('web/scripts/wrap-client.mjs')
  assert.match(wrap, /function studioModuleId\(\)/, 'wrap-client 要生成 id 解析函数')
  assert.match(wrap, /__DSH_BOOT__/, '权威来源是宿主写进页面的 __DSH_BOOT__.entries')
  /* wrap-client 里这段在模板字符串里，源码是 /^\\?+/（双反斜杠）。 */
  assert.match(wrap, /replace\(\/\^\\\\\?\+/, '解析要吃掉 ?? 多入口前缀')
  assert.match(wrap, /package\.json/, '兜底包名必须从 package.json 读，不能写死')
  assert.match(wrap, /__ModuleLoader__\.load\(/, '最终要包成宿主的 load({ id, factory }) 形状')
  const main = read('web/src/main.jsx')
  assert.match(main, /export default function build\(require\)/, '入口导出 build(require)，依赖从宿主模块表取')
})

test('镜像 workflow 只改 package.json 与 patch 的名字（产物里的注册名是运行时推导的，不该再字符串替换）', () => {
  const workflow = read('.github/workflows/publish-github-packages.yml')
  assert.ok(workflow.includes('name: "${mirror}"'), 'patch 的名字要改成镜像包名')
  assert.ok(!workflow.includes('id:"${before}"'), '产物里没有写死的注册名，镜像不该再做字符串替换（0.9.3 起会整条 CI 失败）')
})
