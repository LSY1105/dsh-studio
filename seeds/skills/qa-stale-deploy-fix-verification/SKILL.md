---
name: qa-stale-deploy-fix-verification
description: QA 验收「修复在分支、部署仍跑旧代码」类缺陷卡时加载：部署取证、自起实例探针、master 负控、平台 shell 用例登记、避免盲跑来源用例派生重复缺陷。
whenToUse: 缺陷卡修复已进「待测试」、但部署目标（如 8787 systemd 服务）仍跑旧 commit；来源用例绑死部署地址时。
tags: qa, bugfix, deployment, studio
---
# QA 验收「修复在分支、部署还跑旧代码」的缺陷卡

## 什么时候用

bug 卡在「待测试」、修复分支评审通过，但**部署目标（如 8787 的 systemd 服务）跑的还是旧 commit**；来源用例绑定部署服务的绝对地址（`http://127.0.0.1:8787/...`）。

**铁律：不要盲跑绑死部署地址的来源用例。** 它复现的是「部署缺口」而不是「代码回归」，平台会按 fail 自动派生**同根因重复缺陷卡**。要做的是：在含修复的代码上验真 + 负控证明缺陷可复现 + 部署取证，然后把「部署」写进 handoff。

## 1. 先取证部署物（只读，别碰主分支）

```bash
systemctl show admin-api.service -p WorkingDirectory -p ExecMainStartTimestamp
git -C /home/lyf/repos/admin-portal rev-parse --abbrev-ref HEAD; ... --short HEAD
ls /home/lyf/repos/admin-portal/server/<新模块>.mjs                  # 不存在 = 特性没上线
git -C /home/lyf/repos/admin-portal grep -c "login-lock|login_attempt" -- 'server/*.mjs'   # 0 命中
node --input-type=module -e "import {DatabaseSync} from 'node:sqlite'; const db=new DatabaseSync('<部署库>',{readOnly:true}); console.log(db.prepare(\"SELECT name FROM sqlite_master WHERE type='table'\").all())"   # 新表是否存在
```

行为取证用**未知账号**连错 6 次（旧代码不写任何状态，避免污染演示库）：`401×6` = 无计锁；部署了锁定的话第 6 次应 423。

## 2. 自写探针，自起实例（不复用开发脚本）

```bash
PORT=<随机空闲端口> ADMIN_DB=/tmp/qa-<card>/db.sqlite node server/app.mjs   # cwd=卡 worktree
```
- 端口用 `net.createServer().listen(0)` 取，避免撞车；库文件用完删（含 `-wal/-shm`）。
- 断言写到**字段级**：状态码、body 字段集合（`{ok,code,message,retryAfterSeconds}`）、文案、`retryAfterSeconds∈[1,900]`、无 token/refreshToken、**无 set-cookie**。
- 零副作用必须**直读库**做前后快照（`node:sqlite` 独立连接读 WAL 已提交数据）：`users.last_login`、`audit` 行数、`locked_until` 三不变。
- 有状态用例（如 a5）要自包含：先 200 基线 → 5 次 401 → 第 6 次正确密码，一条阶梯跑完。

## 3. 负控（证明断言不是空转）

```bash
git show master:server/app.mjs >/tmp/qa-<card>/master-src/server/app.mjs   # db.mjs/auth.mjs 同理
```
⚠️ 必须物化到 `master-src/server/` 下（服务是按 `server/app.mjs` 起的），且**先判 `sqlite_master` 里有没有新表再查**——旧代码没有 `login_attempt`，直接 SELECT 会抛 `no such table` 让探针崩掉。

同一探针同一阶梯只换代码版本：修复态 423 / master 态 200（与卡上「实际」同形）= 最强辨识力。

## 4. 登记平台用例（真实执行）

- `studio_task_add_cases` 的 shell 字段**必须扁平**：`{title, command, expectExit, expectContains, cwd}`。写成嵌套 `shell: {...}` 会被整体拒绝（报「既没有 path/command/db/browser」）。
- `cwd` 传卡 worktree 绝对路径；平台 `testing.shellCwd` 默认是部署目录，不传会跑到旧代码上。
- shell 默认超时 30s（用例里可到 120s）；判定以 `expectExit` 为准，`expectContains` 只是附加（**FAIL 行也含 tag**，别只靠它）。
- 一条用例跑一个自包含阶梯，正控与负控分开登记；`studio_test_run` 真跑后 lastRun 落库。
- 注意平台默认 env 可能不是被测后台（本项目 demo 环境 `baseUrl=http://127.0.0.1:18099` 是别的服务，相对路径会打错），接口用例要么绝对地址、要么干脆用 shell 自起实例。

## 5. 收口

- 评论写清：判据矩阵、负控、平台 5/5、回归、**部署缺口取证**、以及「来源用例为什么没跑」。
- 清单补 QA 条目（独立复核 / 平台真跑 / 回归+部署取证）并逐条勾，附命令与数字。
- 报告 artifact `kind=cases`；云盘文件夹 token 失效（`parent node not exist`）时 `sync=false`，正文落卡，别造孤儿子文档。
- `studio_task_update(status=accept, role=product, handoff=…)`：decision 里必须明说「本卡通过=代码层修复通过，不等于线上已生效」，openQuestions 第一条写部署动作与执行人，risks 写「不部署 → 反复派生重复缺陷卡」。
- 部署后 runbook：`git merge --ff-only <分支>`（或只 cherry-pick 功能提交）→ `sudo systemctl restart` → **干净库**按 a1→a5 顺序复跑（有状态用例换旧库会假红）。

## 坑

- `npx tsc -b` 会改被跟踪的 `tsconfig.tsbuildinfo`，跑完 `git checkout -- tsconfig.tsbuildinfo`，别混进提交。
- 探针放 `/tmp`（不污染仓库），但登记成 shell 用例后**不要删**，否则用例失效；在报告里写明脚本路径。
- 父卡的来源用例会保持 `pending`；这是部署完成前的正确状态，别为了让门禁变绿去改它的断言。
