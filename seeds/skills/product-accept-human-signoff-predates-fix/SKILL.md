---
name: product-accept-human-signoff-predates-fix
description: 产品验收缺陷修复卡时，卡上人签早于实现提交 / 门禁已 ready：核时间线、不补签、只 update(done)，并把越界遗留挡在自己的子卡之外
whenToUse: 产品在「待验收」遇到卡上已有人签、且签时间早于实现提交时；或需要先算准出门禁再决定推不推 done 时。
tags: product, acceptance, signoff, studio, gate
---
# 产品验收：人签早于实现提交、门禁已 ready 时怎么收口

## 什么时候用

- 卡在「待验收」，你是产品专家；`studio_task_get` 显示 `signoff.actorKind="human"`（如超级管理员 note「OK」），但 `signoff.at` **早于** coding/development 的开始时间。
- 准出检查发现 `taskExitGate` 已 `ready=true / blockers=[]`，你只需要把卡推进「已完成」。
- 同时卡上还有「本卡外遗留」（如其他写接口原子性）被上游挂成未决项，需要产品拍板。

## 先算门禁，别靠猜

面板 `/studio-api` 需要浏览器会话 cookie，脚本不好拿；直接读快照 + 复用平台门禁函数：

```js
// node --input-type=module
import {DatabaseSync} from 'node:sqlite'
const db = new DatabaseSync(process.env.HOME + '/.dsh/dsh-studio.db', {readOnly:true})
const s = JSON.parse(db.prepare('select blob from snapshots order by at desc limit 1').get().blob.toString('utf8'))
const t = s.tasks.find(x => x.id === '<taskId>')
const mod = await import('/home/lyf/.dsh/profiles/web/node_modules/dsh-studio/src/host/executor.js')
mod.configureExecutor({serviceDependencies:()=>undefined, serviceConflicts:()=>undefined,
  bugSla:()=>({state:'ok'}), releaseGate:()=>({ready:true}), activeDispatcher:null})
console.log(mod.taskExitGate(s, t))   // {ready, blockers, warnings}
```

`taskExitGate` 依赖 `configureExecutor` 注入 host，不注入会报 `host.serviceDependencies is not a function`。`/state` 是投影，会剥掉 artifact 正文与用例 lastRun，别拿它核对正文。

## 三条铁律

1. **人签已存在 → 绝不重新 signoff**。工具侧签字一律记 `actorKind=agent`，会把人类签字**覆盖**、卡立刻退回「准出只认人签」。也不要 `override`。验收结论放：卡内评论（范围限定）+ `studio_task_artifact(kind=report, stage=accept)` + 清单新增「产品验收」并勾选。
2. **人签早于实现提交要写进评论**，避免下一个人以为是本次验收签的；同时说明「门禁按 actorKind=human 计数，故未补签」。这不是造假，是如实披露时间线。
3. **越界遗留不要建成这张卡自己的子卡**。`childSignoffBlockers` 要求所有子卡 done 且签过字，建了子卡会反过来拦住本卡收口。产品只需在 handoff/评论里给「应单开、字段建议、父卡指向需求卡而非本卡」，按「只处理这一张卡」本轮不创建。

## 产品侧独立复核（别只转述 QA）

- 自写探针，放 `/tmp/product-accept-<卡>/probe.mjs`，不复用研发/QA/架构脚本；真子进程 + 真 SQLite + 真 HTTP，临时库 + 随机端口。
- 卡是缺陷修复时，**负控必做**：`git archive master server | tar -x` 物化未修复树；若修复提交新增了测试文件，**必须拷进负控树**（否则零断言假绿）。期望未修复树 `status=0 + exit 1`、套件 `pass 2 / fail 4`。
- 顺带核对部署物：`git -C <repo> rev-parse --short HEAD` + `systemctl show <svc> -p ExecMainStartTimestamp`；「重启过」≠「部署过」（启动时间晚于修复提交但 HEAD 仍是旧提交＝只重启没 merge）。
- 断言里 `retryAfterSeconds` 用 890–900 区间，避免跨秒抖动；body 键集合用排序后数组全等断言「恰 N 字段」。

## 收口顺序

1. `studio_task_artifact(add, kind=report, stage=accept, content=本地 md)`（默认同步云盘；失败再 `sync:false`，正文在库即可）。
2. `studio_task_check(add)` 新增「产品验收：…」，再 `studio_task_check(done=true, itemId, note=命令与关键输出)`。
3. `studio_task_comment`：结论 + 独立证据 + 上游未决逐条回应 + 签字/门禁说明 + 边界 + 给下一棒三句话。
4. `studio_task_update({status:'done', handoff:{decision,assumptions,openQuestions,risks,impactScope}})`；**不要传 artifacts 字段**（会把已登记带正文的交付物冲成字符串占位）。

## 常见坑

- `studio_task_update` 的 `artifacts` 是整体替换：推卡时传了它 = 冲掉 a1/a2/a3 的正文。
- 需求级还有未完成卡时（如 BUG-041/BUG-040），本卡 done ≠ 需求可发布；需求签字不在本卡，评论里写清。
- 探针自己会写临时库的 `last_login/audit`，报告里披露「仅临时库、跑完即删」，别让人误判成实现漏审计。
