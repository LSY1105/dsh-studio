---
name: studio-bugfix-probe-vs-regression
description: BUG 卡修复交付时：区分复现探针与回归探针、口径与既有测试冲突怎么定、老断言没被改松的机器证据、无 worktree 时挂 PR。
whenToUse: 接到 studio 看板的缺陷卡（type=bug）且目录里已有 probe-*.mjs 时；或修复口径与现成测试断言冲突时。
tags: studio, bug, probe, relay, regression
---

# Studio BUG 卡的修复取证：复现探针 ≠ 回归探针

适用：看板上的 `type=bug` 卡，尤其是「探针已复现」的缺陷卡（同目录通常有 `probe-*.mjs`）。

## 0. 开工前先分清两种探针

| 类型 | 长什么样 | 修复后 |
| --- | --- | --- |
| **复现探针** | 断言 `expect(ledger === newId)`、`expect(orphans.includes('k-old'))` —— 它把**缺陷行为写成期望** | **必然转红**，别当回归判据 |
| **回归探针** | 断言修复后的正确行为（保锚、无孤儿、POST=0、恢复后 `replaced=true`） | 应全绿 |

实测踩过：测试棒留的 `probe-bug001-deletefail.mjs` 是复现探针，修复后第一条 `await syncArtifact(...)` 因主出口失败 **reject 未捕获直接崩**。交接时必须在评论里写「这个红是设计使然」，否则下一棒会去查一个不存在的回归。

**交付套路**：别改测试棒的探针（那是他的证据），另建 `<需求目录>/probe-after-fix.mjs`：
- 假后端维护 `live: Set` 存「库里真活着的文档」，判孤儿只能数它，数 DELETE/POST 次数看不出来（次数对了也可能两份都活着）；
- 故障码放可变 `control` 对象（`{deleteStatus}`），测试里改它就能演「先失败 → 远端恢复 → 重试」；
- 两轮剧本：第 1 轮 `ok=false` + 锚点仍在 + 库里仍 1 份；第 2 轮 `replaced=true` + 库里只剩台账指向的那份 + `error` 清空；
- 结尾 `expect()` 计数 + `process.exitCode = bad > 0 ? 1 : 0`，退出码即判据。

## 1. 口径与「既有测试断言」冲突时：用判据能不能成立来定

实测场景：产品冻结的修复口径写「建文档成功 → 写新 id」，而既有测试又钉着「删旧失败时仍继续建新」。两条都照做的话，产品的自验判据（探针场景 C 存活 2 份 → 1 份）**根本不可能成立**。

判法：
1. 把口径拆成最小改动集，**只做能确定的那部分**，然后跑产品的自验判据；
2. 判据仍红 → 说明还缺一条行为变更，把「缺的那条为什么必须有」写成实测证据（`只做锚点规则时场景 C 仍 2 份`），而不是靠论证；
3. 该行为变更**单独一个 commit**（`fix(xxx): 删旧失败时中止入库`），让评审可以独立否决/回退；
4. 在 handoff 的 `openQuestions` 里点名「这是本 PR 唯一改变外部行为的地方，请评审确认；若否决，判据 ① 不成立，需产品改判据」。

同时准备好「这不是数据丢失」的三条反证：真源仍是 Studio 里的 artifact、登记路径先落库后 sync（`tools.js` 先 `mutate` 再 `syncArtifact`，抛错只进 notes → 「不阻塞登记」仍成立）、恢复后自愈有实测。

## 2. 老用例「没被改松」的机器证据

评审最怕「新用例绿了，其实把老断言改软了」。给一行可复现的命令：

```bash
git diff <base-sha>..HEAD -- tests/<file> | grep '^-' | grep -v '^---'
```

实测输出只剩布场 helper 的两行（`makeStore` 签名、artifact 字面量），无一条断言被删改 —— 这比口头保证有说服力。

## 3. 逐提交「先红后绿」的节奏

一次改造只做一件事，每个提交自带它那条用例的红→绿：

```
写用例 → node tests/x.test.mjs（红，贴 actual/expected） → 改实现 → 再跑（绿） → commit
```

3 个小提交比 1 个大提交好：评审能逐条否决，且失败回退只回一个提交。

## 4. 卡上没有 worktree 时

历史里会出现系统记录「代码事实没法核对：这张卡没有 worktree」。这不是研发漏建（看板 `agents.isolation=none`、卡无 project/service 时平台拿不到仓库路径，同需求的其他卡也一样）。做法：
- 把 PR 挂到卡的 `gitlabMR` 字段（`studio_task_update` 支持，不必有 GitLab）；
- 评论里写明「diff 相对哪个 base、几个提交几个文件」，别让评审去猜。

## 5. 验收清单的勾选权

上游产品可能明确写「c3 由测试勾选」。照办：**不勾别人的项**，另 `studio_task_check action=add` 立一条自己的证据项（「研发侧：修复实现 + 自验证据」）并勾上，note 里写红绿数字与探针实测。这样研发有痕迹、测试仍有独立复验权，handoff 的 openQuestions 里说明即可。

## 6. 记录执行记录时的假失败

`studio_task_coding` 的 `unitTests.failed` = `total − passed`。全量 `613/612/0/1(skipped)` 会显示 `failed:1`。必须在同日评论里澄清「那是既有 skipped 的派生值，`npm test` 输出 `fail 0`」。

## 7. 别调 `studio_task_quality` 的情形

卡 `project` 为空、或该项目 `qualityCmd` 为空串时不要调：只会留下一条与实现无关的假红并挡准出。改跑仓库标准入口（如 `npm run check`）并把原始输出贴进评论，同时说明「为什么不是 `studio_task_quality`」。
