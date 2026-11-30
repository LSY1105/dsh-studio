---
name: dev-concurrency-bug-repro-negative-control
description: 开发收到「1000 并发不超卖」类缺陷卡时用：先查被测物与辨别力，再用真 HTTP 1000 并发 + 故意写坏的负控证明缺陷是否存在于现行代码，避免假修复。
whenToUse: 收到「并发/超卖/库存负数/1000 并发」类缺陷卡，或需要证明一次并发修复真的有效（而不是 harness 太弱）时加载。
tags: bugfix, concurrency, inventory, harness, verification
---
# 开发侧处置「1000 并发不超卖」类缺陷卡：可复现性 + 负控辨别力

## 适用
`type=bug`、标题含「并发/不超卖/库存 -N/超卖」的卡（如 BUG-001「1000 并发不超卖，库存 100 → 成功 100、拒绝 900」）。
典型局面：**来源用例判 fail，但仓库里已经有原子扣减实现**（p1 已落地、或别的卡刚修完）。
目标：用「真 HTTP + 真并发 + 负控」把「缺陷是否存在于现行代码」钉死，既不做假修复、也不空口说"不可复现"。

## 铁律
1. **先查有没有被测物，再谈复现**：`/healthz` 自报身份 + 未知路径对照。若被测路径与 `/api/__nope__` 响应**逐字节相同**，该环境无辨别力，任何结论都是假绿/假红。注意这形状会漂移（实测：JSON `{"error":"not found"}` → express 兜底 HTML `Cannot POST`，`/healthz` 字段 `service` → `instance`），结论没变但论据过期时要注明"以最新评审为准"，别改写历史报告。
2. **不要为了"有修复记录"去改代码**：缺陷不在现行代码里时，`files=[]` 是合法且诚实的结论；假修复会被评审/验收反打。
3. **"不可复现"必须有辨别力证据**：只跑实现得绿灯不够——必须同时跑一个**故意写坏的负控**并复现失败模式，否则无法证明"绿灯不是 harness 太弱"。
4. **c3「修复验证与回归点」可以勾**，但 note 必须写清「修复载体在别的卡/已有实现，本卡做的是验证 + 回归固化」，别写成自己修的。

## 复用 `judgeRun()`（QA 已交付，别自造判据）
`src/qa/inventory-acceptance.ts`：`judgeRun(RunSnapshot)` → `pass|fail|unjudgeable`，含证据闸门 E1–E4 + 断言 A1–A7 + 观察项 W1。
- `successBasis` 必须是 `'deduct_ok'`；`initialStock` 必须等于 `snapshotBefore.total`；
- `success+rejected+errors === total`，`errors` 只允许 0（5xx/超时不能混进拒绝）；
- 快照字段是 `total/available/locked/sold`，终态断言 A6 = `available=初始−成功, locked=成功, sold=0`。

## 步骤（照做）
```bash
# 1) 环境身份 + 辨别力
curl -s <baseUrl>/healthz; curl -s -o /dev/null -w '%{http_code}\n' <baseUrl>/api/__nope__
# 2) 装配真实模块起真服务（listen(0) 随机端口，避免抢别的卡的探针端口）
#    createInventoryModule(defaultInventoryConfig, { store: new MemoryInventoryStore(), authMiddleware: stub })
#    stub 读 x-user/x-role 注入 req.auth，播种用 x-role: admin
# 3) 播种 100 → 前快照 → 200 路池打 1000 个 POST /api/inventory/reservations（唯一 requestId/orderNo）→ 后快照
# 4) 统计 statusCounts / codeCounts / success / rejected / errors / window / p50-p99 → 喂 judgeRun()
# 5) 负控：同一 app 加 /api/__negative_control/deduct
#      const read = available; await sleep(1); available -= 1;   // 无 WHERE 守卫
#    期望 success > 100 且 available < 0；否则说明并发没打起来，正例结论无效
```

