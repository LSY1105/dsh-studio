---
name: product-accept-probe-blindspot-and-bom
description: 产品验收未挂载模块/CSV 导出类卡时：自写探针、4 条判别力对照、BOM 与排序并列的盲区、准出只认人签的收口顺序
whenToUse: 卡在待验收、交付物是未挂载模块（CSV 导出/推送/只读接口）时；或需要写「产品视角独立探针 + 负控」时
tags: acceptance, probe, csv, studio
---
# 产品验收：自写探针 + 判别力对照（未挂载模块 / CSV 导出类）

## 何时用
卡在「待验收」，交付物是**已实现但未挂载**的模块（`grep -n <模块> src/app.ts` = 0），
你想验的是「财务/用户真能用吗」而不是复述研发与 QA 的绿灯。

## 核心做法：先写对照表，再写探针
1. 读需求文档的验收条目（如 A1–A20），列 **改了什么 → 哪条验收 → 哪条测试线验**，写进评论再动手。
2. 从需求**逐条翻译**断言到自己新建的脚本（`scripts/acc-<card>-product.ts`），不复用 QA/研发脚本的断言——
   复用等于继承他们的盲区。
3. 每个场景新建一次宿主（随机端口），断言输出 `[PASS] <编号> <实测值>`，结尾 `RESULT PASS / FAIL` 与 exit code。

## 必加 4 条判别力对照（没有负控的全绿没有意义）
| 对照 | 做法 | 应观察到 |
|---|---|---|
| 权限 fail-closed | 运行期 `allowedRoles: []` + 白名单内角色 | **403**（旧 fail-open 实现会 200 泄数据） |
| 上限真读配置 | `maxLines: 3` + 10 笔 | 正文行数随配置变（不是常量凑巧） |
| 超时真生效 | 注入永不 resolve 的 post + `timeoutMs: 10` | `detail='timeout 10ms'` 且毫秒级返回 |
| 让**自己的断言**变红 | 构造规格与实现会分歧的输入 | 探针报 FAIL/DEVIATION，证明这批断言有辨别力 |

## 两个实测坑（t-3dc1f278）
1. **`TextDecoder` 默认吞 BOM**：`new TextDecoder().decode(buf)` 会把 `EF BB BF` 去掉，
   用它断言 BOM 必然假失败。BOM 必须看**字节**（`buf[0..2] === 0xef,0xbb,0xbf`）；
   要保留 BOM 的文本用 `new TextDecoder('utf-8',{ignoreBOM:true})`。
2. **排序/并列断言的「顺序巧合」盲区**：规格要求「同一时刻按 id 升序」时，
   若测试数据里 **偏移量字符串顺序恰好与 id 顺序一致**，那么「按时刻/按 id」与「按字符串比较」两种实现
   返回相同结果 —— 单测与 QA 用例都这么写，于是漏掉实现退化。
   **做法**：故意让字符串顺序与 id 顺序**反向**，才能逼出 `detectedAt` 同刻走字符串比较的实现。
   本轮据此发现 P3-6（`csv.ts:60-67`），并注意 `tieValid` 补丁只该对**非法时间**退化字符串比较。

## 收口顺序（平台准出只认人签）
1. `studio_task_artifact(kind=report, stage=accept)`，正文写范围限定结论：「模块契约通过，整卡不可上线」+ 未覆盖项；
2. `studio_task_check` 补「产品验收」并勾选（证据含命令与结果）；
3. `studio_task_signoff`（AI 签字会入档但不计准出）；
4. `studio_task_update(status=done)` 探门禁——正常只报一条「验收签字是 AI 写的」；若还报测试线缺口，先补 `studio_task_test_plan`；
5. `studio_task_block(reason=…)`：写清①人点一次签字这个动作 ②范围 A/B 二选一并给建议 ③挂载前必修项归属；**不 override、不 unblock**。

## 别做的事
- 别新开缺陷卡给「已在挂载前补丁轮登记」的项（P3-x 类）；把新发现写进验收报告 + 评论 + block 理由，交人拍板归属。
- 别把「未挂载 / demo 404 / 空清单 200 skipped」当缺陷。
- 别在本卡评论区 @ 研发去改代码（卡已阻塞、补丁属另一轮），除非人已拍板归属。
