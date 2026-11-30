---
name: qa-stateful-source-case-rerun
description: 复跑「只断言第 6 次」这类有状态来源用例、而部署物是内存计数时的确定性做法（预置锁定/避免阶梯假红/审计基线坑）
whenToUse: bug 卡进待测试、平台要求复跑来源用例（尤其 a4/a5 这类只断言第 6 次的登录锁定用例）时；或发现部署物用内存计数、服务刚重启过时。
tags: qa, login-lockout, rerun, flaky-prevention
---
# 复跑「有状态来源用例」在内存计数部署物上的正确姿势

## 何时用
bug 卡进「待测试」，平台把来源用例重置为待执行，要求「复跑来源用例确认后关缺陷」时。典型：登录锁定 a4「第 6 次 423」，用例只断言第 6 次，而被测服务（8787）跑的是**内存计数**实现。

## 铁律
1. **先读来源用例定义**，别直接 `studio_test_run`。父卡 `/task/parts` 或 `studio_task_get` 里看 `http.steps`：
   - 单步、body 固定 `user07/wrong-password`、expect 423 → **有状态**，依赖账号已锁定。
   - 多步阶梯（5×401 → 423）→ 自包含，可直接跑。
2. **查部署物锁定存储**：`grep -n "login_attempt\|loginFailures\|Map" server/app.mjs`。
   - DB 持久化 → 重启不清；内存 Map → **服务重启即清零**，记录 `systemctl show -p ActiveEnterTimestamp`。
3. **确定性预置锁定再跑**（单步用例唯一安全复跑方式）：
   ```bash
   for i in 1 2 3 4 5; do curl -s -o /dev/null -w '%{http_code} ' -X POST http://127.0.0.1:8787/api/auth/login \
     -H 'content-type: application/json' -d '{"username":"user07","password":"wrong-password"}'; done  # 401×5
   # 再 studio_test_run 父卡 caseId=来源用例 → 期望 423
   ```
   已锁定时这 5 次返回 423 也无害（不延长、不记账），第 6 次仍 423，用例照样过。
4. **绝不整批跑父卡阶梯**：账号锁定时 a2/a3 期望 401 会得 423 → 平台自动派生一串重复缺陷卡（实测 BUG-043~046）。要整批跑就先清库/重启服务再按声明顺序跑。
5. **独立判据用随机账号**做阶梯，不污染 user07/兄弟卡要用的账号：
   `acct=qa-b040-<时间戳>-<随机>`，5×401 → 423 → 断言 code/message/retryAfterSeconds/字段集合/不发 token/第 7 次不延长。

## 写探针时的坑
- **审计基线必须取在「第 5 次置锁之后」**：置锁按设计写 `auth.login.locked`（a10），取在之前会得到 2→3 的假红。真断言是「第 6 次请求不新增审计」。
- 探针要带**负控**：master 工件物化后自起，第 6 次必须 401（证明探针有辨识力，不是任何请求都 423）。
- 探针只依赖 Node 内置（`node:http`/`node:sqlite`），`git archive <ref> | tar -x -C /tmp/...` 物化，`spawn(node server/app.mjs)` + `PORT=0? 用 freePort()` + `ADMIN_DB=<tmp>` + 轮询 `/api/me` 判断就绪。
- 探针要**入库**（`scripts/qa-*.mjs`）再登记成 shell 用例：平台用例若指向 `/tmp/<上一会话目录>/probe.mjs`，/tmp 一清就假红并自动派缺陷卡。

## 收口口径
- a4 只约束 `retryAfterSeconds∈1..900`：部署物 600s 满足 → 本卡可过；600≠900、内存、无审计、停用优先倒置**记到独立的契约偏差卡**（如 BUG-042），不重复开卡、也不放宽断言。
- 若部署工件 ≠ 卡分支（`git -C 部署目录 rev-parse --abbrev-ref HEAD/HEAD`），必须在报告与 handoff 写明「线上跑的不是本卡交付」，并把 master 是否仍缺实现写进遗留风险。
- 锁定预置会在共享 8787 上留 600~900s 的锁：评论与 handoff 都要写「user07 当前锁定至 HH:MM，需要立刻跑就 restart admin-api」。
