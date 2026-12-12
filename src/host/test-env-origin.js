// p4 端口漂移自愈 · autoLocal 的运行时 origin 缓存（进程内单值）
// 设计权威稿：tmp/p4-design.md §3/§4。来源唯一：handler  decorated 的 req → originOf(req)。
// 显式 origin 入参（HTTP 路由 / studio 工具已传）永远优先于缓存；缓存只填补没传的调用点。

let cachedOrigin = ''

/** 只认带端口的 http(s) 绝对地址，拒绝相对路径、无端口、非 http(s)。 */
export function validOrigin(value) {
  if (typeof value !== 'string' || value.trim() === '') return false
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
    // URL 会把默认端口归一化掉（:443/:80 → ''），所以按原始 authority 判断是否显式写了端口。
    return /^https?:\/\/[^/:\s]+:\d+(?:[/?#]|$)/i.test(value.trim())
  } catch {
    return false
  }
}

/** 从 HTTP 请求的 Host/X-Forwarded-Proto 提取并记下运行时 origin（供 handler 一行调用）。 */
export function noteOriginFromRequest(req) {
  const proto = String(req?.headers?.['x-forwarded-proto'] ?? 'http').split(',')[0].trim() || 'http'
  const host = String(req?.headers?.host ?? '').trim()
  return host === '' ? false : noteOrigin(`${proto}://${host}`)
}

/** 记录本轮 HTTP 请求的 origin；空值不覆盖已有值。返回是否写入。 */
export function noteOrigin(origin) {
  if (!validOrigin(origin)) return false
  cachedOrigin = origin
  return true
}

export function currentOrigin() {
  return cachedOrigin
}

/** 仅供测试与启动复位。 */
export function resetOrigin() {
  cachedOrigin = ''
}

/**
 * 解析最终生效 origin：显式入参优先，回落进程缓存；两者都没有返回空串 + 说明。
 * @returns {{origin: string, error: string}}
 */
export function resolveRuntimeOrigin(explicit) {
  if (validOrigin(explicit)) return { origin: explicit, error: '' }
  if (cachedOrigin) return { origin: cachedOrigin, error: '' }
  return { origin: '', error: '未知宿主端口：autoLocal 需要一次面板请求或显式 baseUrl（请求未携带可用 Host，且本进程尚未观测到任何 /studio-api 请求）' }
}

/**
 * autoLocal 生效后的 env（只读副本，绝不改原对象、不回写 config、不重签 Cookie）。
 * 只用运行时 origin 覆盖 baseUrl；Cookie/headers 保持原样，端口错配导致的 401/403 由预检暴露成明确错误。
 * @returns {{env: object, autoLocal: boolean, error: string}}
 */
export function effectiveTestingEnv(env, explicitOrigin) {
  const autoLocal = env?.autoLocal === true
  if (!autoLocal) return { env, autoLocal: false, error: '' }
  const { origin, error } = resolveRuntimeOrigin(explicitOrigin)
  // 有 origin 就用它只读覆盖 baseUrl；没有就整卡不跑——绝不回落写死的旧端口。
  if (origin === '') return { env, autoLocal: true, error }
  return { env: { ...env, baseUrl: origin }, autoLocal: true, error: '' }
}
