import { mineSkillFromCard } from '../skill-mine.js'
import { skillUsage } from '../skill-usage.js'
import { runtimeSkillState } from '../skills-runtime.js'

const INJECTED = ["isSkillName","readJsonBody","sendJson","skillFromMarkdown","skillFromZip","skillsRoot","getSkills","getRuntimeSkills"]
let host = {
  isSkillName: () => {},
  readJsonBody: () => {},
  sendJson: () => {},
  skillFromMarkdown: () => {},
  skillFromZip: () => {},
  skillsRoot: () => {},
  getSkills: () => undefined,
  getRuntimeSkills: () => undefined,
}
/** 技能库的读写与上传路由。宿主能力由 configureSkillsRoutes() 注入。 */
export function configureSkillsRoutes(services) {
  host = { ...host, ...(services ?? {}) }
}

export async function handleSkillsRoute({ method, route, req, res, store, url }) {
if (method === 'POST' && route === '/skill/mine') {
  // 技能沉淀：把一张卡上真实发生过的证据汇总成一条技能草稿（默认停用，人看过再启用）。
  if (host.getSkills() === undefined) throw new Error('技能库尚未就绪')
  const body = await host.readJsonBody(req)
  const state = store.snapshot()
  const task = state.tasks.find(entry => entry.id === String(body.taskId ?? body.id ?? ''))
  const mined = mineSkillFromCard(state, task, { name: body.name, projects: body.projects })
  if (mined.ok !== true) {
    host.sendJson(res, 400, { ok: false, error: mined.reason })
    return true
  }
  if (body.save === false) {
    host.sendJson(res, 200, { ok: true, skill: mined.skill, evidence: mined.evidence, saved: false })
    return true
  }
  const { skill, file, warning } = await host.getSkills().save(mined.skill)
  host.sendJson(res, 200, {
    ok: true,
    skill,
    evidence: mined.evidence,
    saved: true,
    file: file ?? null,
    warning: warning ?? null,
    skills: host.getSkills().list(),
  })
  return true
}
if (route.startsWith('/skills')) {
  if (host.getSkills() === undefined) throw new Error('技能库尚未就绪')
  if (method === 'GET' && route === '/skills') {
    // 顺带把「被用上过没有」算出来：技能库光有正文看不出价值，得配上台账里的使用证据。
    const usage = new Map(skillUsage(store.snapshot()).map(row => [row.name, row]))
    host.sendJson(res, 200, {
      ok: true,
      root: host.skillsRoot(),
      skills: host.getSkills().list().map(skill => ({ ...skill, usage: usage.get(skill.name) ?? null })),
      onDisk: await host.getSkills().materializedRoots(),
      runtimeSkills: await runtimeSkillState(host.getRuntimeSkills?.()),
    })
    return true
  }
  if (method === 'POST' && route === '/skills/save') {
    const body = await host.readJsonBody(req)
    const { skill, file, warning } = await host.getSkills().save(body.skill ?? body)
    host.sendJson(res, 200, { ok: true, skill, file, warning, skills: host.getSkills().list() })
    return true
  }
  if (method === 'POST' && route === '/skills/delete') {
    const body = await host.readJsonBody(req)
    await host.getSkills().remove(String(body.name ?? ''))
    host.sendJson(res, 200, { ok: true, skills: host.getSkills().list() })
    return true
  }
  if (method === 'POST' && route === '/skills/sync') {
    const { written } = await host.getSkills().syncAll()
    host.sendJson(res, 200, { ok: true, written, skills: host.getSkills().list() })
    return true
  }
  if (method === 'POST' && route === '/skills/upload') {
    const body = await host.readJsonBody(req)
    const fileName = String(body.fileName ?? body.name ?? '').trim()
    const encoded = String(body.dataBase64 ?? '')
    const plain = typeof body.text === 'string' ? body.text : ''
    let text = plain
    let sourceName = fileName
    if (encoded !== '') {
      const buffer = Buffer.from(encoded, 'base64')
      if (buffer.length === 0) throw new Error('上传的文件是空的')
      if (buffer.length > 1_400_000) throw new Error('文件太大：技能包请控制在 1.4MB 以内（正文本身上限 6 万字）')
      if (buffer.subarray(0, 2).toString('latin1') === 'PK') {
        const unzipped = await host.skillFromZip(buffer)
        if (!unzipped.ok) throw new Error(unzipped.error)
        text = unzipped.text
        sourceName = unzipped.fileName
      } else {
        text = buffer.toString('utf8')
      }
    }
    if (String(text).trim() === '') throw new Error('没读到内容：请上传 SKILL.md，或包含 SKILL.md 的 .zip')
    const draft = host.skillFromMarkdown(sourceName, text)
    if (!host.isSkillName(draft.name)) {
      throw new Error('从文件里推不出合法的技能名（kebab-case）：在 frontmatter 里加一行 name: my-skill 再传')
    }
    const existing = host.getSkills().get(draft.name)
    if (existing !== undefined && body.overwrite !== true) {
      throw new Error(`技能「${draft.name}」已经在库里了：换个文件名，或勾上「覆盖同名技能」再传。`)
    }
    const { skill, file, warning } = await host.getSkills().save(draft)
    host.sendJson(res, 200, { ok: true, skill, file, warning, overwritten: existing !== undefined, skills: host.getSkills().list() })
    return true
  }
}
  return false
}
