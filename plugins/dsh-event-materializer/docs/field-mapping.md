# C1 字段映射表：v2 信封 19 字段 → 原型 Trigger

- 来源：REQ-2026-002 功能点 p7「C1 信封与去重纯函数」，设计定案稿 `p1-event-envelope-and-materialization-v2.md` §1–§3（卡上 design.chosenId = d-v1）。
- 原型口径：`core/ids.ts` 的 `key()`（内容哈希）与 `Trigger` 结构。
- 本表由 `test/mapping.test.mjs` 逐行比对实现；文档改了实现没改（或反过来）测试立刻红。
- 类别：**映射**＝落到 Trigger 原生字段；**外挂**＝落到 `ext`（源端原生细节，core 不解释）。

## 1. 逐字段映射（19 行）

| # | v2 字段 | 落点 | 类别 | 说明 | 不迁移理由 / 外挂理由 |
|---|---|---|---|---|---|
| 1 | schemaVersion | ext.schemaVersion | 外挂 | 信封版本号，当前恒为 1 | Trigger 无版本字段；信封自述版本只能外挂 |
| 2 | eventId | ext.eventId | 外挂 | 投递实例 id（每次到达唯一），不进主键 | Trigger.id 是**内容哈希**（幂等主键），塞投递实例 id 会让同一事件的第二次到达变成新卡 |
| 3 | channel | trigger.source | 映射 | 来源渠道；**不叫 trigger.channel**，见 §2 ④ | —（已迁入原生字段） |
| 4 | repo | ext.repo | 外挂 | 仓库全名 owner/name | Trigger 无仓库字段 |
| 5 | cause | ext.cause | 外挂 | 事件成因，落列与角色靠它选 | Trigger 无成因字段；落列/角色映射靠它选 |
| 6 | subject | ext.subject | 外挂 | 路由主体串，保留原样便于回溯 | Trigger 无路由主体串 |
| 7 | labels | ext.labels | 外挂 | 外部标签，原样透传 | Trigger 无标签数组 |
| 8 | internalTags | ext.internalTags | 外挂 | 内部标签，原样透传 | Trigger 无标签数组（内部标签不经 core 外传） |
| 9 | actor | trigger.actor.id | 映射 | 触发者标识，配 trigger.actor.source＝channel | —（已迁入原生字段） |
| 10 | title | trigger.text | 映射 | 人读标题 | —（已迁入原生字段） |
| 11 | payload | trigger.meta | 映射 | 源端原生细节，core 不解释其结构 | —（已迁入原生字段） |
| 12 | payloadDigest | ext.payloadDigest | 外挂 | 正文摘要 sha1:hex，判断「同一张卡但正文变没变」 | Trigger 无摘要字段；core 不做正文比对 |
| 13 | sourceRef | trigger.url | 映射 | 仅 http(s) 才进 url；非 http(s) 原值留在 ext.sourceRef | —（已迁入原生字段） |
| 14 | occurredAt | trigger.at | 映射 | 事件发生时间，ISO 8601 | —（已迁入原生字段） |
| 15 | receivedAt | ext.receivedAt | 外挂 | 平台接收时间，与发生时间分开记 | Trigger 只有 at（发生时间），平台接收时间单独记 |
| 16 | dedupKey | trigger.id | 映射 | **去重主键＝原型内容哈希**，见 §4 | —（已迁入原生字段） |
| 17 | threadKey | trigger.threads[0].id | 映射 | 会话线程键，配 trigger.threads[0].source＝channel | —（已迁入原生字段；数组语义见裁定④） |
| 18 | severity | ext.severity | 外挂 | 严重级，缺省按 P-3 推导 | Trigger 无 severity（裁定③：物化器填、C3 消费） |
| 19 | attempt | ext.attempt | 外挂 | 同一信封的第几次投递 | Trigger 无投递次数字段 |

## 2. 四点冲突的逐条处置（a1 硬要求）

原型 Trigger 不可变且幂等（`core/ids.ts` 的 `key()` 同输入同 id），v2 的 19 字段不可能一一落进 Trigger。四点冲突逐条处置如下：

