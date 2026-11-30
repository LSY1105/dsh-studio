---
name: qa-pure-logic-slice-mutation-acceptance
description: 待测试卡交付的是纯逻辑模块（状态机/判定/扫描编排）、零 HTTP 未挂载时，用进程内探针 + 变异负控做 AC 级验收
whenToUse: 卡进待测试、交付物是零 HTTP 的纯逻辑模块（端口/状态机/判定/编排 + 内存仓储），需要独立验收而不是复跑开发单测时。
tags: qa, acceptance, mutation-testing, shell-case, unmounted-module
---
# 纯逻辑切片验收：进程内探针 + 变异负控

## 何时用
卡进「待测试」，但交付物是**纯逻辑模块**（端口/状态机/判定/编排 + 内存仓储），且显式声明「零 HTTP / 未挂载」。
识别信号（先取证再动手）：
```bash
grep -c "<模块名>" src/app.ts      # = 0 → 未挂载，没有可打的接口
grep -nE "from '(pg|express|axios|ioredis)'" src/<模块>/*.ts   # 无输出 → 无 IO
```
**不要**为「可执行」去伪造 `/api/...` 接口用例：对默认环境打未挂载路径只会全 404，判 fail 就是假缺陷卡。
（与 `qa-ac-shell-probe-unmounted-module` 的区别：那个是「有 controller 未挂载」，要自建 HTTP 宿主；这里是「压根没有 HTTP 层」，直接进程内断言。）

## 探针骨架 `scripts/qa-<卡号>-acceptance.ts`
```ts
const NOW = Date.parse('2026-11-12T00:00:00+08:00');   // 固定判定时刻，别用 Date.now()
const checks: { id: string; name: string; run: () => Promise<CheckResult> }[] = [...];
// collector().eq(actual, expected, label) 收集全部 mismatch，一次报全，别在第一个断言就 throw
// 输出固定标记：[AC-1] PASS <名称> | <实测值>   /   RESULT PASS 15/15
// --only=AC-1,AC-3 支持分组；退出码 0/1 即结论
```
- **AC 编号从需求验收条件重新推导**，不要复用开发单测的断言（那是开发自证）。刻意补开发没做的：多实例并发、临界竞态、空集、容量分页。
- 实测值必须带数字进输出行（`escalated=1 elapsedHours=24.02`），报告直接引用，不用二次描述。
- 数量类断言用 `RESULT PASS n/n` 且 **n 必须与 `--only` 选中条数相等**（平台 `expectContains` 是纯子串匹配，写错就整组假红）。

## 变异负控（这一步不能省）
只报绿无法证明断言有辨别力。改坏 3 处，看**对应**断言是否红、无关断言是否仍绿：
```bash
cp -a src/<模块> /tmp/bak && sha256sum src/<模块>/*.ts > /tmp/before.txt
# A 边界：>= 改 >              → 期望只有边界那条红
# B 幂等：删掉唯一键判重        → 期望重复/并发/补扫三条红，且并发 sum 翻倍
# C 防线：删掉 fail-closed 判定 → 期望脏数据那条红
cp -a /tmp/bak/. src/<模块>/ && sha256sum -c /tmp/before.txt && grep -rc MUTATION src/<模块>/   # 必须 0
```
变异 B 最值钱：并发用例会打印 `escalated=[5,5,5] sum=15`，一眼看出幂等锚点被拔。

## 平台登记与真跑
- shell 用例字段在**顶层**：`{title, command, cwd, expectExit, expectContains, pointId}`。写成 `{shell:{...}}` 会被整批拒绝。
- **`cwd` 必须显式给**：`config.testing.shellCwd` 常指向别的仓库（本例是 `admin-portal`，被测代码在 `dsh-workspace`），不传会跑错目录。
- 先本地把每条分组命令跑一遍、确认汇总行逐字匹配，再 `studio_task_add_cases`（首条当场试跑），最后 `studio_test_run` 全量真跑。

## 六个坑
1. **别把「分层已知取舍」写成断言**。例：仓储 `transition` 只做 CAS、不校验目标状态合法性（`RESOLVED→CLAIMED` 返回 true），这是架构评审明确接受的分层。若断言「仓储必须拒绝非法迁移」→ 必假红 → 假缺陷卡。正确做法：断言「`assertTransition` + CAS 组合封装能拦住」，并把裸 CAS 的实测值作为 `OBSERVE` 事实写进报告，绑到下游卡的必做项。
2. **共享工作区的全量失败先辨归属**：`grep -c <本卡模块> <失败文件>` = 0 + 双向 import 交集 = 0 + mtime 早于本卡 → 他卡既有问题，不计入本卡，不代改。
3. **非 git 工作区**：无分支/commit 可登记，用 `sha256sum` 把结论钉在字节上，报告 §2 贴全表；变异后必须 `sha256sum -c` 证明还原。
4. **未覆盖项要写「无被测物」而不是 skip 糊过去**：矩阵里分清 ✅ 已实测 / ⚠️ 部分 / ❌ 无被测物，并写解阻塞归属（哪张卡/哪个阻塞项）。
5. **`task_update.artifacts` 会整体替换**，冲掉已有交付物正文与 doc token。只用 `studio_task_artifact` 单条登记，并在评论里说明为何不走该字段。
6. **云盘归档 `not_found 1061044` / `18/18 全失败（含已有 doc token）`** 是云盘侧故障：文件夹 URL 能解析就说明不是本单正文问题。如实留证、不声称归档成功，不要反复重试刷日志。

## 收口顺序
本地全量绿 → 变异负控 → 还原校验 → `add_cases`（试跑）→ `test_run` 全量 → `artifact(kind=cases)` 报告 →
`task_check` 逐项勾（附命令与实测值）→ 评论（结论/实测/负控/覆盖矩阵/风险/归档异常）→
`task_update status=accept` + 五段 handoff（decision/assumptions/openQuestions/risks/impactScope）。

结论口径：**「逻辑层已被独立证实」≠「功能可上线」**。无持久层/无触达层时，验收通过必须同时写明「不建议据此发布」及解阻塞项。
