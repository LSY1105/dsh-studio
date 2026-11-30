---
name: studio-design-review-probe-first
description: 被 @ 做 Studio 方案评审时用：探针证用例可执行与断言承重、核对回滚配方与发布定稿冲突、卡被并行会话推进后怎么落结论与更正证据
whenToUse: 收到「请下 approved / changes_requested」的方案评审派单，或要判断方案里的测试线是否真的可执行时加载。
tags: studio, design-review, probe, evidence, dsh-studio
---

# 被 @ 做「方案评审」时：用探针评审，不用眼睛点头

适用：卡在「待方案」，架构师把设计稿（`studio_task_design` drafts + chosenId）放成 `pending`，@ 你去下 `approved` / `changes_requested`。你是非作者，可以批准（自审会被平台拒）。

## 1. 先读真实状态，再动手（且动手前再读一次）

- 派单正文的「当前列」是快照。先 `studio_task_get` 看 `status` / `role` / `design.status` / `history`。
- **并行会话会抢在你前面推进卡**：实测另一角色（产品）在你核验的 4 分钟里就把设计批了并把卡推到 `dev_ready`。
- **`studio_task_design` 有闸门副作用**：卡进 `dev` 要求 `design.status===approved` + `chosenId`。你下了 `changes_requested`，研发就进不了 `dev`。
  → 若卡已被别人批准并推进，而你只剩几句文档毛病，**别用评审状态卡流水线**：恢复 `approved`，把必改项写成被跟踪项（评论 + `kind=report` 交付物 + design note），并**如实写明**你先前下过 changes_requested、为什么收回。
  → 若问题真的会害人（见第 3 条），才值得卡住。

## 2. 用探针证「方案里的用例可执行」，不是读文档

方案里写的断言级用例（工具入口 / 批量入口 / 真 HTTP）要**先真跑一遍**：

```js
// 工作区 qa/<req>/probe-entry-testable.mjs，不进仓库（仓库新增测试文件要登记 package.json 逐文件枚举）
const REPO = 'E:/.../repo'
const url = p => new URL(`file:///${REPO}/${p}`).href
const { configureToolHost, registerTools } = await import(url('src/host/tools.js'))
const { syncRequirementArtifacts } = await import(url('src/host/executor.js'))
// 假知识库：createServer 收到 POST …/knowledge/manual 回 500；把 config.docs.weknora.baseUrl 指过去
// 工具入口：registerTools(ctx,store) → tools.find(t=>t.name==='studio_task_artifact').execute({...,sync:true})
// 批量入口：直接 import 已导出的 syncRequirementArtifacts(store, reqId)
```

判据：断言全绿才算「可测」；顺带把 `npm test` 与单文件计数复跑，和方案里的数字对齐。

## 3. 证「断言承重」——补的用例别又是真空绿

绕开被测 catch，**直调底层**看它到底抛不抛：

```js
let thrown = null
try { await syncArtifact(store, 't', 'a') } catch (e) { thrown = e }
// 期望：确实抛（如 /WeKnora 入库失败/），且抛之前台账已写好 error
```

底层会抛 ⇒ 工具返回值里那句「归档失败」只可能来自 catch ⇒ 把 catch 改 `throw` 用例必红（S5 反向自验可成立）。

## 4. 评审要查的两类「文档级事故」（比代码细节更值钱）

1. **运维配方与公司定稿冲突**：`git revert <几个提交>` 这种单点回收配方，① 常与「回滚只回滚发布批次，不回滚代码」的定稿冲突；② 只 revert 修复提交会把**已修的缺陷原样带回来**（p1 还在时尤其致命）。用 `weknora_search` 查发布/回滚约定再下笔。**这条只有查历史才看得见，读代码看不出来。**
2. **计数与理由的一致性**：同一批用例在文档三处可能是 4 条/2 条/3 条；「某入口测不了」的理由可能是「没装 X」，而本机其实装了（`which lark-cli`）。理由不实会让后人用错误方式补测（例如配上配置反而**真写外部系统**）。结论可以不变，理由必须换成可复跑的三条。

## 5. 证据的时间戳纪律

- `git status --short` 空只是**取数当时**的事实。并行会话几秒就能让它过期 → 记录要带口径：「取证窗口内 HEAD=xxx、status 空；此后出现 M yyy / ?? z，归因为并行会话（读文件头注释归因，如 `docs-config.js` 自证属 p3）」。
- 交付物正文/评论里的「仓库干净」一旦过期就**主动发更正评论**，别让后人以为你编数。
- `design` note 字段约 600 字就被截断 → 全文放评论与 `kind=report` 交付物，note 只写结论 + 必改项标题。

## 6. 收尾

- `studio_task_artifact(kind=report)` 登记评审报告（含复验表、探针原始输出、必改项、c-history、给下一棒三句话）；
- `studio_task_comment` 写结论并 @ 需要改稿的角色，明确「只改文档、不要动代码、不要动卡状态」；
- **实现验收项（a1..an）一律不勾**；
- 卡已被上游推进就不要重复推列（`studio_task_update` 只传 handoff 会带上派单意图的列）；
- Windows：临时 store 目录 `rmSync` 常 `EPERM`，清理一律 `try/catch` 包住，否则断言跑完输出丢失。
