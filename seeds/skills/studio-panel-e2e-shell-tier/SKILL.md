---
name: studio-panel-e2e-shell-tier
description: 面板类改动卡在 allowBrowser 关闭时做真浏览器 e2e：假宿主+真 bundle+真后端的结构、React-Aria Select 的 aria-controls 选法、回读篡改造 mismatch、bundle 注入红绿，以及 revision/项目 id 两个假红坑。
whenToUse: 当卡上有前端/设置面板改动、需要 e2e 而平台 allowBrowser=false 时；或需要在假宿主里复跑面板判据（保存/回读/权限/文案）时。
tags: studio, e2e, puppeteer, panel, qa
---

# 面板类改动卡：在 Studio 里做真浏览器 e2e（allowBrowser 关着也能跑）

适用：dsh-studio 的改动里**有一半是设置面板**（渲染 + 保存 + 回读），平台的 `testing.allowBrowser=false`，`{browser:…}` 用例登记不了。但 `allowShell=true`，所以 e2e 可以写成 **`tier:"e2e"` 的 shell 用例**跑 puppeteer，平台照样真跑、照样计入三层进度。

## 1. 结构：假宿主 + 真 bundle + 真后端（不是对着活实例跑）

一次性解决两个问题：「活实例是否加载了新代码」说不清、以及「对着活库测试会写脏数据」。

```
临时 DSH_HOME → 假 ctx → import index.js → apply() → handler  → http.Server A（真路由/真 Store）
                          ↓
harness http.Server B：/ → HARNESS_HTML（__studioFactory 挂 React 页面）
                       /client.js、/react.js、/react-dom.js → 从仓库读（这就是 0a48fce 的构建产物）
                       /studio-api/* → 反代到 A，带上信任头（如 x-studio-user: qa-e2e）
Chrome（puppeteer-core）+ page.goto(B)
```

要点：
- 假 ctx 照 `tests/docs-config.test.mjs` 抄：`inject('webServer')` 收 route，`inject('agents')` 里 `try/catch`（派单器起不来不影响路由）。
- React UMD 在 `web/node_modules/react/umd/react.development.js`；页面 HTML 抄 `tools/visual/panel-probe.mjs` 的 `HARNESS_HTML`（`window.__ModuleLoader__ = { load(c){ window.__studioFactory = c.factory } }` → `mod.apply(ctx)` → 取 `main:` 槽渲染）。
- 断言「被测 bundle 就是新代码」：`[data-docs-save]` 之类新钩子存在 + `sha256(client.js)` 与 `dist/client.js` 比对（探针里打印即可）。
- puppeteer 解析：`createRequire(<repo>/package.json)('puppeteer-core')`；跑 `git archive` 出来的历史副本没有 node_modules，要再 fallback 到正式仓库的 package.json。

## 2. BoardUI / React-Aria 的 Select：别按文本全文档搜

踩过：`[aria-label="新覆盖的出口"]` 是 **BUTTON**（不是原生 select）；按文本 `document.querySelectorAll('…,button')` 找选项会命中**同名文本的另一个触发器**（全局出口选完后，它的按钮文本就是「两个都写（飞书为主）」），结果点了个寂寞、值没变。

正确做法：点开触发器 → 用触发器自己的 `aria-controls` 拿 listbox → 只在里面找 `[role="option"]`：

```js
const trigger = document.querySelector(`[aria-label="${label}"]`)
await trigger.click()
const listbox = document.getElementById(trigger.getAttribute('aria-controls'))
const hit = [...listbox.querySelectorAll('[role="option"]')].find(n => norm(n.textContent) === text)
hit.click()
```

## 3. 「保存完成」不要用固定 sleep

面板保存会把按钮改成「保存中…」、结束后写 `[data-docs-note][data-docs-status]`。等「按钮文本回到保存 + note 出现」比 sleep 稳，而且把 e2e 从 22.5s 压到 **13.5s**（平台 `add_cases` 的 shell **不支持 timeoutMs**，只能吃默认 30s，留出余量很重要）。

## 4. 造「回读不一致」：请求拦截 + Node 侧真打上游

AC「回读不一致不许显示已保存」没法靠正常流程造。做法：

```js
await page.setRequestInterception(true)
page.on('request', async req => {
  if (!req.url().includes('/studio-api/config') || req.method() !== 'POST') return req.continue()
  const up = await fetch(backendBase + '/studio-api/config', { method:'POST', headers:{...}, body: req.postData() })
  const json = await up.json()
  delete json.state.config.docs.perProject.<某个key>   // 后端真存了，只让回读少一项
  await req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(json) })
})
```
断言 `data-docs-status=mismatch`、文案含「回读不一致」且**不含「已保存」**、并回查真后端里那项还在（证明面板真比对过，不是瞎报）。

## 5. 红绿：两条路都要有

- **历史提交**：`git archive <oldsha> | tar -xf - -C <tmp>`（MSYS 的 tar 必须写 `-xf -`，只写 `-x -C` 会去读磁带）→ 探针加 `QA_REPO_ROOT` 打副本。基线红 = 断言真打在新行为上。
- **内存注入**：`QA_MUTATE_BUNDLE=ignore-mismatch` 时只在**托管那份 bundle** 上做字符串替换（例：把 `W.length>0){T({status:"mismatch"` 改成 `W.length>9999){…`），仓库一个字不改，e2e 必须红 4 条。

## 6. 两个口径坑（会写错结论）

1. **`/config` 返回 400 后 revision 仍 +1**：那是路由之后的 `recordAudit` 又做了一次 `store.mutate`，不是配置落库。判「0 项落库」要看 `state.config` **整块深等不变**，别看 revision。（方案/设计里写「revision 不涨」的是直接打 `store.mutate` 的隔离探针，不走 `/config`。）
2. **项目 id 会被 `sanitizeWorkProjects` 转小写**：布场 `{id:'pjAlpha'}` 回读是 `pjalpha`，断言写小写，否则假红。

## 7. 别开假缺陷

- 面板上故意触发的 400 会在浏览器 console 留一条 `Failed to load resource: 400`，过滤掉，别计入「页面错误」。
- 既有设计观察（如 `config.docs.weknora.apiKey` 在快照里是明文、只在 API 层抹掉）如果不是本卡引入，写进报告「观察/建议另开卡」，不要当本卡缺陷建卡。
- 真机外部依赖（真飞书/WeKnora 归档、活实例 probe:panel）跑不了就写「未跑 + 谁在什么环境补」，不要用假宿主结果冒充 Step 7 完成。
