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
| 16 | dedupKey | trigger.id | 映射 | **去重主键＝原型内容哈希**，见 §4；**调用方自带 dedupKey 一律重算、不透传**（SHOULD-3，见 §6.1） | —（已迁入原生字段） |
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
9. **comment 复用＝逐字段沿用既有卡，不是用评论改写它**（架构评审 round2 / MUST-5）：复用分支返回的 `card` 的 `title` / `type` / `severity` / `payloadDigest` / `windowBucket` 一律取既有卡（既有卡缺哪个字段才回落推导值）；`mergeIntoThreadCard` 的 `contentRefresh` 对 comment 族**恒 false**（评论正文不重写主帖正文）；新算出的严重级只放 `merge.proposedSeverity` 供 C2 决定是否升级，**不直接覆盖既有卡**；`card.lastEnvelopeRef = env.eventId` 留最近一次信封引用。**非 comment 族的同键合并不受此条约束**（那条路径用新信封刷新 title/payloadDigest 是预期行为）。
10. **错误码/作业键的取值语义与 `firstString` 一致：只认非空字符串、跳过 `''`**（架构评审 round2 / MUST-6）：`errorCodeOf` / `jobKeyOf` 逐个候选「非空字符串才取值」，**空串不再遮蔽 payload 回落** ⇒ 原始信封（生产者最常见的 `lastErrorCode: ''` / `jobId: ''` 形状）算出的主键 ≡ `sanitizeEnvelope` 后的 `dedupKey`。`isProbeEvent` 读错误码也统一走 `errorCodeOf(env)`。

11. **复用不得盖掉幂等键**（架构评审 round3 / MUST-7）：comment 复用既有卡时，`card.eventKey` **保持既有卡的键不变**（既有卡没带 `eventKey`/`dedupKey` 就留空，绝不拿评论自己的主键去补）；评论自身的键走 `card.lastEnvelopeRef`。`eventKey` 是 C2 的幂等键（定稿稿 §2.5）⇒ 一旦被盖成评论主键，主帖的后续事件就找不到这张卡 ⇒ 重复建卡，违反 p7 a2 U1「同键只 1 张卡」。
12. **复用分支的归属以被复用卡为准**（架构评审 round3 / MUST-8）：① `card.project` 取 `existing.project`（既有卡没有就留空），评论信封自带的 `project` 不许改写主帖卡归属（`project` 没有 `proposedSeverity` 那样的建议通道）；② 需求归属判定里 **`threadCard`（被复用的卡）排在 `threadIndex` 之前**——被复用的卡才是归属权威，thread 索引只是线索；两者指向不同卡时**显式失败**（`cardId='t-main'` 却 `requirementId='req-OTHER'` 这种自相矛盾不产出）。非 reuse 族 `ctx.threadCard` 恒为 null ⇒ 这两条对其它族零影响。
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
- **comment 族的合并是「沿用」不是「改写」**（MUST-5）：复用分支 `card.title/type/severity/payloadDigest/windowBucket` 逐字段取既有卡（既有卡缺字段才回落推导值），`merge.contentRefresh` **恒 false**（评论摘要变化只记 `merge.digestChanged=true`，不重写主帖正文），新算出的严重级只进 `merge.proposedSeverity`。非 comment 族仍按上条「digest 变了才刷新正文」。
- **主键取值路径**：`dedupKey` 在扩展字段合并之后求值，`env.dedupKey === contentHash(env)`；顶层 `lastErrorCode` 与 `payload.errorCode`、顶层 `jobId` 与 `payload.job` 归一到同一个键（MUST-2 / MUST-3）。
- **空串不许遮蔽 payload 回落**（MUST-6）：`errorCodeOf` / `jobKeyOf` 与 `firstString` 同语义——只认非空字符串、跳过 `''`。所以「顶层 `lastErrorCode: ''` + payload 带 errorCode」「顶层 `jobId: ''` + payload 带 job」「压根不写顶层字段」三种写法算出**同一个主键**，且与 `sanitizeEnvelope` 后的 `dedupKey` 一致（生产者把字段初始化成 `''` 是最常见形状，这条不成立就会幂等 miss → 重复建卡）。
- **与 Studio 卡的键对齐**（MUST-4）：Studio 建的卡带的是 **`eventKey`**，不是 `dedupKey`。插件侧统一用 `cardKeyOf(card) = card?.eventKey ?? card?.dedupKey ?? null` 取键：`planCard` 找既有卡用 `cardKeyOf(card)`，`planMerge` 判「同卡」同样用 `cardKeyOf(card)`。只有 Studio 卡**带** `eventKey`（或 `dedupKey`）时才可能合并成功。

