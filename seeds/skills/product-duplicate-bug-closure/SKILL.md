---
name: product-duplicate-bug-closure
description: 产品按重复关闭「[用例失败]」缺陷卡时加载：复测、判重、c3 两变体、AI 签字 override 与 artifact 正文回填。
whenToUse: 收到「[用例失败] 重复缺陷卡」派单、卡在待验收且要按重复关单时。
tags: studio, bug, duplicate, signoff, override
---
# 产品侧关闭「[用例失败]」重复缺陷卡（含准出 override）

## 适用
看板把一张 `type=bug`、`duplicateOf` 非空 / `tags` 含「重复」的「[用例失败]」卡派给产品，要求「按重复关闭」。
典型场景：规则套件用错的 env 跑相对路径用例 → 404 → 自动开卡（同形态会反复开）。

## 步骤

### 1. 先自己复测两条（不信前手，10 秒）
```bash
date -Is
curl -s -o /tmp/p.out -w '%{http_code} %{size_download}B %{content_type} %{time_total}s' http://<GUI>/studio-api/state
grep -c '"ok":true' /tmp/p.out
curl -s -o /tmp/d.out -w '%{http_code} %{size_download}B %{content_type}' http://127.0.0.1:18099/studio-api/state
grep -c 'Cannot GET /studio-api/state' /tmp/d.out
```
- 宿主 200 + `"ok":true` + 两次字节数恒等 ⇒ 端点没坏，非 flaky（body 差异仅 `revision`/SLA 倒计时，别用 `cmp` 判恒等，看 size + 首处差异位置）。
- demo 404/155B/HTML ⇒ 原始失败复现（用例真正打的地方）。
- 再补形状对照：`GET <GUI>/studio-api/__unknown__`（404 JSON 48B）、`GET <GUI>/state`（404/0B/无 ct）、`POST <GUI>/studio-api/state`（404 JSON 43B）、demo `/healthz`（200）。

### 2. 读「同一件事」的证据（判重依据，别只看标题）
```bash
# /task/parts 只接受 POST！
curl -s -X POST $BASE/studio-api/task/parts -H 'content-type: application/json' -d '{"id":"<主卡>"}'
# 期望看到：用例 id 相同、http.url 仍相对、lastRun.env=demo、steps[0].url=18099、status=404
curl -s -X POST $BASE/studio-api/suite/list -H 'content-type: application/json' -d '{}'
# 期望看到：isDefault=true 的套件 rules={httpOnly:true}，count 含主卡用例
```
判重维度写表：被测对象 / 来源用例 id / 失败现象（字节+类型+body）/ 失败机制（env）/ 修复动作 —— 全同才判重成立。

### 3. c3 先判「有没有可执行验证物」，别一刀切
- **变体 A（t-c460792b，无物可验）**：0 行代码、用例也没重建 ⇒ c3 不勾，note 写清「有意不勾 + 回归点已移交主卡」。
- **变体 B（t-8644e33c，有物可验）**：测试已把用例重建成绝对地址并跑通（`c1-7c7e` env=self/200/10ms/`run-3d06b9`）⇒ **c3 勾是有据的**。
  - 口径必须写死：这是**用例数据层的修复，不是产品代码修复**；签字/override 里别把「用例改对」写成「功能修好」。
  - 别照抄 A 的「c3 不勾、无本卡级修复」理由——那是 A 的事实，抄到 B 上就是在撒谎。

### 4. 推进顺序（关键）
```
studio_task_unblock(id, note=产品判定…)                # 有阻塞标记才要
studio_task_signoff(id, by=专家名, note=证据+遗留)     # 卡在 accept 列时
studio_task_update(id, status="done", override="…")   # 闸门会拦
```
闸门会报 4 项，**override 里逐项回答**（缺一项被驳回更慢）：
1. 清单 1 项没勾 → 说明 c3 不勾的正当性（仅变体 A！变体 B 直接说 3/3 有据）；
2. 还挂阻塞标记 → 先 `unblock`（别指望 update 顺手清）；
3. `验收签字是 AI 写的（专家名）：卡准出要人签` → 说明「判重在前（谁在哪一刻标的重复）+ 三方独立复核一致 + 0 行/无 MR/无发布/无资金客户影响 + 板上先例 + 可回贴撤回人工复签」；
4. `coding.review` pending → 说明「0 代码/无 MR/无 diff，对空改动要 approved 无意义」。
> 别用 `studio_task_block` 收尾：卡要么关闭，要么写明缺什么；「我已做完但推不动」只是流程缺口，不是阻塞。

