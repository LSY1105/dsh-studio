---
name: studio-clarify-existing-impl-gap-audit
description: 上游说「实现已存在」时，澄清棒用它把「已有什么 / 还缺什么」量出来（真机探测、真空绿定位、活库 sqlite 回读）
whenToUse: 澄清/方案棒收到「main 上实现已存在，别重复造」的派单，或需要判断某条验收条件是真空绿还是真覆盖时。
tags: studio, clarify, product, weknora, evidence
---

# 澄清棒：上游说「实现已存在」时，怎么量出缺口

场景：派单说「main 上 p1/p2/p3 的实现已经存在」，要你核实现状、别把「已存在」当验收通过。

## 一、先定位真实被测树（别默认 main）

```bash
cd <repo> && git log --oneline -8 && git rev-parse --abbrev-ref HEAD && git status --short
```
- 实卡经常在**功能分支**上（如 `fix/bug001-...@212057f`），而且**已含 p1 base**；
- `git status --short` 空是「我只读没改」的自证，收尾还要再跑一次；
- 分支上通过 ≠ `main` 上通过。要写清「未合并前『已修』只成立于分支」。

## 二、把每条验收条件落到代码行

先 `grep -n "export function\|export const" src/host/<模块>.js` 列出导出，再逐条映射：

| 验收条件 | 落到哪 |
| --- | --- |
| a1 写入并回读 id | 建文档 POST → reparse POST → 取 `body.data.id` |
| a2 幂等 | 取台账 previousId → DELETE → 确认失效(2xx/404) → 再建 |
| a3 失败不阻塞 | **三处调用点各自的 catch**，不是一处 |

## 三、自己复跑（不采信转述）

```bash
node tests/<模块>.test.mjs          # 逐文件
npm test                            # 全量（实测能跑，8-10s）
node qa/<需求>/probe-xxx.mjs        # 上游探针
```
每个数字都写「我复跑」并附命令，别写「测试报告说」。

## 四、真空绿定位（本棒最值钱的一步）

「失败不阻塞登记」这类验收，看**catch 里的记忆文案在 tests 里有没有命中**：

```bash
grep -rn "归档失败" tests/            # 0 命中 = 该 catch 分支零用例
grep -rn "syncArtifact" src/host/tools.js src/host/executor.js src/host/routes/tasks.js
```
三条入口分别判定：

| 入口 | 判据 |
| --- | --- |
| 路由 `/task/xxx/sync` | 真 HTTP 探针有断言 → ✅ |
| 工具入口 `tools.js:NNNN` | catch 里 push 的文案 grep tests → 0 → ❌ 只有代码审查 |
| 批量/派单入口 `executor.js:NNNN` | 同上 → ❌ |

→ 结论写成「❌ 缺可执行用例，须补或在 `studio_task_test_plan` 写明不适用」。
这就是 p1 a1「真空绿」争议的同一形状，**别让下游重演**。

## 五、真机可达性探测（不打印任何 key）

```bash
for u in "http://<host>:<port>/health" "http://<host>:<port>/api/v1/knowledge-bases"; do
  echo "$u -> $(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$u")"
done
# 200 = 可达；401 = 有鉴权闸门但缺 key（不是「不可达」）
node -e "console.log(Object.keys(process.env).filter(k=>/weknora|knowledge/i.test(k)))"   # [] = 环境没配
```
只报「有无/长度」，**绝不打印 key 值**。真机 401 + 环境无 key → 写「真机联调当前不可执行，需先供给写能力 key」，不要写成「真机不可用」。

## 六、活库回读：用 sqlite，别用 requirement_get

`studio_requirement_get` 会返回 600KB+（含全部 artifacts 正文），一轮就吃掉大量上下文。改用活库：

```bash
node -e "
const {DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync(process.env.USERPROFILE+'/.dsh/dsh-studio.db',{readOnly:true});
const row=db.prepare('select * from snapshots order by rowid desc limit 1').get();
const s=JSON.parse(row.blob);                       // 表：id,at,revision,bytes,blob
const req=(s.requirements||[]).find(r=>r.id==='<req-id>');
for(const q of req.questions||[]) console.log(q.id,'['+q.status+']',q.owner);
for(const d of req.docs||[]) console.log(d.id,d.kind,d.version,(d.content||'').length);
const t=(s.tasks||[]).find(x=>x.id==='<task-id>');
for(const c of t.checklist||[]) console.log(c.done?'[x]':'[ ]',c.id);
"
```
- 用于：确认 `questions` 真落库（工具回显是假的）、`docs` 正文长度（判断有没有被截断）、清单勾选状态；
- `blob` 是整库 JSON，字段名与工具返回一致（`requirements[].questions/docs`、`tasks[].checklist/handoff`）。

## 七、三个坑

1. **`studio_requirement_questions` 回显不可信**：返回 `undefined ... 0 条（待答 0）` 但实际落库成功 → 必须 sqlite 回读 `questions[]`。
2. **问题文本约 300 字上限**：Q5 实测 274 字正常；写长了会被静默截断，把「问谁/不答会怎样」切掉。
3. **卡片 comments 里混着派单会话的「思考」播报**（每条工具调用一条 `> 思考：…`）。判断「有没有别人写过结论」时，别把这些当他人产出——搜关键词（如 `grep 已检索`）而不是数字数。

## 八、收尾清单

- [ ] 评论：`已有什么`（代码位置表 + 我复跑的命令与结果）
- [ ] 评论：`还缺什么`（表：缺什么 / 影响哪条验收 / 归属谁）
- [ ] 评论：c-history 检索记录（命中写沿用/推翻，无命中写「已检索，无命中」+词）
- [ ] PRD 六段 + R1..Rn + 边界矩阵；**「实现已存在」写成 §0 结论，不写成验收结论**
- [ ] 实现类验收项（a1..an）**一律不勾**，只勾 `c-history` 或产品侧项
- [ ] `handoff` 五段 + 推进列（澄清 → `design`、role `architect`）
- [ ] `git status --short` 空（没顺手改代码）
