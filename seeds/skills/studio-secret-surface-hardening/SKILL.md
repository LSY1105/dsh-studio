---
name: studio-secret-surface-hardening
description: 在 dsh-studio 收紧密钥输出面（400 回显白名单 + 快照/磁盘明文迁移）时加载：改法、迁移顺序、红绿与现网盘点取证；含测试棒复验口径（裸 sk- 伪判据、现网副本冷启动、三点红绿、snapshotLimit 与平台用例坑）。
whenToUse: 收到密钥输出面（400 回显 / 快照明文）相关的研发或测试卡时；需要在不重启宿主的前提下验证「升级首启迁移」时。
tags: dsh-studio, security, secret, testing, migration, red-green
---

# Studio 密钥输出面收紧（400 回显 + 快照/磁盘明文）

适用：dsh-studio 上「某个密钥（apiKey/token）出现在不该出现的地方」的 BUG/安全卡——典型是
`POST /config` 的 400 响应体回显原值，或 state/快照里存明文。仓库：`E:/deepseekWorkSpace/super-agents/dsh-studio`。

## 1. 400 回显：改「路径白名单」，不要继续按字段名匹配

旧实现常是 `key === 'apiKey' ? '（已隐藏）' : value`。它只防**字段名精确匹配**，而真实误写形态是
放错层级 / 拼错 / 整块形状错——8 形态自测清单（都要走纯函数 + 真 HTTP 两条）：

```
{weknora:'sk-…'}            {weknora:['sk-…']}        {docs:{apiKey:'sk-…'}}
{weknora:{api_key:'sk-…'}}  {weknora:{apikey:'sk-…'}} {docs:['sk-…']}
{weknora:{apiKey:['sk-…']}} {weknora:{apiKey:'sk-…'×250}}
```

规则（`src/host/docs-config.js#invalidValue(key,value,reason)`）：
- **带值**：`provider` / `perProject.<id>` 且 `reason==='unknown-provider'`（面板要能定位是改类型还是改值）；
- **只给类型标签** `（对象）/（数组）/（字符串）/（null）`：其余全部，含 `weknora.*` 任何字段、`docs` 整块、未知字段、非标量；
- 可选但推荐：白名单内的字符串加 40 字符闸（key 误填进 provider 时不再开新回显面）；
- `perProject` 的 `too-many` 例外保留条数（服务端派生值，不是用户输入）。

**注意（会被评审问）**：老断言「`weknora.baseUrl` 超长保留 xxxxxxxx 前缀」与新契约直接冲突，必须按契约改成标签，
并在评论里用 `git diff <base>..HEAD -- tests/x.test.mjs | grep '^-'` 列出被改的老断言、说明「精神断言搬到 provider:'nope'」。

## 2. 落盘明文：沿用 store.js 的 SecretStore 模式，别新造机制

`src/host/store.js` 已有 gitlab token / feishu webhook / ldap password / localAuth hash 四类，照抄：

1. `SecretStore.load/replace` 加段（如 `docs: { weknora: { apiKey } }`）；
2. `#syncSecrets()` 写值（**非空才写**，空串别把已有值覆盖成 {}）；
3. `#serialize(dropPassword, dropDocsKey)` 落盘前置空，**内存保留**（运行期上传读的是 `store.snapshot()`）；
4. `#hydrateSecrets()` 启动补回；`#persist` 里 `dropDocsKey = this.secretsHaveDocsKey`，写失败就**不剥离**（沿用 dropPassword 保护）；
5. 老库/老快照一次性迁移（`#load` 里）：
   - 先 `#migrateDocsKey()`：内存有明文且密钥文件没有/不同 → `#syncSecrets()`；
   - 再 `#scrubLegacySnapshots(keySafe)`：按行重写 `snapshots.blob` 把明文置空（已擦过的行跳过 → 幂等），**只在密钥确实已落文件时擦**；
   - **顺序不能反**：先落密钥文件、再擦快照；擦完就崩还能从文件补。
6. 单文件模式（sqlite 不可用回落）走同一个 `#serialize`，单开一条用例：把 dbFile 放进被文件挡住的目录 → `engine==='file'`。

## 3. 取证顺序（评审最爱问的三件事）

```bash
cp src/host/x.js /tmp/fix/x.fixed.js && git checkout HEAD -- src/host/x.js   # 单文件回退，测试文件保留
node tests/x.test.mjs | grep -E "^(✔|✖)|^ℹ (tests|pass|fail)"                 # 正好新增条数转红
cp /tmp/fix/x.fixed.js src/host/x.js && node tests/x.test.mjs                # 恢复全绿
node tests/x.test.mjs    # 不用 node --test（本仓可直接 node <file> 跑；worktree 不需要 node_modules）
npm run check            # 卡 project 为空时别调 studio_task_quality，会留假红
```

- 真 HTTP 判据要 `response.text()` 原文，不是 JSON 反序列化后；
- 「重启后上传仍能拿到 key」别只断内存有值：起假 WeKnora（`/knowledge/manual` + `/reparse`），断言收到的 `X-API-Key`；
- 现网影响面用**只读副本**盘点：复制 `~/.dsh/dsh-studio.db(.db-wal/.db-shm)` 到临时目录再 `readOnly` 打开，
  只打印「命中几份/长度/前缀」，绝不打印 key 本身。

