---
name: studio-review-note-600-char-cap
description: 评审卡写 studio_task_coding action=review 结论时用：reviewNote 超过 600 字符会被静默截断，完整证据要先发评论并在 note 里回指评论 id。
whenToUse: 在需求&任务工作空间做评审、准备调用 studio_task_coding action=review 写结论时。
tags: studio, review, task-board
---
# 什么时候用

在需求&任务工作空间做**评审**、要用 `studio_task_coding action=review` 写结论时加载。避免评审记录被平台静默截断，并把"回读核对"的顺序写进流程。

# 关键事实（2026-11-16，卡 t-48297687 实测）

- `studio_task_coding` 的 `reviewNote` 字段**上限 600 字符，超出部分静默丢弃**，工具不报错、不提示。
  - 实测第一次传入 660 字符 → 存库后正好 600 字符，尾部被切断（"…仅钉导出常量，建" 后没了）。
  - 同样长度的信息如果放评论（`studio_task_comment.body`）则完整保留（实测 2600+ 字符无损）。
- 所以：**结论性一句话进 reviewNote，完整证据进评论**，reviewNote 末尾指回评论 id（`详见评论 c-xxxxxx`），审计链才闭合。

# 正确顺序（含平台缺陷）

1. 先发详细评审评论：`studio_task_comment(id, author=自己的专家名, body=完整证据)`。
2. 再写评审结论：`studio_task_coding(id, action=review, reviewStatus=approved|changes_requested, by=自己的专家名, reviewNote=≤600 字符摘要 + "完整证据见评论 c-xxxxxx")`。
3. 最后推卡：`studio_task_update(id, status=test, role=qa)`（通过时）；不通过时 status=dev、role=dev，并在评论里 @ 开发。
4. 三步都可能返回 `Error: recordAudit is not defined`——**写入已成功**，按 `studio-audit-error-write-succeeded` 先 `studio_task_get` 回读，别重发。
5. 若回读发现 reviewNote 被截断：用**更短的摘要**再调一次 `action=review` 覆盖（同一 action 幂等，不会重复生成记录），不要用延长 note 的方式硬塞。

# 坑

- 不要为了"省一次调用"把全部证据塞进 reviewNote：600 字符后全部丢失，且没有任何报错。
- reviewNote 里不要引用尚未发出的评论 id（评论 id 只有发完回读才知道）。
- `history` 只记状态与 by，不记 reviewNote；审计要靠 `coding.review.note` + 评论两处。
- 通过/退回的判断口径见 `gitlab-mr-review`；本技能只解决"评审记录怎么存全"。
