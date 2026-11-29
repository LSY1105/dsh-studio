---
name: dsh-studio-probe-forensics
description: 面板探针报的红与产品行为不符（假红）时：读活库确认数据、假宿主+真浏览器复跑判据、修「量错元素」的判据；以及沙箱禁 spawn/仓库只读时的取证与补丁交付套路（dsh-studio）。
whenToUse: 探针/UI 自检报红但接口与产品行为看起来正常；或需要在不能起浏览器的沙箱里给 dsh-studio 的面板问题取证。
tags: probe, forensics, dsh-studio, sandbox, testing
---

# 面板探针「假红」取证：判据量错对象怎么查、怎么修

适用：`npm run probe:panel`（`tools/visual/panel-probe.mjs`）报了红，但产品或接口行为看起来是对的。
**先怀疑判据，再怀疑产品**——探针全靠「按文本找元素」，很容易量到别人的卡、别人的控件。

## 1. 先读活库，搞清「页面上到底有哪些数据」

```bash
cp ~/.dsh/dsh-studio.db{,-wal,-shm} <tmp>/   # 三件套一起拷，否则 WAL 里的新数据看不到
node -e "…" # node:sqlite 打开副本，select value from meta where key='state'，JSON.parse
```
看三件事：需求的功能点列表（points）、每张卡的 `pointId` / `requirementId` / `status`。
例：需求只有 p1/p2，而探针读出 p3 → 它必然读了**别的卡**（p3 属于另一张卡）。

## 2. 假宿主 + 真浏览器复跑那一条判据

- 抄 `panel-probe.mjs` 的 `HARNESS_HTML`（真 `client.js` + react UMD + `__ModuleLoader__`），
  写成独立的 `serve-harness.mjs`，固定端口，`/studio-api/*` 反代到活实例；`client.js` 用仓库里的产物。
- 活实例端口：会话 system-reminder 的 GUI URL 可能已变（宿主重启会换），先 `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:<port>/studio-api/state` 试探。
- **沙箱里 puppeteer 会 `spawn EPERM`**（连 `chrome.exe` 也起不来）。改用 agent 浏览器通道：
  `bcdp_navigate` 打开 harness → `bcdp_js` 逐块执行判据里的 `page.evaluate` 片段（同步 IIFE，别返回 Promise）。
- 造数据/清数据都走 API：`/requirement/save`（带 points）、`/task/create`（pointId）、`/task/case`（加一条目的 pointId 的用例）、
  收尾 `/task/delete` + `/requirement/delete`（**`deleteFolder:false`**，别动云盘）。

## 3. 两个反复踩到的判据坑（真机实测）

1. **静默换样本**：`(card ?? document.querySelector('.ds-card'))?.click()` —— 目标卡没渲染出来时直接点第一张卡，
   读出来的值完全是另一张卡的。判据必须先断言「点开的是我造的那张」，找不到就红。
2. **量错控件**：`[...document.querySelectorAll('select')].find(带某个 option 文案)` —— 卡片抽屉里
   **每条既有用例自己有一个归属下拉**，排在「新用例」表单前面（3 条用例 = 4 个下拉）。
   改成按「那一行的行内文案」认行（如 `这条用例算在`），再 `row.querySelector('select')`。
3. 附带：BoardUI Select 是 react-aria，空值在原生 `select` 里是哨兵 **`__empty__`**，不是 `''`，比对前要归一。

## 4. 沙箱里跑单测 / 交补丁（仓库只读时）

- `npm test` 会 `spawn EPERM`（node 测试 runner 起子进程被拒）→ **逐文件跑**：
  `for f in $(node -e "…package.json scripts.test…"); do node "$f"; done`，汇总 `ℹ pass` / `ℹ fail`。
- **一定要跑基线对比**：`git diff > p.patch && git checkout -- .` 重跑一遍，再 `git apply p.patch`。
  沙箱里的失败（spawn/网络）在基线上也会失败，只有这样才说得清「零回归」。
- 仓库只读（`create_worktree` 也可能 EPERM）就 `git clone` 到会话工作区，在克隆里开分支、提交、`git format-patch -1 --stdout`，
  把补丁+证据登记到卡上；**不要申请提权、不要用 junction 越权**，如实写「提交在隔离克隆、未推 origin」。