## 4. 交付坑

- `studio_task_update.artifacts` 是整体替换 → 推进状态时**别传**，交付物只用 `studio_task_artifact`；
- `studio_task_coding` 的 `unitTests.failed` = total−passed，`skipped 2` 会显示 failed=2，评论里澄清；
- `@架构师` 派单会受 `agents.maxConcurrent` 限制（常为 1），刚在本会话里跑完时通知会失败——在 handoff 的 openQuestions 里写明「从 review 列接」，别反复重试。

## 5. 测试棒复验（BUG-002 实战，2026-11-26）

### 5.1 「裸 sk- 命中 0」是伪判据，先纠正它再开工

看板自己的评论/交付物里就有 `sk-test-…`/`sk-LEAK-…` 假值（实测：现网 `meta.state` 裸 `sk-` 命中 **121**、其中 `sk-test` 9；快照 **1210**、其中 `sk-test` 90）。迁移只剥离 `config.docs.weknora.apiKey`，永远不会也不该清这些正文假值。用两个可判定口径替代：

1. **现网 key 原值命中数**（从 live `config.docs.weknora.apiKey` 取原值，只比命中数，从不打印内容）；
2. **`config.docs.weknora.apiKey` 字段是否非空**（结构化判据）。

裸 `sk-` 只作为「上限参考」写进报告。不先纠正这条，验收会拿到永远不可能为 0 的数、把修复判成失败。

### 5.2 「真机重启」怎么在不能重启宿主时取证

先分清两个事实：**正在跑的宿主可能仍是修复前代码**。先 `grep -n "invalidValue" <运行中的仓库>/src/host/docs-config.js` 看一眼——本例主仓还是 `key === 'apiKey'`，进程级重启根本不会执行修复。正确做法：

```js
// 一致性副本：活库在 WAL 写，直接拷 .db 会撕裂
const src = new DatabaseSync(liveDb, { readOnly: true })
src.exec(`VACUUM INTO '<tmp>/state.db'`)   // 写新文件，不碰活库
// 再把 live secrets.json 拷到 tmp，用修复后代码 new StudioStore(tmp/state.json,{dbFile:tmp/state.db,...}) 冷启动
```

冷启动后量：`meta.state` / `snapshots.blob` 的**原值命中数**、密钥文件是否有值、内存是否保留、`/state` 形状、二次启动是否 +0、假 WeKnora 收到的 `X-API-Key`、`restoreSnapshot` 后 hydrate。把「真机进程级重启」明确标成**部署时点**留给发布，并给一条部署后回读命令（期望 `statePlaintext=0 stateExact=0 snapExact=0`）。不要把它写成「已重启验证」——那是自证不实。

### 5.3 三点红绿要导完整树，mid 那一棵才是关键

```bash
git archive --format=tar -o <tmp>/base.tar 89ac65c && tar -xf ... -C <tmp>/base   # Windows 必须 -o 落文件，别管道给 tar
git archive --format=tar -o <tmp>/mid.tar  <中间提交> && tar -xf ... -C <tmp>/mid
node probe-echo.mjs <tmp>/base   # A 段应泄露 6
node probe-boot.mjs <tmp>/mid    # B 段应「快照已擦、state 仍明文」→ 证明最后一个提交承重
```

探针支持「仓库目录」参数（`process.argv[2] || process.env.STUDIO_REPO`），才能一棵树一棵树跑。父级汇总用 `RESULT: A1=pass …` + `METRICS: preState=… postState=…` 两行机器可读输出，红绿脚本用正则解析、**不把非 0 退出当异常**。

### 5.4 快照数不是「+1」，要看 id

`snapshotLimit` 默认 10：首启那次 `#persist` 插一条新快照又把最早一条删掉，所以**总数仍是 10**。断言要写成「最新 id 变大 + 最早 id 变大 + 总数 == limit」，否则会误判成「没落盘」或「多写了」。

### 5.5 进程内真 HTTP 探针的两个坑

- 假 ctx 的 `inject(['webServer'], cb)` 里给 `child` 的 `webServer` 之外还要给 `effect: () => () => {}`：否则 `featured-source.js` 的 `child.effect is not a function` 会刷一屏栈（不影响判据，但平台输出很难看）。
- 插件不 dispose sqlite 句柄，Windows 下 `rmSync(DSH_HOME)` 会 `EPERM`：清理包 `try/catch`，别让它把 exit code 弄坏。

### 5.6 平台用例：同名可执行用例不会被更新

`studio_task_add_cases` 对「同名且已可执行」的用例是**跳过**，不会改 `expectContains`。探针输出变了（例如在 C5 与 C6 之间插了 C8）→ 旧断言 `C5=pass C6=pass` 不再连续匹配。做法：`studio_task_case {action:'remove', caseId}` 删掉旧例，再 `add_cases` 重新登记；新断言取**连续的稳定片段**（如 `C7=pass C4=pass C5=pass C8=pass C6=pass`），别只取末两条。
