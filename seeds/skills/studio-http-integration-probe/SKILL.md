---
name: studio-http-integration-probe
description: 需要在不部署的情况下对 dsh-studio 的建卡/路由/门禁链路跑真 HTTP 集成用例时加载
whenToUse: 测试卡被测改动在 host 层（建卡/门禁/路由），没有已部署的分支实例、也没有配置测试环境时
tags: studio, qa, integration, http, dsh-studio
---

# 在 dsh-studio 上跑「真 HTTP 集成用例」（不依赖已部署实例）

适用：QA 卡的被测改动在 dsh-studio 的建卡/路由/门禁链路上，但**没有测试环境、没有可启动的分支实例**（代码未合 main、现网未重启）。此时不要退化成「模块级探针 + 正则断言」，也不要对着现网打（那是旧代码）。

## 核心做法：进程内启插件 + 临时 DSH_HOME + 真 http.Server

```js
// tmp/qa-p3/integration-http.mjs  （tmp/ 已被 .gitignore，改动不进仓库）
import http from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const home = mkdtempSync(join(tmpdir(), 'qa-p3-integ-'))
process.env.DSH_HOME = home            // ① 必须在 import index.js 之前设，否则会读写 ~/.dsh 活库

const mod = await import('file:///E:/deepseekWorkSpace/super-agents/dsh-studio/index.js')
const handlers = []
const ctx = {
  tools: { register: () => () => {} },          // registerTools(ctx, store) 直接调 ctx.tools.register
  systemPrompt: { section: () => () => {} },
  effect(fn) { const d = fn(); return typeof d === 'function' ? d : () => {} },   // 收 disposer，退出前调掉
  inject(deps, cb) {
    if (deps.includes('webServer')) cb({ webServer: { register(o) { handlers.push(o); return () => {} } } })
    else if (deps.includes('agents')) {         // ② configureTaskRoutes 是在这个回调里配的，必须调，否则 host.createTask 是空桩
      try { cb({ on: () => () => {}, sessionController: {}, workspaceRegistry: { list: () => [] }, permissionPresets: {}, agentDefaultModel: { currentSelection: () => undefined }, sessionProjections: {} }) } catch { /* dispatcher 起不来不影响路由 */ }
    }
    return () => {}
  },
  get() { return undefined }, provide() {}, log() {},
}
mod.apply(ctx)
const server = http.createServer((req, res) => handlers[0].handler(req, res))
await new Promise(r => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}/studio-api`
```

然后就是普通 fetch：`POST /requirement/save` → 拿 `requirement.id` → `POST /task/create`（**非 bug 卡必须带 requirementId，否则 400**）→ 读 `body.task.checklist`；`POST /task/checklist` 勾项；`GET /state` 看状态（注意 `publicState` 的 tasks **不含 checklist**，别拿它断言清单）。

## 五个实测坑

1. **活库保护**：`dshHomePath()` 读 `process.env.DSH_HOME`，设了临时目录后 store/skills/profiles 全落临时目录，绝不碰 `~/.dsh/dsh-studio.db`。探针结束不必清理（系统 temp）。
2. **两个 inject 回调都要处理**：`webServer` 拿路由处理器；`agents` 的 cb 里才 `configureTaskRoutes({createTask,...})`——跳过它，`/task/create` 会报 `host.createTask is not a function`。cb 里 `new Dispatcher` 可能抛（缺服务），**先 try/catch 吃掉**，前面的路由配置已经跑完。
3. **store 是内存优先 + 异步落盘**：`POST /task/checklist` 返回 200 后立刻 `SELECT blob FROM snapshots ORDER BY id DESC` 可能拿到上一版快照 → 假红。必须**轮询到期望值**（≤3s，50ms 间隔），或改断 `/state`（但没有 checklist）。
4. **Windows 退出噪音**：`process.exit(0)` 可能打印 `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)` 到 stderr，但退出码仍是 0。断言只看 `expectExit:0` + 自己打的 PASS 标记，不要把 stderr 全量否掉。
5. **门禁要注入**：`taskExitGate` 会调 `host.serviceDependencies(...)`，executor 的默认 host 是 `{}` → TypeError。先 `configureExecutor({ serviceDependencies: () => undefined })` 再调。

## 登记成可执行用例

- `studio_task_add_cases` 的 shell 字段是**顶层**：`{title, tier:'integration', pointId, acceptanceId, command, cwd, expectExit, expectContains}`。`cwd` 必须显式给仓库根（设置里的 `testing.shellCwd` 可能指向 `tmp/e2e-repo`）。
- **`timeoutMs` 不会从 add 路径透传**（`prepare` 只取 command/cwd/expectExit/expectContains/expectNotContains），一律 30s 上限 → 命令要压到 30s 内（`npm test` 约 7.5s 可用）。
- 一个批次只试跑第一条，其余用 `studio_test_run` 跑；跑完逐条核对 result=pass。
- 三层收口：unit/integration 有可执行用例，e2e 无前端改动时用 `studio_task_test_plan` 写 `{tier:'e2e', applicable:false, reason}`，理由要具体（改了哪些 host 文件、`web/src`/`client.src.js` 零改动、需重启才有前端实例）。

## 别踩的记录坑

- `studio_task_update` 的 `artifacts` 是**整体替换**：只传链接字符串会把已有交付物的正文/作者清空。登记报告只用 `studio_task_artifact`（带 content），update 时**不要传 artifacts**。
- 勾清单时**不要重复勾上游已勾项**（会覆盖别人的 by/note）；本棒自检项用 `action=add` + 再 toggle 勾选，附命令与结果。
