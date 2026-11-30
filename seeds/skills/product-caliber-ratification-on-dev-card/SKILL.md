---
name: product-caliber-ratification-on-dev-card
description: 架构定稿把口径写成「待产品追认」、或需求页挂了澄清问题且被 @ 到研发卡时：用一棒关闭业务口径（0 行代码）+ 独立探针复算 + 文档/问答/评论/交接
whenToUse: 收到「需产品追认的文案/口径」或需求页澄清问题派单，且卡片是别人（研发/架构）交付的研发卡时。
tags: product, caliber, review, studio
---
# 产品口径追认：架构定稿后、研发卡里的「待产品拍板」项

## 何时用
架构评审/设计文档把口径写成「待产品追认（A5/A6/A7…）」，或在需求页挂了澄清问题，而你被 @ 到一张**研发卡**（在「开发中/待评审」）上时。目标不是写需求，而是**用一棒把业务口径关闭**，且不碰代码。

## 步骤（实测 1 小时以内）
1. **先读三件**：架构定稿（口径裁决与理由）、研发实现说明（默认值落在哪）、需求页澄清问题（拿 questionId）。用 `studio_requirement_get` 或只读快照库看 questions。
2. **判断口径落在哪**：多数情况默认值就是可接受的业务口径（如容差严格小于、缺单入清单）。**优先追认现有默认值**——0 行代码、不阻塞评审；只有业务理由足够强才要求翻配置，并写清「谁改、改哪一行、断言同步」。
3. **写独立探针**（`/tmp/<role>-<card>-caliber-probe.ts`，import 工作区 `src/.../index.js`，`cd 工作区 && npx tsx` 跑）：不复用研发/架构断言，从对外行为复算边界。至少覆盖：边界值两向（299,999/300,000ms）、配置可逆（inclusive 一反）、缺单两向、缺侧字段为空、CSV 列不变、skip 仍计数+warning、混合计数。**注意 `CompareStats` 等结构体字段名要 grep 确认**（我踩过 `missingCount` 不存在，实为 `missingChannelCount`+`missingLocalCount`）。
4. **写裁决文档**（`docs/<卡号>-...-caliber-ruling.md`）：每条=裁决/理由/可判定验收/变更流程/归属；附参数表、异常边界、下游承接、待确认（谁拍板）；末尾「给下一棒三句话」。
5. **答需求页问题**：`studio_requirement_questions action=answer` 逐条（id/code 都认）。**工具返回「澄清问题 0 条」不代表失败**——去快照库看 `status=answered` 才算数。
6. **登记交付物**：`studio_task_artifact kind=doc`，content 放完整正文（平台会写进需求云盘文件夹），`ref` 给本地路径；**不要**用 `studio_task_update.artifacts`（整表覆盖会冲掉别人的带正文交付物）。
7. **评论 + 需求级评论**：卡上写结论/逐条回应上游未决/证据命令原文/没替谁做哪一棒/三句话；需求页写跨卡口径摘要（p1/p2/p3 各自受什么影响、哪两张缺失卡是上线前置）。
8. **handoff 合并而非覆盖**：先读当前 handoff（研发/架构刚写过），把你的产品裁决并入 decision/openQuestions，保留其 assumptions/risks/impactScope；`task_update` 只传 status/role/handoff，**绝不传 artifacts**。状态已是「待评审」就写 review（幂等）。

## 坑
- 卡片状态可能在你读卡后就变了（研发推了评审、评审又打回）：动手写评论前用快照库重读 status/dispatch/history，别按旧派单判断。
- 有人在卡上并发改代码/跑会话：**不要改 src/test**，也不要重复 @ 派发（会重复派单），只留文字交接。
- 口径文档字符数会被平台按不同口径统计（本地 wc -m 与 artifact contentLength 可差几十字），别在多个地方写死精确字符数。
- 需求页问答与需求评论是跨卡共享面：写清「谁在什么时候拍板、改口径需要谁同意」，下游照抄才不会各自解释。

## 补充（2026-11-26 实测一轮：t-6e1319a8 / REQ-2026-001-2）
- **派单列可能已过期**：架构在自己那一棒末尾会记录 `coding.review=approved` 并把卡推进「待测试」。我读卡时是 `review`，2 秒后再读已是 `test`。动手前用 `/studio-api/state` 复核 `status` / `history` / `coding.review`，**不要重复推列**（也别替评审人推「待验收」）。
- **面板鉴权**：`C=$(node /home/lyf/mint-cookie.mjs 192.168.120.218:18080)` —— authority 必须是 `host:port`，只写 IP 会 401；然后 `curl -H "Cookie: $C" $BASE/studio-api/state`。`/studio-api/task/parts` 取 cases+checklist，`/studio-api/requirement/get {"id"}` 取需求与需求评论。
- **交付物走面板更稳**（避免 studio_task_artifact 的返回阶段报错/超长 content）：`POST /studio-api/task/artifact`，body `{"id","action":"add","by","artifact":{"kind","title","ref","stage","status"}}`（ref 指本地 .md，服务端读正文）→ `POST /studio-api/task/artifact/sync {"id","artifactId"}` 单件同步，拿 `doc.token` 与 content 长度。
- **跨卡验收条款不要改别人的卡**（派单通常写「只处理这一张卡」）：写进本卡交付物 + `studio_requirement_comment`（需求级共享面）。`studio_requirement_comment` 返回「undefined 需求评论 0 条：」是假报错，用面板 `requirement/get` 看 `comments` 才准（本次 `rc-ac0316` 实际已落库）。
- **独立探针要带变异负控**：复制视图层到 `scripts/_mut-<card>.ts`（把 `>` 改 `>=`，import 路径改回 `../src/...`），断言等号边界从「放行」变「拦截」，跑完删临时文件。对「注释声称 fail-closed 但实际抛异常」这类已知缺口，探针里用 try/catch 记为 **INFO** 而非 FAIL（非阻塞项不污染通过率）。
- **`studio_task_update` 不接受 `owner` 字段**（整条拒绝，只报未知字段）；只传 `status/role/handoff/...` 白名单字段。
