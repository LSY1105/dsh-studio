/* 交付物的合并规则（纯函数）。
 *
 * 2026-12-01 真机：待评审 / 待测试 / 待验收的卡上一片「缺正文」——
 * 因为 /task/update 传 artifacts 是**整体替换**：一次「推卡」就把别人登记过、带正文的交付物
 * 冲成只有标题的空壳（sanitizeArtifact 对字符串只给 title）。这里改成合并：
 *   · 同 id 或同标题的，新条目没正文就继承旧正文（ref / doc / docs 一起继承）；
 *   · 旧的**有正文**、新清单里又没有同名条目时保留它 —— 推卡不该顺手删证据；
 *   · 其余按新清单（顺序也按新的）。
 */
/** 交付物登记后要不要立刻归档到云盘。
 *
 *  显式参数优先（true / false）；没传时看设置里的「专家登记交付物时自动归档」
 *  （`config.feishu.autoSyncArtifacts`，默认开）。
 *  以前这个开关**只写不读** —— 关掉也没用，归档照旧（2026-12-01 真机：用户以为关了，
 *  云盘文件夹还在涨）。 */
export function wantsArtifactSync(config, sync) {
  if (sync === true) return true
  if (sync === false) return false
  return config?.feishu?.autoSyncArtifacts !== false
}

export function mergeArtifacts(existing, incoming) {
  const old = Array.isArray(existing) ? existing : []
  const next = Array.isArray(incoming) ? incoming : []
  const idOf = item => String(item?.id ?? '').trim()
  const titleOf = item => String(item?.title ?? '').trim().toLowerCase()
  const oldById = new Map(old.map(item => [idOf(item), item]).filter(([key]) => key !== ''))
  const oldByTitle = new Map(old.map(item => [titleOf(item), item]).filter(([key]) => key !== ''))
  const used = new Set()
  const out = next.map(item => {
    const previous = oldById.get(idOf(item)) ?? oldByTitle.get(titleOf(item))
    if (previous === undefined) return item
    used.add(previous)
    if (String(item?.content ?? '') !== '') return item
    return {
      ...previous,
      ...item,
      content: String(previous.content ?? ''),
      ref: String(item?.ref ?? '') === '' ? String(previous.ref ?? '') : item.ref,
      doc: item?.doc !== undefined && item.doc !== null ? item.doc : previous.doc,
      docs: item?.docs !== undefined && item.docs !== null ? item.docs : previous.docs,
    }
  })
  for (const item of old) {
    if (used.has(item)) continue
    if (String(item?.content ?? '').trim() === '') continue
    out.push(item)
  }
  return out
}