- **复用不盖幂等键**（MUST-7）：comment 复用分支 `card.eventKey = cardKeyOf(existing)`，**没有键就是 null，不猜不补**；评论自身的键走 `card.lastEnvelopeRef`（C2 判 comment 幂等只能用 `lastEnvelopeRef`，不能用 `eventKey`）。
- **复用分支的归属以被复用卡为准**（MUST-8）：`card.project = reuse ? (existing.project ?? null) : (env.project ?? null)`；需求归属判定中 `threadCard` 优先于 `threadIndex`，两者指向不同卡时 fail closed。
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
| MUST-5 comment 复用逐字段沿用既有卡 | 既有卡 title/type/severity/payloadDigest 一律沿用；`merge.contentRefresh` 恒 false；新严重级只进 `merge.proposedSeverity`；`card.lastEnvelopeRef`＝本信封 eventId；既有卡缺字段才回落推导值 | `test/materialize.test.mjs` |
| MUST-6 空串不遮蔽 payload 回落 | 顶层 `lastErrorCode:''` / `jobId:''` ⇒ 回落 payload 且 ≡ `sanitizeEnvelope` 后的 `dedupKey`；换 job 必须换键 | `test/dedup.test.mjs` |

每条主口径都配一条负控（断言层面的负控），负控**是否有辨别力**再用变异验证单独证明，见 §7。

| MUST-7 复用不得盖掉幂等键 | 既有卡无 `eventKey`/`dedupKey` ⇒ `card.eventKey` 为 null 且 ≠ 评论主键；`card.lastEnvelopeRef`＝本信封 eventId | `test/materialize.test.mjs`（MUST-7①） |
| MUST-8 复用分支归属以被复用卡为准 | 评论信封带别的 `project` ⇒ 主帖卡 `project` 不变；thread 索引指向别的卡 ⇒ 归属仍取被复用卡的 `requirementId`，冲突时显式失败 | `test/materialize.test.mjs`（MUST-8①②） |
## 6. C1 阶段的取舍与留给 C2 的

- **卡 type 是 C1 推定**：设计稿未明写。取 schedule→`bug`、其余→`requirement`；C2 建卡前可改（改的是 `cardTypeFor`，不涉及映射表）。
- **`materializedBy` 取设计稿 §4.2 的口径值** `hub-event-materializer`（**不是**插件包名 `dsh-event-materializer`，两者是不同层的东西）。
- **判不出需求且没带 project 时 `planCard` 直接抛错**：P-1 要求「必须挂 project」，机器上就用 fail closed 兜住，不产出无归属的卡。
- **只做纯函数**：不写库、不建卡、不派单、不碰 dsh-studio 仓库代码；C2 才负责落库。
- 未决：无新增待拍板项（P-1 / P-2 / P-3 已由产品拍板）。

### 6.1 C2 交接契约（SHOULD-2～SHOULD-5，架构评审 round2 要求落文档）

C1 只产出**纯函数**与**去重计划**；下面四条 C1 判不了、也不猜。前三条是 **C2（Studio 侧幂等建卡）必须接着做的口径**；**SHOULD-2 的执行方已于 2026-12-13 更正为「不由 C2 承担」**（C2 幂等键只有 `eventKey` 一把），归属待架构师/产品裁定，见 §6.2：

