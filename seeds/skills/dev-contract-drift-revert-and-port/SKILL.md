---
name: dev-contract-drift-revert-and-port
description: 研发收到「部署分支已有实现但与需求口径不符」（时长/持久化/审计/计数键偏差）的缺陷卡时加载：revert 分叉实现 + cherry-pick 已评审实现、树级逐字节一致性取证、四偏差判据探针与 --ref 负控、部署/回滚配对与看板收口。
whenToUse: 缺陷卡标题是「部署契约偏差」：部署分支上已有实现、行为大体对，但时长/持久化/审计/计数键等口径与需求不符；卡片给了「移植已评审实现」与「在本线重写」两个选项。
tags: studio, dev, bugfix, contract-drift, login-lock, git
---
# 「实现口径偏差」缺陷卡：撤分叉实现 + 移植已评审实现

## 何时用
部署分支上**已经有**锁定/限流/结算这类实现，行为大体对（如 423 能返回），但口径与需求不符：
- 时长错（把「失败窗口 10 分钟」当「锁定 10 分钟」，需求是 15）
- 状态在内存（重启即清零 = 绕过）
- 缺审计动作（`auth.login.locked`）
- 计数键口径错（`toLowerCase()` 让 `USER06` 锁死真实 `user06`，而登录查询是大小写敏感）

**与「服务没跑这份代码」区分**：那种卡是 a4=401/a5=200（无锁定）；本卡是「有锁定但口径错」。先跑两口径确认再动手。

## 1. 先确认「是不是另一版实现」（10 分钟）
```bash
git -C <repo> log --oneline -3 <deployed-sha>          # 改动只集中在 app.mjs？
git -C <repo> show --stat <deployed-sha>               # db.mjs 0 行 → 没有持久化表
git -C <repo> branch -a --contains <已评审实现的提交>   # 找已评审那条线（如 task/BUG-041-*）
git -C <repo> merge-base --is-ancestor <部署分支> <本卡分支> && echo FF_OK
```
判据：两版实现如果**不是同一祖先直线**，就是分叉 → 不要打补丁，走移植。

## 2. 修复 = revert 分叉版 + cherry-pick 已评审版（保留溯源）
```bash
export GIT_AUTHOR_NAME=… GIT_AUTHOR_EMAIL=… GIT_COMMITTER_NAME=… GIT_COMMITTER_EMAIL=…  # worktree 共享 .git/config，别改 config
git revert --no-edit <deployed-sha>          # 1 个提交：撤掉口径错的实现
git cherry-pick -x <server-sha> <frontend-sha>   # -x 留 (cherry picked from …)
```
- 顺序很重要：先 revert 再 cherry-pick，往往零冲突（两者都基于同一 master 祖先）。
- **revert 与 cherry-pick 是成对的**：只 revert 新实现会得到「新旧都没有」；回滚要整体回 `<deployed-sha>` 或把 revert 也 revert 掉。把这句话写进 handoff，评审一定会问。

## 3. 最强证据：树级逐字节一致（0 行自写产品代码）
```bash
git diff --stat <已评审分支> -- server src    # 空输出 = 产品代码与已评审实现逐字节一致
```
- 评审可以只审「移植是否干净」，不必重审一套新算法。
- 注释里写清楚「自写产品代码 0 行」，并把这条命令原样贴进评论。

## 4. 判据探针：一个脚本两种模式
`scripts/<bug>-verify.mjs`：真 HTTP + 真 SQLite，临时库 + 随机端口，`--ref <deployed-sha>` 把该 ref 的 `server/*.mjs` 物化到临时目录跑负控。

