---
name: studio-qa-tree-pinning-and-gated-acceptance
description: 测试棒取证时用：确认被测工作树没被别的卡切走、探针要钉在卡专属树、以及某条验收卡业务决策时怎么判/怎么阻塞
whenToUse: 卡在「待测试」要跑用例下结论、仓库有多棵工作树或别的卡在并行改代码、或某条验收依赖一个未回答的业务问题时加载。
tags: studio, qa, probe, worktree, blocked
---

# 测试棒取证：被测工作树可能已被切走 + 一条验收卡业务决策时怎么判

适用：卡在「待测试」，你要跑用例/探针给 a1..an 下结论；尤其当仓库有多棵工作树、多个卡的会话并行时。

## 1. 先钉住「被测工作树」，别用主树（本机真踩过）

`dsh-studio` 主树会被别的卡的会话切分支。实测：p2 测试棒接手时主树已经是 `feat/p3-docs-provider-panel`（还有未提交的 p3 文件），而 p2 的被测对象是另一棵 `dsh-studio-p2 @ b6f97f6`。

```bash
ls -d ../dsh-studio*                       # 找有没有卡专属 worktree
for d in dsh-studio dsh-studio-p2; do
  (cd $d && echo "--- $d ---" && git rev-parse --abbrev-ref HEAD && git log -1 --format='%h %s' && git status --short | head -3)
done
```

判据：**分支名 + HEAD sha 同时匹配 handoff 里写的被测对象**，才拿它跑。只看「目录存在」或「git status 干净」都不够（干净的错树更危险）。

## 2. 探针里的 `const REPO = 'E:/...'` 是静默假绿源

工作区 `qa/` 里的探针常把仓库路径写死。主树一切分支，同一支探针就会**拿 p3 的代码证明 p2 的验收**，而且可能照样 exit 0。

正确做法：
1. **不要改共享探针的默认值**（别的卡靠它复跑自己的证据）；
2. 在**本卡的 qa 目录**放一份钉死到被测树的副本，并在文件里保留 `process.env.STUDIO_REPO` 兜底：
   ```js
   const REPO = (process.env.STUDIO_REPO || 'E:/.../dsh-studio-p2').replace(/\\/g, '/')
   ```
3. 探针**打印** `被测仓库：<路径>`，跑完第一眼核对这行（本机集成探针就是这么做的）；
4. 平台用例的 `command` 里不要再依赖 shell 环境变量前缀（`VAR=x node ...` 在部分执行器里不生效）——把默认值钉进文件更稳。

## 3. 一条验收卡在「业务决策」上时：判能判的，别退研发、别勾

实测：a1 的「真机 WeKnora 出现文档」需要真写一次（会在共享知识库造数据），而需求页 `q-43fa29`（真机联调是否准出条件）status=**open**。

处理顺序：
1. `studio_requirement_get` → 看 `questions[]` 的 `status/answer`，**别只信 handoff 里说「未答」**（可能刚被答了）；
2. 把这条验收拆层：**代码契约层**（真路由 + 有状态假库）能验就验、写进报告；**真机层**缺业务授权 → 不勾；
3. 全卡 7/7 用例通过 ≠ 可推进：一条验收判不了就不是「全通过」；
4. 也不等于「测试失败」——**不要按失败退回开发**；用 `studio_task_block` 写清「卡在哪个决定 + 两个选项各自解除条件」，比退研发准确；
5. 清单只勾你真判过的项；上游已勾的项**不要重复勾**（会覆盖别人的 by/note）。

## 4. 收尾

- `studio_task_test_plan` 把真不适用的一层写理由（本卡 e2e：无前端改动 + 行为全由后端动作触发 + 面板归 p3），三线进度才会显示「不适用」而不是「0/0」；
- 报告进 `studio_task_artifact(kind=report)`，必须写清「每条线用例数/通过/失败/未跑」+ 判定边界 + 复现命令；
- 探针环境噪音（如极简宿主缺 `effect`/`requestRejection`）要在报告里先说明「不是被测代码」，否则下一个人会当缺陷；
- 推列/阻塞后**回读** `status`、`blocked`、`testPlan`、`dispatch.state`，别只信工具回显。
