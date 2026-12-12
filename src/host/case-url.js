// p4 端口漂移自愈 · 用例地址与失败分类（纯函数，domain 无关）
// 设计权威稿：tmp/p4-design.md §4/§5/§6。两个独立能力：
//   1) 识别「把本机端口写死进用例」的地址，作为 preflight 的可选拦截；
//   2) 失败的结构化分类（network / auth / assert），区分环境性红与产品缺陷。

/** 判断是否把本机固定端口写死进用例地址。仅 http(s) + 127.0.0.1/localhost + 显式端口算。 */
export function isFixedLocalPortUrl(value) {
  if (typeof value !== 'string' || value.trim() === '') return false
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') return false
    return url.port !== ''
  } catch {
    return false
  }
}

const NETWORK_ERROR_NAMES = new Set(['TimeoutError', 'AbortError'])
const NETWORK_ERROR_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE'])
const NETWORK_ERROR_TEXT = /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|EPIPE|socket hang up|fetch failed|network/i

/**
 * 从 fetch 抛出的 error 归类为 'network'，否则返回 ''（交给断言失败判定）。
 * 只看错误对象本身的 name / code / cause.code / message，不碰用例 body/期望值。
 */
export function failureKindFromError(error) {
  if (!error) return ''
  if (typeof error === 'string') return NETWORK_ERROR_TEXT.test(error) ? 'network' : ''
  if (NETWORK_ERROR_NAMES.has(error?.name)) return 'network'
  if (NETWORK_ERROR_CODES.has(error?.code)) return 'network'
  if (NETWORK_ERROR_CODES.has(error?.cause?.code)) return 'network'
  if (typeof error?.message === 'string' && NETWORK_ERROR_TEXT.test(error.message)) return 'network'
  return ''
}

/** autoLocal（继承宿主 Cookie 会话）下，401/403 归 'auth'；其它情况不归类。 */
export function failureKindFromStatus(status, autoLocal) {
  if (autoLocal !== true) return ''
  return status === 401 || status === 403 ? 'auth' : ''
}

/** 旧正则探针：连不上/超时/DNS/网关类信号；404 不算（路径写错通常是真缺陷）。 */
export function legacyEnvFailureProbe(text) {
  const value = String(text ?? '')
  if (value === '') return false
  return /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ETIMEDOUT|ESOCKETTIMEDOUT|socket hang up|getaddrinfo|connect ECONN|connection refused|Network Error|network error|timed out|timeout of \d+|502 Bad Gateway|504 Gateway|Bad Gateway|ENV_UNAVAILABLE|连不上|连接被拒绝|不可达|服务未就绪|环境不可用|环境没起来|baseUrl 没配/i.test(value)
}

/**
 * 是否因「环境性红」跳过开缺陷：结构化 kind（network/auth）优先，
 * 未打结构化标记时回落到调用方给的旧正则探针（兼容 0.25.6 既有行为）。
 * @param {object} member 带 lastRun?.kind 或 kind 的用例/运行结果对象
 * @param {(s: string)=>boolean} legacyProbe 旧正则探针，形如 s => /ECONNREFUSED/.test(s)
 */
export function shouldSkipEnvBug(member, legacyProbe) {
  const run = member?.lastRun ?? member
  const kind = run?.kind ?? member?.kind
  if (kind === 'network') return true
  if (kind === 'auth') {
    // 设计 §4：auth 仅在 autoLocal（或预检未授权，后者整卡不跑到不了这里）时跳过，
    // 否则照常派生缺陷，不能吞掉真实鉴权回归。autoLocal 由执行时写进 lastRun。
    return run?.autoLocal === true || member?.autoLocal === true
  }
  if (kind) return false // 明确打了其它 kind（如 assert）就不回落旧正则
  if (typeof legacyProbe !== 'function') return false
  const evidence = [member?.note, member?.actual, member?.error]
    .filter(v => v != null && v !== '')
    .map(String)
    .join(' · ')
  try {
    return legacyProbe(evidence) === true
  } catch {
    return false
  }
}
