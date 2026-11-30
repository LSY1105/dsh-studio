---
name: studio-review-boot-migration-gap
description: 评审「迁移/落盘/启动期」类安全 BUG 时加载：首启不落盘假证据怎么抓、只读探针骨架、设计闸门对 BUG 卡的 override、并发上限 1 时怎么退回并派单。
whenToUse: 评审带落盘/迁移/启动期变更的 BUG 修复卡（尤其密钥、口令、配置类），或看到研发的探针在 mutate 之后取数时。
tags: studio, review, migration, secrets, probe
---

## 0. 一句话

评审「迁移 / 落盘 / 启动期修复」类安全 BUG 时，**最容易漏的不是规则本身，而是「修复发生在启动期却没落盘」和「研发探针取数时点错位」**。这两个坑本类卡真实踩过：A 段规则通过、B 段迁移看起来齐全，但老库首启后磁盘上仍留明文。

配套技能：`studio-review-bugfix-mr`（四层评审通用流程）；本技能只补它没覆盖的三件事。

## 1. 首启不落盘：迁移写在 `#load` 里的修复必查

现象：迁移代码在 `#load` 里把明文搬进密钥文件、并擦历史快照行，**但没有写回 state 行本身**。宿主启动路径不会自动 `#persist`，于是 `meta.state`（sqlite）/ `state.json`（file 模式）里的明文会一直留到下一次有人保存配置 —— 现网实例可能几周不写。

判定要点：
- 迁移块后面有没有 `await this.#persist()`？没有就要问「state 行谁来剥」。
- 代码库若本就有「启动期只做内存归一、下次写才落盘」的约定（老库 sanitize 迁移就是这样），那这是**口径冲突**而不是单纯疏漏：快照当场擦了、state 却等下次写，两个同等暴露面处理不一致，验收环境会看到自相矛盾的状态。
- 该不该判阻塞：看验收条件是否点名「磁盘/state.json 搜不到」。点名了就是 P1 阻塞，哪怕需求原文写着「随后落盘即剥离」。

正确修法要**带 try/catch**：首启落盘失败（磁盘满/只读）只能 warn，不能阻断宿主启动；失败即回到现状（明文留着但不丢 key）。

## 2. 研发磁盘探针的「取数时点」必须核

高发的假证据：`probe-disk-plaintext.mjs` 先 `store.mutate(...)` 再读 `meta.state` —— 测的是**写入后**，不是**升级首启**。

```bash
grep -n "mutate\|meta.state\|reopen" tmp/**/probe-*.mjs   # 看 mutate 在第几行、读在第几行
```

只要 `mutate` 在读取之前，这条证据就覆盖不到「老库首启」。自己补一个「只启动、不写」的探针（见 §3），比争论三天有用。

## 3. 只读探针骨架：升级首启（不 mutate）

```js
// 布场 = 升级前形态：meta.state 明文 + 历史快照明文 + 密钥文件无 docs 段
const s1 = open(dir); await s1.ready
await setKey(s1, KEY)                                  // 先建正常库
const saved = JSON.parse(s1.db.prepare("SELECT value FROM meta WHERE key='state'").get().value)
saved.config.docs.weknora.apiKey = KEY                 // 还原成明文
s1.db.prepare("UPDATE meta SET value=? WHERE key='state'").run(JSON.stringify(saved))
const vault = JSON.parse(readFileSync(join(dir,'secrets.json'),'utf8')); delete vault.docs
writeFileSync(join(dir,'secrets.json'), JSON.stringify(vault))
s1.db.prepare('INSERT INTO snapshots (at,revision,bytes,blob) VALUES (?,?,?,?)')
  .run(Date.now(), saved.revision, blob.length, blob)
s1.db.close()

// 只重启，绝不 mutate
const s2 = open(dir); await s2.ready
const stateHit = hits(s2.db.prepare("SELECT value FROM meta WHERE key='state'").get().value, KEY) // 期望 0
const snapHits = s2.db.prepare('SELECT blob FROM snapshots').all()
  .reduce((n,r) => n + hits(r.blob, KEY), 0)                                                      // 期望 0
```

同场景要在**单文件模式**再跑一次（用同名文件挡住 `dbFile` 父目录让 sqlite 回落 `engine=file`）—— 两条路径共用 `#serialize`，但落盘位置不同。

顺手值得测的三个组合（本类卡实测都有信息量）：
- 回滚「已剥离」的快照：key 是否由 hydrate 补回（防丢 key）。
- 当前 key 已清空 + 密钥文件无 docs + 历史快照有明文：会不会把唯一副本擦掉（若会，行为可保留但注释/发布说明必须写实）。
- 回显白名单的闸门边界：恰好 40 字符带值 / 41 字符变标签。

## 4. 卡操作：评审→「开发中」被设计闸门拦（BUG 卡也拦）

`studio_task_update status=dev` 会报：

```
Error: 进开发被拦：设计还没有设计记录：先把设计稿放进卡片并让评审通过（或填 override 说明原因）
```

BUG 修复退回没有设计稿可评审 —— 用 `override` 写清原因即可，**不要**为了让闸门过而伪造一条 `studio_task_design` 记录：

```
override: "BUG 卡修复退回，无新设计稿可评审：设计定案＝需求文档里的修复契约，A 段已评审通过；本轮只补首启落盘与两处修正，不涉及 UI/数据模型/架构变更"
```

## 5. 并发上限 1 时的派单现实

`studio_task_mention` / `@角色` 在本会话还在跑时必然失败（`并发已满（当前上限 1 个会话）`），研发棒也会遇到同一错误。正确做法：
1. 用 `studio_task_update` 把 `status` 与 `role` 一起改到下一棒（review→dev 时 `role: "dev"`），派单器会在本会话结束后接手；
2. 在评论里写明「已退回 + mention 被并发拦 + 卡已在 dev 列」，别让下一棒以为没人通知；
3. 不要为了发通知把会话停掉或反复重试。

## 6. 评审评论骨架补充（在通用骨架上加这一节）

```
### 必修 N：<标题>
问题：<文件:行> <行为> → <实测数字>
为什么阻塞：<验收条件原文> + <证据时点错位说明>
改法：<可直接粘的代码，含 try/catch / 幂等条件>
配套断言：<测试文件 + 在哪一行之前断言什么>
红绿：git checkout <base> -- <file> → <哪几条必须红>
```
