---
name: dsh-workspace-session-grouping
description: DSH 侧栏里会话落在「未分组」时怎么定位与修：工作区成员资格是显式名单，只把会话跑进目录不够，还要 workspace.attachSession()。
whenToUse: 用户说「对话/派单会话在未分组里」「会话没出现在对应工作区下」，或你要程序化创建会话（agents.create / 插件派单）并希望它出现在某个工作区下时。
tags: dsh, workspace, session, sidebar, dsh-studio
---

# DSH 会话「未分组」：定位与修法

## 机制（别猜，这是源码事实）

宿主包 `@deepseek-ai/dsh-workspace`：

- 注册表**只在首次初始化**（`global.initialized === false`）时按会话头的 canonical cwd 跑一次
  `bootstrap()`，把历史会话按目录归组。**此后不再自动归组。**
- `workspaceRegistry.create(dir, title)` 只登记目录，**不动 `sessionIds`**。
- 只有 `workspace.attachSession(sessionId)`（以及 `detachSession` / `insertSessionBefore`）会改名单。
- `attachSession` 会读会话头里的 cwd，用 realpath 校验 **必须等于工作区路径**，不等就抛错。
- 侧栏「未分组」= 不在任何工作区名单里的会话。空组会被隐藏。

所以「把会话跑进项目目录」只解决一半；缺 `attachSession` 就永远在「未分组」里。

## 修法

创建会话的代码（插件派单、脚本建会话）在 `agents.create(...)` 之后补一步：

```js
const workspace = await ctx.workspaceRegistry.create(dir, title)   // 目录已注册则复用
await workspace.attachSession(sessionId)                           // 这一行才是「进名单」
```

- 刚 create 的会话头可能还没落盘 → 重试几次（0 / 150 / 400ms）再放弃；失败只记日志，别让派单失败。
- 模型漂移重建（dispose + 归档旧目录 + 重新 create）之后要再 attach 一次。
- 老会话用一个开机自愈补挂：`ctx.get('sessionPersistence').list()` 拿 `snapshot.header.{id,cwd}`，
  与 `ctx.workspaceRegistry.list()` 的 `{id,path,sessionIds}` 做 path 比较，只补自己前缀的会话（如 `studio-`）。
  路径比较只做预筛选（分隔符/尾斜杠/大小写归一），真正归属仍由 attachSession 的 realpath 校验。

dsh-studio 里的落地：`src/host/dispatch-cwd.js` 的 `pathKey` / `workspaceAttachPlan`（纯函数）+
`Dispatcher.joinWorkspace` / `healWorkspaceMembership`；PR #142。

## 验证（三处，缺一不算完）

1. 名单：`~/.dsh/storages/workspace.json` → `tables.workspaces[*].sessionIds` 里有没有那个会话 id
2. 侧栏：截图或 OCR 看组下真的有它（注意「展开其余 N 个会话」只是折叠，不是缺失）
3. 反向：列表里没有「未分组」整组 = 没有会话落在外面

## 坑

- **不要**直接改 `workspace.json` 充数：宿主进程内存里有快照，下次写入会覆盖，而且 `sessionPaths` 索引只认自己读到过的会话头。
- 生命周期里 `attachSession` 必须排在「会话重建之后」；排在前面会被漂移守卫的 dispose 白做。
- worktree 会话的 cwd 是 worktree 子目录，跟仓库工作区路径**不相等** → 它需要自己的工作区（dsh-studio 就是这么建 `项目名 · 卡号` 的）。
- 会话日志被清掉（目录空）的会话即使进了名单，侧栏也渲染不出来：这说明内容是没了，不是归属错了。
- 只在「首次初始化」才会按 cwd 归组 ⇒ 老会话只能靠自愈或手动 attach；改配置不会让老会话搬家。
