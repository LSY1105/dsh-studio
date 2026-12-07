import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { configureSkillsRoutes, handleSkillsRoute } from '../src/host/routes/skills.js'
import { runtimeSkillState, runtimeSkillTitles } from '../src/host/skills-runtime.js'

const skill = (name, source, provider = 'runtime') => ({ name, description: name, source, provider })

function fakeRes() {
  return { status: 0, body: null, setHeader() {}, end() {} }
}

function fakeHost(runtimeService, diskNames = ['release-merge-mr']) {
  configureSkillsRoutes({
    isSkillName: () => true,
    readJsonBody: async () => ({}),
    sendJson: (res, status, body) => { res.status = status; res.body = body },
    skillFromMarkdown: () => ({}),
    skillFromZip: () => ({}),
    skillsRoot: () => 'C:\\profile\\skills',
    getSkills: () => ({
      list: () => [],
      materializedRoots: async () => diskNames,
    }),
    getRuntimeSkills: () => runtimeService,
  })
}

test('runtimeSkillTitles 包含宿主 skills 服务可见的外部技能，并去重排序', () => {
  const view = {
    complete: true,
    skills: [skill('zeta', 'workspace'), skill('release-merge-mr', 'trae-cn'), skill('release-merge-mr', 'trae-cn')],
  }
  assert.deepEqual(runtimeSkillTitles(view).map(row => row.name), ['release-merge-mr', 'zeta'])
})

test('runtimeSkillState：服务缺失、抛错或不完整时不冒泡，且不把 partial 观察伪装成成功', async () => {
  assert.deepEqual(await runtimeSkillState(undefined), {
    complete: false,
    status: 'unavailable',
    skills: [],
    error: 'runtime skills service unavailable',
  })
  const failed = await runtimeSkillState({ snapshot: async () => { throw new Error('secret absolute path') } })
  assert.equal(failed.status, 'error')
  assert.equal(failed.complete, false)
  assert.equal(failed.error, 'runtime_skills_error')
  const partial = await runtimeSkillState({ snapshot: async () => ({ complete: false, skills: [skill('zeta', 'workspace')] }) })
  assert.equal(partial.status, 'partial')
  assert.equal(partial.complete, false)
  assert.deepEqual(runtimeSkillTitles(partial).map(row => row.name), ['zeta'])
  // list() 丢弃 complete，不能作为数据源；缺失 snapshot 应判 unavailable。
  const listed = await runtimeSkillState({ list: async () => [skill('alpha', 'trae-cn')] })
  assert.equal(listed.status, 'unavailable')
  assert.equal(listed.complete, false)
})

test('GET /skills 增加 runtimeSkills，且不改变 onDisk 的自有库落盘语义', async () => {
  fakeHost({ snapshot: async () => ({ complete: true, skills: [skill('release-merge-mr', 'trae-cn')] }) })
  const res = fakeRes()
  const handled = await handleSkillsRoute({ method: 'GET', route: '/skills', req: {}, res, store: { snapshot: () => ({}) }, url: new URL('http://localhost/skills') })
  assert.equal(handled, true)
  assert.equal(res.status, 200)
  assert.deepEqual(res.body.onDisk, ['release-merge-mr'])
  assert.equal(res.body.runtimeSkills.status, 'ok')
  assert.deepEqual(res.body.runtimeSkills.skills.map(entry => entry.name), ['release-merge-mr'])
  assert.equal(res.body.runtimeSkills.skills[0].source, 'trae-cn')
})

test('docs 区分 Studio 技能库落盘目录与运行时技能聚合目录', async () => {
  const manual = await readFile(new URL('../docs/manual.md', import.meta.url), 'utf8')
  const compatibility = await readFile(new URL('../docs/compatibility.md', import.meta.url), 'utf8')
  assert.match(manual, /运行时技能聚合目录/)
  assert.match(compatibility, /运行时技能聚合目录/)
})

test('生产接线：configureSkillsRoutes 从可选 ctx.get 惰性读取运行时 skills 服务，且 index.js 不超过行数棘轮', async () => {
  const index = await readFile(new URL('../index.js', import.meta.url), 'utf8')
  const testScript = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).scripts.test
  assert.match(index, /getRuntimeSkills: \(\) => ctx\.get\?\.\('skills'\)/)
  assert.doesNotMatch(index, /export const inject = \[[^\]]*'skills'/)
  assert.match(testScript, /tests\/skills-runtime\.test\.mjs/)
  assert.ok(index.split(/\r?\n/).length < 2700)
})
