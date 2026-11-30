---
name: studio-relay-dev-verify
description: Studio 卡片研发/自验棒：纯函数边界需求怎么实现、沙箱禁 spawn 时怎么取红绿证据、三个假红坑与交付取证顺序
whenToUse: 看板派单到「开发工程师」棒、要把方案落成可验证代码并取证时加载
tags: studio, relay, dev, verify, node-test
---

# studio-relay-dev-verify

Studio 卡片研发/自验棒：纯函数边界需求怎么实现、沙箱禁 spawn 时怎么取红绿证据、三个假红坑与交付取证顺序

# Studio 研发/自验棒：纯函数边界需求的实现与取证

适用：看板上的小需求卡（改一个纯函数、补边界处理），尤其在**沙箱禁 spawn 的宿主**里要拿出可复现的红绿证据。

## 1. 开工前（别先写码）

1. `studio_task_get` 读全量：`handoff` 五段 + 最近评论 + `checklist`。上游「未决」要逐条回应，不是只看标题。
2. 读**已存在的测试**：口径通常已被断言钉死（正则、消息子串），PRD 只是复述。以测试为锚，别另立标准。
3. 跑一次**红基线**并记下来（改动前 pass/fail 数字），后面写「由红转绿」才有对照。
4. 有留给你的需求问题（`studio_requirement_questions`）就先答并**回读核实**——该工具回显不可信（常见「undefined 澄清问题 0 条」但实际已落库）。核实方式：`studio_requirement_get` 看 `questions[].status` 与 `progress.gate.blockers` 里那条 blocker 是否消失。

### 1.1 派单快照会过期，`checklist` + 最新 PRD 才是真源

派单文本里的「当前列 / 没有设计稿 / 优先级」是**发派单那一刻**的快照。实测遇到过：派单写着「还没有定案设计稿，先问架构」，而 `studio_task_get` 回读 `handoff` 已完整、`status=dev_ready`，且产品在我开工期间把 PRD 从 v1.0 改成了 v1.1（判据整段重写）。

做法：**开工先 `studio_task_get` 一遍**，以 `checklist[].text` 与卡上最新交付物（`artifacts[].content` 里的验收口径）为准；派单文本只用来确认「这一棒归谁」。若 PRD 恰好在实现期间改判，交棒前用**新口径逐字复核一遍**（用 `node -e` 打那几条字面断言），别只交「我自己那套口径的绿」。

## 2. 验收命令矩阵（沙箱里 `node --test` 会挂）

```
node --test                          → Error: spawn EPERM (errno -4048, syscall: 'spawn')
node --test tests/x.test.js           → 同样 EPERM（要 spawn 子进程跑文件）
npm test                              → 同上
node tests/x.test.js                  → ✅ 进程内直接执行 node:test，可跑出真实结果
```

等价验收命令必须是 `node <测试文件>`。但**标准入口不能免**：真机/CI 要补跑 `npm test`，冲突时以标准入口为准并报阻塞——否则会出现「绕路能过、标准入口过不了」。
判断 EPERM 是环境还是实现：同一份代码换个入口就绿 → 环境限制。

## 3. 三个会误判的坑（都有实测）

1. **`-0` 假红**：`node:assert/strict` 的 `assert.equal` 用 `Object.is`，而 `Object.is(-0, 0) === false`。`divide(-0, 5)` 返回 `-0`，写 `assert.equal(..., 0)` 直接抛 `ERR_ASSERTION`。零号断言用 `assert.ok(Object.is(x, -0))` 或 `=== 0`。
2. **错误类型别只看 message**：只用 `assert.throws(fn, /正则/)` 时，`TypeError`/`RangeError`/`Error` 都算过，契约其实是空的。要定就按原因分支（类型错 `TypeError`、值越界 `RangeError`），两者都继承 `Error`，故旧断言零破坏；定完用 `assert.throws(fn, { name: 'RangeError', message: /…/ })` 同时钉类和文案（对象写法两样都校验，实测有效）。
3. **规格里的「返回值不得为 ±Infinity」**：光做入参校验挡不住 `1e308 / 1e-308 = Infinity`。纯函数要补「结果守护」，否则非有限值会从除零报错的缝隙漏出；反过来，若规格没写这条就别自作主张加（属越界）。

## 4. 交付与取证顺序

