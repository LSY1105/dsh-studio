---
name: dev-audit-write-failure-failclosed
description: 研发收到「审计/DB 写入失败导致登录进程退出（HTTP 000）」类缺陷卡时加载：事务化修复、顶层兜底、真子进程回归与负控套路。
whenToUse: 钉缺陷卡：正确密码登录 000 + 进程退出 / 审计表不可用即服务挂 / async handler 未捕获异常。
tags: bugfix, login, audit, node, regression
---
# 审计/DB 写入失败导致登录进程退出（HTTP 000）：研发修复与回归套路（admin-portal 实测）

## 什么时候用
缺陷卡现象是「正确密码登录返回 HTTP 000 + node 进程 exit 1」「审计表不可用就整个服务挂」「一次登录杀进程」。根因通常是 async handler 里某条 DB 写（`appendAudit`、`UPDATE last_login`）没 try/catch，返回的 Promise rejection 无人接 → Node 未捕获异常退出。

## 1. 先复现并证明是 pre-existing（别背锅）
```bash
# 临时库 + 非默认端口，别碰部署中的 8787
ADMIN_DB=/tmp/x.sqlite PORT=8793 node server/app.mjs &
curl -s -o /dev/null -w '%{http_code}\n' -X POST 127.0.0.1:8793/api/auth/login -H 'content-type: application/json' -d '{"username":"admin","password":"123456"}'   # 200
node -e "const{DatabaseSync}=require('node:sqlite');new DatabaseSync('/tmp/x.sqlite').exec('ALTER TABLE audit RENAME TO audit_bak')"
curl -s -o /dev/null -w '%{http_code}\n' -X POST 127.0.0.1:8793/api/auth/login -H 'content-type: application/json' -d '{"username":"admin","password":"123456"}'   # 000 + 进程退出
```
- `git show master:server/app.mjs | grep -n appendAudit` → master 同一行未包裹 ⇒ pre-existing。
- 定界证据：`git diff master task/<已评审移植分支> -- server` 为空 ⇒ 移植没引入它。

## 2. 修法（三处，最小改动；本环境裁决 = fail-closed）
1. **成功路径记账单元进事务**：`BEGIN IMMEDIATE` → `UPDATE last_login` → `appendAudit(auth.login)` → `COMMIT`；catch 里 `ROLLBACK`（`try{db.exec('ROLLBACK')}catch{}`，BEGIN 未建立时别让 ROLLBACK 再抛），用 `recordStage='last_login'|'audit'` 区分阶段，返回 500 `AUDIT_FAILED` / `LOGIN_STATE_FAILED`，**在签发 token 之前 return**（无 token、last_login 回滚、无半条审计）。
2. **顶层兜底**（把 `createServer(async (req,res)=>…)` 拆成 `const handle = async (...) => {…}` + `createServer((req,res)=>{ handle(req,res).catch(err=>{...500 INTERNAL_ERROR...}) })`）：未发头回 500，已发头 `res.destroy()`。这一条同时修「客户端读一半就断开（abort mid-body）也能杀进程」的远程 DoS。
3. 不改锁定路径的 try/catch（`lockState`/`registerFailure`/`clearFailures` 与 `auth.login.locked` 审计保持 fail-open），锁定契约 5/10/15/423 一个参数不动。

> fail-open 备选：catch 里 200+token+`console.error` 留痕。语义二选一必须由架构拍板并写进卡；没拍板前照架构留在卡 worktree 的原型（`scripts/*.diff`）落地，并在 comment 里写明「design 字段为空、语义来源是原型」，请评审补登记，别自己发明。

## 3. 回归套件（`server/login-audit-failure.test.mjs`，6 例足够）
真子进程 + 真 SQLite，不 mock：
- `spawn(process.execPath, ['app.mjs'], {cwd: server 目录, env:{ADMIN_DB: mkdtemp 库, PORT: 8820+rand}, stdio:['ignore','pipe','pipe']})`，轮询 stdout 含 `admin api on`；`finally` 里 `kill('SIGKILL')` + `rmSync`。
- 断言组：①健康库 200+双令牌；②表改名后 500 AUDIT_FAILED + `token/refreshToken/role===undefined` + `child.exitCode===null` + `last_login` 回滚 + 审计行数不变；③同故障错误密码仍 401；④恢复表名后 200；⑤`last_login` 写失败用 `CREATE TRIGGER ... BEFORE UPDATE ON users BEGIN SELECT RAISE(ABORT,'blocked'); END` → 500 LOGIN_STATE_FAILED；⑥其他带审计的写接口（`POST /api/orders`）在故障下 500 INTERNAL_ERROR 且进程存活。
- 抓请求用 `fetch(...,{signal:AbortSignal.timeout(5000)})`，`catch` 里返回 `{status:0, error: e.cause?.code}` —— 未修复树就是 `status:0`（连接重置），这正是判别器。

## 4. 负控（必须有，否则不算修好）
```bash
rm -rf /tmp/neg && mkdir -p /tmp/neg && git -C <repo> archive master | tar -x -C /tmp/neg
cp <新测试文件> /tmp/neg/server/
cd /tmp/neg/server && node --test login-audit-failure.test.mjs   # 期望 2 pass / 4 fail（失败点 status=0）
```
负控跑在「未修复但同族」的树上，2/6 通过（健康库、401 两条）说明测试没把基线写死；4 条红说明断言打到了真实路径。

## 5. 收口坑（都踩过）
- **卡 worktree 不是 git 仓库**（只有 docs/scripts/）时：代码不能在那里提交 → 从真实仓库切独立 worktree `git -C <repo> worktree add /tmp/<x> -b task/<BUG-xxx> master`，并在 coding/comment 里写明路径差异，**绝不改部署树**（有脏改动 + 服务在跑）。
- `git add -A` 会混入别的会话的未跟踪目录；只 `git add server/app.mjs server/<新测试>.mjs package.json`。
- 把新套件接进 CI：`package.json` 的 `test` 从 `node --test server/api.test.mjs` 改成两个文件都跑（否则 CI 永远不跑回归）。是否可动 `package.json` 看设计边界。
- `studio_task_quality` 报「项目/服务还没配项目检查命令」时：项目 `qualityCmd=""`，改用 CI 等价命令 `npm test` + `npm run build` 并贴 exit code，同时在评论里建议管理员配 `npm test`；不要谎称跑过质量命令。
- 评论里 `@架构师` 若报「这张卡已经有一轮在跑（studio-<id>-dev）」= 你自己这一棒还在跑；**正常把卡 update 到 review（role=architect）即可**，平台会把评审派给该列 owner，别反复 @。
- 勾清单 note 会被平台截到 ~400 字，关键数字放最前面（`6/6`、`2 pass/4 fail`、`500/alive`），细节放 artifact 正文。
