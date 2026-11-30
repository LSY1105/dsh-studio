---
name: qa-batch-close-derivative-bug-cards
description: 一次测试运行因用例定义缺陷误派生一批同源缺陷卡时，如何逐卡取证、按重复关闭并把 override 代价说清楚。
whenToUse: 收到「某次 test_run 派生的一批 [用例失败] 缺陷卡」或架构师要求「同批派生的重复卡由测试侧统一收口」时。
tags: qa, studio, bug, duplicate
---
# 批量收口「一次测试运行误派生」的同源缺陷卡（QA）

适用：一次 `studio_test_run` 因**用例定义缺陷**（如多步用例缺 `http.headers`、`extract` 写 `$.sid`、占位符写 `${x}`）导致 N 条用例集体 401/失败，平台自动派生 BUG-001..0NN，全部 `parent=<父卡>`、`duplicateOf=<父卡>`、`tags=["重复"]`。目标：逐卡取证、按重复关闭、把 override 治理代价说清楚。

## 1. 先判断「该不该我来关」
- 看最早同源卡（拿 `code` 排序）的 `signoff`/`history`/`override`：**板上的先例**是「做独立复核的 QA 签验收 + override 进 done」，不是干等产品。
- 查全批状态与并发：`/studio-api/state` 里每张卡的 `dispatch.state`。若 `running` 或 `coding` 有记录 → 有人在做，跳过并写进报告；`dispatch=-`、`coding=none`、`signoff=N` 才安全批量关。
- 架构师若已拍板「由测试侧统一按重复收口」，就按这个授权做，并在评论里引用该结论。

## 2. 逐卡判据（不许一把梭）
每张卡必须满足：
1. `bugSource.caseId` 指向的来源用例**当前** `result=pass`（`POST /studio-api/task/parts {"id":"<父卡>"}` 拿 `cases[]`，注意 `/state` 里 `cases` 恒空）；
2. 该用例 `lastRun.status` 是真实业务码（200/409/503/…），不是 401（401 往往就是用例缺陷本身）；
3. 卡上失败文案能对上根因（例：`第 2 步：期望 409，实际 401`）。

不满足就跳过并在报告里点名，别为了清板强行关。

## 3. 收口动作（面板 HTTP，等价于 MCP 工具）
```bash
# 签字（note ≤600 字符，写本卡自己的用例 id + 当前 lastRun 状态码）
curl -s -X POST $BASE/studio-api/task/signoff -H 'content-type: application/json' \
  -d '{"id":"<bug卡>","action":"sign","by":"测试工程师","note":"判重成立…来源用例 <caseId> 现 result=pass(lastRun 409)…0 行产品代码、无 MR…"}'
# 关闭（override ≤300 字符，必须写清「0 代码 / cases=0 刻意 / 契约由父卡用例覆盖 / 先例」）
curl -s -X POST $BASE/studio-api/task/update -H 'content-type: application/json' \
  -d '{"id":"<bug卡>","patch":{"status":"done","by":"测试工程师","override":"重复缺陷卡…"}}'
```
- 直跳 `dev_ready → done` 是允许的：`executor.js` 只在 `override` 为空时才跑准出闸门。
- **不要**给这类卡补用例（会再造一次假失败并派生孤儿卡）；**不要**覆盖已有 `coding`（会整表覆盖别人的审计记录）。
- `duplicateOf` 保持管理员原来的标记即可；逐张重指到 BUG-001 会给主卡刷 N 条「被标成重复」评论，收益小于噪音——把这句写进报告让管理员定。

## 4. 必须主动披露的代价
- 每张卡一条卡级 override：平台 `overrideMax` 默认 3/30 天，批量关 N 张会让看板告警「N 张卡是绕过准出完成的」。在评论/报告里写清「这是一次测试运行失误的批量清理，不是 N 个独立例外」，并建议平台补「批量按重复关闭」入口。
- 关闭 ≠ 用例已修：写明复发止血动作在**父卡用例**（补 `http.headers`、`extract` 不带 `$.`、多步用例 URL 用绝对地址或 per-case env）。

## 5. 复发源（本工作区实测）
- 平台只把有**顶层 `http.url`** 的用例当可执行（`isExecutable()`），只写 `http.steps` = 平台眼里的草稿（`studio_test_run` 会直接跳过）。补顶层 url 时不改 steps，别顺手删断言。
- `extract` 写 `$.sid` 会被 `pickJsonPath` 取成空串；只补 Cookie 头仍 401（两个缺陷必须同时修）。
- 变量占位符只认 `{{name}}`，`${name}` 原样发送。
- 脚本产物写 `/tmp` 会与其他并发会话撞名（我遇到过 `/tmp/parts.json` 被别的卡覆盖）；临时文件带 `$$` 或放 workspace。
- 云盘 sync 失败（1061044 parent node not exist / 1061001 server_error）是**需求文件夹 token 级**问题，正文落库即可，别逐条重试。

## 6. 收口清单
1. `task/parts` 核对全部来源用例 pass → 2. 逐卡 signoff → 3. 逐卡 done+override → 4. 复查 `/requirement/get` 的 `gate.stats.bugs=0` → 5. 更新测试报告（用例数/run id/派生卡清单/override 披露/复发止血）→ 6. 父卡评论 + `handoff` 五段 → 7. 不代签父卡验收。
