---
name: dev-changes-requested-fix-round
description: 评审 changes_requested 返工：先复现再修、变异负控、契约改名与跨卡资产收口
whenToUse: 收到架构评审 changes_requested、要改校验/鉴权/装配契约并补断言时
tags: review, fix-round, mutation-test, auth-contract, studio
---
# 收到架构评审 changes_requested（M1/M2 类必改）后怎么收口

适用：卡在「待评审」被评审打回，要求改 1–2 处校验/边界 + 补断言（典型：输入脏数据未 fail-closed、校验与比较用值不一致）。

## 1. 先复现，再动代码（不要相信报告，也不要先改）
写一个临时探针放在工作区根（`npx tsx` 需要能解析项目依赖），把**缺陷现象**打出来，贴进评论：

```ts
// .probe-m1m2.ts
const r = fn(badInput); console.log(JSON.stringify(r.diffs.map(d => [d.key, d.fields])));
// 先测「未抛错 / 匹配数为 0 / 产出 2 条缺单」这种可判定的错，而不是「看起来不对」
```

评审报告里给了复现命令就照跑一遍，确认数字一致再改（本会话实测：`matched=0 diffs=[[" R1 ",["missing"]],["R1",["missing"]]]` 与报告完全一致）。

## 2. 修「根」而不是修「症状」
- 报告说「A 用 trim 值校验、B 用原值比较」时，不要只在调用处补 trim —— **把宽松的那个 helper 本身收严**（去掉内部 `trim`），否则同一个坑下次从别的调用点再犯。
- 取「拒绝（报错）」而非「静默归一」是资金/对账域的常见裁决：trim/归一会让清单里的键与源系统对不上号、排障断链。加错误信息要带**字段名 + 原值**（`JSON.stringify` 原值），排障才知道是哪种空白。
- 只改评审点名的那两处；顺手给同族字段加校验（如 orderNo/status）属于扩范围，要在评论里写「为什么不动」而不是默默加。

## 3. 顺序很关键：**先修，后补用例**
平台对 fail 的用例会**自动开缺陷卡**。若在修复前就把 M1/M2 的断言挂上去 → 必然红 → 派生一张假缺陷卡，还得自己 triage。
正确顺序：改代码 → 本机跑通 → 补单测/探针 → 再 `studio_test_run` → 新用例登记成 pass。

## 4. 断言要有辨别力：补一次「关掉校验」的变异负控
```bash
cp src/x.ts /tmp/x.bak
python3 - <<'PY'   # 把新加的校验改成 if (false)
s=open('src/x.ts').read().replace("if (key !== key.trim()) {","if (false) {")
open('src/x.ts','w').write(s)
PY
npx tsx scripts/probe.ts | grep -E '^(FAIL|PASS=)'   # 期望：新断言 FAIL、exit 1
cp /tmp/x.bak src/x.ts && sha256sum src/x.ts          # 与改前一致才算还原
npx tsx scripts/probe.ts | tail -2                    # 期望：全绿
```
这一条把「断言只是复述实现」和「断言真的拦得住回归」区分开，也是评审最认的证据。

## 5. 同时要做的收口
- 单测数量变了 → `studio_task_coding` 重新登记（testsTotal/testsPassed + 新 sha256 + 本轮改了哪几个文件）。
- 文档**只更新受影响的段落**：口径表加一行「首尾空白显式拒绝」、错误码族补触发条件、§5 证据换新数字、再追加一节「首轮评审修复记录（复现→修复→自验→对未决的回应）」。别整篇重写（容易丢旧证据）。
- 交付物正文要**回填**：面板 `POST /studio-api/task/artifact {"action":"update","artifactId":...,"content":新全文}`，再 `POST /studio-api/task/artifact/sync` 重归档；终检 `contentLength == len(本地 md)`（本会话 14280 == 14280）。
- 清单里若被评审新增了「产品拍板」类条目（如 A5/A6/A7 未追认），**不勾**、在评论里说明归属；进度到 review 即可。
- `studio_task_update` 只传 `status`/`role`/`handoff`，**绝不传 artifacts**（整体替换会冲掉正文）。

## 6. 交接给复评的三句话模板
1. 要你做什么：跑哪两条命令、期望什么输出（我给的是 `PASS C13/C14`、`PASS=16 FAIL=0`、31 条单测）。
2. 不要做什么：别改成静默 trim；别把上游缺口（保护带/落库）塞进本卡。
3. 风险点：真实数据带空白现在会**整批失败**，这是有意为之，应在上游清洗。

## 7. 评审要求「改装配契约」（如 authMiddleware → internalAuth）时
资金接口的鉴权改名不是纯改名，会打断全仓调用方，按这个顺序收：

1. **先 grep 全仓调用点**：`grep -rn "createXModule\|authMiddleware" src test scripts`。区分「本卡文件」与「其他卡的测试资产」（如 `scripts/qa-<other>-*.ts`）。
2. **让旧装配 fail-closed，而不是兼容**：`index.ts` 里 `if (typeof deps.internalAuth !== 'function') throw new Error('[x] internalAuth 必填：资金接口不得使用会员会话鉴权')`。旧调用方会在装配期拿到可读错误——比 `router.use(undefined)` 的运行时 500 好定位，也比悄悄回退到会话鉴权安全。
3. **本卡文件全部切到新契约**：controller 依赖名、挂载示例、单测（用真实 guard 而不是 stub，顺带断言空 token 装配期抛错）、selftest、探针。
4. **跨卡资产不越界改，但要列清单交接**：把文件路径写进评论/handoff（「重启时会 fail-closed，需其 owner 机械改名」）。改别的卡的脚本会污染它的证据（尤其它的断言前提可能已被新契约推翻）。
5. **探针要改成正负控**：评审给的旧探针常是「只打印 REPORT」。改成 `check()` + 失败 exit 1，并保留负控（无 token/错 token/仅 Cookie 三路都 401 且余额/流水零变化），再加一路「正确 token 200」证明不是全拒。
6. 变异负控至少两个：关掉新增的参数校验 → 参数探针变红；把 token 比较改成 `if (false)` → 鉴权探针变红。还原后 sha256 对齐。
