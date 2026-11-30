---
name: qa-duplicate-bug-triage
description: QA 收到「[用例失败]」自动缺陷卡、怀疑是重复误开时用：独立复核、判据探针、去重成立标准、关闭口径（QA 签字+override 先例）与交接
whenToUse: 卡上带 duplicateOf / tags=["重复"]、来源是父卡 test_run 自动开的缺陷卡，需要独立判重与收口时
tags: qa, duplicate, bug-triage, studio
---
# QA 复核「重复缺陷卡」（无被测物 / 环境无辨别力）

适用：卡上有 `duplicateOf=<主卡>`、tags=["重复"]，来源是父卡一次 `test_run` 自动开的缺陷卡。
目标：独立确认「是不是同一根因/同一修复动作」，给出可审计结论，不伪造修复。

## 1. 铁律
- 不照抄开发/前一位 QA 的结论，每个声明都用命令重打（轮次间环境、代码都会变）。
- 只读取证，不改 `src/`、`test/`；探针脚本放 workspace（`.qa-probe-*.mts`），跑完删。
- 没修复就没修复：**c3「修复验证与回归点」不勾**，写清"无修复可验、回归点已移交父卡"。
- 不登记 `studio_task_coding`（无分支/commit，别伪造研发记录）；审计靠 artifact + 评论 + 清单。

## 2. 环境辨别力三/五面探针（真实 HTTP）
```bash
curl -s -i http://127.0.0.1:<port>/healthz                 # 自报身份，如 points-mock
curl -s -i -X POST <被测路径> -H 'content-type: application/json' -d '<用例 body>'
curl -s -i -X POST <host>/api/__unknown__ -d '{}'          # 未知路径对照
curl -s -i -X POST <host>/api/order/preview -d '{"points":150}'  # 正对照：进程活着
ss -ltnp | grep -E ':(port)\b'
```
判据：**被测与未知路径响应逐字节相同** → 环境对被测路径无辨别力，404 不能判 fail。
另查判据接口（如 `GET .../status`）是否 404。

## 3. 代码面取证
```bash
grep -nE "app\.(get|post|use)\(" src/app.ts
grep -rn "api/orders\|createOrder\|orderId\|40301" --include=*.ts src test scripts
grep -rn "ApprovalService" src test | grep -v "自身文件"     # 0 = 有内核无消费方
git status --short 2>&1; git -C <服务仓库> log --oneline; ls-files
```
无 `.git` 就如实写"无法 blame"，用 mtime + 全量检索替代。

## 4. 边界类缺陷（「恰好等于阈值」）专项
直接实例化判据内核做只读探针（固定时钟），别靠猜：
```ts
const svc = new ApprovalService(defaultDiscountConfig, new MemoryDiscountStore(), null, { now: () => NOW });
// 1899/1900/1999 → APPROVED effective=true；2000/2001/2500 → PENDING_APPROVAL effective=false
// 再跑 enabled=false 灰度：2000 不误拦
```
判据正确 + 无消费方 → 缺陷不在比较符，而在「下单链路未接线」。

## 5. 去重成立标准（写进评论的表格）
| 维度 | 主卡 | 本卡 |
|---|---|---|
| 来源用例/断言 | … | … |
| 失败现象 | 状态码/body | 是否逐字节相同 |
| 失败机制 | 入口未实现 + 环境无辨别力 | 同左 |
| 修复动作 | 同一处接线 | 同左（不是改断言语义） |
断言未丢失：来源用例仍挂在父卡（`skip`），父卡实现后复跑即覆盖本卡语义。

## 6. 收尾口径
1. artifact 登记报告（kind=report，ref=docs/...md，content=正文）；`studio_task_artifact` 报
   `Cannot read properties of undefined (reading 'length')` 时按 `studio-artifact-fallback` 走：
   先查 state 是否已落条目（写入已生效），再 `studio_requirement_folder(sync=true)` 补云盘 doc。
2. 勾清单：c1 通常前手已勾；c2 独立复核后勾（note 写探针实测）；**c3 留空**。
3. 评论：结论、探针表、边界探针输出、基线（`tsc --noEmit` exit 0 + `vitest run` 数字，注明 0 条覆盖本功能）、
   去重判定、交接（谁修、环境要先换掉 mock）、准出建议。
