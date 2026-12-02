import test from 'node:test'
import assert from 'node:assert/strict'

import { buildRequirementContext, clipUserText, feishuLinks, isSheetLink, requirementAssistPrompt } from '../src/host/requirement-assist.js'

const STATE = {
  config: {
    projects: [{
      id: 'p1', name: '示例管理后台', description: '公司内部运营后台',
      services: [{ name: 'admin-api' }, { name: 'admin-web' }],
      iterations: [{ name: '11-16' }],
    }],
  },
  requirements: [{
    id: 'r1', code: 'REQ-2026-007', title: '管理后台登录功能', status: 'delivered', project: 'p1', updatedAt: 2,
    description: '同一账号连续 5 次失败锁定 15 分钟',
    points: [{ id: 'p1', title: '连续失败锁定' }, { id: 'p2', title: '锁定期内正确密码也不放行' }],
    docs: [{ kind: 'prd', title: '登录锁定 PRD', content: '锁定期内正确密码也返回 423' }],
  }],
  tasks: [{ id: 't1', code: 'BUG-042', title: '锁定实现与需求不符', status: 'test', type: 'bug', project: 'p1', updatedAt: 3 }],
}

test('项目沉淀上下文：项目/已有需求/功能点/PRD/卡都能进上下文', () => {
  const context = buildRequirementContext(STATE, 'p1')
  assert.match(context, /示例管理后台/)
  assert.match(context, /admin-api/)
  assert.match(context, /REQ-2026-007 管理后台登录功能/)
  assert.match(context, /功能点：连续失败锁定/)
  assert.match(context, /登录锁定 PRD/)
  assert.match(context, /BUG-042 锁定实现与需求不符/)
})

test('项目沉淀上下文：未指定项目时明确说不编造', () => {
  const context = buildRequirementContext(STATE, '')
  assert.match(context, /未指定/)
  assert.match(context, /不要编造/)
})

test('项目沉淀上下文：PRD 不再只截 260 字，后面的结论也看得到', () => {
  const long = '开头' + '铺'.repeat(600) + '关键结论在很后面'
  const state = { ...STATE, requirements: [{ ...STATE.requirements[0], docs: [{ kind: 'prd', title: '长 PRD', content: long }] }] }
  const context = buildRequirementContext(state, 'p1')
  assert.match(context, /关键结论在很后面/)
})

test('chat 提示词：首轮查重 + 3-5 条待确认，不再每轮必问三个', () => {
  const prompt = requirementAssistPrompt({ mode: 'chat', context: '项目：示例', messages: [{ role: 'user', content: '想加登录锁定' }] })
  assert.match(prompt, /项目：示例/)
  assert.match(prompt, /用户：想加登录锁定/)
  assert.match(prompt, /这是第一轮/)
  assert.match(prompt, /查重/)
  assert.match(prompt, /3-5 条「待确认」/)
  assert.doesNotMatch(prompt, /只问接下来最关键的 1-3 个问题/)
})

test('chat 提示词：后续轮先写已确认，只补问没答的，够了就停', () => {
  const prompt = requirementAssistPrompt({
    mode: 'chat',
    context: '项目：示例',
    messages: [
      { role: 'user', content: '想加登录锁定' },
      { role: 'assistant', content: '不重复也不冲突：……' },
      { role: 'user', content: '同一账号 5 次失败锁 15 分钟' },
    ],
  })
  assert.match(prompt, /这是第 2 轮/)
  assert.match(prompt, /「已确认：」/)
  assert.match(prompt, /最多 2 条/)
  assert.match(prompt, /已经答过的不许再问/)
  assert.match(prompt, /信息够了，可以整理 PRD 草稿了/)
})

test('用户消息保留 URL 与连字符（否则模型看不到真实的目录名/字段名）', () => {
  const url = 'https://laiyifen.feishu.cn/sheets/WgMjsX9kOhUu4otlEricXfPsnee'
  const prompt = requirementAssistPrompt({
    mode: 'chat', context: '',
    messages: [{ role: 'user', content: `看这个 ${url} 和 venus-settlement-core-server 的字典取值` }],
  })
  assert.ok(prompt.includes(url), 'URL 不能被截断或改字')
  assert.ok(prompt.includes('venus-settlement-core-server'), '连字符要保留')
  assert.equal(clipUserText('a-b_c/d.e', 100), 'a-b_c/d.e')
})

test('飞书链接识别：只认飞书域名，表格单独标注', () => {
  const text = '见 https://x.feishu.cn/docx/AbC123，以及 https://example.com/a 和 https://x.feishu.cn/sheets/S1。'
  assert.deepEqual(feishuLinks(text), ['https://x.feishu.cn/docx/AbC123', 'https://x.feishu.cn/sheets/S1'])
  assert.equal(isSheetLink('https://x.feishu.cn/sheets/S1'), true)
  assert.equal(isSheetLink('https://x.feishu.cn/docx/AbC123'), false)
})

