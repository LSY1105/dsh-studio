---
name: dsh-studio-card-creation-checklist-paths
description: 改 dsh-studio 建卡/验收清单/准出门禁前先看：两条建卡入口、sanitizeChecklist 30 条上限与 id 去重、taskExitGate 只认清单、index.js 2700 行棘轮、新测试要登记 package.json、独立探针注入 configureExecutor。
whenToUse: 收到「清单里固定补一项」「建卡自动加验收项」「让某项拦住准出」这类 dsh-studio 改动时。
tags: dsh-studio, checklist, gate, engineering
---

# 改 dsh-studio 的「建卡 / 验收清单 / 准出门禁」时先看这几处（实测）

适用：需求要求「清单里固定出现某一项」「建卡时自动补东西」「让某项真的拦住准出」这类改动（典型：REQ-2026-001 / p3 澄清卡「已检索历史结论」，卡 t-1ba8dfdc）。

## 1. 建卡入口只有两条（别只改一条）

| 入口 | 位置 | 覆盖 |
|---|---|---|
| `createTask(store, input)` | `index.js`（约 1192 行起，**未导出**，只在模块内用） | API `/task/create`、`studio_task_create` 工具、需求拆卡（`src/host/split.js` 用注入的 `createTask`）、自动缺陷卡 |
| GitLab Issue 导入 | `src/host/integrations.js` 的 `gitlabSync`（约 590 行） | 拉进来的卡：bug → `dev_ready`，其余 → `clarify`；清单直接由模板铺 |

因为 `createTask` 不导出，**没法在测试里直接调**。要用两层证据：
1. 纯函数单测（把逻辑抽到 `src/host/acceptance.js` 这类模块）；
2. **源码级接线断言**（`readFileSync('../index.js')` + 正则匹配 `const seeded = withXxx(`、`import { ... } from './src/host/acceptance.js'`），专防「函数写了但没接上去」——评审抓的就是这种半成品。

## 2. 清单的上限与去重口径

`src/host/domain.js` 的 `sanitizeChecklist(input)`：
- 最多 **30 条**（`input.slice(0, 30)`），超了静默截断；
- 按 **id** 去重（先到先得，重复 id 被丢弃）。

所以「补一条」的纯函数必须：`length >= 30` 不加；同 id 已存在不加（否则被 sanitize 丢掉，看着像加了）；再按业务文案去重（如 `text` 含「检索」）。建卡时 `seeded` 已经是 sanitize 过的 `patch.checklist` 或模板映射，追加项要保证 id 不撞（模板 id 是 `c1..cN`）。

## 3. 准出闸门只认清单

`src/host/executor.js` 的 `taskExitGate(state, task)`：`checklist.filter(item => item.done !== true)` → blocker「验收清单还有 N 项没勾」。**提示词/评论不参与判定**。所以需求写「清单与提示词」时，两半缺一不可：
- 提示词：`src/host/dispatcher.js` 的 `buildExpertPrompt` 按 `column.id` 注入（clarify/design；`column` 是 `STATUSES.find(...)` 对象，不是字符串）；
- 清单：建卡路径补项。

## 4. index.js 有 2700 行棘轮

`tests/repo.test.mjs`：`assert.ok(index.split(/\r?\n/).length < 2700)`。往 index.js 加代码会让 repo 测试变红。做法：用单行表达式接入（本次 `seeded` 从 8 行压成 1 行，2698 → 2694），**不要**去放宽阈值。

## 5. 新测试必须登记进标准入口

`package.json` 的 `scripts.test` 是**显式文件清单**（不是 `node --test tests/`），新文件不加进去就永远不会被 `npm test` 跑到，也没有契约测试会提醒。加在同类测试旁边即可。

## 6. 独立探针怎么证明「真的会拦」

`taskExitGate` 依赖注入的宿主函数，直接调会 `TypeError: host.serviceDependencies is not a function`。探针里先注入：

```js
const { configureExecutor, taskExitGate } = await import('file:///E:/.../dsh-studio/src/host/executor.js')
configureExecutor({ serviceDependencies: () => undefined, serviceConflicts: () => undefined, bugSla: () => ({ state: 'ok' }), getStore: () => null, newTaskId: () => 'probe', commentTask: async () => {}, runCommand: () => ({}) })
```

然后 `taskExitGate({ config: {} }, { checklist, cases: [], coding: null, signoff: null, ... })`，断言 blocker 文案里出现新清单项——这比单测更接近「门禁真的认」。
（`import` 用 `file:///` 绝对 URL，因为探针可能放在工作区外。）

## 7. 生效与 CI

- 插件是 link 部署（`@marsken/dsh-studio` → 仓库）：**改完要重启 DSH 才生效**，派单会话不能重启自己；「活卡」证据只能等重启后新建的卡。
- CI 只在 `push main` 或 `pull_request` 触发：feature 分支只 push 不建 PR 不会跑。`node tools/ci-watch.mjs --sha <sha>` 对 PR 的 run 可能 60 秒内找不到（PR run 的 head sha 对不上），更可靠的是建 PR 后 `gh pr checks <编号>` / `gh pr view <编号> --json statusCheckRollup`。
- 本地全量：`npm test`（沙箱开到 danger-full-access 时 `node --test` 能 spawn，不再 EPERM）+ `TZ=UTC npm test`（CI 时区）+ `node --check index.js` + `npm run verify:tdz`。

## 8. 别踩的坑

- 不要用 `config.templates` 兜底当门禁：模板用户可改，不是「做完」的定义。
- 不要为了「活卡证据」造演示卡；验收条件要真实需求自然发生。
- 文案里写实际注册名（`weknora_search` / `weknora_ask`），别写「search / ask」。
- 边界要写「工具报错 → 贴报错原文」，否则失败会被模型写成「无命中」。
