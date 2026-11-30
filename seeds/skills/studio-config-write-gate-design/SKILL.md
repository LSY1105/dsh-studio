---
name: studio-config-write-gate-design
description: 在 dsh-studio 给 /config 配置写入加校验闸门/设置面板/回读时，方案棒用它落点、取证、排闸门顺序（含 index.js 棘轮与原子性证明）
whenToUse: Studio 看板「待方案」卡涉及 dsh-studio 的 /config 保存校验、设置面板写入、保存后回读、配置形状/错误码设计时加载。
tags: dsh-studio, design, config, gate, probe
---

# dsh-studio 配置写入闸门的方案棒

适用：卡要求给 `/config` 的某个配置分支（docs / testing / 任何 patch 键）加「保存期校验 + 面板入口 + 回读核对」。已在 REQ-2026-003 p3（docs.provider / perProject）实测走通。

## 1. 先量三件事，再动手（全是硬约束）

```bash
cd <dsh-studio repo>
git status --short && git rev-parse --short HEAD
wc -l index.js                                  # 棘轮：tests/repo.test.mjs 断言 < 2700
grep -rn "patch.<键> !== undefined" index.js     # 写入口在 applyConfig 里，不在路由
grep -rn "'/config'\|/config" web/src tests tools # 调用了哪些、谁假定一定 200
```

- `index.js` 只剩几行余量时，**校验逻辑必须放新模块**（`src/host/<域>-config.js`），`applyConfig` 里只留一行调用；否则 `npm test` 的棘轮直接红。
- 保存失败的 400 映射放 **路由模块**（`src/host/routes/admin.js` 的 `/config` 分支），不要塞 `index.js` 的全局 catch：路由能被 `configureAdminRoutes` + 假 req/res 单测，全局 catch 不能。
- 先查**调用方审计**：面板/工具/探针里有没有发这个键、有没有「POST /config 一定 200」的假设。真实坑：`tools/visual/panel-probe.mjs` ④c 改出口就点保存、假定成功——新校验会在未配好的实例上把它打红，必须在同一卡改探针口径（未配全时断言保存被拒）。

## 2. 原子性不要重新发明，先证明它成立

`applyConfig` 跑在 `store.mutate(fn)` 里，`fn` 抛错 → 内存 `this.state = backup`、不 `#persist`。证明方式（探针放仓库 `tmp/`，已 gitignore）：

```js
// 1) mutate 里改 docs 再 throw；2) 断言 snapshot 原样、revision 不涨；
// 3) 关键：关掉 store 后同目录重开一个 StudioStore，读回的 docs 也必须原样
store.db?.close?.()
const reopened = new StudioStore(join(dir,'state.json'), { dbFile: join(dir,'state.db'), secrets: ... })
await reopened.ready
assert.equal(JSON.stringify(reopened.snapshot().config.docs), before)
```

只断言内存回滚 = 半证据；**重开 store 读盘**才能证明「没落盘」。

## 3. 校验与最终写入必须同一个快照

路由里先校验再 `applyConfig` 会有 TOCTOU（两个并发保存各自按旧快照通过）。正确做法：`buildXxxConfig(current, patch)` 在 `applyConfig` 的回调里调用——和写入共享同一个 `store.mutate` 快照，`store.chain` 天然串行。

## 4. 契约形状（经过一轮评审的形状）

- 两个错误码：`<域>_invalid`（形状/枚举，`invalid:[{key,value,reason}]`）与 `<域>_not_ready`（依赖未配齐，`missing[]` + `scopes[]`），都 `400` + `{ok:false, code, error, invalid, missing, scopes}`；成功响应**保持原样**（面板用返回体里的 `state` 回读，别加新字段）。
- **非法 vs 归一**：`' BOTH '` 这类能归一的值要接受并归一，只有归一后仍非法的才 400——否则会跟上游「读配置回落」的既有用例打架。
- **整表替换字段**（如 `perProject`）：patch 不带 = 保留现状，带了 = 整表替换；面板义务是每次提交完整表，写入层负责拒绝非法项（不要靠 sanitize 静默淘汰）。
- **字段级合并**（如 `weknora{baseUrl,apiKey,...}`）：显式写明「只发部分字段不冲掉其它字段」，否则 `{...current,...patch}` 的浅合并会静默清空。

## 5. 测试线：a1 必须真 HTTP，不要拿纯函数充数

- 纯函数矩阵放 `tests/<域>-config.test.mjs` + 在 `package.json` 的 `test` **逐文件登记**（漏登记=没跑）。
- 同一文件加**进程内真插件 HTTP**：`DSH_HOME` 指临时目录 → `import index.js` → 假 ctx 收集 `webServer` handler → `http.Server` → `fetch /studio-api/config` 与 `/state`。完整模板见技能 `studio-http-integration-probe`（两个 inject 回调都要处理；Windows 退出噪音不否掉 expectExit）。
- 源码守卫补一条：`index.js` 必须调用新模块、路由必须映射错误码——防「行为对了但接线被改回去」。
- 客户端纯函数（回读 diff、文案）放 `tests/client-units.test.mjs`；`web/src` 改完必须 `pnpm --dir web run build` 并提交 `client.js`（`tests/repo.test.mjs` 核对 sha）。

## 6. 设计闸门与派单顺序（真实踩过）

- 设计闸门默认开在 **`dev` 列，不是 `dev_ready`**：可以先把卡推到 `dev_ready` 再等评审，不会拦；研发把卡推进 `dev` 时才会被拦。
- `studio_task_design` **必须带 `id`**（少了报 `Error: no task`）；自己只能下 `pending` + `chosenId`，**approved 不能自审**（同一个人提交会被拒）。正确姿势：登记 pending → 评论 @ 非作者（产品/测试）→ 他们用面板/工具批。
- `studio_task_update` 只传 `handoff` 不传 `status` 会带上派单意图的列；推进列时**显式传 status**。
- `studio_task_update` 的 `artifacts` 是**整体替换**——交付物一律用 `studio_task_artifact` 登记（它会 sync 到飞书并回填 doc.url），update 不要传 artifacts。

## 7. 本类卡的取证顺序（可直接抄）

```bash
node tests/<域>-config.test.mjs            # 自己新写的
node tests/<相关既有>.test.mjs             # 不回归
npm test                                   # 全量基线（记录 tests/pass/fail/duration）
npm run check && pnpm --dir web run build  # 构建 + 语法
node <仓库外>/probe-*.mjs                  # 现状/原型/原子性（贴在评论里）
git status --short                         # 方案棒应保持空
```
