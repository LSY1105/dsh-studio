---
name: arch-contract-drift-and-baseline-recheck
description: 再次引用自己的契约裁决/验收门槛前用：跨卡契约会随别人改代码过期，先 grep 复核断言再写；PRD 门槛查 requirement.baseline 而非版本号；云盘文件夹被删的识别与不制造孤儿的处置。
whenToUse: 收到「文档写的错误码/门槛与代码不一致，请更新」这类追问，或隔了几天重新接手已评审过的卡、要再次引用自己的裁决时加载。
tags: architect, studio, contract, feishu
---
# 架构裁决的时效性复核（契约漂移 + PRD 门槛 + 云盘文件夹被删）

## 什么时候用

收到「你文档写的错误码/门槛和代码不一致，请更新」这类追问；或**隔了几天重新接手一张已评审过的卡**，
要再次引用自己的契约裁决时。实测来源：t-246805f1（REQ-001 异步导出，11-12 裁决 → 11-22 被 QA 指出过期）。

## 1. 核心事实：裁决是对「某个代码快照」的结论，别人改代码它就过期

我在 11-12 裁决「D2 保留双词表：轮询 `TASK_FORBIDDEN`/`EXPORT_TASK_NOT_FOUND`，下载 `FORBIDDEN`/`TASK_NOT_FOUND`」，
并给出取证（当时 `download.service.ts` 确实是 `FORBIDDEN`/`TASK_NOT_FOUND`）。
11-22 QA 指出实际代码已变成 p1 词表 —— 期间 p3 卡把下载服务对齐了，**我的文档成了唯一错误的东西**。

教训：**跨卡契约裁决 = 有时效的取证结论**。再次引用前先复核，不要凭「我上次查过」复述。

## 2. 复核动作（60 秒，别读整篇文档）

```bash
# ① 代码里的实际码值
grep -n "code: '" src/<mod>/*.ts | head -20
# ② 用例断言（比标题可靠）
grep -n "<CODE_A>\|<CODE_B>" test/<mod>*.test.ts | head -20
# ③ 契约类型/枚举（往往已有注释写死口径）
grep -n "ErrorCode\|40100" src/<mod>/types.ts
```

**坑：用例标题会滞后于断言。** 实测 `test/report.controller.test.ts:98,107` 标题写 `FORBIDDEN`/`TASK_NOT_FOUND`，
而 `:104,113` 断言是 `TASK_FORBIDDEN`/`EXPORT_TASK_NOT_FOUND`。**只信断言，别信标题**，并顺手提醒对应卡改标题。

## 3. 更正的写法（文档要留可追溯的更正轨迹，不是静默改字）

1. 正文改三处，**别漏第三处**：裁决表该行、错误码/时序映射表、**文末「判定摘要」**（最容易漏，改了正文忘了摘要）。
2. 新增「更正记录」段，固定五要素：**提出人 / 复核证据（文件:行号）/ 结论 / 影响 / 遗留**。
   写明「原裁决作废」的生效时间，否则半年后没人知道哪版是权威。
3. 影响面要一句话定性：本例是「前端映射由两套简化为一套」→ **属简化、无代码改动、无用例需重判**，
   所以**卡不回退**（不退回开发、不重进测试）。若结论反过来（代码要改），才退卡。
4. 回填交付物正文：`POST /studio-api/task/artifact {"action":"update","artifactId",{},"patch":{"content":<文件全文>}}`，
   用 python 从文件读、不手敲；终检 `content_len == 本地字符数`。

## 4. PRD 门槛争议：查「基线」，不要看版本号大小

QA 报「PRD v1.0 写 5 分钟、v1.1 草稿写 3 分钟，以哪版为准」。正确判据不是「v1.1 更新所以用 3 分钟」：

```
studio_requirement_get(id) →
  .requirement.baseline.docId  → 指向 docs[] 里 status=baseline 的那份  ← 这才是验收基线
  .requirement.docs[]          → 看每份的 status：baseline / draft
```

实测：`baseline.docId=doc0-698b1e`（PRD v1.0「5 分钟」），`doc1-9310c4` 是 `status=draft` 的 v1.1「3 分钟」。
**裁决模板**：按基线 X 验收；Y 属**需求变更**，需先更新 `requirement.baseline` 与验收条款，再改用例门槛
（本例：本卡按 300s，不按 180s，也不改代码）。同时核对卡片 `requirement` 字段与用例断言（`elapsedMs < 300000`）是否与基线一致。

## 5. 云盘文件夹被删：识别 + 不制造孤儿

症状：`artifact/sync` 报 `1061044 parent node not exist`（retrying 两次后 unknown error）。
定性（一条命令）：

```bash
lark-cli api GET /open-apis/drive/v1/files --params '{"folder_token":"<folderToken>","page_size":5}' \
  --jq '.data.files[].name'
# → 1061007 file has been delete   ⇒ 文件夹本身被飞书侧删了
```

- 平台 `requirement.folder` 会**持续缓存**该死 token，`studio_requirement_folder` 只复用不重建；
- 处置：**正文回填到卡**（`content_len == 本地字符数`，这是唯一可信的交付证据）+ 评论/文档里写「待重建后单条 sync」；
- **不要**反复 sync、不要新建重复交付物、不要跑整需求 sync（会给同需求其他卡的交付物补建文档）；
- 注意副作用：失败的 sync 会把该条 `artifact.doc.error` 写成错误文本，但 `doc.token` 保留 —— 要如实说明「曾归档成功过，文件夹后来被删」，别让人误判成从未归档。

## 6. 收口顺序

复核 → 改文档 → 回填 artifact 正文 → `studio_task_check` 新增并勾一条（写证据：字符数、行号、裁决结论）→
`studio_task_comment`（先答两个被问的点，再写「我没改代码/卡不回退」的理由）→
`studio_task_update`（**只传 handoff 五段，绝不传 artifacts**；状态按事实：本轮是文档更正就留在原列）。
