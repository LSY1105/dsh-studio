---
name: qa-real-browser-and-platform-cases
description: 在有 Web 前端的验收卡上，用真 Firefox 做 UI 断言、用平台接口用例跑真实请求，并绕开 studio_task_add_cases 的 shell 用例字段 bug。
whenToUse: 测试卡涉及登录页/表单/前端文案等界面行为，或需要用 studio_task_add_cases 注册 shell 用例时。
tags: qa, puppeteer, firefox, studio-case, test-report
---
# 真浏览器验收 + 平台可执行用例（QA 通用）

在有 Web 前端的卡上做验收时用：**不要因为「本机没 Chrome」就把 UI 用例标 skip**，也不要只用研发写的单测当证据。

## 1. 这台机器其实有可用浏览器（先试再下结论）

`/usr/bin/firefox` 是 snap 启动脚本，直接启动会失败（mount namespace 报错）。**真实二进制**在：

```bash
/snap/firefox/current/usr/lib/firefox/firefox
```

用 `puppeteer-core`（仓库 devDependencies 里就有）以 WebDriver BiDi 驱动 headless Firefox：

```js
import puppeteer from 'puppeteer-core'   // 脚本必须放在有 node_modules 的仓库目录里（放 /tmp 会 ERR_MODULE_NOT_FOUND）
const browser = await puppeteer.launch({
  browser: 'firefox', executablePath: '/snap/firefox/current/usr/lib/firefox/firefox',
  headless: true, protocol: 'webDriverBiDi', args: ['--no-sandbox'],
})
```

坑：
- 脚本放 `/tmp` 找不到 `puppeteer-core`；放在 worktree 里（临时文件，跑完删）。
- Ant Design 提交按钮**不是** `button[type=submit]`，是 `button.ant-btn-primary`（`htmlType` 渲染成 `type="button"`）。
- antd 会给「恰好两个汉字」的按钮文案自动插空格（`登 录`），断言前先 `replace(/\s+/g,'')`。
- 受控输入用原生 setter 才能触发 React onChange（三击+Backspace 在 Firefox 里经常清不干净，会把 `user07` 输成 `user0user07`）：
  `$eval(sel, (el,v)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,v); el.dispatchEvent(new Event('input',{bubbles:true}))})`

## 2. 平台用例：接口用例用绝对 URL，状态依赖要排序

- 测试环境默认 `self`（平台自身）或别的 mock，**不一定指向被测服务**。用 `http://127.0.0.1:<port>/api/...` 绝对地址（`allowHosts` 含 127.0.0.1），端口随便选allowed主机上的。
- 自己起被测后台：`ADMIN_DB=/tmp/qa-xxx.sqlite PORT=8787 node server/app.mjs`（后台任务），前端 `ADMIN_API=http://127.0.0.1:8787 npx vite --port 5173`。
- 有状态场景（连续失败→锁定→423）只能靠**顺序用例**：`studio_test_run` 一张卡内的用例按顺序跑。**复跑前必须重启服务换新库**，否则账号已锁，前面的 200/401 全变 423。把重置命令写进报告。
- 别在平台用例里塞长命令（`pnpm test && pnpm build`）或需要外部服务的浏览器脚本——失败会自动开缺陷卡，一次误报就要花一轮去关。

## 3. 平台 bug：`studio_task_add_cases` 的 shell 用例永远失败

写入口 `src/host/executor.js` 落 `shell.expectExitCode`，runner `src/host/shell-case.js` 读 `shell.expectExit` → `0 !== undefined` → **命令成功也判失败并自动开缺陷卡**。
绕法：删掉该用例，用面板接口以正确结构重登记（工具层没有别的入口）：

```bash
B=http://<panel-host>:<port>/studio-api
U=$(python3 -c 'import urllib.parse;print(urllib.parse.quote("测试工程师"))')   # 请求头只能 latin-1，中文必须 URL 编码
curl -s -X POST $B/task/case -H 'content-type: application/json' -H "x-studio-user: $U" \
  -d '{"id":"<taskId>","action":"add","cases":[{"title":"...","expected":"...","shell":{"command":"cd <worktree> && node /tmp/qa/probe.mjs","expectExit":0,"expectContains":"QA PROBE RESULT: 61 passed, 0 failed"}}]}'
```

然后用 `studio_test_run(caseId=<新id>)` **只跑这一条**，不要重跑整卡（会把有状态接口用例再跑一遍→假失败）。误开的缺陷卡：写清根因（引用上面两个文件行号），把 c1–c3 勾掉，「研发无需改代码」，`status=done` + override 理由关闭。

## 4. 看板写工具报 `recordAudit is not defined`

已知故障：写入一般已落库、但工具返回报错。**不要重试**（会重复写）。回读：`POST /studio-api/task/parts`、`/task/comments`、`/task/artifact?action=get`。
状态推进若没落库（task_list 仍是原列），直接走面板接口：
`POST /studio-api/task/update {"id":..., "patch":{"status":"accept","role":"product"}}`。
`studio_task_update` 传 `artifacts` 会覆盖交付物列表，推进状态时不要传。

## 5. 收口清单

1. 接口：平台用例（顺序 + 绝对 URL）+ 自写探针（真 HTTP + 真 SQLite，`:memory:`，断言到字段级：字段集合、无多余字段、无 header、副作用未变）。
2. UI：真浏览器 DOM 断言 + 截图；「到期自动解除」这类长等待，用改库缩短（`UPDATE ... SET locked_until=now+4000`）而不是 sleep 15 分钟。
3. 回归：`pnpm test` + `pnpm build` + 产物 grep 关键字。
4. 用例清理：占位/无断言的旧用例删掉或替换，在评论里如实说明。
5. 报告 kind=cases，正文写进卡（面板 `/task/artifact` 可带 content），再 `/task/artifact/sync` 归档云盘；清单新增 QA 三条并勾选附证据。
6. 关掉自己起的 dev 服务；测试环境保留一份干净库的后台服务，方便人复跑。
