---
name: qa-load-acceptance-oracle
description: 压测/并发类验收卡在没有可测环境时用：三面取证、真探针、三态判据执行器、订单表交叉核对、面板接口改用例元数据。
whenToUse: 接到「N 并发不超卖 / QPS / p99」类验收卡，但环境里没有可跑的服务、或前手结论没有环境与快照时。
tags: qa, load-test, concurrency, studio, oracle
---
# 压测/并发类验收卡：没有可测环境时的判据与交接

## 什么时候用

- 卡是「N 并发不超卖 / QPS / p99 / 并发一致性」这类，验收动作只有压测；
- 但环境里没人能跑起来：服务不存在、路由 404、仓库只有 README；
- 或者前手给过「超卖 N 单」/「已复测通过」这类**无环境、无初始数据、无统计窗口**的口头结论。

## 铁律

1. **没跑过就不判 fail**。判 fail 会触发平台自动开缺陷卡，把「没实现」变成「有 bug」，与真实缺陷卡重复、归因错误。
2. **skip ≠ 通过**。写进评论必须明说「现在只是没测成，风险未收敛」。
3. **不猜 URL**。接口未交付时编 `method/url` 只会拿 404，那是假缺陷不是证据。
4. **不为绿灯改松断言**；**不把「成功率低」当故障**——库存 100 面对 1000 并发，10% 成功率是**正确行为**。
5. 卡在终点列（已完成）推进不了时，用 `studio_task_block` 写清具体缺口，别硬凑 pass / 别硬改列。

## 步骤一：三面取证（都要跑）

```bash
curl -s http://127.0.0.1:18099/healthz            # ① 看 identity，别只看端口通不通
grep -n "pathname ===" /tmp/demo-api.mjs          # ② mock 的源码直接看路由表（最有力）
for p in <被测路径候选> /api/__totally_unknown__; do
  printf "%-26s -> " "$p"; curl -sS -m 3 -o /tmp/b -w "%{http_code} " "http://host$p"; cat /tmp/b; echo
done                                              # ③ 辨别力：被测路径与未知路径响应是否逐字节相同
grep -rniE "<领域关键词>" src test scripts         # ④ 代码面：判据是「有没有做这件事的函数」，不是目录名像不像
git -C <repo> ls-files; git -C <repo> log --oneline -5
# ⑤ 卡面：coding / gitlabMR / worktree 是否全空
```

**关键**：mock 通常对任意路径都回同款 404。如果被测路径与 `/api/__totally_unknown__` 响应一致，
这个环境对被测路径**没有辨别力**——此时任何「期望 404」的断言都会假通过。

## 步骤二：压测 Harness 要能自证可用

写一次性探针（放 workspace 内，别放 /tmp），跑**对照组 + 被测组**：

```js
// .qa-load-probe.mjs —— 200 路并发池打满 N 个请求，统计状态码分布 + p50/p95/p99
const [url, method='GET', bodyArg='-', totalArg='1000', concArg='200'] = process.argv.slice(2);
const total=+totalArg, conc=+concArg, body = bodyArg==='-'?undefined:bodyArg;
const lat=[]; const st=new Map(); let next=0;
await Promise.all(Array.from({length:conc}, async()=>{ while(next<total){ const i=next++;
  const t0=performance.now();
  try{ const r=await fetch(url,{method,headers:body?{'content-type':'application/json'}:{},body});
       await r.text(); lat.push(performance.now()-t0); st.set(r.status,(st.get(r.status)??0)+1); }
  catch(e){ lat.push(performance.now()-t0); st.set('ERR',(st.get('ERR')??0)+1); } }}));
```

- 对照组打一个**已知存在**的路径（如 `/api/order/preview`）：若 1000×200、p99 正常 → 排除「压不出来」；
- 被测组全 404 → 证据成立：不是测不出，是没有东西可测。
- 跑完 `rm -f .qa-load-probe.mjs`，工作区不留残留。

## 步骤三：交付「判据执行器」（本机能测的只有判据）

没有 SUT 时，唯一能真执行的是**断言的定义**。写一个纯函数 + 自检用例（不是被测系统）：

```ts
type Verdict = 'pass' | 'fail' | 'unjudgeable';
// 证据闸门 E*（缺任一项 → unjudgeable）：环境 baseUrl/service、统计窗口、成功数口径、计数自洽、初始快照=初始库存
// 硬断言 A*（违反 → fail）：超卖数=max(0,成功−初始库存)=0、成功数≤库存、守恒 total=available+locked+sold、
//                       三态非负、终态 available/locked/sold、拒绝无 5xx
// 观察项 W*：p99 门槛未确认时只记 warning，不参与 verdict
```

**必须包含的负向控制**（否则判据只是摆设，会被「假绿」骗）：

