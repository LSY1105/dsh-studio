---
name: studio-relay-design-verify
description: Studio 看板「方案」棒：先证可行再写方案、识别真空绿、并发探针、裁定与设计登记（含派单快照过期与不能自审两条硬规则）。
whenToUse: 在 Studio 看板接「待方案」列的卡（架构师棒）、需要裁定 Q1..Qn、或派单快照与实际列不一致时。
tags: studio, architecture, verification, concurrency, design-review
---

# Studio 方案棒：先证可行，再写方案

适用：Studio 看板「待方案」列的卡；需求/实现已存在、被要求出契约或裁定 Q1..Qn 时。核心原则：**方案里的每条主张都要有一条能复跑的命令**，否则就是猜。

## 零、先看 `status`，别信派单快照（被坑过两次）

派单正文里的「当前列：待方案 / 还没有登记设计稿」是**生成时的快照**。动手前先 `studio_task_get`：

- `status` / `role` / `dispatch.state` 才是真相。若已 `dev_ready` 且 `dispatch.state=running`，说明开发已在开工——**不要退回上一列、不要重做方案**（会打断已运行的开发会话，且不改变任何技术结论）。
- 此时只补「真实缺口」，并如实写「本棒没有改技术结论」。
- 若确实漏了 `studio_task_design` 登记：按 **补登记** 处理（`status=pending` + `chosenId`），并说明时序，不假装是重走闸门。

```bash
# 判据
studio_task_get → history 里是否有 design/dev_ready 的 by=agent 记录；dispatch.key 是否 ':dev_ready:'
```

## 零·二、设计评审不能自审

`studio_task_design` 下的 `approved` 若评审人 == 稿件作者会被拒。所以：

1. 自己只下 `pending` + `chosenId`；
2. 评论里 **@ 一位非作者**（产品/测试，或面板以「人」身份）；
3. 诉求写成「只需看两点、5 分钟可定」，并给出**不改会怎样**（例如测试会照旧口径测错对象）；
4. 不要把卡推进/回退来「等评审」——列不是用来表达流程状态的。

## 一、先定位「真空绿」（最容易被骗的一步）

下游说「相关用例全绿」时，先问一句：**这些用例真的走了那条路径吗？**

```bash
grep -rn 'writeFeishu\|syncArtifact\|<被测函数>' tests/   # 有没有注入那条 seam
grep -rn 'sync: *false' tests/<相关>.test.mjs             # 是不是全关了执行
```

本次真实案例：`artifact-tool.test.mjs` 三个动作全 `sync:false`、`grep writeFeishu tests/` 零命中 → 「飞书同步用例全绿」是**恰好没有用例**。结论要写成「a1 现状是真空绿，必须补 N 条才成立」，并给出注入方式（被测模块通常早留了 `io.{...}` seam）。

## 二、补丁先在临时副本证明，再写进方案

```bash
V=/c/Users/hp/<workspace>/tmp-verify && mkdir -p $V
cp src/host/<模块>.js $V/ && cp tests/<对应>.test.mjs $V/patched-test.mjs
sed -i "s#from '../src/host/<模块>.js'#from './<模块>.js'#" $V/patched-test.mjs
node $V/patched-test.mjs      # 现有用例是否仍绿
node $V/probe.mjs             # 同时 import 原版与补丁版，逐条对比
```

`probe.mjs`：一张表 `[用例名, run(module), 期望]`，对 `file:///E:/.../src/...` 与 `./patched.js` 各跑一遍，输出「现状 / 补丁后 / 期望」三列 → 这就是「先证红再证绿」。
Windows 坑：没有 `python`（用 `node -e`+`fs` 改写文件）；`/tmp` 给 node 不认；删临时 store 目录可能 `EPERM`（cleanup 包 try/catch）。

## 三、并发风险要探针，不要"分析上成立"

- `createServer` 桩记录 DELETE/POST 与 id；预置台账；`Promise.allSettled([fn(), fn()])`；
- 判据不是「POST 几次」，而是**存活份数** = `created.filter(id => !deleted.has(id)).length`；
- 对补丁版跑同一探针，存活份数 2 → 1 才算修好；
- 并指出为什么 store 自带的锁不够（`store.mutate` 的 `this.chain` 只串行单次写，多段流程之间不互斥）。

## 四、裁定的写法：先查「有没有写入口」

```bash
grep -rn '<字段名>' src web tests
```

本次 `docsProvider` 只有 1 处**读**、0 处**写** → 生产不可达。于是三选项 + 一判决：A 入契约（补持久化+面板+用例=扩范围）/ B 删掉（改验收文案+PRD+单测，收益 0）/ **C 保留为解析层契约、不做写入口**（0 行改动，按纯函数单测判，文档写明"生产未激活"）。

「死代码 + 测死代码」要果断判删，判据是「它能否产生行为差异」：`artifactDocKey` 没有「按 key 查旧记录」的能力 → 只能是个字符串 → 删。

## 五、把「失败语义冲突」落到调用点行号上

```bash
grep -rn 'syncArtifact' src/host/tools.js src/host/routes/*.js src/host/executor.js
```

若每处都是「先落库 mutate → 再 try/catch 同步」，且被调模块「先写台账再抛」，那么「主出口抛错」与「不阻塞登记」**同时成立**——是表述冲突不是实现冲突。裁定写成「保留抛错 + 把配置校验前移到保存时」，并列三处行号。

## 六、方案必须自带的两张表（漏了要补，且要单独登记）

1. **备选方案与取舍**：每案写「做法 / 改动面 / 为什么不选」，包含至少一条"看起来更贴需求原文但不选"的（本例：抽显式 DocSink 接口对象）。
2. **每条验收条件的测试线**：`unit / integration / e2e` + 具体文件与断言 + **为什么不能用别的线**；验不了的写理由（如"无写入口 → e2e 不可达"）。
   判据一句话：「a1 用桩的 integration、a2/a3 用 unit；e2e 只做准出补证」。

## 七、收尾清单

- [ ] `git status --short` 说明自己没动代码（若开发已开工，要区分"他的改动"与"我没改"）
- [ ] 方案里每条主张都有命令/行号，实测输出贴原文
- [ ] 纠正上游事实时写「驳回·有证据」
- [ ] 实现类验收项（a1..an）**不勾**，只勾历史检索与自己的交付物项
- [ ] 推进列前写 handoff 五段；`artifacts` 字段**不要整体替换**，交付物用 `studio_task_artifact` 登记
- [ ] 卡推进后 @ 下一棒（只说三句话）；漏了 `studio_task_design` 就补登记并 @ 非作者评审
