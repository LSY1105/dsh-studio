---
name: qa-ac-shell-probe-unmounted-module
description: 对「已实现但未挂载」的模块做 AC 级验收时加载：自包含真 HTTP 宿主、一 AC 一订单、add_cases 的 shell 字段在顶层。
whenToUse: 卡上模块已实现但 app.ts 未挂载、平台环境对目标路由 404 时
tags: qa, shell-case, studio, http-probe, refund
---
# 已实现但未挂载的模块：AC 级真 HTTP 验收

## 何时用
卡上的模块已交付（`src/xxx/*.ts` + 单测），但 `src/app.ts` 没挂载它、平台默认环境（如 18099 的 qa-demo-host）对目标路由一律 404。
典型：`grep -n "<模块>" src/app.ts` → 0 行 + 代码注释写「依赖未落地，暂不改 app.ts」。

## 铁律
- **404 ≠ 缺陷**：平台 http 用例打未挂载路径只会得到全 404，判 fail 必开假缺陷卡。
- 不要为了「可执行」去猜 URL 或改产品代码挂载（挂载依赖别的卡的真实存储）。
- 用 **shell 用例 + 自包含宿主**：脚本自己起宿主、打 TCP、断言、退出码即结论。

## 脚本骨架（`scripts/qa-<x>-acceptance.ts`，测试资产）
```ts
const app = express(); app.use(express.json());
const mod = createXxxModule(config, { authMiddleware, store, member }); // 复用真实工厂
app.use('/api/points', mod.router);
app.post('/__qa/login', ...)   // 真实登录有验证码 → 直接签真实会话，客户端带 Cookie: sid=
app.get('/__qa/account', ...)  // 读内存余额，断言「只动账一次」
const server = app.listen(0, '127.0.0.1');  // 随机端口，避免与他人宿主抢端口
```
- **一 AC 一订单 + 一会员账户**：余额断言为绝对值，与用例顺序无关（实测踩过：AC-13 与 AC-15 复用同订单 → 累计退满，AC-15 假红 409）。
- 每次调用新建宿主（状态归零），`--only=AC-5` 逐条跑 → 每条都是新进程、可反复重跑。
- 断言输出固定标记：每条 `[AC-n] PASS <实测值>`，结尾 `RESULT PASS n/m`；平台用例断言 `expectExit:0 + expectContains:"RESULT PASS 1/1"`，**不要** expectNotContains 通用词。
- 固定被测版本：非 git 仓库时 `sha256sum src/** > before`，跑后 `sha256sum -c` 核对，证明结论对应同一份代码。

## `studio_task_add_cases` 的字段坑（实测）
shell 用例的字段在**顶层**，不是嵌套 `shell:{}`：
```json
{ "title": "...", "pointId": "p3", "command": "npx tsx scripts/qa-x-acceptance.ts --only=AC-5",
  "cwd": "/home/lyf/dsh-workspace", "expectExit": 0, "expectContains": "RESULT PASS 1/1" }
```
写成 `{ "shell": { "command": ... } }` 会被整批拒绝：「既没有 path（接口）、command（shell）也没有 db（浏览器）」。
`cwd` 必须显式给（`config.testing.shellCwd` 常指向别的仓库）；platform 的 `studio_task_case` 不支持 shell，shell 只能走 `add_cases`。

## 收口
1. 本机先跑（全量 + 单条）→ 2. `studio_task_add_cases`（第一条会当场试跑）→ 3. `studio_test_run` 全量真跑 → 4. `studio_task_artifact(kind=report)`（正文含逐条实测值 + 未覆盖清单）→ 5. `studio_task_check` 逐项勾（附命令与结果）→ 6. 按当前位置推进；**评审闸门 pending 时不要越权推「待测试」**，评论 @评审人并留 handoff。

## 云盘归档失败（本例）
`studio_task_artifact` 登记成功但 `doc.error: api/not_found 1061044`；`studio_requirement_folder(sync:true)` → 20 件全失败。判定为需求文件夹在云盘侧不存在/无权限，**不是本单交付物的问题**：正文照常落 artifact + `docs/`，评论里写明错误码与复现命令，请管理员修文件夹。
