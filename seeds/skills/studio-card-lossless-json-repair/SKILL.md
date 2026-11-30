---
name: studio-card-lossless-json-repair
description: studio_task_get 报 value is not lossless JSON（整卡不可读）时：判据、三种修法（首选失败 mutate 回滚）、重建用例的代价与坑
whenToUse: 读某张卡报 value is not lossless JSON，而 task_list / state 正常；尤其这张卡刚跑过 studio_test_run，且面板 /studio-api 可能已 401。
tags: studio, 看板, 排障, test_run
---
# 卡「不可读」：value is not lossless JSON 的定位与修复

## 症状

`studio_task_get(id)` 返回：
```
Error: tool "studio_task_get" returned invalid output: value is not lossless JSON
```
`studio_requirement_get(reqId)` 连带失败，但面板 `GET /studio-api/state`、`studio_task_list` 正常。
同需求其他卡可能完全正常 —— 是**本卡的状态对象**混进了非 JSON 值，不是平台整体坏了。

## 为什么排查会绕远

`/studio-api/state` 是 `JSON.stringify` 出来的（`undefined` 被丢、`Date` 变字符串、`Map/Set` 变 `{}`），
SQLite 快照 `~/.dsh/dsh-studio.db` 的 `meta`→`state` 也是 JSON，所以**从任何落盘数据里都看不到坏值**。
宿主校验 `walkJsonValue` 只拒：`undefined`、非有限数/-0、非纯对象原型、环状引用、accessor。
规律：**跑过 `studio_test_run` 的卡最易中招** —— `dsh-studio/src/host/executor.js`（`runTaskCases` 写回处）
把 `lastRun = { …, preview: outcome.preview, steps: outcome.steps }` 原样落内存，`preview` 可能是 `undefined`。

## 三种修法（按可用性从优到劣）

### A. 触发一次 `store.mutate` 失败，让内存回滚到 JSON 快照（首选，面板 401 时唯一可用）
`store.mutate` 成功路径保留原对象，**失败路径**才 `this.state = JSON.parse(JSON.stringify(this.state))`。
所以故意调用一个「校验在 mutate 内部抛错」的写工具即可清洗内存态，数据零丢失：

```python
# 实测有效：studio_task_artifact 传空标题 → Error: 交付物至少要有标题
studio_task_artifact(id="t-xxx", kind="report", title="")
# 再读
studio_task_get("t-xxx")     # → 正常返回，lastRun/用例结果/评论全在
```
同类可用的还有：`studio_task_case(action="add")` 不带 cases（`cases is required` 也在 mutate 外，**不行**，要挑 mutate 内的）。
判据：错误文案来自业务校验且发生在写分支里（如「交付物至少要有标题」）。

### B. 面板 HTTP 接口 `POST /studio-api/task/case` 重建用例
```bash
# 前提：/studio-api 没有 401。access.enabled 一开，它要「DSH 浏览器会话 cookie」，脚本拿不到
curl -s -o /dev/null -w '%{http_code}\n' $BASE/studio-api/state    # 200 才能用，401 就走 A
```
逐条 `remove` + 一次 `add` + 逐条 `update(result/note)`，`lastRun` 归 null → 卡恢复。**用例 ID 会变**，必须补「旧→新」映射评论并同步替换 `docs/` 报告里的 ID。

### C. 删了重建用例（兜底，会丢 lastRun）
`studio_task_case(action="remove")` 逐条删 + `studio_task_add_cases` 重加 → `lastRun=null`。
代价：通过/失败结果与执行史丢失，只能靠 `testRuns`/报告/评论回溯；门禁里「人手标 pass 无 lastRun」不算跑出来的证据。

## 坑

1. **`task_update` 碰不到 `cases`**：用例只能走 `/task/case` 或 add_cases；update 的 merge 也不清 `lastRun`。
2. **`/reset` 会清空所有卡**（`state.tasks = []`），绝不要用来「修数据」。
3. **重建后 ID 全变**：旧评论/报告引用的 ID 全部失效 → 补映射评论 + 改文档。
4. **修复后再跑 `studio_test_run` 会再次写坏**：要么修完就此收尾（结果已落库），要么先把 `executor.js:431` 的
   `lastRun` 套上 `sanitizeCaseRun` 再跑。报管理员时给出文件与行号最有用。
5. `studio_task_artifact` 报 `Cannot read properties of undefined (reading 'length')` 是另一个旧 bug（新版多已修），
   与本问题无关；走 studio-artifact-fallback。
