/* 效能页「上下文」分区里的**每个智能体**统计卡：照宿主 Token 统计面板的样子画。
 *
 * 数据由宿主侧 src/host/context-profile.js 从会话日志算好（/contexts/session 的 profile），
 * 这里只负责呈现：
 *   Token 统计（累计发送量，环形图 + 图例）
 *   耗时统计（等待 / 思考 / 回复 / 工具参数 / 工具执行 / 其他）
 *   当前上下文（实测占用 / 窗口 + 按类别的堆叠条）
 *   上下文时间线（每步一条堆叠柱，压缩点用虚线框标出来）
 *   上下文浏览器（每类多少项、多大）
 *   上下文事件（技能目录更新、状态快照、压缩）
 *
 * 颜色只用 BoardUI 的 chart token（浅/深主题各一套），不写死 hex。
 */
import { client } from './context.js'
import { ChartCard } from '../boardui/chart-card'
import { EmptyState } from '../boardui/empty-state'
import { Select } from '../boardui/index'
import { fmtDuration, fmtTokens, fmtTime, donutSegments } from './format.js'

/** 每类内容的固定色：同一个类别在四个面板里保持同一个颜色。 */
const COLORS = {
  system: 'var(--color-chart-1)',
  tools: 'var(--color-chart-2)',
  user: 'var(--color-chart-3)',
  inject: 'var(--color-chart-4)',
  skill: 'var(--color-chart-5)',
  assistant: 'var(--color-chart-6)',
  toolResult: 'var(--color-chart-7)',
  toolCall: 'var(--color-chart-8)',
  reasoning: 'var(--color-chart-9)',
  wait: 'var(--color-chart-4)',
  think: 'var(--color-chart-5)',
  reply: 'var(--color-chart-6)',
  params: 'var(--color-chart-8)',
  tool: 'var(--color-chart-2)',
  other: 'var(--color-neutral-400)',
}

/** 时间线堆叠条的类别顺序（和「当前上下文」一致）。 */
const STACK_KEYS = ['system', 'tools', 'user', 'inject', 'skill', 'assistant', 'toolResult']

const ROW = 'flex min-w-0 items-center gap-2 py-1 text-body-2-regular'
const LINE = ROW + ' border-t border-separator-border'
const NUM = 'shrink-0 tabular-nums text-caption-1-medium text-text-secondary'
const HINT = 'text-caption-1-regular text-text-tertiary'
const DOT = 'size-2 shrink-0 rounded-sm'

function colorOf(key, fallbackIndex) {
  return COLORS[key] ?? `var(--color-chart-${(fallbackIndex % 9) + 1})`
}

/** 环形图：不引图表库，用 SVG 圆环的 dasharray 分段。 */
function Donut({ parts, center, caption, unit = 'tokens' }) {
  const { h } = client()
  const segments = donutSegments((parts ?? []).map(part => ({ key: part.key, value: part.value })))
  return h('div', { className: 'relative size-28 shrink-0', 'data-context-donut': '' },
    h('svg', { viewBox: '0 0 100 100', className: 'size-full', role: 'img', 'aria-label': caption },
      h('title', null, caption),
      h('circle', { cx: 50, cy: 50, r: 40, fill: 'none', stroke: 'var(--color-background-tertiary-default)', strokeWidth: 11 }),
      segments.map((segment, index) => (segment.length <= 0 ? null : h('circle', {
        key: segment.key,
        cx: 50, cy: 50, r: 40, fill: 'none',
        stroke: colorOf(segment.key, index),
        strokeWidth: 11,
        strokeDasharray: `${segment.length} ${segment.circumference - segment.length}`,
        strokeDashoffset: -segment.offset,
        transform: 'rotate(-90 50 50)',
      })))),
    h('div', { className: 'pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-0.5' },
      h('span', { className: 'text-body-2-semibold tabular-nums text-text-primary' }, center),
      h('span', { className: HINT }, unit)))
}

