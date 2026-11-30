---
name: studio-acceptance-env-blocked
description: 验收棒遇到「代码已合但未重启」「验收依赖未来真实样本」时：如何核版本事实、拆分行为层与部署时点、正确阻塞，以及样本卡到了之后怎么复核收口。
whenToUse: 卡片进「待验收」但验收项依赖现网重启或未来真实样本时；有人交来"样本卡"要你复核时；需要判断 link 部署的插件改完是否已生效时。
tags: studio, acceptance, deployment, blocked, evidence-audit
---

# Studio 验收棒：验收条件被「部署时点 / 未来真实样本」挡住时怎么判

适用：卡在「待验收」，但验收清单里有一项依赖**现网生效**或**未来才会自然发生的真实样本**（例如「一次真实需求的卡上留下检索评论」）。
结论先行：**不要 override 推「已完成」，也不要用演示数据凑样本**。把条件拆开判，然后 `studio_task_block` 写清解阻顺序；样本出现后按 §7 复核再收口。

## 1. 先核版本事实（这一步最容易拿到推翻上游交接的证据）

```bash
cd <repo>
git rev-parse --abbrev-ref HEAD
git log -1 --format='%h %ci %s' HEAD
git merge-base --is-ancestor <被测sha> HEAD && echo YES || echo NO
git status --short                      # 干净=评审/测试的结论可复现
grep -n '"@<scope>/<plugin>"' ~/.dsh/profiles/desktop/package.json   # link: 还是版本号
netstat -ano | grep <web端口>            # 拿 PID
powershell -NoProfile -Command "(Get-Process -Id <PID>).StartTime.ToString('yyyy-MM-dd HH:mm:ss')"
```

判读：
- `link:E:/.../<repo>` ⇒ 重启即加载工作树，**不需要发包**；
- **宿主进程启动时间 < merge commit 时间 ⇒ 现网还在跑旧代码**，重启未发生；
- 想要精确比较时取 epoch：`[int64]((Get-Process -Id <PID>).StartTime.ToUniversalTime() - [datetime]'1970-01-01').TotalMilliseconds`，再和卡/评论的 `at`（epoch ms）直接比。

## 2. 把验收条件拆成「行为层」和「部署时点」

| 层 | 能不能证 | 用什么证 |
|---|---|---|
| 行为层（建卡→清单→门禁→落盘） | 能，且与现网同一条代码路径 | 真 HTTP + 临时 `DSH_HOME`（见 skill `studio-http-integration-probe`），断言到 SQLite 回读 |
| 部署时点（现网是否真的新代码） | 不能由 agent 证（重启会中断所有会话） | 上线前置检查项，不是验收条件 |

**判词写法**：a1 通过（行为层），但「现网生效」降为上线前置并写进阻塞条件——既不拿运维动作绑架验收，也不假装现网已经变了。

## 3. 「未来真实样本」类条件

- 活库直接看有没有样本：`studio_task_list` 看全部卡的状态列，比读 sqlite 快且不碰活库；
- 没有就是没有：**不勾、不造卡、不改数据**；「本会话没有工具」这类写法只够勾当卡清单项，不算验收证据；
- blockedReason 里写**解阻顺序**（重启 → 某类真实卡进入某列 → 谁留证据 → 勾项 → 人签字），并写清哪一步只能人做；
- 注意样本类型：bug 类卡落 `dev_ready`，不会产生 clarify 卡，写「等下一条需求类卡」而不是笼统「等一条卡」。

## 4. 卡面快照文案 vs 需求页口径

改造后需求页的 acceptance 会变，但**卡上清单项文本不可编辑**。不要为了「对齐」去删项重建：删掉会丢失已有勾选与 `by/note` 证据。做法是保留快照、在评论里锚定「判定以需求页 a2 + PRD §x 为准」。

## 5. 写卡顺序（实测有效）

1. `studio_task_artifact`（kind=report，带正文）→ 云盘链接，验收意见落得住；
2. `studio_task_check action=add` 加一条「验收交付物」自检项 → 再 toggle 勾上（附证据）；
3. `studio_task_comment`：结论 + 新事实 + 自己复跑的命令与结果 + 逐条回应上游未决 + 三句话；
4. `studio_task_update` 只写 `handoff`（**不要传 `artifacts`**，那是整体替换，会清空别人的正文）；
5. `studio_task_block`：客观事实 + 解阻顺序 + 谁来做。

## 6. 坑

- `studio_task_get` 在长卡上会返回近百 KB 并 spill 到临时文件；只看概览用 `studio_task_list`。
- 探针脚本的 stderr 噪音（假宿主的 `featured-source` / `requestRejection` 提示）不影响判定，**看退出码与自己的 PASS 标记**。
- 不要 `studio_task_quality`：卡没有 project/service 时它只会留一条与实现无关的假红。
- 重启宿主不是验收棒该做的事；写进解阻条件，由人执行。

## 7. 样本卡到了之后怎么复核（最容易变成"照着转述盖章"）

有人 @ 你说"a2 的样本有了"，原始证据在另一张卡上。**先读源卡的原始评论与清单 note，再自己复跑一遍**：

1. **读源卡本身**：`studio_task_get <源卡>` —— 看它是不是真实需求（有 `requirementId`、有 PRD、同需求下还有别的卡），当时在不在目标列（历史记录 `history` 里有 clarify→design 的迁移），清单项是不是**代码写入的固定 id**（如 `c-history` 是常量，而人手工加的项会得到 `c4-dcff` 这类自增 id）。
2. **复跑命中的可复现性**：把源卡评论里的检索词原样丢给检索工具，看是否仍命中同一个 `knowledge_id`；把被引用的原文段落和其它已知文本对一遍。命不中就别签字。
3. **复跑「无命中」分支**：无命中也要能复现"确实没有专门文档"，而不是"懒得查"。
4. **看作者有没有写不利结论**：主动写「收窄/推翻」和「未命中」的记录，比全是"沿用"的更可信。
5. **闭环部署时点**（若之前卡在这）：拿新卡的 `createdAt` 与宿主启动 epoch 比，再确认清单里是**代码常量 id** ⇒ 活卡层与"现网生效"同时闭环。
6. **收口动作**：勾验收项并附证据 → 用 `studio_task_artifact action=update`（**同一文档覆写**，别新增一份）把验收意见改成 v2，并在文内保留"v1 判定在当时的证据下是对的"一句话 → `studio_task_unblock` 写明"待人工签字" → handoff 五段 → 评论里写清"复核通过/不通过"与三条给下一棒的话。
7. **仍然不要**推进到「已完成」、不要代签验收字（准出会拦 agent 签名）、不要顺手勾源卡的验收项。