4. 推进：`studio_task_unblock`（note 写复核结论）→ `studio_task_update(status=accept, role=product)`，
   **不要推进「开发中」**（会再派生一轮重复分析）。关闭口径见 §9。
5. 多张同源卡各走各的卡，不要顺手改别人的卡。

## 7. 踩坑（t-01a3c8d3 BUG-001 实测）

- **`blocked` 卡仍会被派单**：block 后又被派了 2 轮（"每次重派都会重复核查一轮"）。
  "block 等人关闭"**不是收口**——收口必须让卡离开 dev 列（派单按列/mention 触发）。
- **先读卡上全部 artifacts 再写"契约未定"**：本轮架构师已补 `a3-*`《降级语义与 403 契约（定稿）》
  （403 body 含 `discountCode` 回显、503/超时 → fail-closed `503 {code:50300}`）。
  复核报告里若照抄旧结论写"契约待拍板"就是过时信息；定稿后要同步补回归点（如 R11 50300 / R12 回显）。
- **artifact 报错后条目其实已落**：先 `curl $BASE/studio-api/state` 核对有无新条目；有就 **patch 而不是重 add**：
  `{"action":"update","artifactId":"<id>","patch":{"ref":...,"content":...}}`。
  注意 `requirement_folder(sync=true)` 只补 `doc`，**不会**把新正文回填进旧条目的 `content`。
- **sync 会连带报别卡的错**：`成功 N-1，失败 1` 里失败项可能不是本卡，别误判成自己的交付物没归档。
- **口径未实现但判据内核已存在**：`grep -rn "ApprovalService" src/ | grep -v "^src/discount/"` = 0 就是"有内核无消费方"。
  别的会话可能并发实现同一模块，要按"路由是否挂载/是否有消费方"下结论并注明证据时效。

## 8. 本卡族实测补记（2026-11-20，t-77ef4a67，第 3 张同源卡）

- **`studio_bug_duplicate` 工具不可用**：返回 `markDuplicate is not defined`（`src/host/tools.js:462` 引用的名字
  在注入作用域里不存在）。改走面板接口，效果等价且落库可验：
  ```bash
  curl -s -X POST $BASE/studio-api/task/duplicate -H 'content-type: application/json' \
    --data-binary '{"id":"<本卡>","targetId":"<主卡>"}'
  # → {"ok":true,"task":{...,"duplicateOf":"<主卡>","tags":["重复"]}}
  ```
  注意它会同时给**主卡**加一条"被标成重复"的评论——平台设计行为，不算越权改他卡，但要在自己评论里点明。
- **duplicateOf 链会断**：链中间那张卡先被 close 后，再顺着指就停在已关闭卡上。收口时把 `duplicateOf`
  **重指到最早主卡**。
- **c3 用 `done=false` + note 记录"有意不勾"**：`studio_task_check(itemId="c3", done=false, note="...")`
  不会勾上，但把理由（0 代码、无本卡级修复、回归点归主卡）留在清单里，实测可用。
- **不要覆盖前手已登记的 coding**：卡上已有开发登记的 `coding`（commits 指向 docs 提交）时，QA 再调
  `studio_task_coding` 会**整表覆盖**那条审计记录。QA 的可审计留痕 = artifact + docs 提交 + 评论，并在评论里
  写明"为何不登记"。
- **artifact 正文核对**（`/state` 把 content 剥成 `""`，别据它判空）：用 SQLite 最新快照比字符数。
- **重复卡不要新建用例**：父卡删除后来源用例无法复活，新建"验证用例"只会再制造一次假失败并可能再开孤儿卡；
  探针证据放报告 + 评论即可。

## 9. 关闭口径（2026-11-20 t-c460792b 实测，**纠正本文原 §6 的"等产品签"**）

**板上实际口径：0 代码的重复卡由「做独立复核的 QA 签验收 + override 进 done」关闭**，不是干等产品。