test('chat 提示词带附件：读不到的材料要注明，别让模型假装读过', () => {
  const prompt = requirementAssistPrompt({
    mode: 'chat', context: '',
    messages: [{ role: 'user', content: '看附件' }],
    attachments: ['- https://x.feishu.cn/sheets/S1：飞书表格暂不支持自动读取正文，请把关键字段 / 行贴进对话'],
  })
  assert.match(prompt, /平台已读取/)
  assert.match(prompt, /飞书表格暂不支持自动读取正文/)
})

test('draft 提示词：要求完整 PRD 分段且只输出正文', () => {
  const prompt = requirementAssistPrompt({ mode: 'draft', context: '项目：示例', messages: [{ role: 'user', content: '修 BUG-042' }] })
  assert.match(prompt, /背景 \/ 目标 \/ 用户与场景/)
  assert.match(prompt, /只输出这份 Markdown 正文/)
})

test('对话澄清：撞输出上限保留已生成内容，不算失败（2026-12-02 真机 max-tokens）', async () => {
  const { streamAssistReply } = await import('../src/host/requirement-assist.js')
  let saw = null
  const llm = {
    stream: async function* (options) {
      saw = options
      yield { type: 'text-delta', text: '前半段，先说结论' }
      yield { type: 'finish', reason: { kind: 'max-tokens' } }
    },
  }
  const out = await streamAssistReply({ llm, prompt: '一段很长的材料', mode: 'chat', provider: 'p', model: 'm' })
  assert.equal(out.ok, true, '有内容就不该算失败')
  assert.equal(out.reply, '前半段，先说结论')
  assert.equal(out.truncated, true, '要标记被截断，界面才能提示「可以继续」')
  assert.ok(Number(saw.maxTokens) >= 3000, '输出上限不能还是 1200：' + saw.maxTokens)
})

test('对话澄清：draft 上限更宽；一个字都没吐出来时给一句人话', async () => {
  const { streamAssistReply } = await import('../src/host/requirement-assist.js')
  let saw = null
  const empty = {
    stream: async function* (options) {
      saw = options
      yield { type: 'finish', reason: { kind: 'max-tokens' } }
    },
  }
  const out = await streamAssistReply({ llm: empty, prompt: 'x', mode: 'draft', provider: 'p', model: 'm' })
  assert.equal(out.ok, false)
  assert.equal(out.truncated, true)
  assert.ok(Number(saw.maxTokens) >= 8000, 'draft 上限要够写一份 PRD：' + saw.maxTokens)
  assert.match(out.failure, /输出上限/)
})

test('对话澄清：超过 12 轮时只把更早的轮次交去压缩', async () => {
  const { ASSIST_VERBATIM_TURNS, assistDigestSource } = await import('../src/host/requirement-assist.js')
  const messages = Array.from({ length: 15 }, (_, index) => ({ role: index % 2 === 0 ? 'user' : 'assistant', content: '第' + index + '轮' }))
  assert.equal(assistDigestSource(messages.slice(0, ASSIST_VERBATIM_TURNS)).length, 0, '12 轮以内不压缩')
  const older = assistDigestSource(messages)
  assert.equal(older.length, 3, '只压超出的最老几轮')
  assert.equal(older[0].content, '第0轮')
})

test('对话澄清：自动压缩早期轮次，摘要进 prompt（失败时退回确定性摘录）', async () => {
  const { compactAssistHistory, requirementAssistPrompt } = await import('../src/host/requirement-assist.js')
  const messages = Array.from({ length: 15 }, (_, index) => ({ role: 'user', content: '第' + index + '轮：关键约束' }))
  const llm = {
    stream: async function* () {
      yield { type: 'text-delta', text: '- 已确认：一期只做 mock，不接真实第三方' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  const out = await compactAssistHistory({ llm, messages, provider: 'p', model: 'm' })
  assert.equal(out.compacted, true)
  assert.equal(out.dropped, 3)
  assert.match(out.digest, /不接真实第三方/)
  const prompt = requirementAssistPrompt({ mode: 'chat', messages, context: '', digest: out.digest })
  assert.match(prompt, /更早的对话（自动压缩的摘要/, '摘要要进 prompt')
  assert.match(prompt, /最近几轮为准/, '要写清冲突时的优先级')
  assert.doesNotMatch(prompt, /第0轮/, '被压缩的轮次不再原文出现')

  const broken = { stream: async function* () { throw new Error('模型挂了') } }
  const fallback = await compactAssistHistory({ llm: broken, messages, provider: 'p', model: 'm' })
  assert.equal(fallback.compacted, true)
  assert.equal(fallback.fallback, true, '压缩失败要退回确定性摘录，不能静默丢事实')
  assert.match(fallback.digest, /第0轮/)
})
