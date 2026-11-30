---
name: arch-verification-only-card-tier-and-preexisting-triage
description: 出「只补验证/回归」的架构设计卡、或要在方案轮裁决测试分层与 pre-existing 缺陷定界时加载。
whenToUse: 收到「待方案」且功能点是『不写新代码、只补验收/回归』的卡；或要回答研发补不补测试、哪条 AC 只能哪层验、设计轮发现的契约违背该不该在本卡修。
tags: architecture, testing, triage, studio
---
# 「只做验证」的架构卡：测试分层裁决 + pre-existing 缺陷定界

## 什么时候用
- 需求的一个功能点标着「不写新代码，只补验证/回归」（实例：REQ-2026-008 p2 生命周期/持久化/审计/反枚举）；
- 或者你要裁决「这条验收条件用哪条测试线验、研发要不要补测试」；
- 或者设计过程中顺手发现一个契约违背，要判断「本卡修 / 另开 bug / 不修」。

## 一、先算「结构性可验性」，再决定补哪一层
把每条 AC 往三层里放，**结构上验不了的那条决定研发要交什么**：

| 症状 | 结论 |
|---|---|
| 既有单测用 `:memory:`，而 AC 要求「进程重启后状态还在」 | **unit 层不适用**（重启库就没了），必须 `spawn` 子进程 + 临时**文件库** + `kill -9`。这条只能在 integration 层写成仓库内测试 |
| AC 是响应契约/边界值（到期前 1 秒、恰 1 条审计） | 既有单测若只断言 `>0`，等于没验——补「恰 =1」「前后计数」断言，别信绿灯 |
| 需求不含前端 | e2e 写「不适用 + 理由（PRD 明确 UI 另立）」，否则准出会以「三条线缺口」拦 |

落点：**新增一个测试文件，不要往已有测试文件里追加**——如果本卡/兄弟卡的核心证据是 `git diff --stat <已评审 commit> -- <dir>` 为空（逐字节复用），追加就破坏这条可核命题。

## 二、复用裁决的证据姿势（机器可复核，不是引用评论）
```bash
git -C <repo> rev-parse --short <branch> <commit>
for f in a.mjs b.mjs; do
  git -C <repo> rev-parse <commit>:server/$f        # commit 里的 blob
  git -C <repo> hash-object /tmp/tree/server/$f     # 你手上那棵树的 blob（必须传绝对路径！）
done
```
坑：`git -C repo hash-object 相对路径` 是相对 **repo** 解析，文件不在 repo 里 → 空输出 → 误判 DIFF。必须传绝对路径。
坑：新增模块在旧提交里「不存在」是正常的，别把它当 DIFF。

## 三、正控 + 负控都要跑，且负控只能红在「契约差异」
- 正控：临时端口 + 临时库，打真 HTTP 断言全部 AC；
- 负控：同一份探针/测试文件打到缺陷树，**必须红**；看失败原因是不是 `retryAfterSeconds=600` / `no such table` / 大小写锁死这类**契约差异**，而不是连接失败/超时（那是探针坏了，不是被测物坏了）。

## 四、设计中发现契约违背时怎么定界（本次实例）
1. 复现到底：审计表改名 → 正确密码登录 → **HTTP 000 + 进程退出**，栈落在未包裹的 `appendAudit`。
2. 查是不是本卡引入：`git show master:server/app.mjs | sed -n '/auth\/login/,/auth\/refresh/p'` —— master 同一行同样未包裹 ⇒ **pre-existing**。
3. 定界：修它会破坏与已评审提交的逐字节一致、把「只验证」的卡变成「改实现」，要重走评审 → **本卡不修**；把复现写成 bug 判据、把决定权交给产品（是否开 `type=bug` 卡），别自己替产品开在他那一棒。
4. 写进方案的「不做/遗留」+ 风险表，并在评论里单列一节，别只留在思考里。

## 五、设计评审不能自审的收口（一次做对）
1. `studio_task_design(drafts=[{id,name,link,note,by}], chosenId, status=pending, note)`——**draft 必须带 by**，否则平台也识别不出作者；
2. `studio_task_mention(target=另一位专家)`，开场白写死「评审要点 + 通过后的三条命令顺序 + 不通过怎么办」；
3. `studio_task_update(handoff=五段)`——**不要传 artifacts 字段**（整体替换会把带正文的交付物冲成空壳）；
4. 最后 `studio_task_block(reason=解除条件+解除人+解除后卡去哪)`；
5. 收口自检（SQLite 快照最稳）：`design.status=pending`、`chosenId` 命中、drafts 的 `by` 不是你、artifact `contentLength>0`、handoff 五段齐、checklist 该空的还空着。

## 六、清单与证据纪律
- 验收清单 b1–b5 属于研发/QA 的准出项，**方案轮一条都不勾**；方案轮交付=artifact+评论+正负控证据。
- 可复跑命令写进方案附录（树路径、端口、库路径、期望数字），让人能自己复现 56/56 与 30/52。
- 交付物正文用 `studio_task_artifact` 内联登记并确认返回的 `contentLength` 与本地文件字符数对得上（27 646 → 27 641 属正常尾部差异，差一个数量级才是被截断）。