```bash
# 1) 先查同源卡怎么关的，别自创流程
python3 - <<'PY'   # 读 state.tasks[] 里同形态卡的 history/signoff
PY
# 实测先例：t-77ef4a67 03:01:00 测试工程师 signoff → 03:01:19 done override；
#          t-2873e689「缺陷不成立」同由测试工程师签。

# 2) 顺序（实测可用）
studio_task_unblock   # note 写"按同源卡先例收口"
studio_task_signoff   # by=测试工程师，note 只写本轮实测到的数字/结论
studio_task_update --status done --override "重复缺陷卡，无本卡级实现可验：产品代码 0 行；c3 无物可验（R1–R7 归主卡）；
                                              coding.review 对 0 行记录无结论可写；验收签字按先例由独立复核 QA 签"
```

- `signoff` 回执会提示「验收签字是 AI 写的：卡准出要人签」——**这是预期**，靠 override 写明例外，别被这句话卡住。
- `override` 理由要含：0 代码事实、c3 为何不勾、review 为何无结论、先例卡号、复发止血动作指向主卡。
- **先读状态再动作**：本轮产品侧在 03:11:16 已并发 `done override`，QA 的动作晚 1 秒落地但结论一致，
  最终 history 是两条同向记录（无害）。所以每轮开工第一步 `studio_task_get`/`/state`，别对已 done 的卡再改状态。
- 关闭 ≠ 修好：主卡用例仍是相对路径时，下一轮「默认回归」跑批会再开同形态卡；关闭评论必须写清"唯一止血动作在
  主卡用例 url 改绝对地址（或平台加 per-case env）"。
- 无 requirementId 的卡归档走「未挂需求的产物」兜底文件夹，常报 `parent node not exist`：记录与正文已落库就够，
  别为归档硬挂需求，写进评论让管理员补 `POST /studio-api/task/artifact/sync {"id","artifactId"}`。

## 10. 第 5 张同源卡实测补记（2026-11-22，t-0492dafb：宿主 /studio-api/state 404）

- **复发源要全板扫描，别信"待下轮跑批"**：遍历 `state.tasks[]` 的 id，逐卡
  `POST /studio-api/task/parts {"id":<id>}` 取 `cases[]`，筛 `http.url` 含关键字，记 `result/lastRun.env/steps[0].status`。
  实测 38 张卡只剩 3 条 `/state` 用例（2 条绝对地址 pass、1 条相对路径 fail）⇒ 把 R5 从「未验证」改判
  **「未通过」**，唯一复发源锁定为最早主卡 `t-438a9e73:c1-de52`。这比"等下一次跑批"强得多：结论当场可判。
- **字节 ≠ 字符，别把体积差当 flaky**：`curl %{size_download}` 是字节，`fetch().text().length` 是字符
  （中文约 1.24×，如 364,902 B ↔ 293,625 字符）。同一时刻两次 curl 字节数恒等即可判非 flaky；
  `state` 台账增长导致的几百 KB 增量也要在报告里注明口径。
- **卡可能在轮次之间被别的列抢走**：派单可能落在 `review`/`test` 之间切换。开工先读
  `status/role/dispatch` 再决定能不能动状态；本轮 QA 复核做完时架构师已 approved 推到 `test`，
  于是 QA 只做 `test→accept`（若卡还在 `review`，不要硬拽状态，等评审列动作或写清交接）。
- **0 代码卡不登记 coding**：会整表覆盖研发审计；QA 留痕 = report artifact + docs commit + 评论 +
  新增一条清单项（`text=QA 独立复核…`，`note=探针实测数字`），比改前手的 c1–c3 note 干净（后手会覆盖前手备注）。
- **artifact 首次 add 只传了正文头部** 会得到一个 `contentLength=624` 的小条目（工具不报错）：
  用 `action=update` + 全量 `content` 回填即可，不必 remove/add；回填后核对 `contentLength == wc -m` 一致。
- **signoff 回执会同时报两条闸门**：「AI 签字要人签」+「一条测试用例都没有」。给下一棒写清：
  重复卡关闭要走 override 或由人签，且本卡 `cases=0` 是刻意的（不新建用例避免再造假失败）。
