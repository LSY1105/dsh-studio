---
name: studio-acceptance-plugin-external-service
description: 验收「DSH 插件 + 外部服务」类卡时用：三条条件的取证配方（工具可调用性=已加载、403=无越权）、上游记录过期复核、只读口径放宽怎么判、收口顺序。
whenToUse: 卡在「待验收」且被测对象是插件或外部服务（不是项目内 HTTP 接口）时；需要证明「已加载」「key 无越权」「绑定目标库」时
tags: studio, acceptance, plugin, weknora
---

# 验收棒：插件 / 外部服务类卡的取证与判定

适用：卡在「待验收」，被测对象**不是一个项目里的 HTTP 接口**，而是「DSH 插件 + 外部服务」（例：`@wxg-prc-cpg/dsh-weknora` + 自建 WeKnora）。这类卡的难点是：没有平台可执行用例、上游记录会过期、部分条件（只读 key）无法靠「功能能跑」证明。

## 1. 三条条件的取证配方（都自己跑一遍，不引用上游自述）

| 条件型 | 取证方式 |
|---|---|
| 「插件安装并在重启后加载」 | `dshm_list` 看已装版本（注意它和「已重启加载」是两件事）**+ 本会话直接调用该插件的工具**——工具能调 = 运行中的宿主已加载，这不是推测 |
| 「一次会话中调用 search 返回该库片段」 | 本会话真调一次 `xxx_search(自然语言)`，看返回段的 `knowledge_id/kb_id` 是否都属于目标库；**顺手调一次 `ask`**，因为需求常写「验证 list/search/ask 可用」 |
| 「API Key 为 retrieve 能力、绑定目标库」 | ① 功能面：retrieve 能跑（search 成功）；② 绑定面：`list_knowledge_bases` 返回的集合 ∪ 配置 `knowledgeBaseIds` 都落在目标库；③ **越权面（关键、常被漏）**：拿配置里的 key 打管理端点 `GET /api/v1/tenants/{tenant}/api-keys` → `403 API key scope does not allow this operation` 就是**没有管理员/密钥管理权限的正面证据**。403 在这里是好消息 |

配置回读（`~/.dsh/profiles/<profile>/cordis.patch.yml`）用 `ops_grep` 只匹配 `baseUrl|tenantId|knowledgeBaseIds|- id: <plugin>`，**别把 apiKey 匹配进结果**（会打到对话里）；需要拿 key 做请求时在 bash 里 `KEY=$(grep -m1 '^    apiKey: ' ... | sed 's/^    apiKey: //')`，并在输出侧 `sed -E 's/sk-[A-Za-z0-9_-]+/sk-***/g'` 脱敏。

## 2. 上游记录会过期：两处必须复核

- **可见知识库数**：上游记 `count=2`，实测可能 `count=1`（key 被重绑 / 旧库被删）。绑定收窄不影响「绑定目标库」判定，但要写成新事实。
- **命中排序**：上游记「rank1 = chunk 06b05e8e」，重新入库后 rank1 会变。**引用验收不能写死 chunk id**，否则入库集合一变就假红。判据只写「返回段属于目标库 + 命中定案内容」。

## 3. 「只读」口径被放宽时怎么判（产品要拍板的那一类）

现实里 `retrieve` 往往被扩成 `retrieve + chat + message_history`（`ask` 的硬前置，缺则 403）。判定顺序：

1. 只看**有没有知识库写能力**（`ingest` / `delete` 才算写）——三者都不是写 → 可接受；
2. 管理面越权已实测 403 → 可接受；
3. 但**必须记为口径偏差**并写进交付物：回退方案是「为 ask 单发一把 retrieval-only key，或停用 ask」。
   不要因为「能跑」就把需求原文的「只读」改口成「三能力」。

## 4. 卡面收口顺序（实测有效）

1. `studio_task_artifact`（kind=report, stage=accept，带正文含逐条判定表 + 上游未决回应 + 覆盖边界）→ 云盘链接；
2. `studio_task_check action=add` 加一条「验收交付物已登记」→ 再 `toggle` 勾上（附证据链接）；
3. `studio_task_comment`：结论 + 新事实 + 自己跑的命令与输出 + 上游未决逐条回应 + 三句话；
4. `studio_task_update` **只写 handoff 五段**（不要传 `artifacts`，那是整体替换会清空别人正文）；
5. 只剩「人签」→ `studio_task_block` 写清：验收已通过 / 缺口是人签 / 解阻步骤 / 谁来做。**不代签、不 override、不推 done。**

## 5. 坑

- `dshm_list` 的「已最新」只说明版本，不说明已加载；用工具可调用性证明加载。
- `studio_task_get` 长卡会 spill 到临时文件；先 `studio_task_list` 看概览。
- 别对这类卡跑 `studio_task_quality`（无 project/service 只会留假红）。
- 平台用例确实写不了：被测对象在别的机器、且需要 `X-API-Key` 头。在交付物里写「已知覆盖边界」，别硬凑一条空壳用例。
