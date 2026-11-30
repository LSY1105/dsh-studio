---
name: studio-relay-test-verify
description: 纯函数卡的独立复验、用例登记与真跑、三层 test_plan、准出结论与并发会话坑。
whenToUse: 被派进 Studio 卡的测试/评审环节，或要给交付物补可执行用例并给出准出结论时
tags: studio, qa, test, 纯函数, dsh-studio
---

# Studio 测试棒：纯函数卡的用例登记、真跑与准出

适用：看板卡进入测试/评审环节，被测物是本地 Node 仓库里的纯函数或小模块（无 HTTP、无 UI）。本机的 studio 工具链专为 dsh-studio 设计，但仓库可能是任意项目——先判断有没有可测载体，别硬造 HTTP 用例。

## 1. 开工顺序（先证伪再点头）

1. `studio_task_get` 读全量：`handoff` 五段 + `checklist` + `cases` + `coding`（含 `unitTests`、`commits`、`files`）。
2. 直接读源码 + `git diff <基线> <提交>`：看改动是否真在登记的文件里、单测数对不对得上、既有断言有没有被削。
3. 跑红/绿证据前先确认入口：
   - 沙箱里 `npm test` / `node --test` 会 `spawn EPERM (errno -4048)`（node --test 要 spawn 子进程）；
   - 等价入口 `node tests/x.test.js` 可跑通；**换入口即绿 = 环境限制，不是实现红**；
   - 主证据用等价入口，但必须写明「真机/CI 须补跑 npm test，冲突以标准入口为准」。
4. **独立直测**比只跑测试文件强：写个 `/tmp/probe.mjs` 用 `await import('file:///C:/abs/src/x.js')` 逐条打值/打错误类，输出 `constructor.name` + `instanceof` + `message.includes()`。别信「测试文件绿了就等于契约对」——正则断言只看 message，不看错误类。

## 2. 用例登记的三个坑（实测）

1. **`studio_task_case action=add` 会静默丢弃 `result`**：传了 `result: "pass"` 也只落成「未跑」。必须随后逐条 `action=update` + `caseId` + `result` + `note`。并发发多个 update 会互相覆盖，**一条一条来**。
2. **`studio_task_add_cases`（可执行用例）**：shell 用例要设置里开了 allowShell；`command` 里用**绝对路径**，否则平台 cwd 不确定时必假红并自动开缺陷卡；一个批次只「试跑第一条」，其余不会自动跑。
3. **三层闸门**：只登记单元用例，工具会提示「还缺集成测试、端到端测试」。纯函数/库类卡不要硬造，用 `studio_task_test_plan` 写 `{tier, applicable:false, reason}`，理由要具体（无 HTTP 端点/无 DB/零依赖/无 UI/无 baseUrl）。这样三层进度才变成「通过 8/8 · 不适用 · 不适用」。

## 3. 评审结论怎么写

`studio_task_coding action=review` + `reviewStatus=approved|changes_requested` + `reviewNote`（四层：正确性→边界与异常→可读性一致性→性能与安全）+ `testsPassed/testsTotal`。
- 一个有用的反向验证：守护类逻辑（如溢出抛错）要证明它**不误伤合法值**（如 `MAX_VALUE/1`、`MAX_VALUE/1.000001` 仍返回有限数），否则只是「有判断」不等于「判断对」。
- 自审定案不算独立评审：若设计 approved 是作者自己给的，要在 note 里声明「本次复验由谁执行，不等于该角色已独立评审」。
- **设计评审不能自审，但测试棒可以批准别人的稿**：`studio_task_design {status:'approved', chosenId, by:'测试工程师'}` 能通过（作者是架构师即可），且 `designGate` 进 `dev` 列要求 `approved` **且**已指定定案稿——评审其实是研发推列的前置门禁，别以为它只是形式。note 里要写清「评审人≠作者 + 用了什么证据」。

## 4. 别开假缺陷

