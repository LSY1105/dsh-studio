---
name: arch-review-verification-suite-mutation-and-diff-scope
description: 代评审「只补测试/回归」类卡、或要被「设计不能自审」挡住时加载：正负控、变异盲区、diff 证据收窄、自审的真实字符串判据与人工补签路径。
whenToUse: 收到「代评审设计稿」派单而被评审物是测试套件/回归资产时；或下 approved 被「设计不能自审」拒绝、要判断是名字包含关系还是真·自审时。
tags: review, design, testing, studio
---
# 评审「只补测试/回归」类卡：变异测试、证据作用域、自审判据

## 什么时候用
被派去**代评审**一张「产品代码 0 行、只新增测试/回归套件」的架构卡（实例：REQ-2026-008 p2，稿A=复用已评审实现 + 新增 9 条进程级集成测试）；或你要给别人的测试资产下 approved。

## 一、先跑一遍正控/负控（别只读作者的结论）
```bash
cd /tmp/<impl-good> && node --test server/<new>.test.mjs   # 期望全绿
cp /tmp/<impl-good>/server/<new>.test.mjs /tmp/<impl-bad>/server/ && cd /tmp/<impl-bad> && node --test server/<new>.test.mjs
```
负控必须红在**契约差异**（`no such table` / `actual: 0, expected: 1` / `actual: 423, expected: 200`），而不是连接失败、超时、`提前退出 1`——后者说明测试资产自己坏了，不构成辨别力。

## 二、变异测试：专门找「断言只有上界」的盲区（本类卡最值钱的一条）
测试类卡最容易绿得漂亮而什么都没守住。做法：把实现里的**需求常量改回缺陷值**，再跑同一套件。

```bash
cp -r impl-good impl-mut && sed -i 's/15 \* 60 \* 1000/10 * 60 * 1000/' impl-mut/server/login-lock.mjs
cd impl-mut && node --test server/<new>.test.mjs        # 若仍 9/9 → 套件抓不住这条需求
```
实测（REQ-2026-008 p2）：卡面要求「≥15 分钟」，而既有 + 新增断言只写 `retryAfterSeconds <= 900` 与 `locked_until > now`；把锁改回 600 秒后 **9/9 全绿**、`locked_until-now≈5999xx`。补一行 `delta >= 895000 && delta <= 900000` 即恢复辨别力（变异体红 `599964`、正控绿 `~8999xx`）。
**判据口诀**：任何「≥N 分钟 / ≥N 次 / 恰好 1 条」的需求，如果断言里只有 `<=` 或 `> 0`，就是盲区。

## 三、跨卡证据要收窄作用域，否则你的提交会打破别人的自检
兄弟卡常用 `git diff --stat <已评审commit> -- server/` **为空**来证明「逐字节复用」。本卡新增文件一旦**提交**，这条命令就不再为空：

```
移植后                    → 0 行
新增文件（untracked）      → 0 行（untracked 不进 diff）
提交后                    → 1 file changed, 232 insertions(+)   ← 别人的 S0 会假红
收窄：-- server/a.mjs b.mjs c.mjs d.mjs                    → 0 行
收窄：-- server/ ':!server/<new>.test.mjs'                 → 0 行
```
评审时要求：①方案里把「逐字节一致」限定为**实现文件**；②S0 命令换成收窄写法；③同步到兄弟卡的 S0（否则它下次跑自检会 block 并误判「移植没落地」）。

## 四、平台「设计评审不能自审」的真实判据：**字符串包含**，不是 expert id（本条已按源码纠正）
源码事实（`/home/lyf/dsh-studio/src/host/reviews.js:78-86` + `src/host/quality.js:127-131`）：

```js
// reviews.js：下 approved 时，取出 drafts[].by，与本次提交的 actor（调用参数 by）比
if (status === 'approved') {
  const authors = [...new Set(drafts.map(d => String(d?.by ?? '').trim()).filter(Boolean))]
  if (authors.length > 0 && authors.every(name => isSelfReview(name, actor))) throw ...
}
// quality.js
function isSelfReview(author, reviewer) {
  return a === b || a.includes(b) || b.includes(a)     // ← 子串也算自审
}
```