1. 代码改在特性分支上并提交（`feat/xxx`），拿到 sha——`studio_task_coding` 要 branch/commits/files/testsTotal/testsPassed，空着就等于没有研发记录。
2. `studio_task_comment`（author 填自己的角色名）：结论 + 改动文件 + **命令与输出** + 给下一棒三句话 + 知识库检索记录（查了哪些业务词、命中什么、沿用还是推翻；无命中也要写「已检索，无命中」）。
3. `studio_task_artifact` 各登记一条方案（kind=design）与自验报告（kind=report），`content` 必须写正文（否则需求闸门报「N 件交付物还没有正文」）。
4. `studio_task_check` 逐条勾验收清单，note 里放可复现命令或实测值；没验过的别勾。
5. `studio_task_update` 推进状态 + 写 `handoff` 五段（decision/assumptions/openQuestions/risks/impactScope），下一棒只读 handoff 就能开工。

### 4.1 先证红再证绿：用 `git checkout HEAD -- <单文件>` 撤改动，别用 stash

只跑绿不能证明新用例有效（可能本来就没断言到）。逐项撤改动、看**正好新增的那几条转红、老用例仍绿**，才同时证明「网有效」且「没把老用例改松」：

```bash
cp src/host/x.js /tmp/fixbak/x.fixed.js          # 1. 备份修好的文件
git checkout HEAD -- src/host/x.js               # 2. 只撤这一个文件（其余改动/新用例保留）
node tests/x.test.mjs | grep -E "ℹ (tests|pass|fail)"   # 3. 期望 fail 数 == 新增条数
cp /tmp/fixbak/x.fixed.js src/host/x.js          # 4. 恢复，再跑一次确认全绿
```

比 `git stash` 好在：stash 会把新用例一起撤掉（就看不到红了），而这条路**测试文件保留、源码回退**，红得精准。评论里把「撤哪个文件 → 哪几条转红 → 原有几条仍绿」列成表，这是研发棒最有说服力的一段证据。

### 4.2 并发类缺陷：要有状态的假后端，数请求次数看不出来

判「有没有留下孤儿数据」不能数 POST/DELETE 次数，要让假后端维护一个 `live` 集合（POST 加入、DELETE 移除），最后断言 `live.size`：

```js
const server = createServer((req, res) => {
  if (req.method === 'POST' && url.endsWith('/manual')) { const id = `k-${++seq}`; live.add(id); /* 返回 id */ }
  if (req.method === 'DELETE') { const id = ...; live.delete(id) /* 或 404 */ }
})
// 断言：并发两连发之后 live.size === 1；串行实现下第二次 replaced === true
```
实测：不加串行 → `live.size=2`（一份永久孤儿）；加 per-key 串行 → `live.size=1`。这条用例撤掉串行就红，是唯一能锁住「并发幂等」的网。

### 4.3 `studio_task_coding` 的 `unitTests.failed` 是派生值，`skipped` 会被算成失败

看板按 `total - passed` 算 failed。若全量是 `tests 608 / pass 607 / fail 0 / skipped 1`，记录里会显示 `failed: 1`——**那不是失败**。必须在同日评论里澄清一句「`failed=1` 是既有 `skipped 1` 的派生值，`npm test` 输出 `fail 0`」，否则下一棒会去查一个不存在的红。

## 5. 别踩的范围坑

- 项目没配质量命令时不要跑 `studio_task_quality`（`npm run check` 不存在 → 留下一条与实现无关的假红，还会挡准出）。判断法：`studio_config_get` 的 `projects[].qualityCmd` 为空 / 卡没挂 `project` 就别跑，改跑仓库自己的 `npm run check` 并在评论里写清「为何不是 `studio_task_quality`」。
- 无 `git remote` 就没有 MR，别在评论里写「已提 MR」；交付物写本地分支 + sha。**有 remote 且 `gh auth status` 已登录时**，推分支 + `gh pr create` 是正常交接（评审列要 MR），PR 正文按 `dsh-badge` 技能在末尾挂 badge。
- 同一会话承担多棒时，`studio_task_design` 的 `approved` 只是自审定案，必须在 handoff 的 openQuestions/risks 里声明「需独立复验」，不能当评审通过。
- **`studio_task_update.artifacts` 是整体替换，不是追加**：补交付物只用 `studio_task_artifact action=add`。实测有产品棒用 `task_update` 带 3 条字符串「补要点」，把别人 16237 字符的设计正文挤没了（历史里真实发生过）。研发收尾同理：推进状态时**别传 `artifacts` 字段**。
- **`npm run ci:watch` 会抢跑**：run 还没创建时它可能静默 exit 0、零输出。先 `gh run list --branch <branch> --limit 3` 确认真有 run，再 `gh run watch <id> --interval 10 --exit-status`；红了补 `gh run view <id> --log-failed`。
