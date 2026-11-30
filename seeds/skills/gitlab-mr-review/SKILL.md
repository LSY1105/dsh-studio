---
name: gitlab-mr-review
description: 评审 GitLab MR 时用：怎么读 diff、怎么留评论、什么算阻塞
whenToUse: 收到带 MR 链接的评审任务时
tags: gitlab, review
---

# 什么时候用

收到一张带 MR 链接的评审卡时先加载这条技能。

# 步骤

1. `glab mr diff <iid>` 拉全量 diff，别只看网页折叠部分。
2. 重点看：错误处理、并发与幂等、SQL 是否走索引、是否有敏感信息落日志。
3. 评论用 `glab mr note <iid> -m "..."`，一条评论只讲一件事，指明文件与行号。
4. 有阻塞问题就把卡退回「开发中」并写清理由；只是建议就留在「待验收」。

# 坑

- 大 MR 一次性拉 diff 会超时，按文件分批。
- 别把评审结论只写在 MR 里：工作室卡片上也要留一条评论，否则看板上看不到。