| 喂什么 | 必须判 |
| --- | --- |
| 正常 AC 快照（库存 100/成功 100/available 0/locked 100/sold 0） | pass |
| 成功率只有 10% | **pass**（正确行为，不是故障） |
| 成功 103、sold 3 | fail，超卖 3 |
| 别人报告「成功率 12.4% 且超卖 0」（12.4%×1000=124 > 库存 100） | **fail，超卖 24** —— 用机器复算戳穿自相矛盾报告 |
| 成功 90 但 available=-10 | fail（只看超卖公式会漏掉负库存） |
| errors>0（5xx 混进「拒绝」） | fail |
| 缺窗口 / 成功数按订单表行数 / 初始快照对不上 | **unjudgeable**（不 fail） |

**「假绿」现象（写进报告最加分）**：把「什么都没测」的快照喂进去，超卖=0、守恒、非负**全是绿的**，
只有证据闸门能拦住。所以三类 verdict 的顺序必须是 unjudgeable 优先于 fail 优先于 pass。

## 步骤三·五：第二口径（订单表）只做交叉核对，规则不对称——要编码

产品常拍板「判定看公式、追责看订单表」。这句必须落成函数，否则执行时一定被误用（最常见：
「订单表看着没问题，所以算通过」）。**独立函数，不要改 judgeRun 的 pass/fail**：

```ts
type Disposition = 'pass' | 'fail' | 'escalate_p1' | 'unjudgeable';
// formula.verdict==='unjudgeable' → 仍 unjudgeable（订单表不能替代前后快照）
// formula==='pass' && 存在(paid && !deductionOk) → 'escalate_p1' + 资损 Σ实付（分）
// formula==='fail' → 永远 'fail'（订单表干净也不许救）
// 未支付 + 扣减失败：不算超卖单、不计资损
```

自检必须含「回归锚」：新增第二口径后 `judgeRun` 的 pass/fail 与 `oversell` 结论不变。
并提醒需求方：第二口径要**订单表只读查询**（orderNo/paid/deductionOk/paidAmountFen），
这是环境之外的新依赖，缺了只能停在公式结论，并在报告里写明「交叉核对未执行」。

## 步骤四：元数据回写（MCP 工具改不了的时候）

- MCP `studio_task_case`：update 只吃 `title/expected/note/result`，**传 `pointId` 也不落库**；add 默认 `type=functional`、`priority=p2`。
- 走面板 HTTP 接口，**字段必须平铺**：

```bash
BASE=http://192.168.120.218:18080      # 用 runtime context 的 GUI 地址
curl -s -X POST $BASE/studio-api/task/case -H 'content-type: application/json' \
  -d '{"id":"t-xxx","caseId":"c1-xxxx","action":"update","priority":"p0","pointId":"p2","type":"performance"}' \
  -o /tmp/r.json -w '%{http_code}\n'   # 200 且真的要复核
```

- ⚠️ **坑**：`{"action":"update","caseId":"...","patch":{"priority":"p0"}}` 返回 `200 ok:true` 但**静默不生效**。
  改完必须从 `/studio-api/state` 复核字段，别信返回码。
- 分类口径：断言业务正确性不变量（不超卖、守恒、幂等）= `functional`，并发只是条件；
  p99/吞吐门槛 = `performance`。优先级看它覆盖的是不是资损/支付红线硬门禁（是 → p0）。

## 步骤五：报告 + 交接

报告固定几块：一句话结论 → 三面取证表 → 复跑实跑 JSON（对照组 vs 被测组）→
「为什么不 fail / 为什么不 pass」三行表 → 判据口径与自检结果 → 用例处置 + 新增用例 →
**环境就绪后的 N 步复跑清单（字段级：baseUrl、前后快照、成功数口径、统计窗口、verdict、订单表只读）** →
准出建议 → 谁拍板。

交接动作：`studio_task_case`（result=skip + 原声明保留在 note）→ `studio_task_artifact`（kind=report）
→ `studio_requirement_folder(sync)` → `studio_task_check` 勾清单 → `studio_task_comment` → `studio_task_block`（推进不了时）。

## 已知坑

- `studio_task_artifact` 抛 `Cannot read properties of undefined (reading 'length')` 时**写入通常已成功**：
  先查 `/studio-api/state` 的 `artifacts[*].content` 长度，确认已在再决定是否重发（重发会建重复条目）。
- 归档后再改报告文件，需要 `POST /studio-api/task/artifact` `{"action":"update","artifactId":...,"patch":{"content":<新正文>}}`
  再 `studio_requirement_folder(sync:true)`，否则云盘还是旧正文。
- 新增用例**不要**写 `method/url`，否则 `studio_test_run` 会把 404 跑成假缺陷。
- 多轮复派时先**重跑一遍环境探针**再写结论：环境没变就重复上一轮结论 + 只做增量（如新口径落地），
  不要为了「有产出」硬造测试。
