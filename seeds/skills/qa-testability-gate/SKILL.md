---
name: qa-testability-gate
description: 卡进「待测试」但无实现/无 MR/无交付物时的可测性核查与回退交接：三面取证、skip 不假 fail、退回开发。
whenToUse: 接手待测试的卡发现 coding/MR/交付物为空，或怀疑环境里跑的不是本需求的服务时。
tags: qa, studio, testability, handoff
---

# 测试可测性闸门（卡进「待测试」但没有交付物时）

## 什么时候用

一张卡落在「待测试」，但你没有看到任何实现线索：卡上 `coding` 为空、没有 MR、没有交付物、没有评论。
先别急着写用例，更别急着判 fail——**先证明"有没有东西可测"**。

## 铁律

- **"功能没实现"不是缺陷**。判 fail 会触发平台自动开缺陷卡，把交付缺失变成缺陷，污染缺陷池。
  正解：用例全部 `skip` + 每条写清原因 → 退回「开发中」。
- **不要为了"写成可执行请求"去猜 URL**。没有接口契约时编一个路径只会得到 404，那是假缺陷，不是证据。
- **不要凭空补业务规则**。口径缺失的用例把期望写成「待确认」，保留用例但不判 fail。
- 结论只写实测：真实跑过的命令、真实返回码、真实文件清单。

## 步骤一：三面取证（都要跑，不要只看卡面描述）

**1) 卡面与交付面**（`studio_task_get`）

```
coding: null / gitlabMR.iid: 0 / artifacts: [] / comments: [] / worktree: null
history: 只有一条且 status=test   → 说明建卡即落测试列，没走过方案/开发/评审
```

**2) 代码面**

```bash
ls /home/lyf/repos                                   # 有没有对应仓库
git -C <repo> ls-files | head -50                    # 仓库里到底有什么文件
git -C <repo> log --oneline -10; git -C <repo> branch -a
grep -rniE "compare|tolerance|容差|<关键字段>" src/ # 核心逻辑在不在
```

警惕：**同名目录里有相关代码 ≠ 本卡实现了**。本例 `src/reconcile/` 看起来很相关，
实际只有 REQ-003 的导出（types/csv/feishu/index），要断言的比对函数根本不存在。
判定依据是"有没有做这件事的函数"，不是"目录名像不像"。

**3) 环境面**

```bash
curl -sS -m 5 http://127.0.0.1:<port>/healthz        # 先看服务自报 identity
for p in /api/xxx /api/xxx/list /api/v1/xxx; do
  printf "%-24s -> " "$p"; curl -sS -m 3 -o /dev/null -w "%{http_code}\n" "http://127.0.0.1:<port>$p"
done
```

本例 `healthz` 返回 `{"ok":true,"service":"points-mock"}` —— 环境里跑的是别的业务的 mock，
对账路径 7 条全 404。**"端口通"不等于"服务对"**，一定看 identity 再下结论。

**4) 单测基线**：`npx vitest run`（或项目等价命令）。看用例名而不是只看 passed 数——
54 passed 里可能 0 条跟本卡相关。

## 步骤二：用例怎么写

- 口径来源优先级：同需求的交付物（如 REQ-001 的「对账规则」）> 类型定义（types.ts）> 需求正文 > PRD 链接。
  找不到口径就把期望写「待确认」，不要自己发明。
- 覆盖：正常流 / 边界值 / 异常流。边界要成对写（容差内 3分59秒 vs 边界 5分00秒 vs 超容差 5分01秒），
  这样实现方一看就知道差在哪。
- 精度相关必须有：差 1 分、大额整数、浮点误差、时区不同表示同一时刻。
- 有歧义的单独列（容差含不含等号、单边缺单怎么算、字段语义），**在评论里点名要谁拍板**。

## 步骤三：登记与回填

```
studio_task_case(action=add, cases=[...])        # 先全部加上，标题写"做什么"，expected 写期望
studio_task_case(action=update, caseId=..., result=skip, note="无实现可测：<具体证据>")
```

每条 note 必须能独立复现结论（哪个文件没有、哪条路径 404），不要写"环境问题"这种废话。

## 步骤四：回退交接

```bash
studio_task_comment(author="测试工程师", body="结论 + 三面证据 + 用例表 + 待拍板口径 + 给开发的步骤 @开发")
studio_task_update(id, status=dev, role=dev, artifacts=[报告路径, 用例摘要, 证据...])
```

给开发的清单要可直接照做：先定口径 → 最小实现（复用现有 types，别另起结构）→ 单测覆盖哪些编号 →
登记 coding/artifact → 再推回待测试。顺带写出上游依赖（本例：REQ-001 流水拉取仍在开发中）。

## 已知坑

- **`studio_task_artifact` 报 `Cannot read properties of undefined (reading 'length')`**：
  换 kind、带不带 content/ref、`sync:false` 都复现，而同一次 `studio_requirement_folder` 正常 →
  是 artifact 接口自身的 bug，不是参数问题。降级方案：用 `studio_task_update.artifacts` 字符串数组登记，
  评论里写明报错原文请管理员核查。文档正文照常落 `docs/`。
- **大量 case update 的返回很长**：每次 update 都会回显全部用例。分 6 条一批并行提交，别一条一条提交。
- **退卡不等于结案**：卡退回开发后，等开发补齐再用同一批用例复测；口径未定的（C5/C12）保持 skip。
