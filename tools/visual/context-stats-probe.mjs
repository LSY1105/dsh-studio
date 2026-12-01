#!/usr/bin/env node
/**
 * 效能页 →「上下文」→ 每个智能体的统计卡（Token 统计 / 耗时统计 / 当前上下文 / 时间线 / 浏览器 / 事件）。
 *
 * 这一支不是「假宿主 + 假 JSON」：它起的是**真宿主**（`apply(ctx)` + 真路由 + 临时 SQLite），
 * DSH_HOME 指到临时目录，往里写一份**多帧 zstd** 的合成会话日志（宿主就是一批一帧追加写的），
 * 然后用真 Chrome 挂 **真 client.js** 走一遍：
 *
 *   POST /studio-api/contexts/session  → 真路由 → decodeZstdLog 逐帧解 → context-profile 算画像
 *   效能 → 上下文 → 点开一个专家 → 六块统计卡 + 时间线 + 深色主题
 *
 * 这样一次覆盖三层：会话日志解码、宿主画像口径、前端渲染。
 *
 *   node tools/visual/context-stats-probe.mjs
 *   CHROME_PATH=... node tools/visual/context-stats-probe.mjs
 */
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..', '..')
const require = createRequire(import.meta.url)

let puppeteer
try {
  puppeteer = require('puppeteer-core')
} catch {
  console.error('需要 puppeteer-core：pnpm add -D puppeteer-core')
  process.exit(2)
}
const CHROME = process.env.CHROME_PATH ?? 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
if (typeof zlib.zstdCompressSync !== 'function') {
  console.error('这个 Node 没有 zstd（需要 v22.15+）：合成会话日志写不出来')
  process.exit(2)
}

/* 合成一份会话：3 轮 × 6 步，第 2 轮第 3 步压缩一次，每轮注入技能目录与状态快照。 */
function syntheticEntries(id = 'studio-t-probe-architect', title = '[架构师] p3 项目级 provider 覆盖与设置面板') {
  const entries = [
    { type: 'session', version: 4, id, createdAt: 1795655805000 },
    { type: 'session/title', time: 1795655805004, data: { title, messageSeqs: [], source: { kind: 'user' } } },
    { type: 'permission/preset', time: 1795655805000, data: { preset: 'workspace-write' } },
    { type: 'request/context', time: 1795655805001, data: { provider: 'probe', model: 'probe-model', contextWindow: 200000 } },
    { type: 'request/header', time: 1795655805002, data: { header: { config: { provider: 'probe', model: 'probe-model' }, tools: Array.from({ length: 24 }, (_, index) => ({ name: 'tool_' + index, description: 'd'.repeat(400) })) } } },
    { type: 'system/message', time: 1795655805003, data: { message: { role: 'system', source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 's'.repeat(3000) }] } } },
  ]
  let time = 1795655805000
  for (let turn = 1; turn <= 3; turn += 1) {
    entries.push({ type: 'turn/start', time, data: { turn } })
    for (let step = 1; step <= 6; step += 1) {
      time += 100
      const start = time
      entries.push({ type: 'step/start', time: start, data: { turn, step } })
      if (step === 1) entries.push({ type: 'user/message', time: start + 1, data: { content: [{ type: 'text', text: 'u'.repeat(1200) }], source: { kind: 'user' } } })
      if (step === 2) entries.push({ type: 'user/message', time: start + 2, data: { content: [{ type: 'text', text: 'k'.repeat(2400) }], source: { kind: 'skill-catalog' } } })
      if (step === 3) entries.push({ type: 'user/message', time: start + 3, data: { content: [{ type: 'text', text: 'r'.repeat(240) }], source: { kind: 'runtime-context' } } })
      const cacheRead = turn === 2 && step === 3 ? 20000 : 60000 + turn * 8000 + step * 4000
      entries.push({
        type: 'assistant/message', time: start + 40,
        data: {
          turn, step,
          message: { role: 'assistant', content: [{ type: 'reasoning', text: 'z'.repeat(600) }, { type: 'text', text: 'a'.repeat(200) }] },
          usage: { inputTokens: 4000, cacheReadTokens: cacheRead, cacheWriteTokens: 0, outputTokens: 300, totalTokens: 4000 + cacheRead + 300 },
          stream: [
            { type: 'chunk', time: start + 10, chunk: { type: 'block-start', index: 0, blockType: 'reasoning' } },
            { type: 'chunk', time: start + 30, chunk: { type: 'block-end', index: 0 } },
            { type: 'chunk', time: start + 32, chunk: { type: 'block-start', index: 1, blockType: 'tool-call' } },
            { type: 'chunk', time: start + 36, chunk: { type: 'block-end', index: 1 } },
            { type: 'chunk', time: start + 38, chunk: { type: 'block-start', index: 2, blockType: 'text' } },
            { type: 'chunk', time: start + 40, chunk: { type: 'block-end', index: 2 } },
          ],
        },
      })
      entries.push({ type: 'tool/call', time: start + 41, data: { turn, step, name: 'studio_task_get', arguments: '{"id":"t-probe"}'.repeat(10) } })
      entries.push({ type: 'tool/result', time: start + 45, data: { turn, step, message: { role: 'tool', content: [{ type: 'text', text: 'o'.repeat(2400) }] } } })
      entries.push({ type: 'job/settled', time: start + 46, data: { jobId: 'j' + turn + step, startedAt: start + 41, finishedAt: start + 46 } })
      time += 50
      entries.push({ type: 'step/end', time, data: { turn, step } })
    }
    entries.push({ type: 'turn/end', time, data: { turn, reason: { kind: 'completed' } } })
  }
  return entries
}

