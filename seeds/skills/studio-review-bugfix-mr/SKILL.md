---
name: studio-review-bugfix-mr
description: 评审 BUG 修复 MR（架构师棒）：自己复跑取数、溯源被改写的旧用例、找未覆盖组合补探针、核对执行记录三处、裁定上游未决
whenToUse: 收到「待评审」的 BUG 修复卡 / 别人提的修复 MR，要判断能不能进测试时
tags: studio, review, bugfix, probe, dsh-studio
---

## 0. 一句话

评审 BUG 修复 MR，**结论必须建立在自己跑出来的数字上**；评论里的「10/10、全绿、CI success」只能当线索。架构师这一步的产出是「能不能进测试」+ 可执行的遗留项，不是复述开发的自评。

## 1. 开工顺序（照这个做，15 分钟内能出结论）

```bash
cd <repo> && git status --short && git log --oneline -5 <fix-branch>   # HEAD 是不是那个 sha、工作区干不干净
gh pr view <n> --json number,state,baseRefName,changedFiles,additions,deletions,mergeable,statusCheckRollup
git diff <base-sha>..HEAD --stat && git diff <base-sha>..HEAD -- src/  # base 取卡上写的上游分支，不是 main
```

**base 陷阱**：叠在功能分支上的修复 PR（base=`feat/xxx`），`base-sha` 要填那个功能分支的 sha，否则 diff 里会掺进上一棒几十个文件。同理，测试棒复验的对象是**修复分支的 sha**，不是 main。

## 2. 四层逐条怎么查（每层至少给一条机器证据）

| 层 | 必查 | 拿证据的命令 |
| --- | --- | --- |
| 正确性 | 每条验收条件 → 代码位置 → 我的复跑 | `node tests/x.test.mjs`；`npm test`（记 `fail 0`，`skipped` 不算红） |
| 边界与异常 | 失败分支是否全覆盖；抛错是否被每个调用点接住 | `grep -n "syncArtifact(" src/host/**`，逐个打开看 try/catch 与「先落库再 sync」的顺序 |
| 可读性与一致性 | 老断言有没有被改松；被改写的旧用例是产品条件还是实现期用例 | 见 §3 |
| 性能与安全 | 请求数是增是减；新写进台账的字符串会不会超过 sanitize 截断线 | 数新增网络调用；`grep -n "slice(0, 300)"` 之类 |

## 3. 「被改写的旧用例」必须溯源，别直接当放宽

开发把一条老用例按新口径改写时，评审要能回答「这断言是不是验收条件」：

```bash
git diff <base>..HEAD -- tests/x.test.mjs | grep '^-' | grep -v '^---'   # 只该剩布场 helper 行
git log --oneline -S "<被删掉的那条 test 标题>" -- tests/x.test.mjs      # 找到引入它的提交
```

- 引入提交是「feat(xxx): 实现…」→ **实现期用例**，跟验收条件冲突时可以按定案改写，评审应明确认可；
- 引入提交是产品/设计定案提交 → 改写等于改验收口径，**退回并 @产品**，不由研发和评审私了。

## 4. 架构师的真增量：找「现有用例没覆盖的那一条组合」并补测

按验收条件做组合表，横轴是 provider（feishu / weknora / both），纵轴是故障点（建文档失败 / 删旧失败 / 配置缺失）。**通常总有一格没人测** —— 本次是「both + 删旧失败」，而它正好是新增 fail-closed 唯一可能动到主从关系的组合。补一个只读探针比争论三天有用：

```js
// qa/<req>/probe-<what>.mjs —— 只读源码，不改仓库；file:// 直连待测分支
const { syncArtifact } = await import(pathToFileURL(`${REPO}/src/host/doc-sync.js`).href)
globalThis.fetch = async (url, init = {}) => { /* 按 path + method 返回假响应，维护 live:Set 记存活 */ }
const store = { snapshot: () => structuredClone(state), mutate: async fn => { /* 对 draft 跑 fn 再回写 */ } }
// 断言：不抛、主从不反转、主出口 token/url 不变、台账锚点保住、POST=0、live 里 1 份
```

**判孤儿一律数「知识库里真活着的份数」（`live: Set`），不要数 DELETE/POST 次数** —— 次数对了也可能两份都活着。

## 5. 执行记录核对：三处必对，一处常错

1. **文件**：`git diff --numstat <base>..HEAD` 的文件集合 == 卡上 `coding.files` 的文件集合；
2. **提交**：`coding.commits` 的 sha 都出现在 `git log --oneline` 里，HEAD 是最后一个；
3. **单测数**：自己跑出来的数 == 卡上的数；`npm test` 只认 `fail 0`，看板/记录里的 `failed:1` 往往是 `total − passed` 的**派生假失败**（被既有 skip 顶出来），要在评论里写清，别让下一棒去查假红；
4. **每文件增删常对不上**（实测踩过：登记 +178/−34，numstat 实际 +176/−14）：`coding.commits` 的数字通常是对的，错的是 `coding.files` 聚合值。**不阻塞进测试**，但要 @开发 更正，并在 handoff 的 openQuestions 里留痕 —— 审计线索不能是错的。

## 6. 裁定上游「未决」的写法（三选一，必须给理由）

对每个未决项写「解决了 / 接受风险 / 驳回并给理由」，不要只写「同意」：

- 接受风险时给**三条反证**（本次范式）：① 是让验收判据成立的唯一路径（附实测：不这么做仍是 2 份）；② 不是数据丢失（真源是 artifact，写入前先落库、失败只进 notes，给文件行号）；③ 可恢复（恢复后重试自愈有实测）。
- 两棒口径打架时（测试说「别失败就不建新」，报告另一处说「中止本次写入」），架构师要**当场给判读**并说明按哪份定案（KB/阶段定案）定，别留给测试棒再吵一轮。

## 7. 卡操作坑（实测）

- `studio_task_update` **不接受 `by` 字段**（会直接报「未知字段」拒绝整次调用），handoff 五段走 `handoff` 参数，作者信息靠评论的 `author`；
- `studio_task_update` 的 `artifacts` 字段是**整体替换**，别拿它补要点 —— 会把别人的交付物挤掉。评审结论用 `studio_task_artifact`（kind=report, stage=review）单独立一条，它会同步到需求云盘文件夹；
- 清单里别人该勾的项（如产品裁定「c3 由测试勾选」）**不要勾**，另立一条自己的证据项（`studio_task_check action=add` + `toggle`）并写满证据；
- 推进列时顺手把 `role` 改成下一棒（review→test 时 `role: "qa"`），否则派单可能还挂在上一棒身上。

## 8. 评论骨架（评审棒）

```
## 架构师评审：通过 / 退回，可进「待测试」
评审对象：<branch> @<sha>｜PR #n（base=…，+A/−D、N 文件、M 提交）｜CI …
### 一、四层逐条结论（表：口径 → 代码位置 → 我的核对；每层附命令与输出）
### 二、对照执行记录（文件/提交/单测/每文件增删 四行表格，对不上就点名）
### 三、对上游「未决」的逐条裁定
### 四、给下一棒的三句话（要他做 / 不要做 / 风险点）
### 五、回归清单（可直接粘进终端的命令）
### 六、需要别人做的小事（@角色 + 具体到字段）
```
