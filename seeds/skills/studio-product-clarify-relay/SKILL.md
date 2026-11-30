---
name: studio-product-clarify-relay
description: Studio 看板产品/澄清棒：先读测试与上游、写后必回读（questions/doc 静默失效、问题 300 字截断、task_update.artifacts 整体替换会挤掉别人的交付物、清单 `>` 被转义）、`task_update.artifacts` 会**整体替换**（只补要点也会挤掉别人交付物，已真实踩过）、新增验收条件要同步三处、实现可能已存在时怎么写 PRD、被下游 @ 回传时怎么裁定。
whenToUse: 接到 Studio 看板「待澄清/待方案」列的产品卡，或被下游 @ 回传要求补/改验收口径、评审设计稿时。
tags: studio, product, clarify, relay
---

# Studio 产品棒澄清：写后必读回、静默坑与验收口径写法

用于 Studio 看板「待澄清 / 待方案」列的产品类卡片（四棒接力或单卡澄清），以及被下游 @ 回传做口径裁定时的第二棒。

## 一、先读事实，再动笔

1. `studio_task_get` + `studio_requirement_get`：看 handoff / 评论 / questions / docs / discovery 到底有没有。
2. **读仓库里已存在的测试**——测试往往已经钉死了口径（正则子串、严格相等），这比需求正文更权威。
3. 先跑一次基线并留证（改动前红基线），别凭需求正文说"当前是红的"。
4. **派单快照可能是旧的**：派单写着「当前列：待澄清/待方案」，实际卡可能已被上游推进到「待评审」。动手前以 `studio_task_get.status` 为准；列已变就只做本棒该做的事，**不要倒推列，也不要替下游放行**。
5. **实现可能已经存在**：卡写着"定义 XX 抽象"，不等于代码里没有。先 `ops_glob`/`ops_grep` 找模块与 `tests/`，再决定是"从零设计"还是"复核既存实现"。若已有实现 + 单测全绿，PRD 要写成「确认/修正既有契约」，并把实测命令与通过数抄进评论。
6. **「全绿」可能是真空绿**：下游提的每条指控都要自己复跑再采信（`grep -rn <被测函数名> tests/` 零命中＝没有用例覆盖）。我因为没做这一步，把 `artifact-tool` + `drive-tree` 全绿当成了 a1 的证据，被架构师当场推翻。

## 二、静默坑（都真实踩过，共 7 个）

| 坑 | 现象 | 处置 |
| --- | --- | --- |
| `studio_requirement_questions` 回显不可信 | ask/answer 都返回 `undefined ... 0 条（待答 0）` | **必须 `studio_requirement_get` 回读** `questions[]` 的 `status/answer`；实际是落库成功的 |
| `studio_requirement_questions` 拒绝 `by` | `Error: 未知字段「by」` | 只传 id/action/text/questionId/answer/owner |
| `studio_requirement_questions` 文本**截断** | 单条 `text` 超约 300 字被静默截断：回读能看到尾部残缺，选项与「不答会怎样」被切掉 | `action=remove`（questionId）后**改用短版重发** |
| `studio_requirement_doc` action=update **不生效** | 回显仍旧 version，`content` 一字未变 | 不要重试：`action=remove`（docId）→ `action=add` 重新落稿，再回读 `docs[].version` |
| **`studio_task_update` 的 `artifacts` 是整体替换** | 传 3 条字符串"补要点"，结果卡上 5 件交付物被挤掉 2 件（含别人的 design 正文），自己的也变成无正文条目 | 补交付物**只用 `studio_task_artifact action=add`**；`task_update.artifacts` 只在真要覆盖整份清单时才传。误删后只能重建，而**重建会降级成摘要索引**（原文只能去云盘/需求文档/local 文件找） |
| `studio_task_check` add 把 `>` 转义 | 「需求级>项目级」写成 `需求级&gt;项目级` | 清单文案避开 `>`（写「优先于」）；已写坏的无法删除，评论注明 |
| 需求池 RICE 不落库 | `save(pool:{...})` 回显 `pool: 0` | 属工具侧问题；如实写进评论与 handoff.risks，不要声称打过分 |

另有：`studio_requirement_split` 对"功能点已有卡"会报 `这些功能点都已经有卡了` —— 正确拦截，**不要建重复卡**。

