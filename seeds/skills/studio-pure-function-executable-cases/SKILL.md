---
name: studio-pure-function-executable-cases
description: Studio 纯函数卡上把「没有可执行断言的空壳用例」换成 shell 断言：node -e + file URL 的写法、七类标配断言、-0 假红、artifacts 整体替换坑。
whenToUse: 看板提示卡上有用例「没有可执行断言 / 不计入覆盖率」，且被测物是纯函数（模块或工具函数）时。
tags: studio, testing, cases, pure-function
---

# Studio 纯函数卡：把「空壳用例」换成可执行断言

看板提示「这张卡上有 N 条用例没有可执行断言（跑不了，也不计入覆盖率）」时用这条。
纯函数卡（计算器、格式化、校验器一类）的验收条件几乎都能变成 shell 断言，不要留空壳。

## 一、先手跑验通，再登记

命令模式（ESM 模块，Windows 路径用 file URL）：

```bash
node -e "import('file:///C:/<repo>/src/calc.js').then(m=>{ ... })"
```

要点：
- 用 **动态 import + 绝对 file URL**，不要依赖相对路径与 cwd；
- 判定失败就 `process.exit(1)`，成功 `console.log` 后自然 exit 0；
- 中文正则（如 `/除数不能为 0/`、`/数字/`、`/溢出/`）在 MSYS bash 里传参正常，先手跑确认没乱码；
- `console.error` 打失败详情，方便平台日志定位。

## 二、七类标配断言（以 divide 为例）

| 验收条件 | 断言骨架 |
| --- | --- |
| 正常返回 | `a===2 && b===0.25 && typeof a==='number'` |
| 除零 | `try{...}catch(e){ e instanceof RangeError && /除数不能为 0/.test(e.message) }` |
| 非数字 | 一组脏入参循环：`['a',null,NaN,Infinity,'6',true,{},[],undefined]` 全抛 `TypeError` 且含「数字」 |
| 溢出 | `divide(1e308,1e-308)` 必须抛 `RangeError` 含「溢出」，**不能返回 Infinity** |
| 校验顺序 | `divide('a',0)` 抛 TypeError 含「数字」且**不含**除零文案 |
| 守护不误伤 | `MAX_VALUE/1`、`MAX_VALUE/1.000001`、`1e308/10` 仍返回有限值（证明是结果守护不是入参阈值） |
| 零号/下溢 | `Object.is(divide(-0,5),-0)`；`divide(1e-308,1e308)===0` |

零号断言**不能**用 `node:assert/strict` 的 `assert.equal(..., 0)`——它走 `Object.is`，`Object.is(-0,0)===false`，会假红。

## 三、登记

`studio_task_add_cases`，每条：
```
{title, command, expectExit: 0, tier: "unit", pointId: "p1", acceptanceId: "a1"}
```
- 工具只**试跑你给的第一条**，其余靠你先手跑过；
- 返回会报「可执行 N/M（百分比）」与三层进度，用它核对是否真的生效；
- 集成/端到端不适用时，需要 `studio_task_test_plan` 写明理由，否则平台一直提示缺层。

## 四、三个坑

1. **`studio_task_update` 的 `artifacts` 是整体替换**：不传全量就丢历史交付物。补新交付物时把已有条目一并列出。
2. **沙箱 `npm test` / `node --test` 报 `spawn EPERM (errno -4048)`** 是宿主禁 spawn，不是实现红；同代码 `node tests/x.test.js` 能绿。别据此判失败。
3. **派单快照会过期**：派单写「待评审」，卡可能已被上游推到「待测试」。先 `studio_task_get` 看真实 `status`，只做本棒该做的事，别倒推列、也别替下游放行。

## 五、边界

- 产品/验收棒补断言是补证据，不是替测试棒做独立复验；不要 `result=pass` 伪造执行记录。
- 验收签字（`studio_task_signoff` 的 `by` 是「人」）AI 不代签，把证据备齐交人。