/** 一行图例：色块 + 名称 + 数值 + 占比。 */
function LegendRow({ part, value, index }) {
  const { h } = client()
  return h('div', { key: part.key, className: 'flex min-w-0 items-center gap-2 text-caption-1-regular' },
    h('span', { className: DOT, style: { background: colorOf(part.key, index) } }),
    h('span', { className: 'min-w-0 flex-1 truncate text-text-secondary', title: part.label }, part.label),
    h('span', { className: 'shrink-0 tabular-nums text-text-primary' }, value),
    h('span', { className: `${NUM} w-8 text-end` }, (part.percent ?? 0) + '%'))
}

/** 堆叠条：按 percent 铺开，宽度取整到 0.1%。 */
function StackBar({ parts, height = 10, label }) {
  const { h } = client()
  const visible = (parts ?? []).filter(part => (part.percent ?? 0) > 0)
  return h('div', {
    style: { display: 'flex', height, borderRadius: height / 2, overflow: 'hidden', background: 'var(--color-background-tertiary-default)' },
    role: 'img',
    'aria-label': label,
    'data-context-stack': '',
  },
    visible.map((part, index) => h('span', {
      key: part.key,
      title: `${part.label} ${fmtTokens(part.tokens)}（${part.percent}%）`,
      style: { width: part.percent + '%', background: colorOf(part.key, index) },
    })))
}

/** 时间线：每一步一条堆叠柱；纵轴按**本次会话峰值**缩放（按窗口缩放时曲线会贴底，看不出增长），
 *  窗口放到脚注里说 —— 峰值得是窗口的几分之几，一眼能算。压缩点描虚线。 */
function Timeline({ points, window: windowSize }) {
  const { h } = client()
  const list = Array.isArray(points) ? points : []
  const peak = list.reduce((max, point) => Math.max(max, Number(point?.used ?? 0)), 0)
  const scaleMax = Math.max(peak, Number(windowSize ?? 0) > 0 && peak === 0 ? Number(windowSize) : 1)
  return h('div', { className: 'flex h-28 items-end gap-[2px]', 'data-context-timeline': '' },
    list.map(point => {
      const height = Math.max(2, Math.round((Number(point?.used ?? 0) / scaleMax) * 100))
      const sum = STACK_KEYS.reduce((total, key) => total + Number(point?.chars?.[key] ?? 0), 0) || 1
      return h('div', {
        key: point.index,
        className: 'flex min-w-0 flex-1 items-end',
        style: { height: '100%' },
        title: `T${point.turn} S${point.step}：${fmtTokens(point.used)} tokens${point.compact === true ? '（这一轮上下文被压缩）' : ''}`,
        'data-context-point': point.compact === true ? 'compact' : '',
      },
        h('div', {
          style: {
            display: 'flex', flexDirection: 'column-reverse', width: '100%', height: height + '%',
            borderRadius: 2, overflow: 'hidden',
            outline: point.compact === true ? '1px dashed var(--color-status-yellow-text)' : 'none',
            outlineOffset: 1,
          },
        },
          STACK_KEYS.map((key, index) => {
            const share = (Number(point?.chars?.[key] ?? 0) / sum) * 100
            return share <= 0 ? null : h('span', { key, style: { height: share + '%', background: colorOf(key, index) } })
          })))
    }))
}

/**
 * 一个智能体的全部统计卡。profile 为空时给空态，不画空图。
 * @param expertLabel 「架构师（architect）」这类一行认得出的专家标签
 * @param taskLabel  「卡 DEV-001 标题」或空
 * @param options    同一专家的其它会话（>1 时给下拉，能切过去看那一次的统计）
 * @param onPick     选另一个会话时回调（传 sessionId）
 */
