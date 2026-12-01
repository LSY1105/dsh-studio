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

/** 时长：101ms / 42.6s / 3m41s —— 和宿主「耗时统计」面板同一套写法。 */
export function fmtDuration(ms) {
  const value = Math.max(0, Number(ms) || 0)
  if (value < 1000) return Math.round(value) + 'ms'
  if (value < 60000) return (value / 1000).toFixed(1) + 's'
  const minutes = Math.floor(value / 60000)
  const seconds = Math.round((value % 60000) / 1000)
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
