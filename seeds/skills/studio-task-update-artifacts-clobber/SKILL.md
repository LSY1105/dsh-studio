---
name: studio-task-update-artifacts-clobber
description: 推卡时用了 studio_task_update 的 artifacts 字段，把卡上已登记（带正文）的交付物整体冲成字符串占位时，用它恢复并避免再犯。
whenToUse: 推卡后发现交付物列表变成路径字符串 / contentLength=0，或准备在 studio_task_update 里传 artifacts 字段之前。
tags: studio, artifact, 看板收口
---
# studio_task_update.artifacts 覆盖交付物：识别与恢复

## 症状
推卡（`studio_task_update` 改 status/role/handoff）时顺手传了 `artifacts: ["docs/x.md", "https://…"]`。
返回值里出现 `artifacts: 3`，再 `studio_task_get` 看到：

```json
"artifacts": [
  { "id": "a1-9537", "kind": "other", "title": "/home/lyf/dsh-workspace/docs/x.md",
    "ref": "", "stage": "", "status": "delivered", "by": "", "at": 0, "contentLength": 0 }
]
```

原来的 `a1-a67c`（kind=requirement，带 content 正文、doc.token 云盘 token）等对象**全没了**。
即：`studio_task_update.artifacts` 是「整体替换列表」，不是追加一条；传字符串只会生成 contentLength=0 的空壳。

## 恢复（5 分钟，可无损）
1. **先确认原文还在**：`ls -l docs/<卡号>-*.md`。本仓交付物一般都有本地文件 + 云盘 token（在旧评论里）。任一在就不算丢。
2. `studio_task_artifact` 逐条重新登记，参数按原样：`kind`（不要用 other）/`title`（保留 v2 之类的版本字样）/`ref`（本地绝对路径）/`stage`/`status=delivered`/`by`（还原原始作者，如 架构师/支付开发工程师）。
3. **`sync: false`**：重登记时正文只放「要点摘要 + 全文路径 + 云盘链接」。否则同名文档会被摘要覆盖掉云盘里的全文。
4. 删掉字符串占位条目：`studio_task_artifact action=remove artifactId=<a1-9537>`（逐条），最后核对 `artifacts` 件数 = 原数量。
5. 发一条评论说明「覆盖—恢复—最终件数」，别让下一棒以为交付物丢了或版本倒退了。

## 预防
- 改状态/写 handoff 时**只传该传的字段**，绝不带 `artifacts`。
- 交付物一律只走 `studio_task_artifact`（它支持 add/update/remove artifactId）。
- 卡上 `checklist` 与 `cases` 不受该字段影响（实测 checklist 7/7、cases 4 仍在），只有 artifacts 被冲。

## 顺带记两个同族工具坑
- `studio_task_add_cases` 只接受 `id / cases / env / by`；传顶层 `pointId` 会被**硬拒绝**（不是静默忽略）。功能点写进每条 case 的 `pointId`。
- 并发会话在同一张卡上收口时，`task_update` 的 handoff 是后写覆盖前写：推卡前先 `studio_task_get` 看 `status/role/handoff`，别把别人的 handoff 冲掉。

## 证据（本例）
- 覆盖前 5 件（a1–a5，含 24,395 B 的架构评审）；覆盖后 3 条字符串、contentLength 0。
- 恢复后 5 件（a4–a8），id 变了但 title/ref/正文摘要/云盘链接一致；云盘 5 篇文档 token 未变（`sync:false`）。
- 最终：`artifacts=5 / cases=4 / checklist=7/7`，卡在 review 无阻塞。