判定标准是验收条件 + PRD 口径，不是「我觉得不完美」。实测例：`divide(1e-308,1e308)` 下溢返回 `0`——验收条件只禁 `NaN`/`±Infinity`，PRD 又声明不做精度补偿，**这不算缺陷**，写进报告「已知边界」即可。判 fail 平台会自动开缺陷卡，误判会污染看板。

## 5. `studio_task_update` 的 artifacts 是整体替换

传 `artifacts: [...]` 会**替换整张卡的交付物列表**，不会合并。实测踩过：只写本棒 5 条，上游的方案/自验报告/裁定书引用直接掉了。正确做法是把上游 + 本棒一起列全（8 条），提交后回读确认件数。只想加一件就**根本不要传 artifacts 字段**，用 `studio_task_artifact` 单独加（它会追加，返回「当前 N 件」）。

## 6. 评论里的 @ 会真的派单

`studio_task_comment` 正文里写 `@产品经理` 会让平台给该专家起会话（返回 `已通知 expert:product`，`dispatch.state=running`）。只想「点名知悉」不想触发一轮派单时，别在正文里 @ 全名。

## 7. 收尾清单

- 用例 8/8 有 result、testPlan 三层齐、review 记录 approved、报告 artifact 带 content（无 content 会被需求闸门报「N 件交付物还没有正文」）。
- `studio_task_check` 逐项勾并附命令输出；上游已勾的项**不要重复勾**（会覆盖别人的 by/note），另加一条本棒项。
- `studio_task_update` 推进列 + handoff 五段（决策/假设/未决/风险/影响面），最后回读一次确认 status、role、handoff、artifacts 真落库。

## 8. 同一张卡上可能同时有别的会话在跑（实测，会吃证据）

1. **并行 `studio_task_check` 会互相覆盖**：一次并行发 3 条 check，三次回显里 a2 的备注出现的是**另一个并发会话（开发）写的内容**——同一个 item 后写覆盖先写。要保自己的证据不被吃掉：**逐条串行** check，发完回读确认 by/note 是自己。
2. **推卡前先 `studio_workload`**：本棒实测被派进来时卡在 `dev_ready`，而开发会话正往工作树写文件（文件 mtime 与我的 `git status` 只差几秒，几分钟内从 3 个脏文件变 4 个）。这时**不要测、也不要推列**：测的是移动靶，推列可能起第二个会话抢同一棵树。
3. 权威取证点 = **工作树干净 + `git log` 里有本卡的提交**，不是「到我这列了」。发现 `/tmp` 副本的测试文件与 `git status` 对不上时，先怀疑「有活会话在写」。

## 9. shell 用例平台真跑的正确写法（dsh-studio 实测）

1. `testing.shellCwd` 指向**另一个目录**（本机是 `<repo>/tmp/e2e-repo`），所以仓库路径与探针路径**一律写绝对路径**；`node E:/repo/tests/x.test.mjs` 从任意 cwd 都可跑（测试文件里的 `../src/...` 相对它自己解析，不依赖 cwd）。
2. 自写探针要与 cwd 解耦：`await import('file:///E:/repo/src/host/x.js')`，别用相对 import；探针放**工作区**（如 `qa/<req>/probe-*.mjs`）而不是仓库（仓库新增测试文件会漏登 `package.json` 逐文件枚举）。
3. `studio_task_add_cases` **只试跑批次第一条**：返回「已写入 N 条」不代表都跑过，必须再 `studio_test_run` 全跑，才会回写每条的 result 并计入三层进度。
4. 真跑前先自己从**陌生 cwd** 把每条命令跑一遍（都要 `exit 0`），否则一条假红会自动开缺陷卡污染看板。
5. 红→绿要**同一批断言**：先把自写探针在基线提交上跑一遍（应有红），再在被测提交上跑（应全绿），两个数都写进报告。若基线也全绿，说明你的断言没打到痛处。