## 三、判定口径要写成"可观察"

- 正常流 / 边界值 / 异常流都要有；每条写清输入 → 可观察结果（返回值、子串、状态码）。
- 子串口径写"含/不含"哪几个字，因为测试常用 `/正则/`。
- 边界穷举容易漏的：`-0`、`NaN`、`Infinity`、数字字符串、布尔、`undefined`、`{}`、`[]`，以及**单元素数组、`new String()` boxed、带 `toString()` 的对象**（这三类会被 `String(x)` 隐式字符串化，冒充合法枚举值）。
- "合法数字"最好用的严格定义：`typeof x === 'number' && Number.isFinite(x)`；枚举同理用 `typeof x === 'string'`。

## 四、新增/修改验收条件要同步**三处**（最容易漏）

1. `studio_requirement_save(points=[...])` —— 回读 `points[].acceptance` 确认；**该字段是整体替换**，未改的功能点要原样带上。
2. 需求文档（PRD）§验收口径 + §边界矩阵 + §风险。
3. `studio_task_check(action=add)` 把新条件加成卡清单项（**不要替测试勾**）。

如果只是把「归一/合法」的定义写清、非法范围自然收敛，就**不要**新增验收项——否则 `需求 points` 与卡清单文案再次对不上。

## 五、问题的"问谁"决定谁答

- **业务语义 / 验收口径** → 产品可定，但答案里要写明**依据 + 业务可驳回**（例：Q1「报错≠阻塞登记」用三处 catch 实测作依据）。
- **技术契约**（异常类型、校验顺序、幂等键权威）→ 留给架构师，@ 他 并写清"不答会怎样"，别自己替拍。

## 六、沙箱里的验证命令

- `npm test`（node --test）在 DSH 沙箱内**多数时候能跑**（实测 600 条 / 8s / 0 失败）；报 `spawn EPERM` 才是环境限制。
- 等价入口：`node tests/<file>.test.mjs`（node:test 直接执行即进程内跑）。
- 复跑别人的边界指控：写一个只读探针脚本 import 目标模块，逐条打印 `OK/RED`（放工作区 `tmp/`，不要写进仓库）。

## 七、被下游 @ 回传做裁定时（第二棒写法）

1. **先复跑，再裁定**：下游列的每条事实都自己跑一遍；采信就写"我复跑一致"，驳回就贴自己的输出。照单全收＝放弃把关。
2. **先判是不是自己的漏项**：若行为在 PRD 业务规则里已写过，那实现是对的、缺的是验收条件 → **补条件，不要推翻自己的规则**。
3. **落三处**并在评论里回读核实；改动写进 PRD 的「变更记录」表（谁提的 / 我为什么接受），把自己的漏项**明确标成漏项**。
4. **设计闸门**：进 `dev` 列要求 `design.status==='approved'` **且** `chosenId` 命中 drafts（`design.js:149-168`）。过期快照说"还没有设计稿"时，先查卡上 `design` 字段真实内容。作者不能自审——若下游明确请你评审且你不是作者，可以下 `approved`，但要在评审语里写清「审了什么/没审什么/前提条件/时序瑕疵」。
5. **不动列**：`待开发 → 开发中` 是研发认领动作，产品不代宣布开工；如实写进评论。

## 八、收尾清单（缺一不可）

- [ ] 评论 1：知识库检索记录（查了什么词、命中哪篇 REQ/文档、沿用还是推翻、无命中写"已检索，无命中"）
- [ ] 评论 2：上游未决逐条回应（已解决 / 接受风险 / 驳回并给理由）；**本卡 handoff 为 null（首棒）时**，把需求页 review note + 需求正文验收项当「上游」逐条回应
- [ ] PRD 六段 + 业务规则 R1..Rn + 边界矩阵，落 `studio_requirement_doc`
- [ ] `studio_task_artifact action=add`（kind + title + ref + content），同步飞书得到可点链接
- [ ] 给下一棒三句话：要他做什么 / 不要做什么 / 风险点
- [ ] `studio_task_update` 写 handoff 五段再推进列（**别带 `artifacts` 字段**）；不该由本棒推进就不推
- [ ] 实现类验收项（a1..an）**不要勾**——只给自己的交付物加项并附证据
- [ ] 兜底：`git status --short` 确认自己没顺手改代码
