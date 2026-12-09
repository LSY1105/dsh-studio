/* 专家模型路由的离线体检（纯函数）。
 *
 * 为什么要有（REQ-2026-002 / p1 · FM-3）：
 * 专家的 `model` 写成**裸 id**（不带 provider）时，dispatcher 的 modelFor()
 * 会把它挂到**当前唯一授权的 provider** 下面去解析 —— 本机实测
 * `deepseek-v4.1-flash` 被挂到 `minimax-cn` 下，而该 provider 下没有这个型号，
 * 于是每一轮都报 `UNKNOWN_MODEL`：派单在跑、0 工具调用、0 token、1–2 秒秒退。
 * 这个错误只有在派单失败之后才暴露，而失败只花 1–2 秒，人几乎看不见。
 *
 * 所以把校验搬到**保存时**（方案 D3）：model 必须写成 provider/model，
 * provider 必须在本机授权目录里，model 必须存在于该 provider 下；
 * 不通过就拒绝保存，并回显「本机可用的是 …」这种能直接抄的候选值。
 *
 * 这里只做判定与提示文案，不碰 IO：授权目录由调用方从 llm 服务取（index.js 的
 * listModels），所以同一份逻辑既能被路由用，也能被离线探针用。
 */

/** 一条 model 写法拆成 provider / model。
 *  bare=true 表示写的是裸 id（没有 provider 前缀）。 */
export function parseModelSpec(spec) {
  const raw = String(spec ?? '').trim()
  if (raw === '') return { raw: '', provider: '', model: '', bare: false, empty: true }
  const slash = raw.indexOf('/')
  if (slash <= 0) return { raw, provider: '', model: raw, bare: true, empty: false }
  return { raw, provider: raw.slice(0, slash).trim(), model: raw.slice(slash + 1).trim(), bare: false, empty: false }
}

/** 授权目录索引：provider → 该 provider 下的模型集合。
 *  目录形如 [{ provider:'minimax-cn', model:'MiniMax-M3.1-Flash', name:'' }]。 */
export function catalogIndex(catalog) {
  const providers = new Map()
  for (const item of Array.isArray(catalog) ? catalog : []) {
    const provider = String(item?.provider ?? '').trim()
    const model = String(item?.model ?? '').trim()
    if (provider === '' || model === '') continue
    if (!providers.has(provider)) providers.set(provider, new Set())
    providers.get(provider).add(model)
  }
  return providers
}

/** 能直接抄的候选值：provider/model。 */
export function candidateSpecs(index, limit = 8) {
  const out = []
  for (const [provider, models] of index) {
    for (const model of models) {
      out.push(`${provider}/${model}`)
      if (out.length >= limit) return out
    }
  }
  return out
}

/**
 * 校验一条 model 写法。
 * 返回 { ok, code, error, candidates }：
 *   code = ok | empty | model_bare_id | model_provider_unknown | model_unknown | catalog_unavailable
 *
 * 规则①（裸 id）不需要授权目录，永远生效；
 * 规则②③（provider / model 存在性）需要授权目录 —— 拿不到目录时**不拦**，
 * 否则宿主没装 llm 服务时会把所有专家的保存都挡死。
 */
export function validateModelSpec(spec, catalog, options = {}) {
  const parsed = parseModelSpec(spec)
  const index = options.index instanceof Map ? options.index : catalogIndex(catalog)
  const limit = Number(options.limit ?? 8) > 0 ? Number(options.limit) : 8
  if (parsed.empty === true) return { ok: true, code: 'empty', error: '', candidates: [] }
  if (parsed.bare === true) {
    const candidates = candidateSpecs(index, limit)
    return {
      ok: false,
      code: 'model_bare_id',
      error: `模型要写成 provider/model：你写的是「${parsed.raw}」；本机可用的是 ${candidates.join(' / ') || '（还没拿到本机授权目录，先到「设置 → 专家」看可用模型）'}`,
      candidates,
    }
  }
  if (index.size === 0) return { ok: true, code: 'catalog_unavailable', error: '', candidates: [] }
  const models = index.get(parsed.provider)
  if (models === undefined) {
    const providers = [...index.keys()]
    const candidates = providers.map(provider => `${provider}/${[...index.get(provider)][0]}`)
    return {
      ok: false,
      code: 'model_provider_unknown',
      error: `provider「${parsed.provider}」不在本机授权目录里：可用的是 ${providers.join(' / ') || '（空）'}`,
      candidates,
    }
  }
  if (models.has(parsed.model) === false) {
    const candidates = [...models].slice(0, limit).map(model => `${parsed.provider}/${model}`)
    return {
      ok: false,
      code: 'model_unknown',
      error: `provider「${parsed.provider}」下没有模型「${parsed.model}」：可用的是 ${candidates.join(' / ') || '（空）'}`,
      candidates,
    }
  }
  return { ok: true, code: 'ok', error: '', candidates: [] }
}

/**
 * 校验一批专家。返回 { ok, problems }：
 * problems = [{ id, name, model, code, error, candidates }]，第一条即最该报的。
 */
export function validateExpertModels(experts, catalog, options = {}) {
  const index = options.index instanceof Map ? options.index : catalogIndex(catalog)
  const problems = []
  const list = Array.isArray(experts) ? experts : []
  for (const expert of list) {
    const result = validateModelSpec(expert?.model, catalog, { ...options, index })
    if (result.ok === true) continue
    problems.push({
      id: String(expert?.id ?? ''),
      name: String(expert?.name ?? ''),
      model: String(expert?.model ?? ''),
      code: result.code,
      error: result.error,
      candidates: result.candidates,
    })
  }
  return { ok: problems.length === 0, problems }
}

/** 本次改动里「模型变了」的专家（新增的也算）。
 *  只查改过的：库里早就有的陈旧写法不该把不相干的配置保存一起挡死。 */
export function changedExperts(before, after) {
  const previous = new Map()
  for (const expert of Array.isArray(before) ? before : []) {
    previous.set(String(expert?.id ?? expert?.name ?? ''), expert)
  }
  const out = []
  for (const expert of Array.isArray(after) ? after : []) {
    const id = String(expert?.id ?? expert?.name ?? '')
    const old = previous.get(id)
    if (old === undefined) { out.push(expert); continue }
    if (String(old?.model ?? '') !== String(expert?.model ?? '')) out.push(expert)
  }
  return out
}

/** 不通过就抛错（带结构化载荷）：路由层据此回 400 + 候选值。 */
export function assertExpertModels(experts, catalog, options = {}) {
  const result = validateExpertModels(experts, catalog, options)
  if (result.ok === true) return result
  const first = result.problems[0]
  const error = new Error(`专家「${first.name || first.id}」的模型「${first.model}」不可用：${first.error}`)
  error.code = 'model_invalid'
  error.problems = result.problems
  throw error
}