| 冲突 | 原型口径 | v2 原口径 | 处置（本次实现） | 落在哪 |
|---|---|---|---|---|
| ① **channel 语义相反** | `trigger.channel` 是**回复通道** | `channel` 是**来源渠道** | 两个语义**禁止同名字段双写**：来源渠道 → `trigger.source`；回复地址另走信封可选 `replyAddress` → `trigger.channel` | 字段 3 ＋ `src/envelope.js` 的 `buildTrigger` |
| ② **去重键** | 原型对 trigger id 做**内容哈希**（无时间桶概念） | `sha1(channel\|repo\|cause\|errorCode\|windowBucket)` | **主键＝原型内容哈希**；时间窗桶**降级为附加合并维度**（「同哈希同窗内合并」），**不得单独决定分卡**（P-2：schedule 先用 UTC 日桶，攒够 ≥50 条真实故障分布再校准）。**主键取值路径**：`dedupKey` 在扩展字段（`lastErrorCode` / `jobId`）合并**之后**才求值 ⇒ `env.dedupKey === contentHash(env)`；顶层 `lastErrorCode` 与 `payload.errorCode`、顶层 `jobId` 与 `payload.job` 必须落在**同一个**键上 | 字段 16 ＋ `src/dedup.js` 的 `contentHash` / `windowBucketFor` / `planMerge` ＋ `src/envelope.js` 的 `sanitizeEnvelope` |
| ③ **severity / labels / repo 缺失** | Trigger 无这三类字段 | v2 有 severity、labels、repo | **外挂 `ext`**（`severity` / `labels` / `repo` / `lastErrorCode`）：**物化器填、C3 消费**；core 不解释源端细节。**错误码只有一条路径**：`lastErrorCode = firstString(raw.lastErrorCode, raw.payload?.errorCode, raw.payload?.code)`，顶层与 payload 两种写法合并后再进内容哈希 | 字段 4、7、8、18 ＋ `src/envelope.js` 的 `buildTrigger` |
| ④ **threads[] 是一等公民数组** | `trigger.threads[]` 是数组 | v2 单值 `threadKey` | 改**数组语义** `threadKeys[]`，单值退化为长度 1；落 `trigger.threads[0].id`（＋ `.source`＝channel） | 字段 17 ＋ `src/envelope.js` 的 `sanitizeEnvelope` |

另外三条同时定死：

5. **`errorCode` 进内容哈希**：schedule 族的主键＝（来源·cause, repo, errorCode, jobKey）；换 errorCode 就是另一张卡。
6. **需求归属三级**（v2 §2.5 / P-1）：threadKey 命中已有卡 → 挂那条卡的需求；信封显式带 requirementId → 直接挂；判不出 → **不挂需求 + 挂 project + 标「待归需求」，绝不猜需求**。
7. **cause → 落列/角色**（v2 §2.4）：见 §3。
8. **comment 族只沿用、不新建**（v2 §2.4 / MUST-1）：`cause=comment` 必须沿用 threadKey 所在卡；**查不到该卡就 fail closed 抛错**，绝不新建 `column=null` 的孤儿卡。

## 3. cause → 落列与角色（v2 §2.4）

| cause | 落列 | 承接角色 | 说明 |
|---|---|---|---|
| schedule | 待开发 dev_ready | 研发 dev | 定时任务失败直接进开发 |
| issue | 待澄清 clarify | 产品 product | 新 issue 先澄清 |
| pr | 待评审 review | 研发 dev | PR 事件进评审 |
| webhook | 待澄清 clarify | 产品 product | |
| chat | 待澄清 clarify | 产品 product | |
| comment | 不新建卡 | — | 沿用该 thread 所在卡；**查不到该卡 → fail closed 抛错**（MUST-1，不新建孤儿卡） |

## 4. 去重与合并口径

- **单次事件族**（issue / pr / webhook / chat）：主键＝key(`${source}-${cause}`, repo, sourceRef)。投递实例 id（eventId）不进主键。
- **重复事件族**（schedule）：主键＝key(`${source}-schedule`, repo, errorCode, jobKey)；桶（UTC 日桶，探针类 15 分钟桶）只作**附加合并维度**，换桶不换卡。
- **合并规则**：同 `dedupKey` → 同一张卡，`occurrences` 累加；`payloadDigest` 变了才刷新正文（contentRefresh）；桶变了记 `windowChanged` 与 `mergeMode=new-window`。
- **主键取值路径**：`dedupKey` 在扩展字段合并之后求值，`env.dedupKey === contentHash(env)`；顶层 `lastErrorCode` 与 `payload.errorCode`、顶层 `jobId` 与 `payload.job` 归一到同一个键（MUST-2 / MUST-3）。
- **与 Studio 卡的键对齐**（MUST-4）：Studio 建的卡带的是 **`eventKey`**，不是 `dedupKey`。插件侧统一用 `cardKeyOf(card) = card?.eventKey ?? card?.dedupKey ?? null` 取键：`planCard` 找既有卡用 `cardKeyOf(card)`，`planMerge` 判「同卡」同样用 `cardKeyOf(card)`。只有 Studio 卡**带** `eventKey`（或 `dedupKey`）时才可能合并成功。

## 5. 用例对照（a2 验收条件）

