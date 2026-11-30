---
name: dev-metadata-field-silent-noop-fix
description: 研发收到「PUT/PATCH 返回 200 但只改非业务字段（name/备注/描述）不落库」类缺陷卡时用：幂等短路误判定位、元数据独立分支修法、判别力测试与变异负控
whenToUse: 缺陷现象是「接口 200 但某个展示/元数据字段没保存，业务字段都没变」，且服务层有「同内容幂等短路」逻辑时
tags: bugfix, idempotency, metadata, dev, studio, mutation-testing
---
# 元数据字段被幂等短路吞掉（200 但不落库）的定位与最小修复

适用：`PUT/PATCH` 只改 name/备注/描述等非业务字段、其余字段与现值相同时返回 200 但字段没保存、version 也不变。实测案例：REQ-2026-003 折扣配置改名（BUG-009 / t-69dd9abe）。

## 1. 15 分钟定位
```bash
# 服务层有没有「内容未变就 return 当前态」的分支
grep -n "contentChanged\|isSame\|equal\|幂等" src/<模块>/<service>.ts
# 短路比较函数比较了哪些字段
sed -n '/private .*Changed/,/^  }/p' src/<模块>/<service>.ts
```
结论形态：`contentChanged()` 只比较业务字段（金额/范围/时间窗），元数据字段不在其中 → 「仅改名」被判「零变化」→ 命中幂等短路直接 return，全程不写库。**不是 DB/控制器问题**：先确认 controller 与 zod 已透传该字段（读 handler + schema），再归因服务层，避免改错层。

## 2. 修法：单独元数据分支，**不要**把字段塞进 contentChanged
```ts
if (!this.contentChanged(existing, input)) {
  if (existing.name !== input.name) {          // 仅元数据变化
    const next = { ...existing, name: input.name, updatedBy: actor.userId, updatedAt: now };
    const res = await this.store.save(this.buildSaveInput(next, existing.version, false, now));
    if (res.kind !== 'updated') return { ok: false, code: 40904, message: '并发版本冲突，请刷新后重试' };
    const req = await this.store.getRequest(existing.code, existing.version);
    return { ok: true, data: { code: existing.code, status: existing.status, version: existing.version, approvalRequestId: req?.id ?? null } };
  }
  // 原幂等返回
}
```
必须遵守：
- **保留 `existing.status/needApproval/thresholdBp`，不要用请求重算**。已审批（APPROVED）配置的 `needApproval` 往往仍为 true，重算会把状态错误翻回 `PENDING_APPROVAL`。
- `expectedVersion=existing.version` + `createApproval=false`：只更新配置、不建审批单；这类 Store 的审计装饰器通常只在「有 approvalRequestId」时留痕，所以改名天然不新增 SUBMIT、不回写历史快照。
- 在 `contentChanged` 上补注释「元数据字段故意不纳入」：否则下一个维护者把 name 加进去，改名就会 version+1 重审，违背口径。
- 终态（REJECTED/REVOKED）是否允许改名属产品口径，先按「元数据可改、状态不动」实现并在 handoff 列为待拍板项。

## 3. 判别力测试（缺一不可）
1. 单测：仅改名 → 名称落库、`version`/`status` 不变、`updatedAt` 前进、`updatedBy`=操作人、`getRequest(code, v+1)=null`。
2. 单测：**已审批后改名** → 仍 APPROVED 且 `effective=true`（防「重算 status」回归）。
3. 集成/HTTP：改名 → GET 新名、审批记录条数不变、历史 SUBMIT 快照名不回写、同内容再保存 `updatedAt` 不变、改名后业务（下单/生效）不受影响。
4. 变异负控两组，改前 `cp`+`sha256sum`，改后 `sha256sum -c` 还原：
   - M1 `if (existing.name !== input.name)` → `if (false && …)`：改名不落库，上述断言应红。
   - M2 把 `existing.name !== input.name` 加进 `contentChanged`：改名被 version+1，`version=1` 断言应红。
5. 真 HTTP 探针脚本用 `TS=$(date +%s)` 唯一 code，避免同一内存宿主重复跑假红；断言打 FAIL 计数并以非 0 退出，方便 QA 原样复跑。

## 4. 坑
- 同内容幂等用例要连 `updatedAt` 一起断言「不变」，否则「每次都写库」和「完全不写」都测不出来。
- `updatedAt` 用服务端 `now`；FakeClock 测试要 `clock.advance()` 后再断言前进，别伪造单调时间戳。
- 共享工作区里真 HTTP 宿主端口先 `ss -ltnp | grep :PORT` 确认没被别的会话占用，**不要 kill 别人的进程**，换端口即可。
- 产品代码非 git 时：coding 记录 `branch=""`、`commits` 只登记文档仓 commit，并在 `context` 写清 sha256 还原点与「代码无 commit」原因。
