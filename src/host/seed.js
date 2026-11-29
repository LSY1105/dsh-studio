/* 内置种子：仓库里 `seeds/` 下的默认专家与技能。
 *
 * 为什么要有它：新装一个实例时，专家与技能原本都在 `~/.dsh`（换机器就没了）。
 * 现在默认值随代码走：`seeds/experts.json` + `seeds/skills/<name>/SKILL.md`。
 *
 * 三条硬规则：
 *   1. **按 id / name 匹配，已存在就跳过** —— 用户改过的 prompt 不能被种子盖回去；
 *   2. **只播一次**：导入后写 `state.seed = { applied, at, names }`，`applied < seedVersion` 时才再跑；
 *   3. **不覆盖、不清空**：本模块只往库里补缺的，删改留给「恢复默认」与「导入种子包」两个显式动作。
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

import { sanitizeExperts, ROLE_IDS } from './domain.js'
import { sanitizeSkills, skillFromMarkdown } from './skill-shape.js'

export const SEED_KIND = 'dsh-studio-seed'

/** 读 seeds 目录：{ seedVersion, experts, skills }。目录不存在时返回 null（没种子就什么都不做）。 */
export function loadSeedFiles(dir) {
  const expertsFile = join(dir, 'experts.json')
  if (!existsSync(expertsFile)) return null
  let parsed
  try {
    parsed = JSON.parse(readFileSync(expertsFile, 'utf8'))
  } catch {
    return null
  }
  const skillsDir = join(dir, 'skills')
  const skills = []
  if (existsSync(skillsDir)) {
    for (const name of readdirSync(skillsDir).slice(0, 60)) {
      const file = join(skillsDir, name, 'SKILL.md')
      if (!existsSync(file)) continue
      try {
        const skill = skillFromMarkdown(name, readFileSync(file, 'utf8'))
        if (skill !== null) skills.push(skill)
      } catch { /* 单个技能坏了不影响其它种子 */ }
    }
  }
  return {
    seedVersion: Math.max(1, Number(parsed?.seedVersion) || 1),
    experts: sanitizeExperts(Array.isArray(parsed?.experts) ? parsed.experts : [], ROLE_IDS),
    skills: sanitizeSkills(skills),
  }
}

/** 要不要跑种子。
 *  **只在两种情况下跑**：① 库是空的（新装/清库）；② 以前播过种、现在种子版本升了。
 *  已有内容却从没播过种的实例（例如一直在用的老库）**不补**——升级一次就多出几位内置专家，
 *  那不是用户要的；要加就显式用「导入种子包」或设置里的恢复按钮。 */
export function shouldApplySeed(state, seed) {
  if (seed === null) return false
  const applied = Number(state?.seed?.applied) || 0
  const seeded = applied > 0
  const empty = (state?.experts ?? []).length === 0 && (state?.skills ?? []).length === 0
  if (!seeded && !empty) return false
  return applied < Number(seed.seedVersion)
}

/**
 * 把种子并进 state（纯函数，返回新对象，不改入参）。
 * mode: 'merge'（默认，缺的补、同名跳过）/ 'replace'（同名覆盖）
 * @returns {{experts:Array, skills:Array, seed:{applied:number,at:number,names:string[]}, added:number, updated:number, skipped:number}}
 */
export function mergeSeed(state, seed, options = {}) {
  const mode = options.mode === 'replace' ? 'replace' : 'merge'
  const now = Number(options.at) || Date.now()
  const experts = Array.isArray(state?.experts) ? [...state.experts] : []
  const skills = Array.isArray(state?.skills) ? [...state.skills] : []
  let added = 0
  let updated = 0
  let skipped = 0
  const names = []

  for (const item of seed?.experts ?? []) {
    const at = experts.findIndex(existing => String(existing.id) === String(item.id))
    if (at < 0) { experts.push({ enabled: true, ...item }); added += 1; names.push(`expert:${item.id}`); continue }
    if (mode === 'replace') { experts[at] = { ...experts[at], ...item }; updated += 1; names.push(`expert:${item.id}`) }
    else skipped += 1
  }
  for (const item of seed?.skills ?? []) {
    const at = skills.findIndex(existing => String(existing.name) === String(item.name))
    if (at < 0) { skills.push({ enabled: true, ...item }); added += 1; names.push(`skill:${item.name}`); continue }
    if (mode === 'replace') { skills[at] = { ...skills[at], ...item }; updated += 1; names.push(`skill:${item.name}`) }
    else skipped += 1
  }

  return {
    experts,
    skills,
    seed: { applied: Number(seed?.seedVersion) || 1, at: now, names },
    added,
    updated,
    skipped,
  }
}

/** 启动时跑一次种子：读 seeds/ → 合并 → 写库 → 把技能物化到 ~/.dsh/skills。
 *  放在这个模块里而不是 index.js：那边有 2700 行棘轮，而且这段与种子逻辑是一件事。
 *  失败不吞：返回 {ok:false,error} 让调用方决定要不要打日志。 */
export async function applySeedAtBoot({ store, skills, seedDir, log = () => {} }) {
  /* 必须等库就绪：ctx.effect 可能早于 store.ready，此时 snapshot() 还是空的，
     会把「空库」判断当真、把种子写进一个随后被真实数据覆盖的内存态。 */
  if (store?.ready !== undefined) await store.ready
  if (skills?.ready !== undefined) await skills.ready
  const seed = loadSeedFiles(seedDir)
  if (seed === null) return { ok: false, error: "没有 seeds/experts.json" }
  const state = store.snapshot()
  /* 专家真源是 config.experts（state.experts 只是给前端的精简名册）；
     技能真源是 SkillLibrary（~/.dsh/skills + JSON），不是 store 里的 state.skills。 */
  const expertsNow = Array.isArray(state?.config?.experts) ? state.config.experts : []
  const skillsNow = typeof skills?.list === "function" ? skills.list() : (Array.isArray(state?.skills) ? state.skills : [])
  const current = { experts: expertsNow, skills: skillsNow, seed: state?.seed ?? null }
  if (!shouldApplySeed(current, seed)) {
    const hasContent = expertsNow.length > 0 || skillsNow.length > 0
    if (hasContent && (Number(state?.seed?.applied) || 0) === 0) {
      /* 老库：已有专家/技能但从没播过种 —— 记下「按设计不补」，免得每次启动都重新判断。 */
      await store.mutate(draft => { draft.seed = { applied: seed.seedVersion, at: Date.now(), names: [], reason: "existing-library" } })
      log("[dsh-studio] 库里已有专家/技能，按设计不导入内置种子（要加请用导入种子包）")
    }
    return { ok: true, skipped: "already-applied" }
  }
  const merged = mergeSeed(current, seed, { mode: "merge" })
  await store.mutate(draft => {
    draft.config.experts = merged.experts
    draft.seed = merged.seed
  })
  if (typeof skills?.mutate === "function") {
    await skills.mutate(draft => { draft.skills = merged.skills })
    if (merged.added > 0) await skills.syncAll().catch(() => {})
  }
  log(`[dsh-studio] 内置种子：新增 ${merged.added} 项，跳过 ${merged.skipped} 项`)
  return { ok: true, added: merged.added, updated: merged.updated, skipped: merged.skipped }
}