| 编号 | 问题 | C1 的现状 | C2 必须怎么做 |
|---|---|---|---|
| SHOULD-2 | **comment 重复投递不幂等**：同一条评论投递两次 ⇒ `occurrences` 1→2 | C1 刻意不比较 comment 的 eventId（卡上没有「已见 eventId 集合」），**判重做不到**，只保证**不新建卡** | **≠ C2 做**（2026-12-13 已核实 C2 无此入口，见 §6.2）：C2 的幂等键**只有 `eventKey` 一把**，没有 `eventId` / `lastEnvelopeRef` 入口；且 MUST-7 修好后 comment 复用分支的 `card.eventKey` 刻意保持既有卡的键（无键即 `null`）⇒ **评论自身没有可用的幂等键**。执行方**待架构师/产品裁定**（(a) 归 C3 物化器 / (b) 给 C2 加第二把键 / (c) 明确不在本次范围，见 §6.2）。在此之前 C1 的产出不变：评论键走 `card.lastEnvelopeRef`，`occurrences` 只能当「到达次数」读，不能当「唯一评论数」 |
| SHOULD-3 | **调用方自带 `dedupKey` 被静默重算** | `sanitizeEnvelope` 无条件 `envelope.dedupKey = contentHash(envelope)`；而 `fingerprintOf` 仍是 `env?.dedupKey ?? contentHash(env)` ⇒「sanitize 后重算、原始信封透传」两套行为并存 | **口径写死：调用方自带 `dedupKey` 一律重算、不透传**（`src/envelope.js` 里 `envelope.dedupKey = contentHash(envelope)`）。C2 若要认调用方的键，必须自己重算同一份内容哈希，不得直接采信 `env.dedupKey`；跨进程对账按同一算法重算 |
| SHOULD-4 | **comment 复用可能返回 `column=null`** | 既有卡没有 `column` 字段时，reuse 分支的 `card.column` 就是 `null`（`action` 仍是 `merge`） | **C2 只能按 `cardId` 更新既有卡**，不得把 `column=null` 当成「建卡列」去建新卡；`column` 缺失时按 C2 自己的列映射兜底，并建议 C2 在卡上补 `columnSource:'existing'|'route'` 标来源 |
| SHOULD-5 | **没有长度上限** | 20 万字符的 `title`/`payload` 原样通过（C1 不截断是对的：截断会改内容哈希） | **长度上限与截断归 C2**：C2 落库/展示时截断（截断只影响展示层，**不得回写 `payloadDigest`**，否则幂等主键会漂）；信封与 payloadDigest 保持原样 |

> **MUST-7 补充（SHOULD-2 相关）**：comment 的幂等键**只能取 `card.lastEnvelopeRef`**（本信封 `eventId`），**不得用 `card.eventKey`**——`eventKey` 在复用分支保持既有卡的键不变，语义是「这张卡对应哪个事件主键」，不是「这条评论的键」。（该键**由谁消费**＝跨卡归属问题，见 §6.2）

> 另有 SHOULD-6（定稿稿 §2.3 的 severity 原文与裁定 P-3 不同步）属产品侧文档口径，不在 C1 返工范围，已 @产品经理 补写。

### 6.2 跨卡归属更正（2026-12-13 取证）—— SHOULD-2 不由 C2 承担，未决 #1 的责任方是 C3

**取证对象**：C2 的实现不在 main、也不在本机任何 worktree，在 fork 分支 `task/DEV-002-7643f8ad` = `4324dba`（C2 卡 t-7643f8ad 已完成、评审 approved、自动验收通过）。

| 核对 | 命令 | 结果 |
|---|---|---|
| C2 改动面 | `git diff --stat c384cb6..4324dba` | 6 文件：`AGENTS.md` / `index.js` / `package.json` / `src/host/event-key.js`（+33）/ `src/host/tools.js` / `tests/event-key.test.mjs`（+173） |
| C2 是否含 severity / eventId / lastEnvelopeRef / proposedSeverity | `git diff c384cb6..4324dba -- index.js src/host/tools.js src/host/event-key.js` 内 grep `severity\|eventId\|lastEnvelopeRef\|proposedSeverity`（忽略大小写） | **命中 0 处** |
| C2 幂等模块的键 | `git show 4324dba:src/host/event-key.js` 内 grep `eventId\|lastEnvelopeRef` | **命中 0 处**；该模块只有 `eventKey`（`sanitizeEventKey` / `findTaskByEventKey`） |

**结论一（未决 #1 收口并改写责任方）**：C2 结构上**没有任何 severity 通道**——它只认 `eventKey`，既不读 C1 输出的 `card.severity`，也没有 `proposedSeverity` 的落点。因此「proposedSeverity 只升不降」这件事**问错了对象**：覆盖风险只可能发生在 **C3（消费 C1 输出的那一棒）**。
⇒ **C3 交接契约强制条款（改写后）**：C3 消费 C1 的 `merge.proposedSeverity` 时**只升不降、不得直接覆盖 `card.severity`**；C2 无需承担此项。C1 侧该通道由 MUST-5 保证（主帖 `card.severity` 不被覆盖，新算严重级只进 `merge.proposedSeverity`）。