export function ContextStats({ profile, expertLabel = '', taskLabel = '', options = [], onPick }) {
  const { h } = client()
  if (profile === null || typeof profile !== 'object') return h(EmptyState, { title: '这次会话还没有统计', hint: '日志里没有模型调用记录（可能是刚建好、还没跑过）' })
  if (Number(profile.calls ?? 0) === 0) return h(EmptyState, { title: '这次会话还没有模型调用', hint: '等这一卡跑起来再回来看，就会有 Token 与耗时统计' })
  const tokens = profile.tokens ?? { total: 0, parts: [] }
  const context = profile.context ?? { used: 0, estimated: 0, window: 0, percent: 0, parts: [] }
  const timing = profile.timing ?? { total: 0, wall: 0 }
  const cacheHit = profile.cacheHit === null || profile.cacheHit === undefined ? null : Math.round(profile.cacheHit * 1000) / 10
  const events = Array.isArray(profile.events) ? profile.events : []
  const points = Array.isArray(profile.timeline) ? profile.timeline : []
  const compactions = points.filter(point => point.compact === true).length
  const peakUsed = points.reduce((max, point) => Math.max(max, Number(point?.used ?? 0)), 0)
  const browserParts = context.parts ?? []

  const tokenCard = h(ChartCard, {
    title: 'Token 统计',
    aside: cacheHit === null ? '缓存命中 未知' : '缓存命中 ' + cacheHit + '%',
    footer: '总共 ' + fmtTokens(tokens.total) + ' · ' + Number(profile.calls ?? 0) + ' 次模型调用' + (Number(profile.retries ?? 0) > 0 ? ' · 重试 ' + profile.retries + ' 次' : ''),
    hint: '每轮请求都会重发系统提示词与工具定义，所以这是累计发送量',
  },
    h('div', { className: 'flex min-w-0 items-center gap-4' },
      h(Donut, { parts: (tokens.parts ?? []).map(part => ({ key: part.key, value: part.tokens })), center: fmtTokens(tokens.total), caption: 'Token 统计' }),
      h('div', { className: 'grid min-w-0 flex-1 grid-cols-2 gap-x-4' },
        (tokens.parts ?? []).map((part, index) => h(LegendRow, { key: part.key, part, value: fmtTokens(part.tokens), index })))))

  const timingParts = [
    { key: 'wait', label: '模型等待', value: timing.wait },
    { key: 'think', label: '模型思考', value: timing.think },
    { key: 'reply', label: '模型回复', value: timing.reply },
    { key: 'params', label: '工具参数', value: timing.params },
    { key: 'tool', label: '工具执行', value: timing.tool },
    { key: 'other', label: '其他开销', value: timing.other },
  ].map(part => ({ ...part, percent: timing.total > 0 ? Math.round((Number(part.value ?? 0) / timing.total) * 100) : 0 }))
  const timingCard = h(ChartCard, {
    title: '耗时统计',
    aside: '活跃 ' + fmtDuration(timing.total),
    footer: '会话跨度 ' + fmtDuration(timing.wall),
    hint: '只算真正在跑的时间：两次派单之间挂着等下一张卡的时间不算进来',
  },
    h('div', { className: 'flex min-w-0 items-center gap-4' },
      h(Donut, { parts: timingParts.map(part => ({ key: part.key, value: part.value })), center: fmtDuration(timing.total), caption: '耗时统计', unit: '活跃' }),
      h('div', { className: 'grid min-w-0 flex-1 grid-cols-2 gap-x-4' },
        timingParts.map((part, index) => h('div', { key: part.key, className: 'flex min-w-0 items-center gap-2 text-caption-1-regular' },
          h('span', { className: DOT, style: { background: colorOf(part.key, index) } }),
          h('span', { className: 'min-w-0 flex-1 truncate text-text-secondary' }, part.label),
          h('span', { className: 'shrink-0 tabular-nums text-text-primary' }, fmtDuration(part.value)),
          h('span', { className: `${NUM} w-8 text-end` }, part.percent + '%'))))))

  const contextCard = h(ChartCard, {
    title: '当前上下文',
    className: 'xl:col-span-2',
    aside: '窗口 ' + fmtTokens(context.window) + ' tokens',
    footer: '估算合计 ≈ ' + fmtTokens(context.estimated) + '（按字符估）· 引擎实测 ' + fmtTokens(context.used) + '（usage 的输入 + 缓存读）',
    hint: '这一次请求真正喂给模型的内容：系统提示词 + 工具定义 + 消息历史',
  },
    h('div', { className: 'flex min-w-0 items-baseline gap-2' },
      h('span', { className: 'text-title-3-semibold tabular-nums text-text-primary' }, fmtTokens(context.used)),
      h('span', { className: HINT }, '/ ' + fmtTokens(context.window) + ' tokens'),
      h('span', {
        className: 'ms-auto rounded-md px-2 py-0.5 text-caption-1-medium ' + ((context.percent ?? 0) >= 80 ? 'bg-status-rose-background text-status-rose-text' : 'bg-background-secondary-default text-text-secondary'),
      }, (context.percent ?? 0) + '% 已用')),
    h(StackBar, { parts: browserParts, height: 12, label: '当前上下文的类别构成' }),
    h('div', { className: 'grid min-w-0 grid-cols-2 gap-x-4 md:grid-cols-3' },
      browserParts.map((part, index) => h(LegendRow, { key: part.key, part, value: fmtTokens(part.tokens), index }))))

  const timelineCard = h(ChartCard, {
    title: '上下文时间线',
    className: 'xl:col-span-2',
    aside: points.length + ' 个采样点' + (compactions > 0 ? ' · 压缩 ' + compactions + ' 次' : ' · 全程没有压缩'),
    footer: points.length === 0
      ? '还没有数据'
      : '从 T' + points[0].turn + ' 到 T' + points[points.length - 1].turn + ' · 峰值 ' + fmtTokens(peakUsed) + ' / 窗口 ' + fmtTokens(context.window) + '（' + (context.percent ?? 0) + '%）· 虚线框是压缩点',
    hint: '看它在第几步顶到天花板、压缩之后有没有掉下来',
  },
    points.length === 0
      ? h(EmptyState, { title: '还没有可画的时间线' })
      : h(Timeline, { points, window: context.window }))

  const browserCard = h(ChartCard, {
    title: '上下文浏览器',
    aside: browserParts.reduce((sum, part) => sum + Number(part.count ?? 0), 0) + ' 项',
    footer: '按类别看「这一轮上下文里有什么、各占多少」',
  },
    browserParts.map((part, index) => h('div', { key: part.key, className: LINE },
      h('span', { className: DOT, style: { background: colorOf(part.key, index) } }),
      h('span', { className: 'min-w-0 flex-1 truncate text-text-secondary', title: part.label }, part.label),
      h('span', { className: NUM + ' w-14 text-end' }, Number(part.count ?? 0) + ' 项'),
      h('span', { className: NUM + ' w-14 text-end' }, fmtTokens(part.tokens)),
      h('span', { className: NUM + ' w-10 text-end' }, (part.percent ?? 0) + '%'))))

  /* 这张卡回答的是「什么在吃我的上下文」——那是统计问题（issue #250：251 个注入只露 24 条、
     其中 17 个名额还被压缩点占掉）。所以先按来源聚合，再给最近几条样本。 */
  const inject = profile.inject !== null && typeof profile.inject === 'object' ? profile.inject : null
  const sample = events.slice(0, 8)
  const eventCard = h(ChartCard, {
    title: '上下文事件',
    aside: inject === null ? '没有注入事件' : '共 ' + inject.total.count + ' 次 · ' + fmtTokens(inject.total.tokens),
    footer: inject === null
      ? ''
      : '按来源聚合（token 按字符估算）· 下面是最近 ' + sample.length + ' 条样本；压缩点最多留 4 条，不再挤掉真实注入',
  },
    inject === null
      ? h(EmptyState, { title: '这次会话没有注入事件', hint: '没有技能目录更新、状态快照或压缩' })
      : [
        ...inject.rows.map((row, index) => h('div', { key: 'src-' + row.source, className: LINE },
          h('span', { className: DOT, style: { background: colorOf(String(row.source), index) } }),
          h('span', { className: 'min-w-0 flex-1 truncate text-text-secondary', title: row.label }, row.label),
          h('span', { className: NUM + ' w-14 text-end' }, row.count + ' 次'),
          h('span', { className: NUM + ' w-16 text-end' }, fmtTokens(row.tokens)),
          h('span', { className: NUM + ' w-10 text-end' }, (row.percent ?? 0) + '%'))),
        inject.hidden > 0 ? h('div', { className: HINT }, '还有 ' + inject.hidden + ' 类来源没列出（占比更小）') : null,
        sample.length === 0 ? null : h('div', { className: HINT + ' mt-1' }, '最近事件'),
        ...sample.map((event, index) => h('div', { key: String(event.at) + '-' + index, className: LINE },
          h('span', {
            className: 'shrink-0 rounded px-1.5 py-0.5 text-caption-2-medium '
              + (event.kind === 'compact' ? 'bg-status-yellow-background text-status-yellow-text' : 'bg-background-secondary-default text-text-secondary'),
          }, event.kind === 'compact' ? '压缩' : '注入'),
          h('span', { className: 'min-w-0 flex-1 truncate text-text-secondary', title: event.label }, event.label),
          h('span', { className: HINT + ' shrink-0' }, 'T' + event.turn + ' S' + event.step),
          h('span', { className: NUM + ' w-20 text-end' }, event.kind === 'compact'
            ? fmtTokens(event.from) + ' → ' + fmtTokens(event.to)
            : '+' + fmtTokens(event.tokens)))),
      ])

  const sessionName = String(profile.title ?? '').trim() || String(profile.sessionId ?? '').trim() || '（未命名会话）'
  const picker = Array.isArray(options) && options.length > 1
    ? h(Select, {
      className: 'w-80',
      value: String(profile.sessionId ?? ''),
      options: options.map(item => ({
        value: String(item.sessionId ?? ''),
        label: (String(item.title ?? '').trim() || String(item.taskId ?? '').trim() || String(item.sessionId ?? '')) + ' · ' + fmtTime(Number(item.at ?? 0)),
      })),
      'aria-label': '选择要看的会话',
      onChange: event => { if (typeof onPick === 'function') onPick(event.target.value) },
    })
    : null
  return h('div', { className: 'mt-1 flex min-w-0 flex-col gap-3', 'data-context-stats': '' },
    h('div', { className: 'flex min-w-0 flex-wrap items-center gap-2', 'data-context-head': '' },
      h('span', { className: 'text-body-2-semibold text-text-primary', 'data-context-expert': '' }, expertLabel),
      h('span', { className: 'min-w-0 truncate text-body-2-regular text-text-secondary', title: String(profile.sessionId ?? ''), 'data-context-session': '' }, '会话「' + sessionName + '」'),
      taskLabel === '' ? null : h('span', { className: HINT, 'data-context-task': '' }, taskLabel),
      h('span', { className: HINT }, '· ' + (profile.model === '' ? '模型未知' : profile.model) + ' · ' + Number(profile.turns ?? 0) + ' 轮 / ' + Number(profile.steps ?? 0) + ' 步 · 工具 ' + Number(profile.toolCalls ?? 0) + ' 次' + (profile.startedAt > 0 ? ' · 起于 ' + fmtTime(Math.round(profile.startedAt)) : '')),
      picker),
    h('div', { className: 'grid min-w-0 grid-cols-1 gap-3 xl:grid-cols-2' },
      tokenCard, timingCard, contextCard, timelineCard, browserCard, eventCard))
}
