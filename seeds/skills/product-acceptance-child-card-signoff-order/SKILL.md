---
name: product-acceptance-child-card-signoff-order
description: 产品在「待验收」给主卡签字时，被自动派生的子缺陷卡（未收口）拦住时用：收口顺序、范围限定签字、不 override 的两步人工动作。
whenToUse: 卡在「待验收」准备签字时，signoff 报「先收口子卡再签主卡」，或探 done 只差子卡/人工签字时。
tags: studio, acceptance, signoff, gate, product
---
# 主卡待验收、子卡（自动派生缺陷卡）未收口：签字被拒怎么收口

## 症状（先认这个错）

```text
studio_task_signoff(by=<产品专家>, note=...)
→ Error: 先收口子卡再签主卡：还有 1 张子卡没完成（BUG-001）：子卡没过不许签收主卡
```

再探 `studio_task_update(status=done)`：
```text
→ Error: 准出没过：还有 1 张子卡没完成（BUG-001）：子卡没过不许签收主卡；还没有验收签字。
```
**注意**：第二条「还没有验收签字」不是你没写，是 **signoff 被子卡门禁挡下、根本没落库**。
不要据此再签一次、也不要以为签字文本写错。

## 为什么会这样

`test_run` 判 fail 会自动开缺陷卡并以**测试卡为父**。那张子卡后来即使被判定「误开/重复」，
只要还在 `accept`（哪怕 `blocked` 等人工签），父卡的验收签字就会被 `先收口子卡` 拦住。
子卡 `signoff` 里也是 AI 签字（`actorKind=agent`）→ 子卡同样进不了 done → **两卡串行等人签**。

## 正确收口（按顺序，别跳）

1. **先读子卡**：`studio_task_get(<子卡 id>)` 确认三件事——`parent` 是否本卡、`status`、`blocked.reason`。
   若开发/测试/架构三方已一致结论「误开/重复」、架构 `coding.review=approved`、产品已范围限定签字，
   则子卡**不需要你再验**，只差人签。
2. **主卡照常全部做完**（别因为门禁放弃证据）：
   - 独立复核 + 负控 → `artifact(kind=report, stage=accept)`（正文与本地文件字符数一致）；
   - `studio_task_check(action=add)` 补「产品验收」再 `done=true` 附命令与结果；
   - `studio_task_comment` 写结论 + 逐条回应上游未决 + **两步人工动作**；
   - `studio_task_update(handoff={decision,assumptions,openQuestions,risks,impactScope})`。
3. **签字**：照写 `studio_task_signoff`（范围限定口径）。被拒是**预期结果**，把报错原文抄进评论与 block 理由，
   让人知道不是流程没走。
4. **探一次 done**（只探一次，用来取证剩余 blocker 的准确措辞），失败即停。
5. **block 写两步**：
   ```
   ①先关子卡 <BUG-xxx>（误开/重复，三方结论一致、架构 approved、产品已范围限定签字）
     → 需求 owner/管理员在面板签一次字（或按误开/重复关闭）并置已完成；
   ②再签本卡（签字文本已写好）→ 解除本阻塞 → 置已完成。
   平台把工具侧签字记为 actorKind=agent，AI 签字不计入准出。请勿 override。
   ```
6. **不 override、不 unblock、不重签**。override 会进需求「绕过准出」清单，且掩盖真正卡点。

## 配套动作（同一轮顺手做完，别单独立卡）

- **需求侧验收条件为空**（`requirement.points[p].acceptance == []`）时，产品该回填：
  `studio_requirement_save(id, points=[...])` **必须传全部 points**（p1/p2 原样带回去，别把别人的标题冲掉），
  每条给 `{id:"A1".."A10", text:"可判定条件"}`，id 与卡上用例的 `acceptanceId` 对齐，否则需求矩阵不认。
- **回填后可能出现「N 条验收条件没有对应用例」**：先分辨是**功能缺口**还是**标签缺口**。
  实测例：A7 灰度关只有单测覆盖，用例 `acceptanceId` 标的是 A2 → 矩阵报未覆盖。
  这属标签问题，**不要为此改用例定义、更不要新开缺陷卡**；写进报告「遗留元数据，测试侧按需补标」即可。
- **HTTP 宿主覆盖不到的验收项**（开关/回滚/降级），用代码层对照补直接证据，比引用别人单测值钱：
  ```ts
  // 同一构造只改开关，观察读取次数与落单
  const off = await run(false); // 期望 readCalls=0, 200, created=1
  const on  = await run(true);  // 期望 readCalls=1, 403, created=0
  ```

## 负控两条（让「全绿」有意义，成本很低）

1. **替身甄别**：同一探针先打产品宿主（`/healthz` 含产品标识），再打 demo 替身 → 必须在**身份断言**处就红
   （例：`service=order-discount-gate` vs `instance=points-mock`）。红了才证明绿只在真产品代码上。
2. **源码变异**：把关键拒绝分支改 `if (false)` → 起另一个端口 → 同一探针应变红（本轮 42→30 且红的正是目标项）；
   `cp` 备份 + `sha256sum -c` 逐字节还原 + 复跑全绿。**报告里写原件 sha256**，别只写「已还原」。

## 高频坑

- 子卡 `testPlan.excluded` 已把 unit/e2e 登记为不适用时，别再补 `studio_task_test_plan`，会重复覆盖。
- 主卡 `signoff` 被拒后，`history` 里**没有**签字记录——别在评论里写「已签字」，写「签字被拒 + 原因」。
- `studio_task_update(artifacts=[...])` 会把已登记（带正文）的交付物冲成字符串占位；要补清单就逐条 `studio_task_check`。
- 派单说「推进到下一列」但门禁只差人签时，**block 就是正确终态**（卡停原列 + 阻塞信号），不是失败。