**结论二（SHOULD-2 的执行方归属被证伪 → 目前无实现方）**：§6.1 原写「comment 族幂等由 C2 按 `eventId` 负责」——与实现不符：C2 没有 `eventId` / `lastEnvelopeRef` 入口，只有 `eventKey` 一把键；而 MUST-7 修好后 comment 复用分支的 `card.eventKey` 刻意保持既有卡的键（无键即 `null`），**评论自身没有可用的幂等键**（`card.lastEnvelopeRef` 是 C1 产出的字段，C2 不消费它）。⇒ **「评论重复投递幂等」当前没有任何实现方**：C2 无键可判重；能拿到 thread 上下文与 `card.lastEnvelopeRef` 的只有 C3 物化器。

三条出路，**待架构师/产品裁定**（C1 不自推跨卡口径）：

| 出路 | 内容 | 代价 |
|---|---|---|
| (a) 归 C3 | C3 在物化时按 `card.lastEnvelopeRef` 维护已见事件集合，命中即 `action='duplicate'` 且 `occurrences` 不增（与 §6.1 SHOULD-2 原意一致，只是执行方由 C2 改为 C3） | 无接口改动；C3 需多一张集合表 |
| (b) 给 C2 加第二把键 | `lastEnvelopeRef`/`eventId` 独立于 `eventKey` 落库与查重 | 改 C2 已通过验收的接口面，代价大 |
| (c) 明确不在本次范围 | 评论幂等暂不实现，`occurrences` 只当「到达次数」读 | 需产品接受「评论数会虚增」 |

**在此之前的 C1 产出保持不变**：评论键走 `card.lastEnvelopeRef`（**不得用 `card.eventKey`**），`occurrences` 只能当「到达次数」读，不能当「唯一评论数」。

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
| M13-MUST5 | comment 复用分支的 `title` 改回取本信封 | MUST-5「复用＝逐字段沿用既有卡」 | **红**（exit=1，fail=1） |
| M14-MUST5 | comment 族的 `contentRefresh` 改成恒 true | MUST-5「comment 复用恒不刷正文」 | **红**（exit=1，fail=1） |
| M15-MUST6 | `errorCodeOf` 改回 `??` 判空（顶层空串遮蔽回落） | MUST-6「空串不遮蔽 payload 回落」 | **红**（exit=1，fail=1） |
| M16-MUST6 | `jobKeyOf` 改回 `??` 判空 | MUST-6「原始信封与 sanitize 后同键」 | **红**（exit=1，fail=1） |
| M17-MUST7 | 复用分支的 `eventKey` 改回 `?? fingerprint.dedupKey`（把评论主键盖到主帖卡上） | MUST-7「复用不得盖掉幂等键」 | **红**（exit=1，fail=1） |
| M18-MUST8 | 复用分支的 `project` 改回「信封优先」 | MUST-8「项目归属以被复用卡为准」 | **红**（exit=1，fail=1） |
| M19-MUST8 | 需求归属判定改回 `threadIndex` 优先于 `threadCard` | MUST-8「归属以被复用卡为准」 | **红**（exit=1，fail=2） |

十六次变异后源码均**逐字节还原**（`restored=True`），还原后全量复跑 `# pass 43 / # fail 0 / exit 0`。复跑命令：

```powershell
cd plugins/dsh-event-materializer
powershell -NoProfile -File test/negative-control.ps1
```

## 8. 原型源码复核状态（遗留）