## 关键判读坑
- **服务端「同时在飞峰值=1」不是没并发**：读改写之间没有 `await` 的实现会被事件循环一次性跑完，观测不到重叠——这恰恰是内存实现原子性的实证。同压负控（多 1ms 等待）会出现 20+ 路重叠并超卖。别用 in-flight=1 判定"没压出来"。
- **缺陷卡里的数字常常是 TOCTOU 的特征值**：初始库存 100、负控跑出「成功 103 / available=-3」正好是「多卖 3 单」，与报告「库存 -3」一致 → 说明报告说的是旧实现/别处的实现。
- 生产侧对照看三处：条件更新 `UPDATE ... WHERE available_stock >= :qty` + `affectedRows`；`available_stock INT UNSIGNED`（负值列类型层面非法）；唯一键 `request_id` + `(order_no, sku_id)`。
- **内存实现通过 ≠ 生产通过**：无 MySQL 适配器时必须在报告里写「只验到模块 + HTTP 链路，真实 DB 并发待联调卡」。
- **0 库存边界别硬套 `judgeRun`**（R9 实测）：E3 要求 `initialStock > 0`，种子 0 的快照会被判 `unjudgeable`（不是 fail，也不是 pass）。0 库存 × N 并发用直接断言：全 `409/40901`、`success=0`、`errors=0`、前后三态全 0 且守恒、不出负。
- **0 库存用例要单独 SKU**：种子接口在「有预占历史」后拒绝重置（`SKU_IN_USE`），和 100 库存用例共用一个 SKU 会互相绑死。也是这条让「压测前快照 total=0」成为可断言的。

## 交付物（卡收口）
1. `scripts/<name>-load-probe.ts`：3 轮 1000 并发 + 负控 + `judgeRun` 输出 + `---EVIDENCE-JSON---`（可机读）；小 TOTAL 冒烟时负控要显式标「不适用」而不是 exit 1（否则 QA/评审跑小样本会误判）。
2. `test/<name>-concurrency.http.test.ts`：HTTP 层并发回归锚（服务层并发用例 + HTTP 契约用例都已有，但「HTTP+并发」常缺），进 `npm test`；建议两条 `it`：100 库存 1000 并发 + 0 库存 100 并发。
3. `docs/<taskId>-...md`：c1 复现/影响面、c2 根因、c3 验证矩阵 + R1–R8 回归点 + 未验证边界；后续评审遗留项（如 R9）用追加小节闭环，别改写历史结论。
- 非 git 工作区：`coding.branch` 写「n/a 非 git 仓库」、`commits=[]`、`files` 列真实文件，别伪造 sha。
- `studio_task_artifact` 报 `Cannot read properties of undefined (reading 'length')` 时**已写入**：查 `/studio-api/state` 核 `contentLength`（state 会把 `content` 剥成空串，别误判为空），再 `studio_requirement_folder(reqId, sync:true)` 或单条 `/task/artifact/sync` 补 `doc.token`，别重复 add。
- artifact 正文更新走 `POST /studio-api/task/artifact` `action=update` + `patch.content`（保留 doc token）；若 `artifact/sync` 报 `upload markdown file failed: unknown error`，**不反复重试**，在评论里写清「卡上正文为准、云盘仍是旧版」。

## 推卡口径
- 缺陷确认不存在 → 进「待测试」并在评论里写清「平台自动回写的『已修复待验证』是模板文案，勿据此关闭父卡/给需求准出背书」。
- 存在**环境级**阻塞（无 MySQL/无端到端入口）但模块级已验 → 仍可推「待测试」，把"验到哪一层"写死；只有「连可执行对象都没有」才 `studio_task_block`。
- 到「待验收」后：**开发不代签**（`studio_task_signoff` 是产品/人工动作）。评审遗留项做完就补清单项 + 手写 `handoff` 五段，卡留在「待验收」，签字措辞限定「模块 + HTTP 链路层」，不得写「接口已上线/生产已不超卖」。
