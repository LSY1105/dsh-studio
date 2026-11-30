---
name: arch-review-revert-and-transplant-port
description: 架构师评审「移植已评审实现」类缺陷卡（revert+cherry-pick）时加载：验证已评审前提、树级逐字节一致、独立探针+变异负控、部署命令纠正与推卡时机。
whenToUse: 收到「部署实现与需求口径不符」缺陷卡的架构评审、研发用 revert+cherry-pick 移植已评审实现时。
tags: review, bug, deployment, studio, login-lockout
---
# 评审「移植已评审实现」类缺陷卡（revert 分叉版 + cherry-pick 原版）

实测来源：t-cd4832a6（BUG-042 登录锁定契约偏差：锁 10 分钟/内存/无审计/toLowerCase vs 需求 15 分钟/SQLite/审计/原文键）。研发做法 = `revert 4085ae9` + `cherry-pick -x 4b69d27 bb5aae8`，自称"0 行自写产品代码、与已评审实现逐字节一致、已评审通过"。

## 1. 先验证「已评审」这个前提，别信评论

- 找到原卡（这里是 `t-10c12276`）的 **review 交付物**，读它的四层结论与探针输出，确认「approved + 无阻塞」真的存在，且它接受的遗留风险（fail-open / 无 Retry-After 头 / 按账号可锁死他人 / 容量）与你这次要拍的点是同一批 —— 否则你会把"上一位没审过的东西"当既成事实点头。
- 原卡 review 记录也可能在 `coding.review` 里（action=review 写入），交付物 `kind=report/design stage=review` 更完整。

## 2. 逐字节一致怎么证（比"看 diff 差不多"硬）

```bash
git diff --stat <已评审分支> -- server src     # 期望空输出
git diff --stat <缺陷基线> HEAD               # 确认没有把无关文件带进来
grep -rn "loginFailures\|options.loginLock\|toLowerCase" server src   # 确认旧实现无残留（只允许注释）
```
坑：**只比 patch 不够**，要比 `server/ src/` 的**树**——已评审分支在功能提交后可能还有 docs/test 提交。

## 3. 架构师独立探针（不要复用研发脚本）

自写一个 `/tmp/arch-<卡>/indep-probe.mjs`，真 HTTP + `node:sqlite` 直读 + 真 spawn/kill：

- **既有库迁移**（部署日最关心）：`cp` 部署库副本时**必须带上 `-wal`**（主 db 可能只有 4096B，数据全在 WAL），`-shm` 删掉让它重建；启动新代码后断 `users/orders` 行数不变、新表自动建且为空、既有账号仍 200 双令牌。
- **契约**：423 字段集合恰为 `{ok,code,message,retryAfterSeconds}`、无 token/role/set-cookie/retry-after；锁定瞬间 `retryAfterSeconds≈900` 且库 `locked_until≈now+900s`；审计恰 1 条；锁定期零副作用（last_login/审计/locked_until 前后快照）；杀进程重启后仍 423；大小写键不合并；反枚举同形；空账号 401 不建行；`locked_until=now+1s → retryAfterSeconds=1`；到期拨库 200 且整行删除。
- **变异负控**（证明断言有辨识力，而不是只靠 `--ref 旧提交`）：把修复代码 `cp` 到 `/tmp`，`sed` 两处再跑同一探针——
  - `LOGIN_LOCK_MS 15min → 10min`：必须测出 `retryAfterSeconds=600`（否则你的"≈900"断言是摆设）；
  - 计数键 `raw.trim().slice(0,80) → raw.trim().toLowerCase().slice(0,80)`：必须测出 `USER03` 能锁死 `user03`。
- 迁移/探针都别写进仓库分支（`git status` 要干净；`scripts/` 下的探针属研发交付物，评审脚本放 /tmp）。

## 4. 四层结论里必须拍的三件事（研发会 @ 你）

1. **revert 是否干净**：`git show <旧提交> --stat` 只有旧实现文件、`git show` 逐行看有没有值得留的东西（本次 0 行）。
2. **方案选型**：移植已评审实现 vs 就地重写。接受移植的理由要写"可字节比对 + 单一真相 + 二次评审成本"；同时保留"若驳回，整体 revert 的成本"。
3. **fail-open 与事务边界**：锁判断的读在 `BEGIN IMMEDIATE` 之外 → 极端并发下第 6 个请求可能回 401（不丢计数/不延长/不多审计）→ **接受并写明可容忍**；fail-open 要求日志 + **单写者**（只有 WAL、无 busy_timeout，第二个实例会 `SQLITE_BUSY` → 静默 fail-open）。

## 5. 部署 gate：报告里的命令常写错，必须现场核

- 分支被卡自己的 worktree 占用时，`git -C <部署仓库> checkout task/<卡>` **会失败**（"already checked out at ..."）→ 正确做法是 `git merge --ff-only task/<卡>`（先确认 `merge-base --is-ancestor <基线> <分支>`）。
- 部署仓库可能有**历史脏跟踪文件**（本次 `tsconfig.tsbuildinfo`，阴魂不散）→ ff 前 `git checkout -- <文件>`。
- 核验三件套：`rev-parse --short HEAD` = 修复提交；`systemctl show <unit> -p ExecMainStartTimestamp` 晚于 merge；库里新表存在。
- **API-only 服务**（`app.mjs` 只出 JSON、无静态托管）重启**不会**让前端改动上线；`dist/` 是 gitignore 产物 —— 前端 UI 不能算进该服务的验收项。
- 回滚：`reset --hard <缺陷基线>` + restart；**禁止 revert 那个"撤旧实现"的提交**（会复活缺陷版）。

## 6. 看板/工具坑

- `studio_task_get` 的 status 可能是旧快照；**以 `~/.dsh/dsh-studio.db` 最新 `snapshots.blob`（明文 JSON 字符串）为准**，同时能拿到真实 comment id（`/task/parts` 不含 comments、`/state` 可能缓存旧数据）。
- 评论 id 要从快照取，再写 `reviewNote`（≤600 字符）指回它；本次 370 字符，安全。
- **`studio_task_update` 不要传 `artifacts`**（会冲掉带正文的交付物）；要登记就单独 `studio_task_artifact`（本次 11948 字，云盘 sync 成功）。
- 清单若研发已经勾且有证据（本次 c1–c3 带复现命令），评审不要重复勾/覆盖 note —— 把评审证据放评论 + 交付物。
- **@ 下一棒的时机**：在你还要刷状态/写 records 时 `@测试工程师`，会**立即**把 QA 派起来、它在旧列就开始读卡（本次 dispatch key `review:mention`，QA 在 `review` 列开跑）。要么先 `studio_task_update` 推列再 @，要么在评论里明写"卡已/即将推进到 X 列"。
- 需求侧常出现 `status=delivered` 但 `signoff=null` + `baseline=null` + PRD 仍 draft，同时本卡未结 —— 记录为治理风险交产品复核，**不因此停本卡**，也不要在本卡新造功能点。