/** 按「一批一帧」写成多帧 zstd —— 和宿主 append 出来的文件同构，顺带验切帧。 */
function writeSessionLog(file, entries) {
  const frames = []
  const perFrame = 20
  for (let index = 0; index < entries.length; index += perFrame) {
    const chunk = entries.slice(index, index + perFrame).map(entry => JSON.stringify(entry)).join('\n') + '\n'
    frames.push(zlib.zstdCompressSync(Buffer.from(chunk, 'utf8')))
  }
  writeFileSync(file, Buffer.concat(frames))
}

const home = mkdtempSync(join(tmpdir(), 'studio-contexts-'))
process.env.DSH_HOME = home
/* 两个会话：旧的先写（mtime 更早）、新的后写 —— 面板默认看最近那次，下拉里能切到旧的。
   会话名是宿主的 session/title，界面上「专家 + 会话名」就靠它。 */
const olderDir = join(home, 'sessions', '--probe--', 'studio-t-probe2-architect')
mkdirSync(olderDir, { recursive: true })
writeSessionLog(join(olderDir, 'session.v4.jsonl.zstd'), syntheticEntries('studio-t-probe2-architect', '[架构师] 上一轮的旧派单'))
await new Promise(resolve => setTimeout(resolve, 30))
const sessionDir = join(home, 'sessions', '--probe--', 'studio-t-probe-architect')
mkdirSync(sessionDir, { recursive: true })
writeSessionLog(join(sessionDir, 'session.v4.jsonl.zstd'), syntheticEntries())

const { apply } = await import(new URL('../../index.js', import.meta.url).href)