- 本表与实现的**原型依据**是上游交接件记录的原型口径（Trigger 字段 `id / source / threads[] / actor / human / addressed / at / text / channel? / url? / meta`，`core/ids.ts` 的 `key()`＝`sha256(JSON.stringify(values)).hex.slice(0,32)`，同输入同 id），来源是本卡评论 c-fab40a 记录的架构师会话读码结论。
- **原型源码已于 2026-12-12 复核通过**（`gh` 已登录，`gh api repos/deepseek-ai/dsh-superagent-prototype` 200，public/main）。逐项对照结果：
  1. **`core/ids.ts` 的 `key()` 与 `src/ids.js` 逐字同算法**：原型 `createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0, 32)` ≡ 本插件 `key(...values)`（同输入同 id、同 32 位十六进制前缀）⇒ §1 字段 16「去重主键＝原型内容哈希」得到源码印证。
  2. **`Trigger` 字段清单与本表一致**（`src/core/model.ts`）：`id / source / threads[] / actor / human / addressed? / at / text / channel? / url? / meta` ⇒ 裁定③「severity / labels / repo 外挂到 ext」成立（Trigger 确实没有这三类字段）。
  3. **`threads[]` 是一等公民数组**：`threads: ThreadRef[]`，`ThreadRef = { source, id }`，原型注释明确「`threads[0]` 是承载评估的主线程」⇒ §2 ④ 的数组语义与「落 `threads[0].id` ＋ `.source`＝channel」得到印证。
  4. **`trigger.channel` 确为「回复/写地址」**：`ChannelRef = { source, thread, address }`，原型注释是「*Write-only address on a thread*；地址格式归来源方管」⇒ §2 ①「来源渠道走 `trigger.source`、回复地址走 `trigger.channel`」**不是同名字段两套语义**，处置得到源码印证（本插件 `buildTrigger` 正是按 `{source, thread, address}` 三段填 `trigger.channel`）。
  5. **两个 prototype 字段由 C1 尽力填、不进 19 字段信封**：`human`（`buildTrigger` 取 `env.human ?? env.payload?.actorType === 'user'`）、`addressed`（`'mention' | 'direct'`，只在上游显式给出时填）——它们在 v2 的 19 字段里没有来源字段，故只出现在信封的**可选扩展**（`src/envelope.js` 的 `human` / `addressed`），不进主键。
  6. **原型的 `threadKey` 格式是 `source:id`**（`model.ts` 的 `threadKey = (ref) => `${ref.source}:${ref.id}``），但那属于来源适配器的推导规则；C1 把 `threadKey` 当**不透明串**透传（只要求 `threads[0].id` 命中同一条卡），不自己重算 ⇒ 与原型不冲突。
- **残留风险**：原型仓随时可能变动；若 `core/ids.ts` 的 `key()` 或 `Trigger` 字段清单再变，`docs/field-mapping.md` 与 `src/ids.js` 一并改，`test/mapping.test.mjs` 会立刻把漂移顶红（映射表 19 行与实现逐字段比对，文档改了实现没改必红）。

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

## 10. 架构评审 round 2 返工记录（2026-12-12）

第二轮架构评审结论仍是 **changes_requested**，但首轮 4 条 MUST ＋ SHOULD-1 已全部确认落地；本轮只剩 2 条 MUST。本轮**只改两处**，不动 19 字段信封结构、不动映射表 19 行、不动非 comment 族的同键合并、不碰 dsh-studio 既有代码：

| 编号 | 评审意见 | 本轮修复 | 落点 |
|---|---|---|---|
| MUST-5 | comment 复用分支用评论覆盖既有卡的 title/type/severity/payloadDigest，且 `contentRefresh=true` | 复用分支**逐字段取既有卡**（`existing.title ?? env.title` / `existing.type ?? cardTypeFor(env)` / `existing.severity ?? severity` / `existing.payloadDigest ?? fingerprint.payloadDigest` / `existing.windowBucket ?? fingerprint.windowBucket`，既有卡缺字段才回落推导值）；`mergeIntoThreadCard` 的 `contentRefresh` 对 comment 族**恒 false**；新算出的严重级只进 `merge.proposedSeverity`，**不直接覆盖既有卡**；card 补 `lastEnvelopeRef = env.eventId` 留最近一次信封引用 | `src/materialize.js` ＋ `test/materialize.test.mjs`（MUST-5①②） |
| MUST-6 | `errorCodeOf` / `jobKeyOf` 用 `??` 判空，顶层空串遮蔽 payload 回落 ⇒ 原始信封主键 ≠ sanitize 后主键 | 两函数改成与 `firstString` 同语义：**只认非空字符串、跳过 `''`**；`isProbeEvent` 读错误码统一走 `errorCodeOf(env)` | `src/dedup.js` ＋ `test/dedup.test.mjs`（MUST-6①②） |

SHOULD-2～SHOULD-5 不靠代码实现，已落 **§6.1 C2 交接契约**（写清归属与边界）。SHOULD-6 属产品侧文档口径，已 @产品经理。

