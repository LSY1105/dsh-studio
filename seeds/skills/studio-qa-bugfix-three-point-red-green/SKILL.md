---
name: studio-qa-bugfix-three-point-red-green
description: BUG 卡进入待测试时用：三点红绿证明每个提交必要、探针自身能红的写法、一个脚本映射多条验收条件、真 HTTP 失败注入与推列坑。
whenToUse: 看板 type=bug 卡进「待测试」、需要独立复验多提交修复且要覆盖跨层契约（HTTP 路由/外部服务失败）时。
tags: studio, qa, bugfix, red-green, integration-test
---

# Studio 测试棒：BUG 卡的三点红绿 + 真 HTTP 失败注入

适用：看板 `type=bug` 卡进入「待测试」，被测是本地 Node 仓库里的一条失败路径（不是新功能）。目标不是把用例点绿，而是**证明修复真的改了行为、且每个提交都必要**。

## 1. 三点红绿（而不是两点）

只看「改前红 / 改后绿」会被多提交 MR 骗：你不知道哪个提交在起作用。做法是把**同一批断言**在三个树上跑：

```bash
# 导出被测树（仓库无运行时依赖时最省事；有 node_modules 就改用 git worktree）
git archive --format=tar -o /tmp/base.tar  <pre-fix-sha> && mkdir -p /tmp/t-pre && tar -xf /tmp/base.tar -C /tmp/t-pre
git archive --format=tar -o /tmp/mid.tar   <中间提交-sha>  && mkdir -p /tmp/t-mid && tar -xf /tmp/mid.tar -C /tmp/t-mid
# 探针里留一个开关：const repoDir = process.env.STUDIO_REPO || '<默认仓库>'
STUDIO_REPO=/tmp/t-pre node qa/<req>/integration-http.mjs   # 期望红
STUDIO_REPO=/tmp/t-mid node qa/<req>/integration-http.mjs   # 期望部分红
node qa/<req>/integration-http.mjs                          # 期望全绿
```

Windows 坑：`git archive <sha> | tar -x -C dir` 会被系统 `tar.exe` 当成读磁带（`Failed to open '\\.\tape0'`），**必须先 `-o file.tar` 再解压**。

实测收益：`4532c6d` 6/15 → `abd22d0` 11/15 → `212057f` 15/15，直接证明第三个提交（删旧失败中止入库）不是可选优化。别人说「只做 A 时判据不成立」时，这样跑一遍就不用信口口相传。

## 2. 探针自身必须「能红」

三个真实坑：

1. **没有退出码的探针是假断言**。别人的探针可能全程 `console.log` 到底、永远 exit 0；此时 `expectExit: 0` 毫无意义。用 `expectContains` 卡住**只会在通过时出现**的那一行（例如 `DELETE/POST 次数: 0 / 1`）。
2. **`expectContains` 不能匹配「成功/失败都会打的文本」**。断言行写成 `✓ 6 台账保住旧 knowledgeId，实际 ...` / `✗ 6 台账保住旧 knowledgeId，实际 ...` 时，两种结果都含「台账保住旧 knowledgeId」。要么匹配带 `✓` 的整行，要么在结尾打一行机器可读汇总。
3. 自写探针统一以 `process.exitCode = bad > 0 ? 1 : 0` 收尾，并在最后打印稳定汇总：

```
RESULT: A1=pass A2=pass A3=pass
```

失败时是 `A1=pass A2=fail A3=fail`，与 `expectContains` 天然互斥。

## 3. 一个脚本映射多条验收条件

平台一条用例只能挂一个 `acceptanceId`，而一个探针往往同时验 a1/a2/a3。不要为了覆盖矩阵复制脚本，而是**同一脚本登记多条用例、用不同的 `RESULT` 片段断言**：

```
{title:"…真 HTTP：登记后回读 knowledgeId",        command: integration-http, expectContains:"RESULT: A1=pass",       tier:"integration", acceptanceId:"a1"}
{title:"…真 HTTP+并发 3 路：不产生重复文档",       command: integration-http, expectContains:"A1=pass A2=pass",       tier:"integration", acceptanceId:"a2"}
{title:"…真 HTTP：写失败只记 error 不阻塞登记",    command: integration-http, expectContains:"A2=pass A3=pass",       tier:"integration", acceptanceId:"a3"}
```

汇总里的 A1/A2/A3 是脚本内按断言编号算出来的（`pass(n) => results.some(r => r.name.startsWith(`${n} `) && r.ok)`），别用数组下标——加一条断言就会错位。

## 4. 走真 HTTP 而不是只跑单测

纯函数单测证明不了「失败不阻塞登记」这类**跨层契约**。复用 `studio-http-integration-probe` 的进程内启动法（临时 `DSH_HOME` + `mod.apply(ctx)` + 真 `http.Server`），再挂一个有状态的假外部服务：

- 假服务用 `live: Set` 判「远端到底还剩几份」，**不要数 DELETE/POST 次数**（次数对了也可能两份都活着）；
- 故障用可变字段（`deleteFail` / `createFail`）而不是改代码，才能演「先失败 → 恢复 → 重试自愈」；
- 路由匹配按 `pathname.split('/').filter(Boolean)` 的**真实段数**写（`/knowledge-bases/{kb}/knowledge/manual` 是 4 段，`parts[3]==='manual'`，写成 `parts[2]==='knowledge' && parts[3]==='manual'` 会 404，看起来像功能没交付）。

## 5. 登记与真跑的顺序（会被闸门卡）

1. 每条命令先在**陌生 cwd** 手跑一遍（平台 `testing.shellCwd` 常常是别的目录）：`rc=0` 且耗时 < `testing.timeoutMs`（实测常是 15000ms，`npm test` 约 7s 可跑）。
2. `studio_task_add_cases` **一个批次只试跑第一条**，其余的靠随后 `studio_test_run` 全跑；先登记快的、最可能过的（`node tests/x.test.mjs`），把 `npm test` 放后面。
3. 三层收口：e2e 无前端改动时用 `studio_task_test_plan` 写 `{tier:'e2e', applicable:false, reason}`，理由要具体到「哪些文件零改动 + 该层为什么验不出这条判据」（例：需要注入远端故障，真机只会把抖动当回归）。
4. 判 fail 会自动派生缺陷卡，所以**先手跑再接平台**，别拿平台当调试器。

## 6. `studio_task_update` 推列：status/role 必须在顶层

实测踩过：把 `"status":"accept","role":"product"` 写进了 `handoff` JSON 里 → 返回「已更新」，但卡还在 `test`、role 还是 `qa`（handoff 里多出的键被静默吞掉）。正确写法：

```
studio_task_update({ id, status:"accept", role:"product", handoff:{decision, assumptions, openQuestions, risks, impactScope} })
```

推完**回读一次**确认 `status`/`role`/`history` 真变了，别信返回里那句「已更新」。

## 7. 收尾清单

- 评论里先给「改了什么 → 哪条验收条件 → 用哪条测试线」的口径表，再贴实测；上游 `openQuestions` 逐条回应（含「我修正自己此前的表述」这类）。
- 报告用 `studio_task_artifact`（带 `content` + `ref` 指向本地 md，两处都要有，ref 指向不存在的文件等于没交付）。
- `studio_task_check` 只勾自己那一项，附命令与数字；上游已勾的不要重勾。
- 遗留风险写「已接受的取舍」和「真机未验」两类，别把设计取舍写成缺陷。
