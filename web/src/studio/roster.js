/* Roster helpers: turn the configured expert list into pickable items and
   render an owner chip for a column or card. Pure data-in / string-out —
   callers pass the live config, nothing here touches the store. */

import { ROLE_LABEL, STRATEGY_LABEL, knownRoles } from './labels.js'
import { expertIconName } from './icons.js'

export function toDateInput(value) {
  if (typeof value !== 'number' || value === 0) return ''
  const date = new Date(value)
  const pad = n => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function fromDateInput(text) {
  if (typeof text !== 'string' || text.trim() === '') return 0
  const at = new Date(`${text.trim()}T23:59:00`).getTime()
  return Number.isFinite(at) ? at : 0
}

export function memberLabel(config, member) {
  if (member === undefined || member === null) return ''
  if (member.kind === 'role') return ROLE_LABEL[member.id] ?? String(member.id ?? '')
  if (member.kind === 'team') {
    const team = (config.teams ?? []).find(entry => entry.id === member.id)
    return team === undefined ? '' : team.name
  }
  const expert = (config.experts ?? []).find(entry => entry.id === member.id)
  return expert === undefined ? (ROLE_LABEL[member.id] ?? String(member.id ?? '')) : expert.name
}

export function ownerLabel(config, owner) {
  if (owner === undefined || owner === null) return ''
  if (owner.kind === 'pool') {
    const names = (owner.members ?? []).map(member => memberLabel(config, member)).filter(name => name !== '')
    if (names.length === 0) return ''
    return names.length === 1 ? names[0] : `${names[0]} 等 ${names.length} 位`
  }
  return memberLabel(config, owner)
}

/* 这一列有没有配置负责人（能解析出人/角色/专家团）。
 *
 * 为什么单独拎出来：**列没人负责时 tick 会静静跳过这张卡**（设计如此：等人指派），
 * 界面上以前只把列头的小徽章写成「未配置负责人」，卡本身一句话都不说 ——
 * 真机 2026-11-26 一张卡在「待测试」躺了半小时，人以为是平台坏了。
 */
export function columnUnowned(config, status) {
  const owner = config?.columns?.[String(status ?? '')]
  return ownerLabel(config, owner) === ''
}

export function buildRoster(config) {
  const items = []
  // 角色位放最前面：泳道默认按「产品经理 / 研发工程师」配，具体落到哪位
  // 领域专家由卡片所属业务领域决定。**白名单来自 config.roles**（默认四岗 + 运营，
  // 公司可以加财务/支持等岗位）——以前这里写死四个，运营与自定义岗位在「加候选」里根本选不到。
  for (const role of knownRoles(config)) {
    items.push({
      key: 'r:' + role,
      name: '角色 · ' + (ROLE_LABEL[role] ?? role),
      icon: 'role',
      hint: '按角色位派单，具体人按卡片业务领域挑',
      group: '角色位',
    })
  }
  for (const expert of config?.experts ?? []) {
    if (expert.enabled === false) continue
    items.push({
      key: 'e:' + expert.id,
      name: expert.name,
      icon: expertIconName(expert),
      hint: [expert.description, expert.domain ? `${expert.domain} · ${ROLE_LABEL[expert.role] ?? expert.role}` : ROLE_LABEL[expert.role] ?? expert.role].filter(Boolean).join(' · '),
      group: '专家',
    })
  }
  for (const team of config?.teams ?? []) {
    items.push({
      key: 't:' + team.id,
      name: team.name,
      icon: 'team',
      hint: `团长 ${config?.experts?.find(expert => expert.id === team.lead)?.name ?? '未设'} · ${(team.members ?? []).length} 位成员`,
      group: '专家团',
    })
  }
  return items
}

export function filterRoster(roster, query) {
  const needle = String(query ?? '').trim().toLowerCase()
  if (needle === '') return roster
  return roster.filter(item => `${item.name} ${item.hint}`.toLowerCase().includes(needle))
}

export function cardOwner(task, config) {
  const experts = config.experts ?? []
  if (task.dispatch?.state === 'running' && task.dispatch?.expert) {
    const running = experts.find(expert => expert.id === task.dispatch.expert)
    if (running !== undefined) return { label: running.name, note: '正在处理', expert: running }
  }
  const assigned = experts.find(expert => expert.id === task.expert)
  if (assigned !== undefined) return { label: assigned.name, note: '卡上指派', expert: assigned }
  const owner = config.columns?.[task.status]
  if (owner !== undefined && Array.isArray(owner.members) && owner.members.length > 0) {
    if (owner.members.length === 1) {
      const only = owner.members[0]
      const text = ownerLabel(config, { ...only, kind: only.kind })
      if (text !== '') {
        const expert = only.kind === 'expert' ? experts.find(entry => entry.id === only.id) : undefined
        return { label: text, note: '本列候选人', expert }
      }
    }
    const strategy = STRATEGY_LABEL[owner.strategy ?? 'round_robin'] ?? '轮询'
    return { label: `候选池 ${owner.members.length} 人`, note: `本列候选：${owner.members.map(member => ownerLabel(config, member)).join('、')}（${strategy}）`, expert: undefined }
  }
  if (owner !== undefined && owner.kind !== 'none') {
    const text = ownerLabel(config, owner)
    if (text !== '') {
      const expert = owner.kind === 'expert' ? experts.find(entry => entry.id === owner.id) : undefined
      return { label: text, note: '本列负责人', expert }
    }
  }
  return { label: '未指派', note: '等人认领', expert: undefined }
}

/** 用例/清单也按需取：轮询给计数，老数据给数组，两种形状都要能算。 */
export function caseSummaryOf(task) {
  if (task?.caseSummary !== undefined) return task.caseSummary
  const cases = Array.isArray(task?.cases) ? task.cases : []
  return { total: cases.length, pass: cases.filter(item => item.result === 'pass').length, fail: cases.filter(item => item.result === 'fail').length }
}

export function checkSummaryOf(task) {
  if (task?.checkSummary !== undefined) return task.checkSummary
  const checklist = Array.isArray(task?.checklist) ? task.checklist : []
  return { done: checklist.filter(item => item.done).length, total: checklist.length }
}

/** 评论正文不随轮询下发，只给条数；两种形状（老数据带 comments、新数据带 commentCount）都要能算。 */
export function commentCountOf(task) {
  if (typeof task?.commentCount === 'number') return task.commentCount
  return Array.isArray(task?.comments) ? task.comments.length : 0
}

/** 「缺正文」= 正文读不到**且**没有链接 —— 和准出门禁同一个口径。
 *  以前只看正文：只登记了链接（MR / 飞书文档 / 文件路径）的交付物也被算成「缺正文」，
 *  看板上挂一排红 chip 但其实内容在链接里（2026-12-01 真机误报）。 */
export function artifactsWithoutBody(task) {
  return (task.artifacts ?? []).filter(item => {
    if (String(item.ref ?? '').trim() !== '') return false
    const content = String(item.content ?? '')
    if (content !== '') return content.trim() === ''
    return (typeof item.contentLength === 'number' ? item.contentLength : 0) === 0
  })
}
