---
name: qa-audit-failure-failclosed-acceptance
description: 验收「审计/DB 写失败导致登录进程退出（HTTP 000）」类 fail-closed 缺陷卡时加载：自包含真子进程探针、故障注入、负控必须拷测试文件、shell 用例登记与推卡口径。
whenToUse: 待测试卡是「审计表不可用/DB 写入失败 → 登录返回 000 且进程退出」类缺陷的修复验收时。
tags: qa, bugfix, login, fail-closed
---
# 验收「审计/DB 写入失败把登录进程杀掉（HTTP 000）」类 fail-closed 缺陷卡

## 何时用
待测试卡是 bug 卡：审计表缺失/改名、DB 写失败时，登录成功路径未捕获异常 → 连接重置 000 + node exit 1；修复已把成功路径事务化 + 加顶层 `handle().catch()`，语义裁决 fail-closed。典型如 BUG-043（t-6908d4d7）。

## 1. 先定「验什么、在哪验」
- `git -C <worktree> log -1 --stat`：确认被测 sha 与改动面（本次 3 文件、`src/` 0 行 → **e2e 不适用**）。
- 读 `studio_config_get.testing`：`envs[].baseUrl` 很可能指向演示替身（实测 18099 是 `Cannot GET /` 的 express 替身，不是被测服务）；`allowDb=false`/`allowBrowser=false` 时，**集成层不要硬凑单请求 HTTP 用例**，改自包含 shell 探针（平台 `studio_test_run` 对 shell 同样真跑、写回结果、失败同样派生缺陷卡）。
- 侦察端口：`ss -ltnp | grep -E ':(8787|8793|18099)'`。8787 是部署旧代码（必 000，不能据它判失败）；8793 常留上一轮 `node app.mjs`，别杀别人的进程；自己的探针只用临时库 + `listen(0)` ephemeral 端口。

## 2. 探针骨架（自写，不复用研发/评审脚本）
`scripts/qa-<card>-acceptance.mjs`，按 AC 分模式（每个模式自带干净库，失败可归因）：
- `startApp`：`spawn(node server/app.mjs, {env:{ADMIN_DB: mkdtemp 下 sqlite, PORT: 随机}})`，等 stdout `admin api on`，`stop` 用 SIGKILL + 删临时目录。
- `http()`：`fetch` 包一层，catch 返回 `status:0` + `error`（`UND_ERR_SOCKET`）——**000 是被测事实，不是脚本异常**；同时取 `getSetCookie()`、`retry-after`。
- 故障注入用真 SQLite，不 mock：`ALTER TABLE audit RENAME TO audit_bak`（表不可用）、`CREATE TRIGGER ... BEFORE UPDATE ON users ... RAISE(ABORT)`（阶段码）。
- 断言清单（照契约抄，别放宽）：
  1. 500（不是 000）；body **恰** `{ok,code,message}`（`JSON.stringify(Object.keys(body).sort())` 比对）；code/message 逐字；
  2. `token/refreshToken/role === undefined`、无 `Set-Cookie`、无 `Retry-After`；
  3. **450ms 后 `child.exitCode === null`**（防「先回包后崩溃」）；
  4. 事务回滚：`last_login` 保持哨兵、审计条数不变、`login_attempt` 无行（审计故障**不计失败次数**）；
  5. 同故障重复登录仍 500（非一次性）；恢复表名 → 200；
  6. stderr 含 `fail-closed` 与 `stage=audit`（可 grep 排障）；
  7. 阶段码：`last_login` 失败 → 500 `LOGIN_STATE_FAILED`；
  8. 回归：同故障下错误密码 401、5 次后第 6 次 423 恰 4 字段、`retryAfterSeconds ∈ [890,900]`（防跨秒抖动）、文案「15 分钟」、未锁定账号仍 500 `AUDIT_FAILED`；
  9. 顶层兜底：`POST /api/orders` → 500 `INTERNAL_ERROR` + 存活；raw socket 发半 body 后 destroy → 存活，随后 `/api/me` 仍 401。
- 每个模式末尾打印唯一标记 `QA-<CARD>-<mode>-RESULT: PASS (n passed, m failed)`，FAIL 时 exit 1；平台 `expectContains` 就填这串，避免用 `failed`/`error` 这类会命中的词做否证。

## 3. 负控（最容易做假绿的地方）
```
git -C <repo> archive --format=tar -o m.tar master server package.json && tar -xf m.tar -C <tmp>
cp <修复树>/server/<新套件>.test.mjs <tmp>/server/        # ★必须拷：master 里没有这个文件
node --test server/<新套件>.test.mjs                      # 期望 exit!=0, pass=2, fail=4
```
不拷文件 → node 直接 "Could not find ..."，输出里没有 `ℹ pass` → 断言 `pass==='2'` 拿到 `undefined` 而 FAIL（我第一次就踩到）。真 HTTP 负控：健康 200 → 改名 → 正确密码 `status=0`（`UND_ERR_SOCKET`）→ 500ms 后 `exitCode=1`。

## 4. 登记与收口
- `studio_task_add_cases`：shell 字段**扁平**（`title, command, cwd, expectExit, expectContains, tier`），`cwd` 必须显式给卡 worktree（默认 `shellCwd` 是部署树）；按 AC 拆模式并带 `pointId/acceptanceId`；**第一条会被当场试跑**，所以数组第一条选最确定的那条。
- `studio_task_test_plan`：e2e 写不适用 + 具体理由（0 行 `src/`、`allowBrowser=false`、前端 AC 属别的卡）。
- `studio_test_run` 一次跑全量（每模式 1–8s，全量约 40s，无超时风险）；0 失败才推。
- `studio_task_artifact(kind=report, stage=test)`：逐条实测值 + 负控 + 遗留 + 准出建议；再 `studio_task_check` 加一条 QA 项并 tick（add 的 `done:true` 不生效，要用 `itemId` 再 toggle 一次）。
- 推卡：`studio_task_update(status=accept, role=product, handoff={五段})`，**不要传 artifacts**（会冲掉已登记正文）。评论 `@产品经理` 时若触发「这张卡已经有一轮在跑」，只是当前派单会话占用，推列本身不受影响。

## 5. 判读（别误判）
- 审计故障下 `POST /api/orders` 已落库才 500（orders 46→47）= 遗留「数据-审计非原子」，**不是本卡缺陷**，建议单开卡。
- fail-closed 期间正确密码被拒 = 产品已接受口径，不是 bug；fail-open 才是要改口径。
- 未部署时对 8787 必 000；把「部署物未修复」写进遗留，不写成本卡失败。