**物化要点**
```js
execFileSync('git',['-C',repo,'ls-tree','-r','--name-only',ref,'--','server']).split('\n').filter(f=>f.endsWith('.mjs'))
// 保留 server/ 子目录结构，写 <tmp>/server/*.mjs，spawn 绝对路径（app.mjs 的 invokedDirectly 比较 argv[1]）
```
**必须覆盖的口径断言**
- 锁定时长：库 `locked_until - now ∈ (880s, 900s]`，body `retryAfterSeconds ∈ [895,900]`
- 审计：`SELECT COUNT(*) FROM audit WHERE action='auth.login.locked' AND target=?` === 1
- 持久化：**杀进程 → 同库重启 → 正确密码仍 423**（`ADMIN_DB` 必须是文件，`:memory:` 测不出来）
- 计数键：`USER02` 连错 5 次后 `user02` 正确密码必须 200；库里 `user02` 无行、`USER02` 有行
- trim：`' user06 '` 登录 401，库里不得出现带空格的键
- 回归：a5 零副作用三连（last_login/`auth.login` 计数/locked_until 不变）、a7 不延长、a9 停用 403 优先、a8 改库拨到期后 200 且行删除、反枚举 423 同形同文、10 分钟窗口（把 failures 时间戳拨到 11 分钟前 → 只记 1 次不锁）

**负控口径**：`--ref <deployed-sha>` 断言 `retryAfterSeconds===600 && lockedAudits===0 && 重启后===200 && USER02 后 user02===423`，四条全中才算探针有辨别力。

## 5. 探针脚本两个真实坑
1. **`stopServer` 必须同时判 `exitCode` 和 `signalCode`**：
   ```js
   if (child.exitCode !== null || child.signalCode !== null) return
   ```
   只判 `exitCode` 时，被 SIGKILL 的进程 `exitCode` 仍是 null → 挂在一个永远不会来的 `exit` 事件上，Node 报 `Detected unsettled top-level await` 后静默退出（**负控总结果不打印、退出码还是 0**，极像"跑通了"）。
2. **负控模式要跳过依赖新表的回归块**：旧实现没有 `login_attempt` 表，`withDb(db, UPDATE login_attempt …)` 会抛 `no such table`。把 trim/窗口/a8 这类块包在 `if (ref === '') { … }` 里，只让四条偏差 + a5/a7 在两种模式下都跑。

## 6. 分层自测命令（照抄）
```bash
ln -sfn <主仓库>/node_modules node_modules     # worktree 常无依赖
npx vitest run                                  # 前端用例
node --test server/api.test.mjs                 # 服务端用例（含已评审实现的 S1–S10）
node scripts/<bug>-verify.mjs                   # 修复态 20/20
node scripts/<bug>-verify.mjs --ref <deployed>  # 负控：四条偏差全红
npx tsc -b && git checkout -- tsconfig.tsbuildinfo   # tsc -b 会改被跟踪的 tsbuildinfo，事后还原
npx vite build
```
`studio_task_quality` 在项目没配检查命令时直接报错——把上面这套命令当等价证据写进评论，并说明「需项目管理员在 设置→项目 配置后才能机检」。

## 7. 部署与回滚（研发不动 systemd，但要写清给谁做）
探针绿 ≠ 线上生效。部署前先取证：
```bash
systemctl show <unit> -p WorkingDirectory -p ExecMainStartTimestamp
git -C <部署目录> rev-parse --short HEAD     # 通常就停在那个分叉 sha
```
handoff 里写：
```bash
git -C <部署目录> checkout <本卡分支>          # 本卡分支是部署 HEAD 的后代 → 可 ff
sudo systemctl restart <unit>
systemctl show <unit> -p ExecMainStartTimestamp   # 重启时刻必须晚于 checkout
```
并提醒 QA：**不重启就复跑，会判成「没修好」**。

## 8. 看板收口顺序
`studio_task_coding`（branch/commits/文件/测试数）→ `studio_task_artifact`（report + 正文，记 `contentLength`）→ `studio_task_comment`（结论 + 改动映射 + 命令输出 + 回应上游未决 + 三句话 + @评审人）→ `studio_task_check` 逐条勾 → `studio_task_update {status:'review', role:'architect', handoff}`，**不要传 `artifacts`**（整体替换会清掉正文）。
handoff 五段里必写：①选「移植」而不选「重写」的理由 ②revert/cherry-pick 成对、回滚会「新旧都没有」③部署未执行 ④验证重启必须文件库+真重启 ⑤无浏览器时前端只交证据链。
