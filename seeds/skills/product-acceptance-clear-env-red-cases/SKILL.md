---
name: product-acceptance-clear-env-red-cases
description: 验收卡（待验收）因 ECONNREFUSED 环境性红用例卡住准出时用：新库单条重跑清红、独立探针+负控、签字边界与门禁收口。
whenToUse: 卡在「待验收」且看板门禁报「N 条用例不通过」、失败信息为 ECONNREFUSED 或锁态导致的 423 假红时。
tags: studio, 验收, 门禁, 环境假红, 踩坑
---
# 验收轮：把「环境性红用例」清成绿，再推 done

## 什么时候用

卡在「待验收」，人工签字已到位，但准出门禁卡在 **`N 条用例不通过`**，而失败信息是 `第 1 步：ECONNREFUSED`（服务没起）。这类红是环境假红，不是产品回归——套件自己也会说「像是环境/连接问题，按规则不开缺陷」。

## 一、先分清三种红，别急着修

| 症状 | 性质 | 处置 |
|---|---|---|
| `ECONNREFUSED`（目标端口没服务） | 环境 | 起真服务后按声明顺序重跑 |
| `期望 200 实际 423`（同一账号被前面用例锁了） | 有状态顺序 + 环境未重置 | 换新库重跑，不是缺陷 |
| `期望 423 实际 401` | 真回归 | 不动，开/留缺陷卡 |

## 二、正确起服 + 单条重跑（关键：一个进程生命周期内做完）

**不要用整卡 `studio_test_run(id)`** —— 它会连带跑同卡的 shell 探针（如 `c11-e03d`/`c12-f19b`），这些探针自己起停服务、**会把 8787 上的进程 SIGKILL 掉**（实测我的后台 job 在 suite 里被杀 → 10 条继续 `ECONNREFUSED`）。

做法：一个 bash/python 脚本里「起服 → 按声明顺序逐条 `POST /studio-api/task/case/run` → 停服删库」：

```python
# 关键点：新库 + 指定端口 + 逐条 caseId，顺序与用例声明一致
subprocess.Popen(['node','server/app.mjs'], cwd=WT,
  env={**os.environ,'ADMIN_DB':DB,'PORT':'8787'}, start_new_session=True)
post('/studio-api/task/case/run', {'id':TASK,'caseId':cid,'by':'<专家名>'})
```
- 面板接口监听在**宿主 IP**（如 `http://192.168.120.218:18080`），`127.0.0.1:18080` 是 connection refused，别被它误导成"面板挂了"。
- 有状态顺序用例（a1 正常流必须第一个跑）**必须新库**：前一轮把账号锁了，重跑 a1 会拿到 423 而假红。
- 跑完 `terminate()` + 删 `DB*`（含 `-wal`/`-shm`），否则报告里写"已删库"就是假话。

## 三、产品侧独立证据（别只贴别人的 run）

1. 自写探针，断言从需求口径重新推导（号对 a1–a14），**必须带一条辨别力负控**：同一请求、同库，锁行在 → 423，删锁行 → 200，证明 423 由锁定态产生而非密码/环境巧合。
2. 反枚举类需求比对**归一化后的逐字文案**（把 `\d+分钟` 替换成 `N分钟` 再比较），别只比 status。
3. 副作用类需求要比**前后快照**：`last_login` 不变、审计条数 = 1（不是"应该不会写"）。

## 四、收口顺序（本环境实测可用）

1. 报告落 `docs/<taskId>-acceptance.md` → `git commit`（分支保持卡 own branch）。
2. 登记交付物：`POST /studio-api/task/artifact` `{"id","action":"add","by","artifact":{kind,title,ref,stage:"accept",status:"delivered",content:<全文>}}`；**终检 `contentLen == 本地字符数`**（中文按字符，不按字节）。
3. 清单加一项「产品验收」并勾：**`/task/checklist` 只认 `text` 不是 `items`**（传 `items` 直接 400「未知字段」，这接口现在会硬拒而不是静默忽略）。
4. 评论：结论 + 三组证据 + 遗留。
5. `POST /studio-api/task/update` `{"id","by","patch":{"status":"done","handoff":{decision,assumptions,openQuestions,risks,impactScope}}}`；**别传 `artifacts`**（会整体替换冲掉正文）。
6. 复核 `POST /studio-api/task/gate` → `ready:true`。

## 五、坑

- **AI 签字会顶掉人的签字**：卡上已有 `actorKind=human` 的 signoff 时，**不要再调 `studio_task_signoff`**，否则覆盖成 agent，门禁立刻变成「验收签字是 AI 写的」。人工已签就只推状态。
- 云盘文件夹被删（`1061007 file has been delete`）：登记交付物时**不 sync**，正文进卡即可；报告里写明「待重建后单条 sync」，不要反复 sync、不要跑整需求 sync（会给别的卡补建文档）。
- 门禁通过后**需求级**可能还剩 `还没有需求级验收签字`（`requirement.signoff=null`）——那是人的活，AI 签同样不算，写进遗留即可。
- 并发会话可能在改同需求的另一张卡（实测 BUG-038 由另一会话处置中）：只改自己这张卡，别去关别人的缺陷卡；发现 `node server/app.mjs` 残留进程先看 `readlink /proc/<pid>/cwd` 再决定杀不杀（cwd 在主仓库的多半是别人的）。
