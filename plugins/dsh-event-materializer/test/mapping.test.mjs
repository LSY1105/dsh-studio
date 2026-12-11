// 映射表自洽测试：docs/field-mapping.md 的每一行必须与实现一致。
// （a1 验收条件：映射表逐字段可追到实现；防「文档漂移」。）
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { sanitizeEnvelope, buildTrigger } from '../src/envelope.js'
import { SAMPLE } from './fixtures.mjs'

const DOC = new URL('../docs/field-mapping.md', import.meta.url)
const SRC_DIR = new URL('../src/', import.meta.url)

/** 19 字段的落点与类别（唯一口径：文档与实现共用这一份）。 */
const EXPECT = {
  schemaVersion: { path: 'ext.schemaVersion', kind: '外挂', value: 1 },
  eventId: { path: 'ext.eventId', kind: '外挂', value: SAMPLE.eventId },
  channel: { path: 'trigger.source', kind: '映射', value: 'github' },
  repo: { path: 'ext.repo', kind: '外挂', value: 'owner/repo' },
  cause: { path: 'ext.cause', kind: '外挂', value: 'issue' },
  subject: { path: 'ext.subject', kind: '外挂', value: SAMPLE.subject },
  labels: { path: 'ext.labels', kind: '外挂', value: ['bug', 'p1'] },
  internalTags: { path: 'ext.internalTags', kind: '外挂', value: ['triage'] },
  actor: { path: 'trigger.actor.id', kind: '映射', value: 'alice' },
  title: { path: 'trigger.text', kind: '映射', value: SAMPLE.title },
  payload: { path: 'trigger.meta', kind: '映射', value: SAMPLE.payload },
  payloadDigest: { path: 'ext.payloadDigest', kind: '外挂', value: (b) => b.ext.payloadDigest },
  sourceRef: { path: 'trigger.url', kind: '映射', value: SAMPLE.sourceRef },
  occurredAt: { path: 'trigger.at', kind: '映射', value: SAMPLE.occurredAt },
  receivedAt: { path: 'ext.receivedAt', kind: '外挂', value: SAMPLE.receivedAt },
  dedupKey: { path: 'trigger.id', kind: '映射', value: (b) => b.trigger.id },
  threadKey: { path: 'trigger.threads[0].id', kind: '映射', value: 'github:owner/repo#42' },
  severity: { path: 'ext.severity', kind: '外挂', value: 'p2' },
  attempt: { path: 'ext.attempt', kind: '外挂', value: 1 }
}

function resolve(root, path) {
  const parts = path
    .split('.')
    .flatMap((part) => part.split(/\[(\d+)\]/).filter((p) => p !== ''))
  let cursor = root
  for (const part of parts) cursor = cursor?.[part]
  return cursor
}

function docRows() {
  const lines = readFileSync(DOC, 'utf8').split(/\r?\n/)
  const rows = []
  for (const line of lines) {
    if (!line.trim().startsWith('|')) continue
    const cells = line.split('|').map((c) => c.trim())
    cells.shift()
    cells.pop()
    if (!/^\d+$/.test(cells[0])) continue
    rows.push({ no: Number(cells[0]), field: cells[1], path: cells[2], kind: cells[3] })
  }
  return rows
}

test('a1：映射表 19 行齐全，且与实现逐字段一致', () => {
  const rows = docRows()
  assert.equal(rows.length, 19, '映射表必须正好 19 行（v2 §1 的 19 字段）')
  assert.deepEqual(rows.map((r) => r.field), Object.keys(EXPECT), '字段顺序与 v2 §1 一致')

  const built = buildTrigger(sanitizeEnvelope(SAMPLE))
  for (const row of rows) {
    const spec = EXPECT[row.field]
    assert.ok(spec, `映射表出现了未知字段 ${row.field}`)
    assert.equal(row.path, spec.path, `${row.field} 的落点与实现口径不一致`)
    assert.equal(row.kind, spec.kind, `${row.field} 的类别（映射/外挂）不一致`)

    const actual = resolve(built, row.path)
    const expected = typeof spec.value === 'function' ? spec.value(built) : spec.value
    assert.deepEqual(actual, expected, `${row.field} 落到 ${row.path} 的值不对`)
  }
})

test('a1：映射表里的外挂字段在 ext 上全部真实存在', () => {
  const built = buildTrigger(sanitizeEnvelope(SAMPLE))
  for (const [field, spec] of Object.entries(EXPECT)) {
    if (spec.kind !== '外挂') continue
    assert.ok(spec.path.startsWith('ext.'), `${field} 标成外挂却不在 ext 上：${spec.path}`)
    assert.ok(spec.path.slice(4) in built.ext, `ext 上没有 ${spec.path.slice(4)}`)
  }
})

test('a3：插件独立 —— 只依赖 node:crypto，不碰 Studio / DSH 内核 / 网络', () => {
  const files = readdirSync(SRC_DIR).filter((f) => f.endsWith('.js'))
  assert.ok(files.length >= 4, '源码文件数不对')
  const forbidden = ['dsh-studio', 'node:http', 'node:https', 'node:net', 'node:dgram', 'node:child_process', 'node:fs', 'fetch(']
  for (const file of files) {
    const source = readFileSync(new URL(file, SRC_DIR), 'utf8')
    for (const needle of forbidden) {
      assert.ok(!source.includes(needle), `${file} 出现了禁止依赖 ${needle}`)
    }
    for (const match of source.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
      const specifier = match[1]
      if (specifier.startsWith('node:')) {
        assert.equal(specifier, 'node:crypto', `${file} 只允许依赖 node:crypto，实际 ${specifier}`)
      } else {
        assert.ok(specifier.startsWith('./'), `${file} 的导入 ${specifier} 必须留在插件目录内`)
      }
    }
  }
})

test('a3：插件自带 package.json，且没有任何外部依赖', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.name, 'dsh-event-materializer')
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.dependencies, undefined, '插件不得有运行时依赖')
  assert.equal(pkg.devDependencies, undefined, '插件不得有开发依赖')
  assert.match(pkg.scripts.test, /node --test/, '插件必须自带 node --test 入口')
})
