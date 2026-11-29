---
name: gitlab-real-instance-checklist
description: GitLab 真机联调：CE 能力边界、最小场景搭建、版本坑与清理。
whenToUse: 要在真实 GitLab（尤其极狐/CE）上验收 studio 的 Issue 同步、MR 对账、合并门禁时；或排查"提交状态发了但没拦住合并"。
tags: gitlab, verification, dsh-studio, ce
---

# GitLab 真机联调（极狐 CE 15.3 实测）

## 能力边界先摸清，再决定"门禁怎么做"

```bash
curl -s -H "PRIVATE-TOKEN: $T" http://<host>/api/v4/version   # 15.3.3-jh
curl -s -H "PRIVATE-TOKEN: $T" http://<host>/api/v4/license   # null = CE，没有 Premium 能力
```

CE 上**做不到**的两件事，别浪费时间：

- `GET /projects/:id/merge_requests/:iid/approvals` → **404**（approvals 是 EE）；
- 没有「外部状态检查（Status checks must succeed）」，所以发提交状态**拦不住人工点合并**。

结论：想让门禁真的生效，就让**平台执行合并**（`PUT /merge_requests/:iid/merge`），
提交状态只当可见记录。studio 的 `POST /task/merge` / `studio_merge_gate action=merge` 就是这条。

## 搭一个最小可验场景

```bash
# 建分支：参数是 branch + ref（不是 start_branch！写成 start_branch 会报 "ref is missing"）
curl -X POST -H "PRIVATE-TOKEN: $T" \
  "$B/projects/$P/repository/branches?branch=task/dev-001&ref=main"
# 一次提交多个文件
curl -X POST -H "PRIVATE-TOKEN: $T" -H 'content-type: application/json' \
  -d '{"branch":"task/dev-001","commit_message":"feat: x","actions":[{"action":"create","file_path":"a.js","content":"1"}]}' \
  "$B/projects/$P/repository/commits"
# 开 MR
curl -X POST -H "PRIVATE-TOKEN: $T" -H 'content-type: application/json' \
  -d '{"source_branch":"task/dev-001","target_branch":"main","title":"feat: x（DEV-001）"}' \
  "$B/projects/$P/merge_requests"
```

## MR 怎么自动挂到卡上（两条路）

1. **分支名里带卡号**：`task/dev-001` ↔ 卡的 `code=DEV-001`（小写包含即匹配）；
2. **MR 描述引用 issue**：写 `Closes #1` 之后，`GET /issues/1/related_merge_requests` 才返回它
   （不写引用是拿不到的）。issue 同步建出来的卡没有 code，所以只能走第 2 条。

## 已踩过的版本坑

- **`/changes` 在 15.3 不再返回 `commits_count`**：只认它就会把「自报 1 个提交、MR 里 1 个」判成 0 个。
  用 `/merge_requests/:iid/commits` 的条数兜底（studio 已修，测试见 `tests/merge-gate.test.mjs`）。
- **token 存哪**：`/repos/save` 之后 token 会进 `~/.dsh/dsh-studio.secrets.json`（0600），
  state 库（sqlite）里是空串、公开视图只有 `tokenSet`。验收完可以用
  `grep -c '<token>' ~/.dsh/dsh-studio.db` 确认没落库。

## 清理（测试数据别留在别人仓库里）

```bash
curl -X DELETE "$B/projects/$P/issues/1"                        # 204
curl -X DELETE "$B/projects/$P/repository/branches/studio-probe" # 204
```

MR 合并后源分支默认会被删（`should_remove_source_branch: true`）；已合并的 MR 删不掉，会留一条记录。