/* ---------------------------------------------------------------- 真宿主 + 假 ctx（照 tiers-probe） */
const registeredTools = []
let apiHandler = null
const noop = () => {}
const fakeCtx = {
  effect (fn) { fn(); return () => {} },
  inject (names, callback) {
    if (names.includes('webServer')) {
      callback({ webServer: { register (options) { apiHandler = options.handler; return () => { apiHandler = null } } } })
      return () => {}
    }
    callback({
      agents: { create: async () => ({}), list: () => [] },
      sessionController: { on: noop },
      workspaceRegistry: {},
      permissionPresets: {},
      agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek-official', model: 'probe-model' }) },
      sessionProjections: {},
      on: () => noop,
    })
    return () => {}
  },
  systemPrompt: { section: () => () => {} },
  tools: { register (tool) { registeredTools.push(tool); return () => {} } },
  on: () => noop,
}
apply(fakeCtx)
if (typeof apiHandler !== 'function') throw new Error('宿主没有注册 /studio-api')

/* ---------------------------------------------------------------- harness server */
const html = `<!doctype html><html><head><meta charset="utf-8"><title>context stats probe</title></head>
<body><div id="root"></div>
<script>window.__ModuleLoader__ = { load(entry) { window.__STUDIO_PLUGIN__ = entry.factory(function (name) {
  if (name === 'react') return window.React
  if (name === 'react/jsx-runtime') return window.__fakeJsxRuntime
  if (name === 'react-dom') return window.ReactDOM
  if (name === 'react-dom/client') return { createRoot: window.ReactDOM.createRoot, hydrateRoot: window.ReactDOM.hydrateRoot }
  throw new Error('harness: no module ' + name)
}) } }</script>
<script src="/react.js"></script><script src="/react-dom.js"></script>
<script>
  window.__fakeJsxRuntime = (function (React) {
    var jsx = function (type, props, key) {
      var copy = {}; var children
      if (props) { for (var k in props) { if (k === "children") children = props[k]; else copy[k] = props[k] } }
      if (key !== undefined && key !== null) copy.key = key
      return React.createElement(type, copy, children)
    }
    return { Fragment: React.Fragment, jsx: jsx, jsxs: jsx, jsxDEV: jsx }
  })(window.React)
</script><script src="/client.js"></script>
<script>(function () { try {
  var registered = {}
  var ctx = { slots: { inject: function (n, fn) { fn() }, register: function (def, Comp) { registered[def.key || def.name] = Comp; return function () {} } }, effect: function (fn) { return fn() } }
  window.__STUDIO_PLUGIN__.apply(ctx)
  var Page = registered.studio
  if (!Page) { window.__HARNESS_ERROR__ = 'no page'; return }
  ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(Page, {}))
  window.__HARNESS_MOUNTED__ = true
} catch (e) { window.__HARNESS_ERROR__ = String(e) } })()</script></body></html>`

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost')
  if (url.pathname.startsWith('/studio-api/')) {
    try {
      await apiHandler(req, res)
    } catch (error) {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: String(error?.message ?? error) }))
    }
    return
  }
  if (url.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html); return }
  const file = url.pathname === '/client.js' ? join(REPO, 'client.js')
    : url.pathname === '/react.js' ? join(REPO, 'web/node_modules/react/umd/react.production.min.js')
      : url.pathname === '/react-dom.js' ? join(REPO, 'web/node_modules/react-dom/umd/react-dom.production.min.js') : ''
  if (file === '') { res.writeHead(404).end(); return }
  try {
    const body = await readFile(file)
    res.writeHead(200, { 'content-type': 'application/javascript; charset=utf-8' })
    res.end(body)
  } catch (error) { res.writeHead(500).end(String(error)) }
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`

const checks = []
const check = (name, ok, detail = '') => { checks.push({ name, ok: ok === true }); console.log((ok ? 'ok   ' : 'FAIL ') + name + (detail === '' ? '' : ' — ' + detail)) }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
let browser
let shots = ''
try {
  /* ① 先打真路由：多帧日志要被逐帧解开，画像要有 8 类 token、7 类上下文、时间线与事件 */
  const res = await fetch(base + '/studio-api/contexts/session', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expert: 'architect' }),
  })
  const payload = await res.json().catch(() => ({}))
  const profile = payload?.profile ?? null
  check('真路由 /contexts/session 读到了这份多帧日志', res.status === 200 && payload.ok === true && profile !== null, String(res.status))
  check('画像：8 类 token、7 类上下文、18 次调用',
    Array.isArray(profile?.tokens?.parts) && profile.tokens.parts.length === 8 && profile?.context?.parts?.length === 7 && profile?.calls === 18,
    JSON.stringify({ token: profile?.tokens?.parts?.length, ctx: profile?.context?.parts?.length, calls: profile?.calls }))
  const compactPoints = Array.isArray(profile?.timeline) ? profile.timeline.filter(point => point.compact === true).length : 0
  check('画像：时间线有压缩点、事件里有技能目录与状态快照',
    compactPoints === 1 && (profile?.events ?? []).some(event => String(event.label).includes('skill-catalog')) && (profile?.events ?? []).some(event => String(event.label).includes('runtime-context')),
    'compact=' + compactPoints + ' events=' + (profile?.events ?? []).length)
  check('画像里带会话名（session/title）', String(profile?.title ?? '').includes('p3 项目级 provider 覆盖'), String(profile?.title ?? ''))
  check('同一专家有两个会话时给出可切换列表', Array.isArray(payload?.options) && payload.options.length === 2, JSON.stringify((payload?.options ?? []).map(item => item.title)))
  check('画像：六段耗时相加等于活跃时长',
    ['wait', 'think', 'reply', 'params', 'tool', 'other'].reduce((sum, key) => sum + Number(profile?.timing?.[key] ?? 0), 0) === Number(profile?.timing?.total ?? -1),
    JSON.stringify(profile?.timing))

  /* ② 再在真 Chrome 里点开看渲染 */
  browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'], defaultViewport: { width: 1600, height: 2400 } })
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(String(error).slice(0, 200)))
  await page.goto(base + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForSelector('[data-dsh-studio] [data-head-tabs] button', { timeout: 45000 })
  for (const tab of await page.$$('[data-dsh-studio] [data-head-tabs] button')) {
    const label = ((await tab.evaluate(node => node.textContent)) ?? '').trim()
    if (label === '效能') { await tab.click(); break }
  }
  await page.waitForSelector('[data-analytics-tab="context"]', { timeout: 30000 })
  await page.evaluate(() => document.querySelector('[data-analytics-tab="context"]')?.click())
  await page.waitForSelector('[data-analytics-panel="context"]', { timeout: 20000 })
  await sleep(1200)
  const clicked = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-analytics-panel="context"] div')]
    const row = rows.find(node => String(node.className).includes('cursor-pointer') && (node.textContent || '').includes('architect'))
    if (row === undefined) return false
    row.click()
    return true
  })
  check('上下文洞察里点得开这个专家', clicked === true)
  await page.waitForSelector('[data-context-stats]', { timeout: 20000 }).catch(async error => {
    const dump = await page.evaluate(() => ({ error: window.__HARNESS_ERROR__ ?? null, text: (document.body.innerText || '').slice(0, 800) }))
    console.error('没挂上统计卡：' + JSON.stringify(dump))
    throw error
  })
  await sleep(800)
  const shape = await page.evaluate(() => {
    const root = document.querySelector('[data-context-stats]')
    const cards = [...root.querySelectorAll('[data-chart-card]')].map(node => (node.querySelector('span')?.textContent ?? '').trim())
    const timeline = root.querySelector('[data-context-timeline]')
    const heights = timeline === null ? [] : [...timeline.querySelectorAll('[data-context-point]')].map(node => Math.round(node.firstElementChild.getBoundingClientRect().height))
    return {
      cards,
      donuts: root.querySelectorAll('[data-context-donut]').length,
      stackSegments: root.querySelector('[data-context-stack]')?.childElementCount ?? 0,
      bars: heights.length,
      heights,
      grows: heights.length > 2 && heights[heights.length - 1] > heights[0],
      compact: timeline === null ? 0 : timeline.querySelectorAll('[data-context-point="compact"]').length,
      events: root.innerText.includes('目录更新·skill-catalog') && root.innerText.includes('状态快照·runtime-context'),
      expert: root.querySelector('[data-context-expert]')?.textContent ?? '',
      session: root.querySelector('[data-context-session]')?.textContent ?? '',
      task: root.querySelector('[data-context-task]')?.textContent ?? '',
      picker: root.querySelector('[aria-label="选择要看的会话"]') !== null,
      measured: root.innerText.includes('引擎实测'),
      text: (root.innerText || '').slice(0, 240),
    }
  })
  check('抬头写清「专家（id）+ 会话名 + 卡号」',
    shape.expert.includes('架构师') && shape.expert.includes('architect') && shape.session.includes('p3 项目级 provider 覆盖'),
    JSON.stringify({ expert: shape.expert, session: shape.session.slice(0, 40), task: shape.task }))
  check('同一专家多会话时可以切换', shape.picker === true, String(shape.picker))
  check('六个统计卡都在（Token / 耗时 / 当前上下文 / 时间线 / 浏览器 / 事件）',
    shape.cards.length === 6 && shape.cards[0] === 'Token 统计' && shape.cards[2] === '当前上下文', JSON.stringify(shape.cards))
  check('Token 与耗时各一个环形图', shape.donuts === 2, String(shape.donuts))
  check('当前上下文按类别堆叠（7 段）', shape.stackSegments === 7, String(shape.stackSegments))
  check('时间线上柱子从低到高长起来', shape.bars > 10 && shape.grows === true, JSON.stringify(shape.heights.slice(0, 3)) + '…' + JSON.stringify(shape.heights.slice(-3)))
  check('压缩点在时间线上标出来了', shape.compact === 1, String(shape.compact))
  check('注入事件与「估算 / 实测」两个数都写出来了', shape.events === true && shape.measured === true, shape.text.slice(0, 60))
  check('pageerror 为空', errors.length === 0, errors.join(' | '))

  await page.screenshot({ path: join(REPO, 'tmp', 'probe', 'context-stats-light.png'), fullPage: true })

  /* ③ 深色主题：颜色全走 BoardUI token，切到 dark 后卡片底色要真的换掉 */
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'dark')
    const root = document.querySelector('[data-dsh-studio]')
    if (root !== null) root.setAttribute('data-theme', 'dark')
  })
  await sleep(400)
  const dark = await page.evaluate(() => {
    const card = document.querySelector('[data-context-stats] [data-chart-card]')
    const label = document.querySelector('[data-context-stats] [data-chart-card] .text-text-primary')
    return {
      bg: card === null ? '' : getComputedStyle(card).backgroundColor,
      textColor: label === null ? '' : getComputedStyle(label).color,
      text: (card?.innerText ?? '').slice(0, 40),
    }
  })
  check('深色主题下统计卡跟着换底色、文字还看得见',
    dark.text.length > 0 && dark.bg !== 'rgb(255, 255, 255)' && dark.textColor !== 'rgb(0, 0, 0)', JSON.stringify(dark))

  await page.screenshot({ path: join(REPO, 'tmp', 'probe', 'context-stats.png'), fullPage: true })
  shots = '（截图 tmp/probe/context-stats.png）'
} finally {
  if (browser) await browser.close()
  server.close()
  /* 临时库还开着（SQLite 文件被进程占着），Windows 上删不掉是正常的：交给系统清理，不判红。 */
  try { rmSync(home, { recursive: true, force: true }) } catch { /* ignore */ }
}
const failed = checks.filter(item => item.ok !== true)
console.log((failed.length === 0 ? '上下文统计巡检通过' : '上下文统计巡检失败') + '（' + checks.length + ' 项）' + (failed.length === 0 ? shots : ''))
process.exit(failed.length === 0 ? 0 : 1)
