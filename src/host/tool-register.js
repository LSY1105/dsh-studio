/**
 * 工具注册外壳：**未知字段直接拒 + 成员权限判定 + 写操作审计**。
 *
 * 为什么单独成文件：tools.js 已经贴着 2000 行的上限（仓库契约会拦），
 * 新工具不该把工具定义继续堆进那个文件——外壳抽出来，注册方各自只留定义。
 * 口径一个字没改：仍是 tools.js 里那套「多传字段就报错、写操作留痕、
 * 审计写失败不盖掉业务错误」。
 *
 * @param {{ctx: object, store: object, host: () => object, disposers: Array}} deps
 * @returns {(tool: object) => void}
 */
export function makeRegistrar({ ctx, store, host, disposers }) {
  return tool => {
    const body = tool.execute
    disposers.push(ctx.tools.register({
      ...tool,
      // 专家 agent 调工具也要过成员名单：读操作放行，写要成员、危险的只有管理员。
      async execute(args, exec) {
        await store.ready
        const h = host()
        const config = store.snapshot().config
        const operator = h.toolOperator(store, exec)
        const { level, denial } = operator === null
          ? { level: h.toolLevel(tool.name, args), denial: null }
          : h.checkToolAccess(config, operator.name, tool.name, args)
        if (denial !== null) {
          await h.recordAudit(store, {
            by: `${operator.name}(AI)`, route: `tool:${tool.name}`, level,
            status: 403, ok: false, summary: denial,
          })
          throw new Error(`权限不足：${denial}`)
        }
        try {
          /* 写操作契约的第一步：**未知字段直接拒**。
             以前多传的键被静默忽略——调用方以为写进去了（issue #9 第 1 条：
             pool 传了不生效、content 放顶层不生效、prd 传相对路径变空串）。
             白名单就是这个工具自己声明的 parameters，一处实现，全部工具都受管。 */
          /* 工具的 parameters 有两种写法：扁平 {key: {...}}（大多数）与 JSON Schema
             {type:'object', properties:{...}}（少数老工具，如 studio_task_artifact）。两种都要认。 */
          const schema = tool.parameters
          const accepted = schema !== null && typeof schema === 'object' && schema.properties !== null && typeof schema.properties === 'object'
            ? Object.keys(schema.properties)
            : Object.keys(schema ?? {})
          const given = args !== null && typeof args === 'object' ? Object.keys(args) : []
          const unknown = given.filter(key => !accepted.includes(key))
          if (unknown.length > 0) {
            throw new Error(`未知字段「${unknown.join('、')}」：${tool.name} 只接受 ${accepted.length === 0 ? '（无参数）' : accepted.join(' / ')}。以前多传的字段会被静默忽略，所以这里直接拒绝 —— 要么改用接受的字段名，要么先提 issue 加参数`)
          }
          const value = await body(args, exec)
          // 只给写操作留痕，读太多会把审计刷成流水账。
          if (operator !== null && level !== 'read') {
            await h.recordAudit(store, {
              by: `${operator.name}(AI)`, route: `tool:${tool.name}`, level,
              status: 200, ok: true, summary: h.auditSummary(args),
            })
          }
          return value
        } catch (error) {
          /* 审计写失败不能盖掉原始错误：以前业务抛错后审计又抛 `recordAudit is not defined`，
             用户只能看到一个跟问题无关的报错（issue #5 第 8 条）。 */
          if (operator !== null && level !== 'read') {
            try {
              await h.recordAudit(store, {
                by: `${operator.name}(AI)`, route: `tool:${tool.name}`, level,
                status: 500, ok: false, summary: String(error?.message ?? error).slice(0, 200),
              })
            } catch { /* 审计失败不能盖掉业务错误 */ }
          }
          throw error
        }
      },
    }))
  }
}
