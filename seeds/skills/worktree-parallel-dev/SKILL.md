---
name: worktree-parallel-dev
description: 用 git worktree 并行开发多个功能、并在合并后清理分支与工作树时的完整做法与坑（dsh-studio 仓库）
tags: git, worktree, workflow
---

# 并行开发：worktree 隔离 + 合并即清理

## 什么时候用

同一个会话要同时推进**多个互不相干的功能**，或者要开新功能但主检出上还有人在跑东西。

## 隔离粒度（判断口诀）

**任务独立 → 并行开树；任务有交集 → 串行。**

- 会话级：每开一个会话，开发在自己的工作树里做，不在主检出上改。
- 功能级：不同功能各开一个树、各一条分支；**同一个功能的连续小改继续用当前树**，不必每句话都新开。
- **改到同一个文件的两个任务不能并行**：git 只报冲突，语义还得人来想。要么串行，要么合成一个 PR。

## 开工

```bash
git worktree add .agents/worktrees/<name> -b <feat|fix|docs>/<name>   # 或会话工具 create_worktree
cd .agents/worktrees/<name>
git config core.autocrlf false      # 混合行尾仓库必做，见下
```

## 三个必踩的坑

1. **worktree 里没有 `node_modules`**：跑 `npm test` 前把主检出的链进来（`cmd /c mklink /J` 在 MSYS 下会被路径转换吃掉 `/J`，直接跳过——只跑不依赖 devDeps 的测试也行）。
2. **首次 checkout 行尾翻转**：worktree 可能把几十个文件显示成「已修改」，其实只是 CRLF/LF 差异。判据用 `git diff --numstat`——真翻转会显示 `250/250` 这种对称数。对齐 `core.autocrlf` 后 `git checkout -- .` 即可。
3. **产物文件（bundle）被 git 行级合并**：两个分支都改过前端并各自 `pnpm build` 过，rebase 后 `dist/client.js` / `client.js` 可能「半新半旧」，而 git 不会报冲突。**必须在新基线上重新构建**，再验证两边的改动都在：

```bash
cd web && pnpm build && cd ..
cmp -s dist/client.js client.js && echo same
grep -c '<自己这次改的标记>' client.js && grep -c '<main 上别人的标记>' client.js   # 两处都得命中
```

## 合并顺序

- 逐个 PR 等用户确认后合并；**先合的那个要把其它还在进行的分支同步到最新 main**（`git rebase origin/main`），否则后合的 PR 带旧基线。
- 两个并行 PR 若都改 `package.json` / `CHANGELOG.md`：版本号给其中一个，另一个 rebase 后顺延；CHANGELOG 两个「同版本段」可以合成一节（它们本就属于同一版）。

## 合并即清理（不许攒）

```bash
gh pr merge <n> --merge --delete-branch        # 远程 + 本地一起删
# ⚠ 在工作树里执行时本地删除会被跳过（"branch is checked out"），所以顺序是：先合并 → 退出工作树 → 再删
git worktree remove .agents/worktrees/<name> --force && git worktree prune
git branch -d <branch>                          # 用 -d 不用 -D：它拒绝删未合并的分支
git push origin --delete <branch>               # 落单的远程分支
```

**删之前先证明已合并**：`git merge-base --is-ancestor <sha> origin/main`。
**`backup/*` 这类备份分支通常未合并**，按备份对待，不要当合并残留删掉。

## 验收清单

- [ ] `git worktree list` 里能看到本任务的树，改动不落在主检出
- [ ] `npm test` + `TZ=UTC npm test` 全绿；`node --check`；`npm run verify:tdz`
- [ ] 改过前端：`pnpm build` + `cmp dist/client.js client.js` + 两处标记都 grep 到
- [ ] `git diff --numstat` 每文件都是真实行数（不是整文件翻转）
- [ ] 合并后：远程分支、本地分支、工作树三者都清掉
