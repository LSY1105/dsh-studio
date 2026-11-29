---
name: dsh-studio-numbering-and-schema-migration
description: 改 dsh-studio 的编号规则/数据形状并带老库迁移时用：2000 行闸门拆模块、AGENTS.md 登记、schema 版本、真库副本验证、构建与 CI 触发条件。
whenToUse: 要改卡片/需求编号规则、加宿主模块、或给 state 加一次性数据迁移时。
tags: dsh-studio, migration, schema, numbering, worktree
---

# dsh-studio：改编号规则 / 加宿主模块 / schema 迁移

2026-11-27 把「需求卡编号」从「等于需求编号」改成 `REQ-2026-003-01` 时走通的顺序，照抄即可。

## 1. 先量闸门，再动手

- `tests/repo.test.mjs` 有硬闸门：**每个 `src/host/*.js` < 2000 行**、`index.js` < 9500 行、
  **AGENTS.md §1 必须列出每个宿主模块**、`src/host` 里 node 内建调用必须 import、
  每个 `src/host` 模块要能被 `import()` 且不抛错。
  所以往 `domain.js` 加超过 ~2 行的逻辑前先跑 `npm test`，大概率要新开模块。
- 新开模块后：① 在 `AGENTS.md` §1 的 `src/host/*.js` 那一大格里补一条（不补必红）；
  ② 新测试文件要加进 `package.json` 的 `test` 脚本列表（脚本是显式文件清单，不是通配）。
- 跨模块纯函数被三处调用时，抽成一个入口（这次是 `nextCodeForTask`），
  再把三条调用点改成同一个函数；`tests/repo.test.mjs` 的「跨模块符号必须导入」会抓漏 import。

## 2. schema 迁移怎么写

- `defaultConfig().schema` 递增（这次 8 → 9）；`store.js#load()` 里按 `if (Number(schema) < N)` 顺序追加。
- 迁移函数放纯函数模块、**幂等**：已经符合新格式的不动，第二次跑返回空数组；
  排序用 `createdAt` + `id`（不能用数组下标，`/state` 的 tasks 是最新在前）。
- 迁移只改内存里的 state；下一次任何写操作才落盘。重启会重跑，所以幂等是硬要求。
- 只碰该碰的类型（这次只动 `type === 'requirement'`），并把「不动什么」写进测试。

## 3. 真库副本验证（最有说服力的一步）

```js
// tmp/verify-real.mjs：拷 ~/.dsh/dsh-studio.db(+ -wal/-shm) 到临时目录，只读原库
const copy = join(tmp, 'dsh-studio.db'); for (const s of ['', '-wal', '-shm']) copyFileSync(src + s, copy + s)
const rawDb = new DatabaseSync(copy, { readOnly: true })
const before = JSON.parse(rawDb.prepare("select value from meta where key='state'").get().value)
const store = new StudioStore(join(dir, 'legacy.json'), { dbFile: copy, secrets: new SecretStore(join(dir, '.secrets.json')) })
await store.ready            // 迁移在这里跑
await store.mutate(() => {})  // 落盘
store.db?.close?.()
// 再开一次，断言编号完全一样（幂等）
```
输出「迁移前 / 迁移后」两栏对照，比任何断言都直观。

## 4. 构建与验证顺序

1. `node --check` 改过的文件 + `npm run verify:tdz`
2. `npm test` 与 `TZ=UTC npm test`（CI 在 UTC 跑）
3. `cd web && node <runtime>/pnpm/bin/pnpm.cjs run build` → `cmp -s dist/client.js client.js`
4. `npm run verify:pages`（假宿主 + 真 Chrome 渲染真实 bundle，52 项；改卡面文案也靠它兜 pageerror）
5. 真机（可选）：`tools/deploy.mjs` 部署后跑 smoke/panel 探针

## 5. 坑

- **`git worktree add` 在本机按 CRLF 检出**：`git status` 立刻「所有文件都改了」。
  修法：`git config core.autocrlf false && git config core.eol lf && git reset --hard HEAD`
  （先确认没写代码；`git reset --hard` 会丢掉 worktree 里的未提交改动）。
- **worktree 里没有 node_modules**：用 junction 指向主检出，别在 worktree 里 `pnpm install`（慢且可能改 lockfile）：
  `node -e "require('fs').symlinkSync('<repo>/node_modules','node_modules','junction')"`，web 同理。
- **CI 只在 `push: branches: [main]` 与 `pull_request` 触发**——推 feature 分支不会跑 CI，要看到结论得开 PR。
- 口径类工具也要跟着改：`tools/module-audit.mjs` 原来按全局查卡号重复，而编号本来就是「按需求」计数，
  真机两条需求各一张 BUG-002 会被误报；改成 `requirementId|code` 判重。
- 编号变化会留下历史痕迹：评论里的旧卡号、`bugSource.code`、已归档交付物文件名都不会回写；
  旧分支名的 MR 走 `branch.includes(task.code)` 兜底匹配的会失配（已存 `gitlabMR.iid` 的直接匹配不受影响）。
