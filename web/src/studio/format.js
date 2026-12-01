/* Small date formatters shared by every list in the panel. */

export function fmtTime(value) {
  if (typeof value !== 'number' || value === 0) return '—'
  const date = new Date(value)
  const pad = n => String(n).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function fmtDate(value) {
  if (typeof value !== 'number' || value === 0) return '—'
  const date = new Date(value)
  const pad = n => String(n).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** token 数：5.2k / 908.5k / 2.5M —— 和宿主「Token 统计」面板同一套写法。 */
export function fmtTokens(value) {
  const size = Number(value) || 0
  if (size >= 1000000) return (size / 1000000).toFixed(1) + 'M'
  if (size >= 100000) return Math.round(size / 1000) + 'k'
  if (size >= 1000) return (size / 1000).toFixed(1) + 'k'
  return String(Math.round(size))
}

/**
 * 时长：101ms / 42.6s / 3m41s / 7h12m / 18d21h（紧凑写法，和「3m41s」一致）。
 * 长跨度不写成「27192m60s」：超过 1 小时按 h/m、超过 1 天按 d/h 记（会话被隔了半个月再唤醒时，
 * 墙钟跨度就是这么长）；秒先四舍五入再进位，避免出现 60 秒。
 */
export function fmtDuration(ms) {
  const value = Math.max(0, Number(ms) || 0)
  if (value < 1000) return Math.round(value) + 'ms'
  // 59.5s 往上交给分钟那条路：否则 toFixed(1) 会写出「60.0s」
  if (value < 59500) return (value / 1000).toFixed(1) + 's'
  let seconds = Math.round(value / 1000)
  const days = Math.floor(seconds / 86400)
  seconds -= days * 86400
  const hours = Math.floor(seconds / 3600)
  seconds -= hours * 3600
  const minutes = Math.floor(seconds / 60)
  seconds -= minutes * 60
  if (days > 0) return days + 'd' + (hours > 0 ? hours + 'h' : '')
  if (hours > 0) return hours + 'h' + (minutes > 0 ? minutes + 'm' : '')
  return minutes + 'm' + seconds + 's'
}

/**
 * 环形图分段：把 [{key, value}] 变成每一段的圆弧长度与起点偏移（SVG circle 的 dasharray/offset 用）。
 * 纯函数，自己算周长，方便单测 —— 段长为 0 的段也要留位置，否则后续段会错位。
 */
export function donutSegments(parts, radius = 40) {
  const circumference = 2 * Math.PI * radius
  const list = Array.isArray(parts) ? parts : []
  const total = list.reduce((sum, part) => sum + Math.max(0, Number(part?.value ?? 0)), 0)
  let offset = 0
  return list.map(part => {
    const value = Math.max(0, Number(part?.value ?? 0))
    const share = total === 0 ? 0 : value / total
    const length = circumference * share
    const row = { key: String(part?.key ?? ''), length, offset, percent: Math.round(share * 1000) / 10, radius, circumference }
    offset += length
    return row
  })
}
/** 时长（毫秒 → 人话）：不到 1 分钟用秒，否则用分；「平均耗时 2344 秒」应写「39 分钟」。 */
export function fmtElapsed(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000))
  if (total < 60) return total + ' 秒'
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return seconds === 0 ? minutes + ' 分钟' : minutes + ' 分 ' + seconds + ' 秒'
}
