---
name: deployed-service-branch-mismatch-bug-triage
description: 自动缺陷卡「a4=401 / a5=200、锁定实现不在部署分支」时用：systemd+git 取证、移植已验收实现、同一探针负控、部署动作写进 handoff。
whenToUse: 收到「服务化后复跑」的登录锁定类自动缺陷卡（a4=401 / a5=200）时；或任何"缺陷成立但实现只在特性分支、部署跑 master"的场景。
tags: studio, dev, bug-triage, deploy, login-lock
---
# 「服务化后复跑」自动缺陷卡：部署跑的是哪个分支

## 何时用
收到登录锁定类 `[用例失败] a4 第 6 次 423 / a5 锁定期正确密码 423` 的自动缺陷卡，但实际是 **a4=401（不是 423）、a5=200（发令牌）**。典型于「服务化后复跑」：测试环境由 systemd 托管，服务进程跑的是主仓库 `master`，而特性只实现在某条特性分支、从未合入主干。

**与 423 家族相反**：拿到 423 说明锁定生效（见 `login-423-normalflow-auto-bug-triage`）；拿到 401/200 说明**根本没读到锁定逻辑**。

## 30 分钟判定顺序（先别改代码）
1. **对案发地址实测两口径**（`for i in 1..6` 错误密码 → 状态码；再正确密码 → 状态码 + body 是否含 token）。
   - `401…401` + 正确密码 `200` → 无计数/无锁定 → 走本技能（特性未上线）。
   - `401×5` + 第 6 次 `401` 且第 5 次后库里有 `login_attempt.locked_until` → 计数在、锁定没生效，查 `lockState`。
2. **查服务跑的是哪份代码**（这是本类卡的关键取证）：
   ```bash
   systemctl show <unit> -p WorkingDirectory -p ExecMainStartTimestamp -p Environment
   ps -o pid,lstart,cmd -p $(systemctl show <unit> -p MainPID --value)
   readlink /proc/<pid>/cwd            # 进程真实 cwd
   git -C <WorkingDirectory> rev-parse --abbrev-ref HEAD; git -C <WorkingDirectory> rev-parse --short HEAD
   ```
   `ExecMainStartTimestamp` 若早于用例执行时刻数十秒，就是这轮复跑打的那份代码。
3. **证明实现不在该分支**：
   ```bash
   git -C <deployed> grep -n "login-lock\|login_attempt" -- 'server/*.mjs'   # 无输出、退出码 1
   git branch --contains <功能提交>            # 只有特性分支
   git merge-base master <feature-branch>      # 若 = master HEAD，特性分支 = master + N 个提交
   ```
4. **看部署库的 schema**（比看代码更硬）：
   ```bash
   node -e "const{DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('<db>');console.log(d.prepare(\"select name from sqlite_master where name='login_attempt'\").get())"
   ```
   表不存在 → 服务从未跑过含锁定实现的代码。

## 修复口径（别错修）
- ✅ **把已验收实现原样移植到主干血统**：`git cherry-pick -x <serversha> <frontendsha>`（`-x` 留溯源），自写产品代码 0 行，避免「主干版 / 分支版」两份逻辑。
- ✅ 加一条**可复跑判据探针**（`scripts/<bug>-verify.mjs`）：默认验证当前工作区，`--ref master` 把 `master` 的 `server/*.mjs` 物化到临时目录当负控 → 负控必须复现 `a4=401 / a5=200`。
- ✅ 报告里写清**部署动作**：在部署目录 `git merge --ff-only <fix-branch>`（或只 cherry-pick 功能提交）+ `sudo systemctl restart <unit>`；否则复跑仍红。
- ❌ 只 `git checkout <feature-branch>` 到部署目录：主干继续缺功能，下个 worktree / 下次部署又回到无锁定。
- ❌ 在锁定实现上「再写一版」：与已验收实现分叉，后续修缺陷要修两处。
- ❌ 重启公共演示服务前先看有没有并发会话在用同一端口/服务（同根因的兄弟卡常常正在跑），打断别人不如自起实例验证。

