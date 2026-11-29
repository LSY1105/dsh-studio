---
name: dsh-studio-case-authoring
description: 在 Studio 卡上补可执行用例并真跑：case/run 的接口、url 必须用绝对地址（env baseUrl 带路径时会 404）、判 fail 会自动开缺陷卡所以要先手 curl
whenToUse: 卡在「待验收」但没有任何可执行用例，或被要求给某张卡补用例时
tags: testing, studio, cases, gate
---

# 在 Studio 卡上补「可执行用例」并真跑

场景：卡在「待验收」被用例闸门拦住（`这张是代码/测试类卡，但一条测试用例都没有`），或一张卡的用例全是没断言的草稿。

## 1. 先看清卡要验什么

```bash
curl -s $BASE/studio-api/state | node -e '…找出 type∈dev/test/bug 且 caseSummary.total===0 且 status=accept 的卡…'
curl -s -X POST $BASE/studio-api/task/parts -H "authorization: Bearer $TOKEN" -d '{"id":"t-xxx"}'   # 拿 checklist 与已有 cases
```

`/state` 里**没有** `cases` / `checklist` 正文，只有 `caseSummary`；正文走 `/task/parts`。
交付物正文走 `/task/artifact action=get`，评论走 `/task/comments`。

## 2. 写用例：三条硬规矩

```bash
curl -s -X POST $BASE/studio-api/task/case -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{
  "id":"t-xxx","action":"add","by":"测试工程师",
  "cases":[{"title":"…","method":"POST","url":"http://127.0.0.1:18099/api/orders",
            "body":"{\"discountCode\":\"D-PENDING-20\"}","expectStatus":403,"expectContains":"40301"}]
}'
```

1. **`url` 用绝对地址**。环境 baseUrl 可能带路径（`http://host:18080/studio-api`），
   这时以 `/` 开头的相对路径会被解析成站点根 → 404，看着像"功能没交付"。踩过：
   宿主 `/state` 用例写成 `/state`，跑出 404，还让平台自动开了一张假缺陷卡。
2. **`expectContains` 写业务码**（如 `40301`），别只断言状态码——403 可能来自鉴权、网关、业务任意一层。
3. **先手 curl 一遍再写**：`test_run` 判 fail 会**自动派生缺陷卡**（父卡指向测试卡），
   写错的用例=凭空多一张缺陷卡，还得手工标重复。

## 3. 跑：按卡跑，env 要选对

```bash
curl -s -X POST $BASE/studio-api/task/case/run -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"id":"t-xxx","caseIds":["c1-xxxx"],"env":"demo","by":"测试工程师"}'
```

返回 `run.results[].ok/status/error`；`bugs[].created` 表示这一跑有没有新开缺陷卡。
`env` 必须是 `config.testing.envs[].id`（如 `demo` / `self`）；跑之前平台会先探环境可达性。

## 4. 收尾

- 清单里「修复验证与回归点」这类项：**自己真验过了**才勾，note 写清用例 id + 请求 + 实际结果
  （`POST /task/checklist {id, action:'toggle', itemId, done:true, by, note}`）
- **签字要人来**：AI 签会被准出直接拦（`验收签字是 AI 写的`）
- **代码评审要评审人给结论**：别自己写 approved 糊过去
- 误开的缺陷卡用 `POST /task/duplicate {id, targetId}` 标重复，并在卡上留言说明来历

## 5. 验证覆盖率的真实口径

`/analytics` 的 `cases.rate = 可执行用例 / 全部用例`，目标 ≥60%。
补完看 `cases.total / executable / rate` 与 `cases.byCard`（还剩哪些卡一片草稿）。
