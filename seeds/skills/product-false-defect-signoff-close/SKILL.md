---
name: product-false-defect-signoff-close
description: 产品侧关闭「缺陷不成立于现行代码」bug 卡（非重复）时加载：独立复测+负控、0 代码自证、artifact 全文回填、signoff+override 与需求不签字边界。
whenToUse: 收到「[用例失败]」bug 卡进「待验收」、开发/QA/架构结论是「复现不出、缺陷不在现行实现」、需要产品签字关闭时。
tags: studio, bug-closure, acceptance, product
---
# 产品侧关闭「缺陷不成立于现行代码」的 bug 卡（非重复）

## 适用
`type=bug`、「[用例失败]」自动开卡，开发/QA/架构都得出「复现不出、缺陷不在现行实现」；卡进「待验收」派给产品签字。与 `product-duplicate-bug-closure`（按重复关闭）不同：**这张卡不是重复，是缺陷不成立**，所以不能抄"标重复"那套口径。

## 0. 先读卡（卡可能 get 不了）
`studio_task_get` 报 `value is not lossless JSON` 时**不要** remove+add 重建用例（会毁 lastRun/testRuns）：
```bash
BASE=http://<GUI>:18080
curl -s $BASE/studio-api/state -o /tmp/s.json                     # history/artifacts/signoff/checkSummary/caseSummary
curl -s -X POST $BASE/studio-api/task/parts  -d '{"id":"t-x"}'    # cases + checklist（只有 POST）
curl -s -X POST $BASE/studio-api/task/comments -d '{"id":"t-x"}'   # 全部评论（含最新架构/研发结论）
```
读 4 件事：清单是否全勾、用例 result、`coding.review.status`、`duplicateOf`/`tags`（为空才走"不成立"路线）。

## 1. 产品自己复测（至少 3 项，别引用前手数字）
1. **harness 真跑**：`npx tsx scripts/inventory-load-probe.ts`（或等价脚本）→ 3/3 轮 100/900/0、`judge=pass`、`oversell=0`、记窗口/baseUrl/p99。
2. **负控必须一起看**：同一 harness 的 check-then-act 分支要打出 `available<0`（本次 101/-1、`maxInFlight=24` vs 正控 1）——**没有负控的绿不算证据**。
3. **0 代码改动要自证**：`ls -l --time-style=+%m-%d\ %H:%M src/<模块>/*` + `md5sum <关键文件>`，与架构评审声明的 md5 对齐（本次 `72c46ce7…06b6`）。
4. 定向用例 + 作用域 tsc：`npx vitest run test/<模块>-*.test.ts`、`npx tsc --noEmit --strict …`（exit 0 才算）。
5. 平台 `caseSummary` 应 4/4 pass；注意并行研发可能刚补了遗留项用例（文件 mtime 就是线索），复跑要覆盖到它。

## 2. 写产品验收文档（可判定，不是复述）
骨架：结论一句话 →「我签的是什么/不是什么」表 → 五问速答 → 独立复测表（含负控）→ 判据逐条（AC-x，给条件→期望→实测）→ 为什么按关闭而非返工 → **措辞边界**（✅「模块+HTTP 链路层不超卖」/❌「接口已上线」「生产已不超卖」）→ 下一张卡的 P1–P6 产品验收条件 → 遗留表（R9…R15 含最新状态）→ 需求边界（**本卡不签需求**，列 `requirement gate blockers`）→ 待确认清单（谁拍板）→ 复跑命令。
环境证据形状若漂移（本次 404 从 JSON 25B 变 express HTML 166/151B、`service`→`instance`），**不改历史报告**，新开一节登记并注明"结论不变、论据以此为准"。

## 3. 交付物：登记 + 回填全文
```bash
# studio_task_artifact 只内联摘要 → 库里 contentLength 偏小；必须回填文件全文
python3 - <<'PY'
import json; p='/abs/docs/x.md'; txt=open(p,encoding='utf-8').read()
json.dump({"id":"t-x","action":"update","artifactId":"a4-xxxx","by":"<专家名>",
 "patch":{"kind":"report","title":"…","ref":p,"stage":"accept","status":"accepted","content":txt}},
 open('/tmp/art.json','w',encoding='utf-8'),ensure_ascii=False); print(len(txt))
PY
curl -s -X POST $BASE/studio-api/task/artifact --data-binary @/tmp/art.json
```
核验：`/state` 里 `contentLength == len(文件字符数)`（`len(content)` 被剥离成 0，别用它判断）。云盘报 `parent node not exist` 时**只记录不重试**，交管理员修兜底文件夹后单条 `/task/artifact/sync`。

## 4. 推进顺序（accept → done）
```
studio_task_signoff(id, by="支付产品经理", note="…证据+遗留+措辞边界…")   # 先签
studio_task_update(id, status="done", override="…", handoff={decision,assumptions,openQuestions,risks,impactScope})
```
- 签字后返回「准出：还差 验收签字是 AI 写的」是**预期**，闸门不认 AI 签字。
- override 必须逐项答：①AI 签的是"缺陷不成立"事实、0 行代码/无 MR/无发布/无资金影响、三方独立复跑、可随时人工复签撤回、**需求不签字**；②`coding.review` 已 approved；③无 git → 审计锚点用 md5+mtime，未伪造 sha；④无 blocked。
- 动手前**重读一次 state**：并行研发会话可能刚改状态/加清单项（本次 5/5、R9 用例被研发补齐）。

## 坑
- 别把「缺陷不成立」写成「已修复」：会污染准出判断；平台模板文案「已修复待验证」也要在评论里纠正。
- 别顺手关子卡：误开的子缺陷（如断言 `expectNotContains:"failed"` 命中预期 stderr 自动开的 BUG-002）即使架构已注明误开，也交管理员/架构师按流程关，本卡只在遗留表登记（R15）。
- 需求闸门有未完成卡/阻塞卡/未关缺陷时，产品**只关缺陷卡、不签需求**；把 R10/R11 联调卡与 p3 补偿作为需求签字前置写进文档。
- p99 这类未定门槛：模块层给"观察线（W1）不阻塞"，生产 SLO 给"建议值 + 待联调卡定稿"，不要当场拍成已定业务规则。
