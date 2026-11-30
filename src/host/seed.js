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
    /* 上限 300：原来是 60，沉淀到 76 个时**静默丢掉后 16 个**（排在前 60 之外的整批消失），
       害得「专家引用的技能不存在」。教训：这类静默截断必须留足余量 + 有测试盯着「磁盘数 == 加载数」。 */
    for (const name of readdirSync(skillsDir).sort().slice(0, 300)) {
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

/** 这次启动该不该播种，以及播到什么程度。
 *
 *  - 'full'   ：库是空的（新装 / 清库）→ 专家 + 技能全播；或以前播过种、现在种子版本升了；
 *  - 'skills' ：**库里有东西、但从没播过种**的老实例 → **只补技能，不塞专家**。
 *               为什么不塞专家：升级一次突然多出 5 位内置专家不是用户要的，技能则是纯知识、只增不改名；
 *               判据更保守：同名技能一律跳过（mergeSeed 的 merge 模式），用户改过的不会被冲掉。
 *  - null     ：不用播。
 *
 *  2026-11-30：用户要求「别的用户装了插件就能直接用专家与对应技能」，而他自己两台机器上库都不空，
 *  所以补了 'skills' 这一档 —— 以前这两种情况都被判成「不播」，沉淀了也传不过去。 */
export function seedMode(state, seed) {
  if (seed === null) return null
  const applied = Number(state?.seed?.applied) || 0
  const seeded = applied > 0
  const empty = (state?.experts ?? []).length === 0 && (state?.skills ?? []).length === 0
  const newer = applied < Number(seed.seedVersion)
  if (!newer) return null
  if (seeded || empty) return 'full'
  return 'skills'
}

/** 兼容旧签名的布尔版（路由与测试还在用）。 */
export function shouldApplySeed(state, seed) {
  return seedMode(state, seed) !== null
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
  /* 三档：空库/播种过 → 全播；老库（有内容但没播过种）→ 只补技能；其余不播。 */
  const mode = seedMode(current, seed)
  if (mode === null) return { ok: true, skipped: "already-applied" }
  /* 老库只补技能：技能是知识（同名跳过、只增不改），专家不塞 —— 突然多 5 位内置专家不是用户要的。 */
  const seedForMerge = mode === "skills" ? { ...seed, experts: [] } : seed
  const merged = mergeSeed(current, seedForMerge, { mode: "merge" })
  await store.mutate(draft => {
    draft.config.experts = merged.experts
    draft.seed = merged.seed
  })
  if (typeof skills?.mutate === "function") {
    await skills.mutate(draft => { draft.skills = merged.skills })
    if (merged.added > 0) await skills.syncAll().catch(() => {})
  }
  log(`[dsh-studio] 内置种子（${mode === "skills" ? "老库只补技能" : "全新安装全播"}）：新增 ${merged.added} 项，跳过 ${merged.skipped} 项`)
  return { ok: true, added: merged.added, updated: merged.updated, skipped: merged.skipped }
}
