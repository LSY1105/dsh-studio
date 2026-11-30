---
name: dev-multistep-case-missing-cookie-401
description: 研发收到「多步接口用例第 2 步实际 401、期望 503/业务码」类自动缺陷卡时加载：5 分钟判定「用例缺 Cookie 头 / extract 写 $.sid」而非产品回归，含五变体执行器探针、面板 patch/真跑、回归清单与踩坑。
whenToUse: 收到自动派生的「[用例失败]」缺陷卡且 lastRun 显示第 2 步 401/40100，或需要判定多步接口用例失败是产品回归还是用例定义问题时。
tags: studio, bug-triage, test-case, 401, points, dev
---
# 处置「多步接口用例第 2 步 401」类自动缺陷卡

## 适用
收到 `[用例失败]` 缺陷卡，标题像 `接口-异常：… → 503 + 50300`，但 `bugSource.note` / `lastRun.error` 是：

```
POST http://127.0.0.1:<port>/__qa/login → 第 2 步：期望 503，实际 401；响应里没有「50300」
```

即**期望的业务码对、实际却是 40100**。此时优先怀疑「用例没带上登录 Cookie」，不是产品回归。

## 5 分钟判定（先证辨别力，再谈根因）
1. 拿全量状态（工具读父卡常因 lossless JSON 失败，直接读快照）：
   ```bash
   python3 - <<'PY'
   import sqlite3,json
   db=sqlite3.connect('file:/home/lyf/.dsh/dsh-studio.db?mode=ro',uri=True)
   d=json.loads(db.execute("select blob from snapshots order by id desc limit 1").fetchone()[0])
   t=[x for x in d['tasks'] if x['id']=='<parentId>'][0]
   c=[x for x in t['cases'] if x['id']=='<caseId>'][0]
   print(json.dumps(c['http'],ensure_ascii=False))
   PY
   ```
   **看 `http.headers`**：`{}` 就是病灶；`{"Cookie":"sid={{sid}}"}` 才是多步用例的正确写法。
   也**要看 `steps[0].extract`**：必须是不带前缀的 `{"sid": "sid"}`（见下 §根因②）。
2. 对照通过/失败用例：同批通过的用例 header 有 Cookie，失败的没有 —— 这就是同源证据（本环境实测 14 绿 vs 7 红）。
3. 平台执行器事实：`/home/lyf/dsh-studio/src/host/executor.js:282-284` —— 请求头只来自 `case.http.headers`（`step` 没有 headers 字段）；`extract` 只写 `vars`（:305），不会自动回填 Cookie。所以 `headers={}` 时第 2 步必然是匿名请求。
4. **五变体执行器对照（本仓实测最省事、最有说服力，只读不写库）**：直接 import 平台自己的执行器把"病灶"逐层摘掉，注意要把 `/tmp/state` 与父卡 `cases` 先落盘，脚本放 `/tmp`：
   ```js
   // /tmp/probe.mjs：node /tmp/probe.mjs
   const { runOneCase } = await import('file:///home/lyf/.dsh/profiles/studio/node_modules/dsh-studio/src/host/executor.js');
   // config = { testing: state.config.testing }（allowHosts 已含 127.0.0.1）；env = testing.envs.find(e=>e.id==='demo')
   // A 原定义 / B 只补 Cookie 头 / C 只修 extract / D 两处都修 / E 同断言的正规老用例（对照组）
   ```
   实测判据：A/B/C 全 401（**两个缺陷各自独立成立**），D 与 E 才是 409+40902。→ 只补 Cookie 头可能修不好，别照抄"1 个字段"。
5. 真实 HTTP 二分（决定性）：
   ```bash
   curl -s http://127.0.0.1:<port>/healthz                      # 认 instance（normal/down/ratio50/badrule）
   SID=$(curl -s -X POST http://127.0.0.1:<port>/__qa/login -H 'content-type: application/json' -d '{"userId":"u-demo-1"}' | python3 -c 'import sys,json;print(json.load(sys.stdin)["sid"])')
   curl -s -o /dev/null -w '%{http_code}\n' "http://127.0.0.1:<port>/api/points/available?orderAmountCents=10000" -H "Cookie: sid=$SID"  # 期望值应命中
   curl -s -o /dev/null -w '%{http_code}\n' "http://127.0.0.1:<port>/api/points/available?orderAmountCents=10000"                     # 应复现 401
   ```
   带 Cookie 拿到期望码 ⇒ 产品无缺陷，缺陷在用例。
6. 时间线反证：同场景旧用例若在几分钟前 pass，而失败用例是新登记的，则唯一变量就是新用例的 `http` 定义。

