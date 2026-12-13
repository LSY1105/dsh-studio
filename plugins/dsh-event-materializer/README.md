# dsh-event-materializer

C1：**事件信封与去重纯函数**。把外部事件（GitHub / Gitee / GitLab / 飞书 / 定时任务）归一成 v2 的 19 字段信封，按内容哈希算去重主键，并算出「这张卡该落哪列、归哪条需求、严重级多少」。

**纯函数，零依赖，零副作用**：不联网、不写库、不碰 Studio / DSH 内核。落库与建卡是 C2 的事。

**目录说明**：本插件自成一体（自带 `package.json`、零依赖、不 import dsh-studio 任何模块），放在仓库顶层 `plugins/` 下。它只「借用」本仓库存放代码，与 dsh-studio 插件自身源码无耦合；要独立成仓时整目录搬走即可，代码不用改。

## 用法

```js
import { sanitizeEnvelope, buildTrigger, fingerprintOf, planCard } from './src/index.js'

const env = sanitizeEnvelope({
  schemaVersion: 1,
  eventId: 'github:owner/repo:issue:42',
  channel: 'github',
  repo: 'owner/repo',
  cause: 'issue',
  subject: 'channel:github repo:owner/repo cause:issue',
  labels: ['bug'],
  internalTags: [],
  actor: 'alice',
  title: '登录接口 500',
  payload: { number: 42 },
  sourceRef: 'https://github.com/owner/repo/issues/42',
  occurredAt: '2026-12-11T01:00:00.000Z',
  receivedAt: '2026-12-11T01:00:05.000Z',
  threadKey: 'github:owner/repo#42',
  attempt: 1
})

const { trigger, ext } = buildTrigger(env)   // 原型 Trigger ＋ 外挂字段
const plan = planCard({ env, cards: [] })    // 去重后的建卡计划（纯函数）
```

## 口径（详见 `docs/field-mapping.md`）

- **去重主键＝原型内容哈希**（`core/ids.ts` 的 `key()` 同口径），进 `trigger.id`；时间窗桶不进主键。
- **主键取值路径唯一**：信封扩展字段合并**之后**才求值，`env.dedupKey === contentHash(env)`；顶层 `lastErrorCode` 与 `payload.errorCode`、顶层 `jobId` 与 `payload.job` 归一到同一个键。
- **schedule 族**主键含 `errorCode` 与 `jobKey`；换 errorCode 就是另一张卡。
- **cause → 落列/角色**：schedule→待开发/研发，issue·webhook·chat→待澄清/产品，pr→待评审/研发，comment 不新建卡。
- **comment 只沿用、不新建**：按 threadKey 找既有卡沿用；**查不到就抛错**，不新建 `column=null` 的孤儿卡。
- **与 Studio 卡的键对齐**：Studio 卡带的是 `eventKey`，插件侧统一用 `cardKeyOf(card) = card?.eventKey ?? card?.dedupKey ?? null` 取键（找卡、判同卡都走它）。
- **需求归属三级**：thread 命中 > 信封显式 requirementId > 判不出（不挂需求＋挂 project＋标待归需求，绝不猜）。
- **severity 缺省 p2**；schedule 失败 p2，**探针类恒 p3**（探针自带 severity 也不升级）。
- **comment 复用＝逐字段沿用既有卡**（MUST-5）：复用分支的 `title` / `type` / `severity` / `payloadDigest` / `windowBucket` 一律取既有卡（缺字段才回落），`contentRefresh` **恒 false**（评论不重写主帖正文），新严重级只进 `merge.proposedSeverity`。
- **空串不遮蔽 payload 回落**（MUST-6）：`errorCodeOf` / `jobKeyOf` 只认非空字符串、跳过 `''` ⇒ 原始信封算出的主键 ≡ `sanitizeEnvelope` 后的 `dedupKey`。
- **复用不盖幂等键**（MUST-7）：comment 复用既有卡时 `card.eventKey` **保持既有卡的键不变**（既有卡没带键就留空，绝不把评论自己的主键盖上去）；评论自身的键走 `card.lastEnvelopeRef`。盖掉的后果是主帖后续事件找不到这张卡 → 重复建卡（违反 p7 a2 U1）。
- **复用以被复用卡为准**（MUST-8）：comment 复用分支的 `project` 与需求归属都取**被复用卡**的值，不许被评论信封的 `project`／thread 索引改写；两者指向不同卡时显式失败（不猜归属）。
- **C1 判不了的四件事**（SHOULD-2～5，详见 `docs/field-mapping.md` §6.1）：调用方自带 `dedupKey` 一律重算不透传、复用时按 `cardId` 更新（`column` 可能为 null）、长度上限与截断归 C2（截断不得回写 `payloadDigest`）——这三条归 C2；**comment 重复投递幂等（`eventId`）已核实不由 C2 承担**（C2 的幂等键只有 `eventKey` 一把，无 `eventId`/`lastEnvelopeRef` 入口），执行方待架构师/产品裁定，见 `docs/field-mapping.md` §6.2。

