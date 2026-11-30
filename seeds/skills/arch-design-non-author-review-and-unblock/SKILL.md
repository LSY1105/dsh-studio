---
name: arch-design-non-author-review-and-unblock
description: 以非作者评审人身份下设计 approved 并解阻塞时用：磁盘稿 vs 卡片副本漂移、typecheck 与 vitest 假绿、独立探针与变异负控、自动触发源缺口、四步收口顺序。
whenToUse: 收到「你是这张卡的非作者评审人，请核对 d1 并下 approved/unblock」这类派单时加载。
tags: studio, design-review, architect, unblock
---
# 以「非作者评审人」身份评审设计稿（d1）并解阻塞

适用：卡在「待开发」被 `blockedReason=设计签字未完成`，有人 @ 你去下 `approved`；你是作者之外的另一个专家 id。

## 一、先证「评审对象是谁」，别审到副本上

`design.drafts[].link` 是**磁盘稿**，`artifacts[].content` 是**卡片/云盘副本**，两者经常不同步（实测：副本 16205 字 vs 磁盘稿 47752 字节/647 行，副本缺了 4 处修正）。

```bash
# 1) 关键断言逐条在两边 grep，看哪边有
grep -n "OVERSELL_AUTO_SWEEP_ENABLED\|40410\|17.1" <磁盘稿>
# 2) 副本正文从 studio_task_get 的 artifacts[0].content 取，比对关键字而非字数
```
判据：**以 drafts[].link 指向的磁盘稿为评审与实现基准**，在评审意见里点名副本落后哪几处，要求作者 re-sync；**不要自己去覆盖作者的交付物**（越界），也不要因为副本旧就 changes_requested（那是同步卫生问题，不是设计缺陷）。

## 二、把 typecheck 和 vitest 分开跑（最常见的假绿）

```bash
npm run typecheck            # 必须单独看 exit code
npx vitest run --reporter=dot
```
实测：`vitest` 走 esbuild **不做类型检查**，626 tests 全绿的同时 `tsc` 报
`src/inventory/memory-inventory.store.ts(331,17): error TS2304: Cannot find name 'RestockReason'`（exit 2）。
只报 vitest 数字 = 替研发掩盖红灯。**评审意见里必须写 tsc 的真实 exit code 与文件:行号**，并说明「绿的是测试不是类型」。

## 三、自写/实跑独立探针（不采信方案自述）

方案说「回补按状态判定」不算证据，跑起来才算：

```bash
npx tsx scripts/prod-t-d353f825-oversell-caliber-probe.ts   # 19 pass / 0 fail
```
必看三类断言：
1. **分支矩阵**：LOCKED/CONFIRMED → qty；EXPIRED/RELEASED、无预占 → 0；
2. **变异负控**：一律按 qty 加回 → `available=13 / total=10`，守恒破坏（这才证明「补多」是真风险）；
3. **幂等**：串行/并发 10 次只实际补 1 次（`rows=1`）。
没有负控的探针只是自证；负控红（或变异后守恒崩）才说明探针有辨别力。

## 四、审计「自动」的触发源（验收词是「自动」时必须做）

需求写「检测到超卖订单时**自动**取消」，但方案 §7 常只描述「重试 PROCESSING」的扫描器，**没有发现新信号的入口** → 功能只能靠外部 HTTP 调，路由不存在时 a1 无法演示。
```bash
grep -n "list\|scan\|sweep\|discovery" <方案> | head; grep -n "oversell_detected" scripts/*.sql
```
裁决模板：主路径 = 自己扫上游信号表（读已有索引），次路径 = HTTP 补单；并要求 Step 验收探针断言「**不调 HTTP、只 runOnce()** 就完成取消+回补」。

## 五、收口顺序（不可颠倒）

1. `studio_task_comment(author=你的专家名)`：四层结论（正确性→边界异常→可读性一致性→性能回滚）+ 实测命令输出 + 给下一棒三句话；
2. `studio_task_design(id, status="approved", chosenId="d1", by="你的名字", note=…)` —— `by` 必须 ≠ drafts[].by，否则平台拒（`设计不能自审`）；
3. `studio_task_unblock(id, note=解除条件+开工前必做项)`；
4. `studio_task_update(id, handoff={decision,assumptions,openQuestions,risks,impactScope})` —— **绝不传 artifacts**（整体替换会把副本正文冲成空壳）。

## 坑

- 评论里 @ 开发/产品会触发二次派单；本卡已有 running round 时平台回 `这张卡已经有一轮在跑`，**评论照样落卡**，别以为没派出去。
- `blockedReason` 的解除条件要写到「谁 + 做什么 + 做完卡去哪」，不要写「等人」。
- 评审时研发可能已在同一工作区**在途改代码**（`find src -newermt <时间>`）：只核对是否偏离契约，不评在写中的实现，但红灯要如实报。
