---
name: studio-acceptance-signoff-human-and-stale-cases
description: 卡在「待验收」收口时用：AI 签字必被平台拒（要人签）、补需求文档会把通过用例标 stale 的真实机制、本类 BUG 卡的独立取证顺序，以及密钥面卡「先量未部署状态再下结论」的验收补充
whenToUse: 收到「待验收」派单、要给卡下验收结论或签字时；尤其密钥/回显/落盘明文类安全 BUG 卡。
tags: studio, acceptance, signoff, bugfix, security
---

# 验收棒收口：人签门 + stale 用例 + 独立取证

## 0. 收口顺序（照这个走）

1. `studio_task_get` 读 handoff / 清单 / 用例 / 交付物；`studio_requirement_get` 读 points + docs + matrix（响应很大，`docs[]` 在响应头部，后面会 spill 到临时文件）。
2. 产品侧未决（例：「p2 a2 缺一句口径」）先写 `studio_requirement_doc(kind=prd)`，**必须回读 `docs[].content`**——`action=update` 会静默不生效，要改就 `remove` + 重新 `add`。
3. 写完**立刻 `studio_test_run` 重跑本卡用例**（见 §2，否则证据变 stale）。
4. `studio_task_artifact(kind=report, stage=accept, content=…)` 记验收结论（逐条判定表 + 自己跑的命令输出 + 上游未决回应 + 遗留）；拿返回的云盘链接贴评论。
5. `studio_task_check(action=add)` 给自己的交付物加一条 → `toggle` 勾上（note 写证据链接）。清单文案**避开 `>`**（会被转义成 `&gt;`）。
6. `studio_task_signoff` → 若被拒，走 §1（不要重试）。
7. `studio_task_update` **只传 handoff 五段**；`artifacts` 是整体替换，传了会挤掉别人的交付物正文。

## 1. AI 签字必被拒：不重试、不 override、不代签

- 现象：`已签字 X｜准出：还差 验收签字是 AI 写的（产品经理）：卡准出要人签`。
- 源码：`src/host/executor.js:816`（卡准出）+ `requirement-gate.js:232`（需求签字），判定在 `src/host/intervention.js` 的 `isAiSignoff`——**名字在 `config.experts` 名册里就算 AI**，所以换个专家名也没用。
- 正确处置：`studio_task_block` 写三件事——**验收已通过 / 缺口只有人签 / 解阻步骤**（真人在面板签字；或人明确授权后由人走 `override` 写明原因）。签字前不需要任何代码或测试返工。
- 不要用真人名字填 `by` 绕过：既伪造身份，也过不了名册判断。产品定义第 3 条是「AI 只把草稿写好，人做审稿」。

## 2. 补需求文档 = 该需求下通过用例整体变 stale（真会发生）

- 机制：`requirementMatrix` 调 `caseNeedsRerun(item, requirementDocUpdatedAt(requirement))`（`src/host/impact.js`）：`result==='pass' && lastRun.at < 文档更新时间` → `stale:true`。新增/修改 requirement docs 会把 `updatedAt` 前移，于是**所有通过用例一起 stale**。
- 影响范围：只进 `matrix.summary.staleCases` 与逐功能点统计，**不进门禁 blockers**（`requirement-gate.js` 只做统计）。别自己被吓住，也别声称用例失效。
- 处置：写完文档**立刻 `studio_test_run` 重跑本卡用例**（10 条一般 15–20s），让证据晚于文档；**别的卡上的用例仍会 stale** → 写进 `handoff.openQuestions`，不要去改别人的卡（一次只推进一张卡）。

## 3. 本类 BUG 卡（doc-sync 台账 / 幂等 / 出口）的独立取证

- 探针**不在仓库里**：在 `C:/Users/hp/dsh-workspace/qa/<req>-<slug>/`，必须在那个目录下 `node xxx.mjs`；在仓库目录跑会 `MODULE_NOT_FOUND`。
- 判「有没有孤儿」数**知识库存活份数**，不要数 DELETE/POST 次数（次数对了也可能两份都活着）。
- 必跑四件：`git rev-parse --short HEAD` + `git diff --numstat <base>..HEAD`（对上 PR 的数字）、`npm test`、判据探针（场景 C 之类）、自愈探针。
- 再补一层：`git diff <base>..HEAD -- src/host/*.js` 逐行读一遍改动，然后才允许在评论里写「已修」——上游的结论只能当线索。
- 复现探针修复后**设计性转红**是正常的（它把缺陷行为写成期望）；判据要换成「修复后口径」的新探针，别把旧探针的红当回归。

## 4. 收口自检

- [ ] 清单全勾（含自己新增的那条），每条 note 有证据
- [ ] 交付物登记带正文，云盘链接回到评论
- [ ] 卡若停在原地：`studio_task_block` 写清「为什么推不动 + 谁做什么能解阻」
- [ ] `handoff` 五段写全，且**没传 `artifacts`**
- [ ] 评论里是自己跑出来的命令与输出，不是转述上游

## 5. 安全面 BUG 卡的验收补充（密钥回显 / 落盘明文类，BUG-002 实战）

- **先量「现网未部署」状态，再下结论。** 本类修复要部署 + 重启一次才生效。验收时先跑只读盘点（`qa/<id>/probe-live-inventory.mjs`）取 `stateExact / snapExact`，把「现网仍有明文/仍可触发回显」写成**发布时点待办**（部署 + 重启 + 回读期望三项 0），不要写成「缺陷未修」，也不要在结论里暗示现网已修。B 段取证用「现网库一致性副本（`VACUUM INTO`）+ 修复后代码冷启动」，不 mutate、不碰活库。
- **裸判据会漂移，漂移本身就是证据。** 同一看板里裸 `sk-` 命中数在相邻两棒之间从 state 121 / 快照 1210 涨到 152 / 1516——因为看板自己的评论与交付物正文就含 `sk-test-…` 假值，越写越多。用它判「零明文」永远不成立；验收改用「目标 key 原值命中数」+「配置字段是否非空」两个口径，并把漂移写进报告（谁再提裸命中 0，直接拿这两行数回他）。
- **loose BUG 卡不要为了消警告归功能点。** 需求正文可能明写「不挂 X 当子卡（会挡 X 完成），与 X 是兄弟卡」。矩阵里「1 张卡还没归到功能点」可能是**预期**，先读需求正文再决定，别为了消警告把卡挂到会挡别人完成的点上。
- **签字被拒前先看全板。** `studio_task_list(status=accept)` 若同列所有卡都 ⛔阻塞（本板 7/7），说明这就是该看板的常态（全在等人签），按 §1 处理即可——不要怀疑证据、不要反复重试、不要改代码「再验一次」。
- **重跑平台用例让时间戳晚于一切文档。** `studio_test_run` 一次（8 条约 12–20s）比转述上游数字便宜，能证明验收时点仍绿；重跑后用例结果是「我跑的」，评论里可以直接引用耗时。