## 自测

```bash
cd plugins/dsh-event-materializer
npm test          # node --test，4 个测试文件（dedup / envelope / materialize / mapping）
```

覆盖：U1 去重只 1 张卡、U2 合并不刷正文、U3 cause→落列/角色、U4 需求归属三级、架构评审三轮返工的 MUST-1～MUST-8 ＋ SHOULD-1，以及映射表自洽、插件独立性扫描（当前 46 条）。每条主口径都配一条负控。

### 负控复核（变异验证）

测试里的「负控」断言是否真能咬住，实现本身也要能证明。`test/negative-control.ps1` 逐个故意改坏实现，跑对应测试文件确认**必须红**，改回后再跑一遍确认**必须绿**：

```powershell
cd plugins/dsh-event-materializer
powershell -NoProfile -File test/negative-control.ps1
```

十九个变异各自破坏一条已拍板的口径（桶混进主键 / 正文永远刷新 / cause 落列写死 / 判不出也猜需求 / comment 找错卡 / 去掉 fail closed / 主键求值提前 / 错误码不折进信封 / 找卡不认 eventKey / 判同卡不认 eventKey / 探针不封顶 / 错误码丢掉 payload 回落 / 复用分支 title 改回取本信封 / comment 的 contentRefresh 恒 true / errorCodeOf 改回 `??` / jobKeyOf 改回 `??`）， / 复用分支把评论主键盖回 eventKey / 复用分支 project 改回信封优先 / 需求归属改回 threadIndex 优先任何一个不红就说明对应测试没有辨别力。脚本 ASCII-only：Windows PowerShell 5.1 会把无 BOM 的 UTF-8 当 ANSI 读。

## 已知遗留

- **原型源码已复核（2026-12-12）**：原型仓 `deepseek-ai/dsh-superagent-prototype` 当天可读（`gh api` 200），逐项对照结果：① `core/ids.ts` 的 `key()`（`sha256(JSON.stringify(values)).hex.slice(0,32)`）与本插件 `src/ids.js` **逐字同算法**；② `Trigger` 字段清单一致（`id/source/threads[]/actor/human/addressed?/at/text/channel?/url?/meta`），severity/labels/repo 外挂到 `ext` 的判断成立；③ `threads[]` 是数组且 `threads[0]` 为主线程；④ `trigger.channel` 是 `ChannelRef {source, thread, address}`（原型注释：write-only address on a thread）⇒ 「来源渠道走 `trigger.source`、回复地址走 `trigger.channel`」**不是同名字段两套语义**；⑤ `human` / `addressed` 由 C1 尽力填但不在 v2 的 19 字段信封内、不进主键；⑥ 原型 `threadKey` 格式是 `source:id`，C1 当不透明串透传、不自己重算。若原型仓再变，`docs/field-mapping.md` 与 `src/ids.js` 一并改，`test/mapping.test.mjs` 会立刻把漂移顶红。