| 验收条件 | 用例 | 文件 |
|---|---|---|
| U1 同 dedupKey 两次到达只 1 张卡 | 同 dedupKey 两次 → occurrences 2；换 errorCode → 2 张卡 | `test/dedup.test.mjs` |
| U2 同 dedupKey 同摘要只累加次数 | 同摘要 → contentRefresh false；换摘要 → contentRefresh true | `test/dedup.test.mjs` |
| U3 cause → 落列与角色 | 5 条 cause 逐条对上；换 cause 落列随之变 | `test/materialize.test.mjs` |
| U4 需求归属三级 | thread 命中 / 显式 / 判不出；伪造 threadKey 命中必须挂既有需求 | `test/materialize.test.mjs` |
| a1 映射表 | 19 行逐字段与实现比对（落点＋类别＋值） | `test/mapping.test.mjs` |
| a3 插件独立 | 只依赖 node:crypto；禁 dsh-studio / node:http(s) / node:net / DSH 内核 | `test/mapping.test.mjs` |
| MUST-1 comment 沿用 thread 所在卡 | 命中 → action=merge、cardId/column/role/requirementId 沿用、occurrences=2；未命中 → 抛错，不建孤儿卡 | `test/materialize.test.mjs` |
| MUST-2 主键取值路径 | `env.dedupKey === contentHash(env)`；顶层 lastErrorCode ≡ payload.errorCode；顶层 jobId ≡ payload.job；未 sanitize 的原始信封算出同一个键 | `test/dedup.test.mjs`、`test/envelope.test.mjs` |
| MUST-3 错误码单一路径 | 顶层 lastErrorCode 折进信封且 `ext.lastErrorCode` 同值；顶层与 payload 写法同键 | `test/envelope.test.mjs`、`test/dedup.test.mjs` |
| MUST-4 Studio 卡 eventKey ⇄ 插件 dedupKey | Studio 形状卡（带 eventKey）→ action=merge、cardId 命中、occurrences=2 | `test/dedup.test.mjs` |
| SHOULD-1 探针严重级封顶 | 探针＋severity p0/p1 → 一律 p3；非探针 p1 仍 p1 | `test/envelope.test.mjs` |

每条主口径都配一条负控（断言层面的负控），负控**是否有辨别力**再用变异验证单独证明，见 §7。

## 6. C1 阶段的取舍与留给 C2 的

- **卡 type 是 C1 推定**：设计稿未明写。取 schedule→`bug`、其余→`requirement`；C2 建卡前可改（改的是 `cardTypeFor`，不涉及映射表）。
- **`materializedBy` 取设计稿 §4.2 的口径值** `hub-event-materializer`（**不是**插件包名 `dsh-event-materializer`，两者是不同层的东西）。
- **判不出需求且没带 project 时 `planCard` 直接抛错**：P-1 要求「必须挂 project」，机器上就用 fail closed 兜住，不产出无归属的卡。
- **只做纯函数**：不写库、不建卡、不派单、不碰 dsh-studio 仓库代码；C2 才负责落库。
- 未决：无新增待拍板项（P-1 / P-2 / P-3 已由产品拍板）。

## 7. 负控的辨别力（变异验证）

测试里的「负控」断言若写得松，就是假绿。`test/negative-control.ps1` 逐个**故意改坏实现**，跑对应测试文件确认必须红，再改回确认必须绿：

| 变异 | 改坏的地方 | 破坏的口径 | 结果 |
|---|---|---|---|
| M1-U1 | 把时间窗桶混进 `contentHash` 的元组 | 裁定②「桶不得单独决定分卡」 | **红**（exit=1，fail=1） |
| M2-U2 | `contentRefresh` 恒为 true | U2「同 digest 只累加、不刷正文」 | **红**（exit=1，fail=2） |
| M3-U3 | `routeFor` 的落列写死成 clarify | U3「cause 改落列」 | **红**（exit=1，fail=3） |
| M4-U4 | 判不出需求时猜一个 `req-guessed` | P-1「绝不猜需求」 | **红**（exit=1，fail=2） |
| M5-MUST1 | comment 找既有卡改成按 dedupKey 查 | MUST-1「comment 沿用 thread 所在卡」 | **红**（exit=1，fail=1） |
| M6-MUST1 | 去掉「查不到 thread 所在卡就抛错」的 fail closed | MUST-1「不新建孤儿卡」 | **红**（exit=1，fail=1） |
| M7-MUST2 | `dedupKey` 改成在扩展字段合并**前**求值 | MUST-2「`env.dedupKey === contentHash(env)`」 | **红**（exit=1，fail=2） |
| M8-MUST3 | 错误码不再折进信封（丢掉顶层 `lastErrorCode`） | MUST-3「错误码单一路径」 | **红**（exit=1，fail=3） |
| M9-MUST4 | `planCard` 找既有卡只看 `card.dedupKey` | MUST-4「Studio 卡带的是 eventKey」 | **红**（exit=1，fail=1） |
| M10-MUST4 | `planMerge` 用 `card.dedupKey` 判同卡 | MUST-4「同卡判定用 cardKeyOf」 | **红**（exit=1，fail=1） |
| M11-SHOULD1 | 探针不再封顶 p3（透传 severity） | SHOULD-1「探针类恒 p3」 | **红**（exit=1，fail=1） |
| M12-MUST2 | 错误码去掉 payload 回落分支 | MUST-2「原始信封与规范化信封同键」 | **红**（exit=1，fail=1） |

