---
name: studio-concurrent-writes-and-state-io
description: 在 Studio 看板评审/收口卡时用：/state 的正确读法、用例与清单要从 /task/parts 取、评论 id 只能从快照库取、并发会话互相覆盖的实测坑。
whenToUse: 在 Studio 看板评审/收口卡、需要引用评论 id、或怀疑 /state 里 cases/checklist/comments 为空时加载。
tags: studio, review, state, sqlite
---
# Studio 看板并发写入与读接口口径（2026-11-22 实测，t-e275e539 评审期间踩到；t-246805f1 补充评论 id 取法）

## 1. `/studio-api/state` 是 **GET**，POST 会 404

```
POST /studio-api/state  → 404 43B {"ok":false,"error":"no route POST /state"}
GET  /studio-api/state  → 200（实测 443,615 B）
```
面板根路径 `/` 返回 **401**（需要会话），但 `/studio-api/*` 在本机可匿名访问。别把 root 401 当成面板挂了。

## 2. `/state` **不下发 cases 与 checklist**（这是最容易误判的一条）

- `/state` 里每张卡的 `cases` 恒为空、`checklist` 键缺失 ⇒ 会得出「用例被删了 / 清单没了」的错误结论。
- 真接口：`POST /studio-api/task/parts {"id":"<卡>"}` → `{ok, cases, checklist}`（源码 `routes/tasks.js:403`，注释原文：用例与清单正文不随 /state 下发，抽屉打开时按卡取一次）。
- 同样：`/state` 把 `artifact.content` 投影成 `""`，不能拿它判正文丢失；用 `POST /task/artifact {action:"get", artifactId}` 回读后与 docs 文件比对字符数。

## 3. `coding.review` 是**整字段覆盖**，后写者胜（会改掉评审人）

实测时序：
1. 我 `studio_task_coding(action=review, by=架构师, reviewStatus=approved, reviewNote=552字)` → 回读 confirm `by=架构师`。
2. 约 30 秒后 QA 也提交了 review → 回读变成 `by=测试工程师 / 547字 / approved`，我的 by/note 被**整表覆盖**（commits/files 未受影响，仍是开发那份）。

处置口径：
- **证据先进评论**（评论是 append-only，不会被覆盖），reviewNote 只放 ≤600 字摘要 + 「见评论 c-xxxx」。
- 发现被覆盖后**不要回写抢回来**——那会把对方的 547 字也冲掉，形成乒乓覆盖。发一条审计评论写清「我的结论/证据在评论 c-xxxx，平台语义保留最后写入者」，并核对 `commits/files/unitTests` 仍在。
- 若两条结论同向（都 approved）且证据独立，说明是交叉验证，不是分歧。

## 4. 卡片会在你评审期间被并发收口

实测：接卡时 `status=review`，落 review 结论后回读已是 `status=done / role=product`（他人以 override 按重复关闭，history 里 `by:"agent"` + note 写明 override 理由）。

处置：
- 仍要把 review 落库（gate 的「代码评审还没给出结论」随之消失）；
- **不做 `done→done`**、**不 `block`**（重复卡 block 会重新进派单循环）、**不代签验收**；
- 评论写清时间线 + 五段交接（决策/假设/未决/风险/影响面），因为下一棒可能只有人工签字这一步；
- 收口时 `task_update` 只传 `handoff`，**绝不传 `artifacts`**（`sanitizeArtifacts` 整表覆盖会清掉已登记交付物）。

## 5. `/tmp` 是多会话共享的，会互相覆盖

实测：`/tmp/parts.json` 我写入 97,620 B（32 条用例），几分钟后读同一路径只剩 1 条别的卡的用例（`c1-de52`）。**所有临时文件用 `/tmp/<前缀>-$$.json` 或 mktemp**，尤其别用 `/tmp/state.json`、`/tmp/parts.json` 这类通名。

## 6. 快速自检顺序（评审前 60 秒）

```bash
H=<panel-host>:18080
curl -s $H/studio-api/state -o /tmp/arch-$$.json           # GET，不是 POST
curl -s -X POST $H/studio-api/task/parts -H 'content-type: application/json' \
     -d '{"id":"<卡>"}' -o /tmp/arch-parts-$$.json          # 用例+清单
curl -s -X POST $H/studio-api/task/gate  -d '{"id":"<卡>"}' # 门禁 blocker
```
判读：`/state` 的 cases/checklist 空不等于丢失；以 `/task/parts` 为准；`/task/gate` 只剩「还没有验收签字」= 评审项已清、属人工验收。

## 7. 评论 id 从哪取（`/state` 与 `/task/parts` 都**不下发 comments**）

实测（t-246805f1，2026-11-22）：
- `GET /studio-api/state` → `tasks[].comments` 恒为 `[]`（发完评论再读仍是 0 条）；
- `POST /studio-api/task/parts {"id"}` → 键只有 `{ok, cases, checklist}`，没有 comments；
- `POST /studio-api/task/comment {action:"list"}` → `400 body is required`（不支持列表动作）。

结论：**发完评论拿不到 id 时别猜、更别重发**（重发会产生重复评论，还会再通知一次被 @ 的人，且通常没人会发现重复）。

正解：只读面板快照库（库里没有 comments 表，是整份 state JSON 存在 `snapshots(blob)`；`sqlite3` CLI 可能没装，用 python 内置模块即可）：

```bash
python3 - <<'PY'
import sqlite3, json
con=sqlite3.connect('file:/home/lyf/.dsh/dsh-studio.db?mode=ro',uri=True)   # 必须 mode=ro
row=con.cursor().execute("select blob from snapshots order by rowid desc limit 1").fetchone()
st=json.loads(row[0]); st=st.get('state') or st        # 顶层可能是 {state:{...}}，两种都兼容
t=[x for x in st['tasks'] if x['id']=='t-xxxxxxx'][0]
for c in t['comments']:
    print(c['id'],'|',c['author'],'|',c['at'],'|',c['body'][:60].replace('\n',' '))
PY
```

- 拿到 id 后再写 `reviewNote`：「完整证据见评论 c-xxxxxx」（≤600 字，见 `studio-review-note-600-char-cap`），审计链才闭合——否则 note 被截断后就没有任何地方能追到完整结论。
- 同一个快照库也适合**一次性核对**：`coding.review`（note 长度/是否被截断）、`checklist`、`cases[].result`、`artifacts[].doc.token`、`handoff` 各段是否都在。一次查询比逐个工具回读便宜且能看到真实落库值。
- `/task/gate` 返回 `{ok, gate:{ready, blockers, warnings}, signoff}`。用例升级成功的效果：`warnings` 里的「N 条用例还没跑」消失，`blockers` 只剩「还没有验收签字」（t-246805f1 实测）。