## 自包含探针实现要点
```js
// 物化某个 ref 的 server 代码 → 临时目录 → spawn 绝对路径
files = execFileSync('git',['-C',repo,'ls-tree','-r','--name-only',ref,'--','server'])
  .split('\n').filter(f=>f.endsWith('.mjs'))
writeFileSync(join(tmp,file), execFileSync('git',['-C',repo,'show',ref+':'+file],{encoding:'utf8'}))
spawn(process.execPath,[join(tmp,'server/app.mjs')],{cwd:tmp,
  env:{...process.env,PORT:String(freePort),ADMIN_DB:join(tmp,'data.sqlite')}})
// 必须绝对路径：app.mjs 的 invokedDirectly 比较 fileURLToPath(import.meta.url)===process.argv[1]
```
断言清单（修复态全绿、负控全红）：a1 200 双令牌 / 5×401 / 第 5 次后 `locked_until` 在未来 / a4 423+AUTH_LOCKED+retryAfterSeconds∈[1,900] / a5 423 无 token / **零副作用三连**（last_login 不变、audit 行数不变、`locked_until` 不延长）/ a9 停用 403 优先 / 反枚举 ghost 401。用 `node:sqlite` 直接读库做零副作用断言，别只信 HTTP body。

**平铺物化的坑（实测 2026-11-23）**：把 `server/*.mjs` 平铺进一个临时目录当负控时，`app.mjs` 里的相对 import（`'./db.mjs'`）必须同步改写，且**改写后仍要带 `./` 前缀**——写成 `'server__db.mjs'` 会抛 `ERR_MODULE_NOT_FOUND: Cannot find package`。用 `text.replace(/(['"])\.\/([a-z-]+)\.mjs\1/g, (_,q,n) => q+'./server__'+n+'.mjs'+q)`。
也可以不物化：直接用本卡 worktree 的 `server/app.mjs` 起「修复态」那台（`ADMIN_DB`/`PORT` 仍指临时目录），只有负控需要物化。

## 看板收口坑
- **推卡顺序**：有代码改动就先进「待评审」（`status:'review', role:'architect'`）+ 评论 `@架构师`；直接推「待测试」会被评审闸门拦。
- **`studio_task_update` 不要传 `artifacts`**（会冲掉带正文的交付物，正文进 SQLite，重建很痛）。
- **`studio_task_artifact action=update` 是整体替换**：只传 `title` 会把 `kind/ref/stage/content` 一起清空（返回里的 `contentLength` 变 0 就是被清了）。要么不更新，要么把 `kind/title/ref/stage/status/content` 全量回传。
- **回填上万字正文别贴进工具参数**：面板 HTTP 直接就通（无需登录）——
  ```bash
  node -e "const{readFileSync}=require('node:fs');const content=readFileSync('docs/x.md','utf8');
  fetch('http://<GUI>/studio-api/task/artifact',{method:'POST',headers:{'content-type':'application/json'},
  body:JSON.stringify({id:'t-xxx',action:'update',artifactId:'a1-xxxx',by:'<专家名>',
  patch:{kind:'report',title:'…',ref:'docs/x.md',stage:'dev',status:'delivered',content}})}).then(r=>r.text()).then(t=>console.log(t.slice(0,200)))"
  ```
  读接口 `POST /studio-api/task/parts {"id":"<卡>"}` 同样免登录；`POST /studio-api/state` 是 404（state 只支持 GET）。
- **artifact 飞书同步 `parent node not exist`**（需求文件夹 token 失效）→ 正文已落卡，**不要重试**制造孤儿文档，在评论里写明。
- **`studio_task_get` 报 `value is not lossless JSON`**（父卡常见）→ 改走面板 `POST /studio-api/task/parts {"id":"<卡>"}` 读 cases/checklist。
- **无 node_modules 的 worktree**：`ln -s <主仓库>/node_modules node_modules` 即可跑 `npx vitest run`；`npx tsc -b` 会改被跟踪的 `tsconfig.tsbuildinfo`，事后 `git checkout -- tsconfig.tsbuildinfo` 再提交。
- **同根因兄弟卡**（如 a4 与 a5 各派生一张）：本卡只记一条修复说明，不代改兄弟卡；在 handoff 里点明「同一修复落地后两条一起转绿」。
- 部署后锁定真实生效：父卡 a1–a5 是有状态阶梯，复跑前换干净库并按声明顺序跑，否则 a1 会假红（423）。
- **定位时间线要拿两个时刻对齐**：`systemctl show -p ExecMainStartTimestamp` 与服务启动时刻、父卡 `testRuns[].at`/`bugSource.at` 换算成同一时区并列（本次：11:00:13 平台复跑 a4=423 → 11:06:26 服务重启 → 11:06:39 复跑 401）——这比任何 code reading 都能说明"变的是工件不是代码"。