十二次变异后源码均**逐字节还原**（`restored=True`），还原后全量复跑 `# pass 39 / # fail 0 / exit 0`。复跑命令：

```powershell
cd plugins/dsh-event-materializer
powershell -NoProfile -File test/negative-control.ps1
```

## 8. 原型源码复核状态（遗留）

- 本表与实现的**原型依据**是上游交接件记录的原型口径（Trigger 字段 `id / source / threads[] / actor / human / addressed / at / text / channel? / url? / meta`，`core/ids.ts` 的 `key()`＝`sha256(JSON.stringify(values)).hex.slice(0,32)`，同输入同 id），来源是本卡评论 c-fab40a 记录的架构师会话读码结论。
- **原型源码至今未复核**：原型仓 `deepseek-ai/dsh-superagent-prototype` 不在本机，`gh` 未登录且无 `GH_TOKEN`，取不到 `core/ids.ts`（2026-12-11 实测）。因此 `src/ids.js` 是按同一算法**重写**的一份，并用独立算出的常量（`sha256('["a","b"]')` 前 32 位）把它钉在测试里。
- 原型源码一旦可读，**必须复核**：`core/ids.ts` 的 `key()` 算法、`Trigger` 的字段清单与 `threads[]` 语义、`trigger.channel` 的确切含义。口径有变时，`docs/field-mapping.md` 与 `src/ids.js` 一并改，`test/mapping.test.mjs` 会立刻把漂移顶红。

## 9. 架构评审返工记录（2026-12-11）

首轮架构评审结论是 **changes_requested**，指出 4 条 MUST ＋ 1 条 SHOULD。本轮逐条修复，**每条配一条主测 ＋ 一条变异负控**（负控见 §7 的 M5–M11）：

| 编号 | 评审意见 | 本轮修复 | 落点 |
|---|---|---|---|
| MUST-1 | comment 族必须沿用 thread 所在卡；查不到就 fail closed，不许新建孤儿卡 | `planCard` 增加 reuse 分支：先按 threadKey 找既有卡，未命中直接抛错；命中则沿用 `cardId` / 落列 / 角色 / 需求归属，`occurrences` 累加 | `src/materialize.js` ＋ `test/materialize.test.mjs` |
| MUST-2 | 主键取值路径要唯一可自证：`env.dedupKey === contentHash(env)`，顶层与 payload 字段必须归一 | `dedupKey` 移到扩展字段合并**之后**求值；`lastErrorCode` / `jobId` 顶层与 payload 归一后才进哈希 | `src/envelope.js` ＋ `test/dedup.test.mjs` / `test/envelope.test.mjs` |
| MUST-3 | 错误码只能有一条路径 | `lastErrorCode = firstString(raw.lastErrorCode, raw.payload?.errorCode, raw.payload?.code)`，折进信封后再进哈希 | `src/envelope.js` ＋ `test/envelope.test.mjs` |
| MUST-4 | Studio 卡带的是 `eventKey`，插件侧键对齐后必须能合并 | `cardKeyOf(card) = card?.eventKey ?? card?.dedupKey ?? null`；`planCard` 找既有卡、`planMerge` 判同卡，统一走它 | `src/dedup.js` / `src/materialize.js` ＋ `test/dedup.test.mjs` |
| SHOULD-1 | 探针类事件严重级封顶 p3 | `severityFor` 把探针分支提到最前，恒返回 p3（探针自带 severity 也不升级） | `src/envelope.js` ＋ `test/envelope.test.mjs` |

证据：插件 `npm test` → `# tests 39 / # pass 39 / # fail 0`；`powershell -NoProfile -File test/negative-control.ps1` → 12 个变异全红 ＋ 末行 `RESTORE-BASELINE exit=0 pass=39 fail=0`；Studio 侧 `node --test tests/repo.test.mjs` → `# tests 81 / # pass 81 / # fail 0`。