## 根因（两个独立缺陷，别只修一个）
1. **`http.headers` 为空**：`executor.js:282-283` 请求头只来自 `case.http.headers`；`extract` 只写 `vars`（`:305`），没有消费入口。
2. **`extract` 写成 `$.sid`**：`pickJsonPath`（`:164-176`）按 `.` 切分，不支持 `$.` 前缀 → 取 `payload['$']` → 空串。此时**哪怕补了 Cookie 头**，头部也渲染成 `Cookie: sid=` → 依然 401（五变体 B 实测）。正确写法 `{"sid": "sid"}`。
   同理 `${sid}` 不是平台占位符语法，替换只认 `{{sid}}`（`substituteVars`，`:157`）；写成 `${sid}` 会把字面量塞进 Cookie → 批量 401。

## 修复（0 行产品代码）
先看用例是否已被测试修好：`/studio-api/task/parts` 里 `http.headers` 与 `steps[0].extract` 都对、`result=pass` 就**不要再改**（并行会话常已在修，改了会打架）。
需要自己修时走面板 HTTP patch，`studio_task_case` 工具没有 headers 字段，且必须**整体**传 `http`（否则 steps/extract 被 sanitize 掉）：

```bash
python3 - <<'PY'
import json,urllib.request
# 从快照取原 http 对象，整体改
payload={'id':'<parentId>','action':'update','caseId':'<caseId>','by':'<专家名>',
         'http':{**http,'headers':{'Cookie':'sid={{sid}}'}},'result':'pending','note':'用例定义修正：补 Cookie + extract=sid'}
req=urllib.request.Request('http://<GUI_HOST>:<GUI_PORT>/studio-api/task/case',
      data=json.dumps(payload).encode(),headers={'content-type':'application/json'},method='POST')
print(json.load(urllib.request.urlopen(req))['ok'])
PY
```
然后平台真跑，不看自己的 curl：
```bash
curl -s -X POST http://<GUI_HOST>:<GUI_PORT>/studio-api/task/case/run \
  -H 'content-type: application/json' -d '{"id":"<parentId>","caseId":"<caseId>","by":"<专家名>"}'
# 期望 run.passed=1 failed=0 bugs=[]，lastRun.steps 里 step1=200、step2=期望码
```

## 回归点（贴给测试）
R1 期望码命中；R2 fail-closed 优先于业务码（如超限也 503 非 40902）；R3 相邻变体实例（badrule）仍 503 CONFIG_INVALID；R4 正常实例 200；R5 无 Cookie 仍 401/40100（别把鉴权改松）；R6 503 带 `Cache-Control: no-store` 且不泄露内部依赖细节；R7 `npx vitest run` 基线 + points 专项。
积分上限类再加：cap=0 时抵 0 积分 → 200；4 分单抵 1 → 200 cap=1；100 元单 3000 放行 / 3001 拒（等号放行、超 1 分拒绝）。负控：把期望从业务码改成 200/401 去"修绿"，上述断言必须转红。

## 踩坑
- **GUI 可能只监听内网地址**（如 `192.168.x.x:18080`），`127.0.0.1:18080` 会 `Connection refused`；先 `ss -ltnp` 看绑定地址。
- `/studio-api/task/case` 的 update 里 `if (body.http !== undefined) merged.http = sanitizeCaseHttp(body.http)` —— 传半个 http 会丢 steps/extract，必须传整份。
- `/studio-api/task/case` 的 update 传 `result:'fail'` 会**再自动开一张缺陷卡**；修完重跑前务必先 `pending`。
- 产品代码常在**非 git 工作区**（如 `/home/lyf/dsh-workspace`），`git log/blame` 用不了：改用「代码坐标 + 真实 HTTP 二分 + 同场景旧用例 pass」三件套代替 blame。卡所在的 `demo-order` 只有 docs/，提交只加自己那份报告（别把并行会话的 `??` 文件一起 add）。
- 进「待测试」被「代码评审还没通过」拦住是**平台门禁**（0 代码卡也一样）：正确做法是推到 `review` + role=architect，并在评论里说明「评审只需核证据、无需看 diff」；不要自己 override。
- 一次批量登记 N 条同类用例全缺 Cookie/占位符 → 平台会派生 N 张假缺陷卡；**别逐卡改别人的用例**，在评论里按 caseId 列清单交测试侧，本卡只做自己那条的判定。
- 飞书云盘归档可能**平台级**失败（`api.not_found 1061044 upload markdown file failed: parent node not exist` = 需求 folder token 失效）：别反复重试、别怀疑自己的 artifact；用 `/studio-api/task/artifact` 的 `action=update` + `patch.content` 把正文回填到**与 docs 文件逐字符一致**（`len(content)==len(file)`），再把失败原因写进评论与 handoff。
- `studio_task_coding` 之后 `coding.verified` 可能是 `null`（无 worktree/无 git 校验），不是失败；如实写 `files`/`commits`/单测数即可。
