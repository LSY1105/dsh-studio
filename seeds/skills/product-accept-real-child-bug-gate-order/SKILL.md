---
name: product-accept-real-child-bug-gate-order
description: 产品在「待验收」遇到子卡是真实缺陷（还在待测试）时的收口顺序：独立探针+两条负控、signoff 预期被拒、block 放最后与门禁原文取证
whenToUse: 待验收卡签字报「先收口子卡再签主卡」，且子卡是真实缺陷（在待测试/待开发）而非误开重复时
tags: acceptance, studio, probe, mutation, gate
---
# 主卡待验收、子卡是**真实缺陷且还在待测试**：怎么收口

## 先分清是哪一种（与 `product-acceptance-child-card-signoff-order` 的分工）

那个技能假设子卡是「误开/重复」，三方结论一致、只差人签。**本篇是另一种**：

```text
studio_task_signoff(by=产品) → Error: 先收口子卡再签主卡：还有 1 张子卡没完成（BUG-009）
子卡 t-69dd9abe：parent=本卡，status=test，role=qa，coding.review=approved（架构已修完），
                 但 QA 还没验 —— 不是重复、不是误开，是真缺陷等验证
```

判据（读子卡即定）：`status` 是否 `done`；`role` 是否还挂在 qa/dev；`handoff` 是否写着「放行待测试」。
**子卡在 test 列 = 产品无权替 QA 关**，也不能因为主卡验收完了就 override。

## 正确收口顺序（照抄）

1. **主卡照常做完全部验收证据**（门禁挡签字 ≠ 可以不验收）：
   - 照需求 AC **重写**探针（不复用开发/架构/QA 任何一条断言），自建宿主，逐条 `[PASS] E<n> | 实测值`；
   - 跑 `tsc --noEmit` + 全量 `vitest run`，记文件数/用例数；
   - 两条负控（见下），否则「全绿」不可信；
   - `artifact(kind=report, stage=accept)` + 内容与本地文件**逐字节一致**；
   - `task_check(action=add)` 补「产品验收」项再 `done=true`，note 里放命令与结果。
2. `studio_task_comment` 写：结论（范围限定）+ 逐条 AC + 负控 + 对上游未决逐条回应 + **门禁原文** + 两步人工动作 + 给下一棒三句话。
3. `studio_task_update(handoff=五段)`——**只传 handoff，绝不传 artifacts**（会冲掉正文）。
4. `studio_task_signoff`：照写范围限定 note。**被拒是预期**，把报错原文抄进评论，别写「已签字」。
5. 探一次 `studio_task_update(status=done)` 取证剩余 blocker 准确措辞，失败即停。
6. **最后** `studio_task_block`（顺序关键：`task_update` 会清 blocked 标志，block 必须放最后），reason 写：
   ```
   ① 先收口子卡 <BUG-xxx>（status/role/已 approved 的证据）→ 由测试完成 QA 验证并关闭；
   ② 再给人签本卡（签字文本已写在 signoff 评论）→ 解除阻塞 → 置已完成。
   平台把工具侧签字记为 actorKind=agent，AI 签字不计入准出。未 override、未推 done。
   ```
7. 不 override、不 unblock、不重签。

## 对「订单闸门 / 折扣审批」这类卡的负控（实测有效）

- **替身甄别**：产品宿主 `/__identity` 自报 `productCode:true`；demo 18099 `/healthz` 自报 `instance:points-mock`（且 `/__identity` 是 Cannot GET）→ 同一探针在替身必红。
- **源码变异**：`src/order/order.service.ts:95` 的 `if (this.config.discountGate.enabled && code !== null)` 改成 `if (false && …)`，另起端口跑同一探针 → **65 条里红 13 条**（E2 未审批下单、E2c/E12 落单计数、E3c L1 后仍拦、E7 快照、E9/E11 拒绝/过期、E32 1900bp 快照、E35/E35b 未知码、E36b、E48 下线）。`cp` 还原后 `sha256=08b0cf312a6613b126b1adcd1c0d49db05e3363a4098679b1da4a1340e2e6327`，重启复跑 65/65 绿。报告里**写原件 sha256**，别只写「已还原」。

## 坑（这次真踩到的）

1. **`chk` 参数序**：自写探针若定义 `chk(id, 期望, 实际, 说明)`，调用时把「实际计算值」放第二位会得到「期望=[实际] 实际=[期望]」的假红。先跑一次看清是哪条错，修脚本而不是放松断言。
2. **`pkill -f <脚本名>` 会杀掉自己的 shell**：命令行里含同一字符串，pattern 命中自己。用 `pkill -f 'tsx scripts/<name>.ts'` 也会命中当前 bash（因为命令里带着这段）。改成按端口/pid 停，或接受「连自己一起杀」并在同一命令里先完成还原。
3. **校验 artifact 正文**：`/studio-api/state` 里 `content` 恒为空是**投影**，不是丢正文；用 `POST /studio-api/task/artifact {action:"get", artifactId}` 取回并与本地文件比字符数（实测 9521 == 9521）。
4. **面板要 cookie**：`node /home/lyf/mint-cookie.mjs 192.168.120.218:18080 30`，audience 必须 host:port，否则 401 login_required。
5. **`studio_task_get` 报 `value is not lossless JSON`**：先做一次「校验在 mutate 内部的写操作失败」（如 `studio_task_artifact` 传空 title）触发内存回滚成 JSON 快照，再读就正常。
6. **卡上已有 11 条勾完的清单**时，产品验收要**新增**一项（`action=add` 不接受 `done=true`，得再 toggle 一次），别去改别人的项。

## 交付清单

- 报告 artifact（stage=accept，正文 == 本地文件，云盘 token 记进评论）；
- 清单里一条「产品验收」带命令与结果；
- 评论：门禁原文 + 两步人工动作 + 上线前置（写接口角色白名单、journal 内存、无 Redis 冒烟、未压测、订单入口鉴权）；
- 卡保持 `accept` + `blocked`；handoff 五段写清「谁签、签完做什么、哪些属别的卡」。
