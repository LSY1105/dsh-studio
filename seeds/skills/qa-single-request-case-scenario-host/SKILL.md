---
name: qa-single-request-case-scenario-host
description: 待测试卡要用平台单请求接口用例覆盖「多步才能到达的状态」（未审批/已通过/已拒绝/已过期/改价后）时加载：自建场景重置宿主、seed 走真实写路径、真时钟与冻结时钟的取舍、expectContains 连续片段、旧 demo 替身绿用例的处置。
whenToUse: 验收条件需要多步状态、而平台接口用例只支持单请求时；或要把历史 demo 替身绿用例换成产品代码宿主用例时。
tags: qa, studio, http-host, test-cases
---
# 平台单请求用例 × 有状态业务：场景重置宿主

## 什么时候用
卡在「待测试」，验收条件需要「多步操作后的状态」（未审批 / L1 已批 / 已通过 / 已拒绝 / 已过期 / 已下线 / 改价 version+1）才能验，但 `studio_task_add_cases` 的 http 用例**不支持 steps**（它只落 `method/url/body/expectStatus/expectContains/headers`；`steps` 只在面板 `/task/case` 的 http 定义里，工具层写不进去）。

## 1. 别急着写用例：先确认「被测物能不能被单请求命中」
```bash
grep -n "createApplication" src/application.ts   # 有没有可复用的路由表工厂
curl -s -H 'x-test-user-id: u' http://127.0.0.1:PORT/__identity   # 宿主是否产品代码装配
```
没有工厂就先看 `src/app.ts` 能否 import；有工厂就用它搭 QA 宿主（与生产同一张路由表），**不要**拿手写替身（demo 18099 这类）当证据。

## 2. 宿主骨架（`scripts/qa-<card>-host.ts`，测试资产，不改产品代码）
```ts
let current = build();                       // build(): createApplication + 内存 Store + stub 鉴权
app.use(async (req, res, next) => {
  const scn = String(req.get('x-qa-scenario') ?? '').trim();
  if (scn === '') return next();             // 无场景头 = 保留状态（顺序探针可跨请求累积）
  current = build();                         // 有场景头 = 清空
  await seed(current, scn);                  // 种子必须走真实写路径：saveConfig→decide→revoke
  next();
});
app.get('/__identity', (_q, r) => r.json({ productCode: true, qaHost: 'qa-<card>' }));
app.get('/__orders', async (_q, r) => r.json({ total: store.size(), orders: await store.list() }));
app.use((req, res, next) => current.app(req, res, next));   // 代理到产品 app
```
- 每个用例 `headers: {"x-qa-scenario":"pending20"}`，断言仍打在**产品路由**（createApplication 挂载）上，不绕过状态机、不伪造响应。
- 种子里 `if (!r.ok) throw` —— 种子失败要 500，不要静默种半个场景（否则后续断言红得莫名其妙）。

## 3. 时钟：**用真实时间**，别冻结
- 冻结时钟（`now: () => T0`）会让「按真实 now 构造的生效窗口」全部判错：上游探针用 `effectiveStart=Date.now()`，你要冻结到 2023 就会得到 403，毒化交叉验证。
- 时间窗闭区间不要去猜记录 `at`：写 shell 探针，先取 `[.records[].at] | min/max`，再回查 `from=min&to=max`、`from=max+1`、`to=min-1`（动态断言才是真闭区间）。
- 平台 HTTP 用例只做静态窗口：`from=0&to=4102444800000`（2100 年）命中全量、断言最后一条 `"id":"rec-4"`。

## 4. expectContains 是**连续子串**
按真实响应字段顺序截取，例如 `"summary":{"total":4,"submits":2,"approvals":2,"rejections":0,"revokes":0,"versions":[1,2]`；自增 id（`req-2`/`cfg-1`）只断前缀 `"requestId":"req-`，锁死编号会在重启后假红。

## 5. 卡上已有的旧绿用例必须先处理
```bash
# 看 lastRun.env / lastRun.preview：env=demo 且响应体形如 {"code":"40301"}（字符串）多为替身
studio_task_case action=remove caseId=<旧>     # 已可执行的老用例 add_cases 无法原地改（同名会跳过）
```
然后按产品宿主绝对地址（`http://127.0.0.1:PORT/...`）重建；相对地址会用 `defaultEnv.baseUrl`（常指向 demo 替身，且 `studio_test_run` 会先探活该 env，替身挂了直接「一条都没跑」）。

## 6. 执行与收口
- `studio_test_run` **串行**跑全部 executable（shell 也跑），所以「每请求重置」的 HTTP 用例和「顺序累积」的 shell 探针可以共存；但 shell 探针别带 `x-qa-scenario`，否则会互相清库。
- shell 用例：`cwd` 写绝对路径，`expectContains` 用探针汇总行（`PASS=117 FAIL=0`）；默认 timeout 30s，超时会被杀而不是「退出码 1」。
- 非 ASCII 查询参数必须百分号编码（`code=%E6%8A%98%E6%89%A3`）；裸 UTF-8 会被 Node HTTP 解析器挡在 400 空体，测不到业务 `40000`。
- 用例总数上限 60；失败会自动派生缺陷卡，**先本地探针跑绿再 `studio_test_run`**，不要用平台当调试器。
- e2e 没前端就 `studio_task_test_plan` 写「不适用 + 理由」，三条线才不留缺口。