由此可以解释本卡连续三轮回合全部被拒、且报错里名字会变：
- drafts 的 `by` 是「架构师」；
- 「架构师」自己下 approved → `a === b` → 拒；
- 「**支付架构师**」代评审 → `"支付架构师".includes("架构师") === true` → 也被判自审，报错说「这 3 稿都是「支付架构师」放的」（报错里是 actor 名，不是 draft 的 by，容易误读成“draft 作者被记成了评审人”）；
- 所以**任何名字里含「架构师」的评审人都会被挡住**，与 session/expert id 无关；换会话、换专家 id 都没用。

可行路径（按合规顺序）：
1. **人在面板以「人」身份通过**：面板 `POST /studio-api/task/design` 不带 `by` 时 actor 默认就是 `'人'`（`routes/tasks.js:141`），`isSelfReview('架构师','人')===false` → 能过。这是唯一“有名有实”的补签人。
2. 由**名字与 drafts 作者既非相等也非子集/超集**的专家下 approved（例如作者记为「A组」、评审人记为「B组」）。但**不要为了绕闸门去改 drafts[].by**——那是在改“谁写的”这件事实。
3. **绝对不要**自己用 `by:'人'` 或省略 `by` 去“代人类签字”：那会在机器记录里伪造一个没发生的人工评审，后续审计全被污染。宁可 block 并写清人工动作。
4. `design.enabled=false` 只是闸门关着；**机器记录 pending 就是没通过**，不要写成“已评审通过”。“内容层面通过（有书面评审报告）”与“机器签字”是两件事，评论里要分开说。

派单提示里如果写「你的 id 与作者不同，允许你下 approved」——**先按上面源码核一遍再动手**，否则会白跑一轮：作者名与评审人名存在子串关系时，任何 AI 都下不了。

## 五、写开工包前先核工作区/分支事实（否则 S0 跑不起来）
```bash
git worktree list                       # 平台给的工作区可能是 prunable 空目录
git diff --stat <impl-commit> <task-branch> -- <实现文件>   # 前置实现是否真的在分支上
```
实测本卡：`/tmp/studio-wt-test/REQ-2026-008` 是 prunable 空目录、`task/REQ-2026-008` 仍指向缺陷提交（差 4 文件/−295 行）→ S0 必红。方案必须写：`git worktree prune` + `git worktree add -B <branch> /tmp/<dir> master`，并写明**部署树（systemd WorkingDirectory）禁作作业区**。

## 六、收口顺序
1. `studio_task_comment`：四层结论 + 每条证据的**实测数字** + MUST/SHOULD 清单；
2. `studio_task_artifact(kind=report/design)`：报告正文内联，`contentLength` 与本地 `readFileSync().length` 对齐；云盘 token 记进评论；修订稿用一个**明确的 v1.1 交付物**说明“取代 v1.0 的哪几段”，别只改本地文件而不动卡上正文；
3. `studio_task_update(handoff=五段)`——**不要传 artifacts**（整体替换会把带正文的交付物冲成空壳）；
4. MUST 未落地 + 前置未到 + **机器签字写不进去** → `studio_task_block(reason=解除条件 + 解除人（人/面板）+ 解除后去哪)`，不要硬推到 dev_ready；
5. 清单只加「本棒该补但没做的验收项」并保持未勾；b1–b5 一条都不勾。

## 七、部署现状也算证据（写完方案先看一眼部署物）
本次实测：部署树 `/home/lyf/repos/admin-portal` 从 `4085ae9` 换到 `9eb85b2` 并重启后，8787 第 6 次 = `423 {retryAfterSeconds:900, message:"请 15 分钟后再试"}`、**无 `Retry-After` / `Set-Cookie`** ⇒ 「部署已生效」与「开发分支已重建」是两件事：前者影响 QA 能在哪个环境验收 b1/b2，后者决定 dev 的 S0 过不过。两者别混在一句里。