证据（2026-12-12 实跑，原文数字）：

```
node --test test/dedup.test.mjs test/envelope.test.mjs test/materialize.test.mjs test/mapping.test.mjs
# tests 43
# pass 43
# fail 0
# exit 0

powershell -NoProfile -ExecutionPolicy Bypass -File test/negative-control.ps1
... M1–M16 全部 RED-OK | restored=True
RESTORE-BASELINE exit=0 pass=43 fail=0
RESULT PASS (16 mutations red, baseline green)
```

首轮 39 条 ＋ 本轮 4 条主测（MUST-5①②、MUST-6①②）＝ 43 条；新增 4 条变异 M13–M16 见 §7。

## 11. 架构评审 round 3 返工记录（2026-12-13）

第三轮架构复评（对 commit `843c093`）结论仍是 **changes_requested**：MUST-5 / MUST-6 **已通过，未重做**；p2 零依赖**不阻塞**；本轮只剩 **MUST-7 / MUST-8** 两条（未勾清单 c13-6ced / c14-bc88）。本轮**只改两处文件**（`src/materialize.js` ＋ 两个测试文件）＋ 本文档，**不动** 19 字段信封结构、不动映射表 19 行、不动非 comment 族的同键合并语义、不碰 dsh-studio 既有代码：

| 编号 | 评审意见 | 本轮修复 | 落点 |
|---|---|---|---|
| MUST-7 | comment 复用分支把评论自己的主键盖到主帖卡的 `eventKey` 上 ⇒ 主帖后续事件找不到这张卡 ⇒ 重复建卡（违反 p7 a2 U1） | 复用分支的 `eventKey` 改为**保持既有卡的键不变**（`cardKeyOf(existing)`，没有键就是 null，**不猜不补**）；评论自身的键走 `card.lastEnvelopeRef` | `src/materialize.js`（MUST-7）＋ `test/materialize.test.mjs`（MUST-7①） |
| MUST-8 | ① 复用分支的 `project` 取信封的值，改写主帖卡归属；② 需求归属判定里 `threadIndex` 优先于被复用的卡，产出 `cardId='t-main'` 却 `requirementId='req-OTHER'` 的自相矛盾 | ① `project` 改为**以被复用卡为准**（`reuse ? (existing.project ?? null) : (env.project ?? null)`）；② 需求归属判定把 **`threadCard` 提到 `threadIndex` 之前**，两者指向不同卡时 **fail closed**（显式抛错，不猜归属） | `src/materialize.js`（MUST-8①②）＋ `test/materialize.test.mjs`（MUST-8①②） |

新增 3 条主测（MUST-7①、MUST-8①、MUST-8②）＋ 3 条变异负控（M17/M18/M19，见 §7）。MUST-8 的两处按评审给的「或」方案**两者都做**：排序为主（被复用的卡才是归属权威）＋ 一致性校验 fail closed。

证据（2026-12-13 实跑，原文数字）：

```
node --test test/dedup.test.mjs test/envelope.test.mjs test/materialize.test.mjs test/mapping.test.mjs
# tests 46
# pass 46
# fail 0

powershell -NoProfile -ExecutionPolicy Bypass -File test/negative-control.ps1
... M1–M19 全部 RED-OK | restored=True
RESTORE-BASELINE exit=0 pass=46 fail=0
RESULT PASS (19 mutations red, baseline green)
```

dsh-studio 侧回归的归因：共享工作树里 `node --test tests/repo.test.mjs` 报 **81 tests / 77 pass / 4 fail**，失败的 4 条（domain 层位置、2000 行棘轮、AGENTS.md 模块清单、`index.js` 可 import）全部指向**同工作树里 p5 watchdog 卡尚未提交的改动**（`index.js` / `src/host/*` / 新增 watchdog 模块未登记进 AGENTS.md），与本卡插件改动无关。取证：干净基线 worktree（`843c093`）→ `# tests 81 / # pass 81 / # fail 0`；把本卡插件 diff apply 到该基线后仍 `# pass 81 / # fail 0` ⇒ **插件改动不回归 dsh-studio**。

首轮 39 条 ＋ round2 4 条（MUST-5①②、MUST-6①②）＋ 本轮 3 条（MUST-7①、MUST-8①②）＝ **46 条**；变异由 16 条增至 **19 条**（M17–M19 见 §7）。
