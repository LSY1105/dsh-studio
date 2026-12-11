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

## 自测

```bash
cd plugins/dsh-event-materializer
npm test          # node --test，4 个测试文件（dedup / envelope / materialize / mapping）
```

覆盖：U1 去重只 1 张卡、U2 合并不刷正文、U3 cause→落列/角色、U4 需求归属三级、架构评审返工的 MUST-1～MUST-4 ＋ SHOULD-1，以及映射表自洽、插件独立性扫描（当前 39 条）。每条主口径都配一条负控。

### 负控复核（变异验证）

测试里的「负控」断言是否真能咬住，实现本身也要能证明。`test/negative-control.ps1` 逐个故意改坏实现，跑对应测试文件确认**必须红**，改回后再跑一遍确认**必须绿**：

```powershell
cd plugins/dsh-event-materializer
powershell -NoProfile -File test/negative-control.ps1
```

十二个变异各自破坏一条已拍板的口径（桶混进主键 / 正文永远刷新 / cause 落列写死 / 判不出也猜需求 / comment 找错卡 / 去掉 fail closed / 主键求值提前 / 错误码不折进信封 / 找卡不认 eventKey / 判同卡不认 eventKey / 探针不封顶 / 错误码丢掉 payload 回落），任何一个不红就说明对应测试没有辨别力。脚本 ASCII-only：Windows PowerShell 5.1 会把无 BOM 的 UTF-8 当 ANSI 读。

## 已知遗留

- **原型源码仍未复核**：原型仓 `deepseek-ai/dsh-superagent-prototype` 不在本机（`gh` 未登录、无 `GH_TOKEN`，取不到 `core/ids.ts`）。本插件的 `key()` 按上游交接件记录的原型口径重写（`sha256(JSON.stringify(values)).hex.slice(0,32)`，同输入同 id），并用独立算出的常量把它钉在测试里；原型源码一旦可读，**必须复核 `core/ids.ts` 的 `key()` 与 `Trigger` 字段表**，若口径有变，映射表与 `src/ids.js` 一并改。