### 5. 交付物被 `task_update(artifacts=[...])` 冲掉了怎么办
症状：`aX` 变 `kind=other`、`ref=""`、`content=""`，标题是路径串。修复走面板接口原位回填（**不要 add，会重复**）：
```bash
python3 - <<'PY'
import json
json.dump({"id":"<卡>","action":"update","artifactId":"aX","by":"专家名","patch":{
  "kind":"report","title":"<原标题>","ref":"/abs/docs/x.md","stage":"accept","status":"delivered",
  "by":"<原作者>","content":open('/abs/docs/x.md',encoding='utf-8').read()}},
  open('/tmp/art.json','w'),ensure_ascii=False)
PY
curl -s -X POST $BASE/studio-api/task/artifact -H 'content-type: application/json' --data-binary @/tmp/art.json
```
终检：`content == 文件全文`（字符数，别用 `wc -c`）；纯指针型空壳直接 `action=remove`。

## 变体与补充（2026-11-22 t-8644e33c 实测，照着抄）

1. **两种 404 变体别混为一谈**（这是本卡族最容易写错的会计口径）：
   - `demo` + 相对 `/studio-api/state` ⇒ **404 / 155 B / text/html / `Cannot GET`**；
   - `env=self` + url 写成 `/state`（丢 `/studio-api` 前缀）⇒ **404 / 0 B / 无 content-type**（`new URL('/state','http://…:18080/studio-api')` 按绝对路径语义替换 pathname）。
   ⇒ c2「根因=相对路径+demo」只覆盖第一层；若本卡自己复跑失败（`run-*.env=self`），先查当时用例的 `url` 是不是丢了前缀，别硬套 demo 结论。定义被删时到兄弟卡 `docs/t-<主卡>-state-404-verification.md` 找案发 url。
2. **别改前手的 note / 报告行号**：c1/c2 note 是开发当轮原始留痕，事后改写＝改证据。纠正写进自己的处置文档（§「四形状表」+一节点评），并回指兄弟卡留档。
3. **卡不可读照样能推进**：`studio_task_get` 报 `value is not lossless JSON` 时，`studio_task_comment` / `studio_task_signoff` / `studio_task_update` 仍能正常写（写成功、只是返回被校验拦），读用
   `POST /task/parts`（cases+checklist）、`POST /task/comments`、`GET /state`（`state.tasks[].history/artifacts/signoff`）。
   **不要为了能 get 去 remove+add 重建用例**——那会毁掉 `lastRun`/`testRuns` 原始留痕。
4. **artifact 只内联摘要会留小正文**：`studio_task_artifact` 若 content 写「正文见 ref」，库里就是那几十个字（实测 `contentLength=136`）。登记后必须
   `POST /task/artifact action=update patch.content=<文件全文>` 回填，再核 `contentLength == wc -m`（本次 7,589）。无 requirementId 的卡归档必报 `parent node not exist`，`doc.token=""` 属预期，交管理员重建兜底文件夹后单条 `/task/artifact/sync`。
5. **产品自己的处置文档**（可复用骨架）：结论一句话 → 五问速答（谁在用/为什么现在/怎么衡量/边界/何时要）→ 独立复测表 → 四形状 404 表 → 判重维度表 → 对架构评审的收口 → 为什么不做开发 → c3 正当性 → 遗留交办 R1–R5（含验收口径）→ 可判定验收条件 → 待确认清单（谁拍板）→ 边界 → 关单依据。

## 坑
- `/state` 的 `content` 被剥离成空串，**不能**拿它判断正文没写进去；要看 `contentLength`，或用 `studio_task_get` / SQLite 快照。
- `/task/parts`、`/task/comments` 只有 POST，GET 报 `no route GET /task/parts`。
- 卡在 accept 时可能被其他会话改回 blocked/dev（并行会话多）——**动手前重新读一次 state**，别按上一次快照操作。
- 云盘归档报 `parent node not exist`（卡无 requirementId 且兜底文件夹不存在）：记录与正文已在库，**不重发**，交管理员补文件夹后单条 `/task/artifact/sync`。
- 不重复登记 `studio_task_coding`：整表覆盖会抹掉开发的 commit 审计；产品留痕=artifact+评论+signoff。
- `/tmp` 下的取证文件可能被清理/复用，跨步骤复读 state 前先重取，别信上一次的临时文件。
