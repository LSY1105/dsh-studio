---
name: dev-false-premise-card-verification
description: 研发卡前提与仓库不符（声称已有字段/已有列）时，如何取证、做最小改动并收口
whenToUse: 研发卡描述里出现「接口已返回 XX 字段」「已有某功能」「只需加一列」等前提时，或做 AB 对照卡时。
tags: dev, verification, pro-table, studio
---
# 判断卡面「已实现/已返回」是否属实，并按最小改动收口

适用：研发卡描述里出现「接口已返回 XX 字段」「已有某功能」「只需加一列」这类前提，而仓库可能并非如此（AB 对照卡、二手需求常见）。

## 1. 先证伪/证实前提，别照着卡面直接写代码

```bash
# 全仓找字段名（卡面写的名字 vs 仓库真实名字）
grep -rn "note" --include=*.ts --include=*.tsx --include=*.mjs . | grep -v node_modules
grep -rn "remark" --include=*.ts --include=*.tsx --include=*.mjs . | grep -v node_modules
```

- 名字对不上是**高风险信号**：可能卡面写错，也可能要求新增字段。不要自作主张改名/迁移（会影响 POST/PUT、mock、表单、DB），也不要在列表里再叠一列同名字段。
- 起真服务打真接口，把字段名打印出来，比读代码更有说服力（本仓 server 只用 node 内置模块，无需 node_modules）：
```bash
# 先挑一个真空闲端口并落日志：本环境多卡并行，硬编码端口会被同事的探针占掉
PORT_CAND=18327; while ss -ltn | grep -q ":$PORT_CAND "; do PORT_CAND=$((PORT_CAND+1)); done
ADMIN_DB=/tmp/probe-$CARD.sqlite PORT=$PORT_CAND node server/app.mjs > /tmp/probe-$CARD.log 2>&1 &
SRV=$!   # 立刻确认归属：environ 里的 ADMIN_DB 必须是本卡的临时库、cwd 必须是本卡 worktree
tr '\0' '\n' < /proc/$SRV/environ | grep -E "^(PORT|ADMIN_DB)="
# 登录拿 token 后
curl -s -H "authorization: Bearer $TOKEN" "http://127.0.0.1:$PORT_CAND/api/orders?pageSize=50" \
 | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const b=JSON.parse(s);console.log(Object.keys(b.data[0]).join(','),b.total)})"
```
- **探针结果必须能证明来自自己的库**：若日志里出现 `EADDRINUSE`，curl 打到的是别人的 server（本仓种子数据相同，很容易看不出差别而误信）。先 `cat /tmp/probe-$CARD.log` 排除，再核对 `/proc/<pid>/environ` 的 `ADMIN_DB`；不符就换端口重跑，别把别人的数据写进卡里。
- 收尾只 kill 自己那个 PID（用 `/proc/<pid>/environ` 里的 PORT/ADMIN_DB 确认归属，`pkill -f "server/app.mjs"` 会连自己的 bash 一起杀掉，也可能误杀别人的卡）。

## 2. 找「卡面说已做」与「实际只做了一半」的差
本仓订单页的真实缺口：ProTable 会把每个非 option 列自动塞进高级查询区。列看着是只读展示，实际还有查询输入框；而 `GET /api/orders` 不支持该字段过滤（`?remark=加急` 返回 total=46 与不传一致），用户输入后静默返回全部——假控件。
- 判据：`@ant-design/pro-table/es/components/Form/FormRender.js` 里 `hideInSearch || search===false` 会被剔除。
- 修法：`{ title: '备注', dataIndex: 'remark', ellipsis: true, hideInSearch: true }`，1 行，不动接口。
- 要加搜索则必须后端补 `LIKE` + `OrderQuery`/`buildQuery` 一起改，别只改前端。

## 3. 验收清单里的「需求说明」类条目
dev 卡的 c1/c2/c3 往往是「背景/目标/边界」「验收标准可逐条验证」「影响范围与数据口径」——用 `studio_task_artifact` 写一份带 AC 表、影响范围表、数据口径表（存储列→接口字段→前端类型→空值表现→演示数据）的正文，再把证据（测试输出、探针输出、截图路径）贴进 §验证记录；勾选 note 里回指章节号。

## 4. 收口顺序与工具坑
- `studio_task_coding`（commits + files + testsTotal/Passed + context 里写清"卡面 note 与仓库 remark 的偏差"）→ `studio_task_artifact`（带正文）→ `studio_task_comment`（带 diff、命令输出、未做项）→ `studio_task_check` 逐条 → `studio_task_update`（status=review、role=architect，**不传 artifacts**）。
- 本环境这几个工具常报 `Error: recordAudit is not defined`，但**写入已成功**：每次报错后 `studio_task_get` 回读，确认已落库就不要再发（重发会造重复交付物/重复评论）。
- 没有 requirementId 时云盘「需求文件夹」不会生成（artifact.doc.token 为空），正文落在卡上即可，在评论里说明原因，别为一张小卡硬建需求把已交付需求打回未完成。
- 本机无 Chrome 时 `pnpm shots` 起不来：UI 级验证只能写"未覆盖 + 手工步骤"，同时用仓库既有的 `docs/screenshots/*.png` 作佐证，别声称截了图。
- 评论里 @架构师 会立即派单，但卡状态还是 dev；先发评论（含 diff/证据）再 `studio_task_update` 到 review，别只靠 @。

## 5. 自验命令（本仓）
```bash
pnpm install --prefer-offline   # 首次；esbuild 的 build script 被忽略是正常的
pnpm test                       # 7 vitest + 9 node:test = 16
npx tsc -b                      # 0 error
npx vite build                  # ✓ built
git checkout -- tsconfig.tsbuildinfo   # tsc 生成物，别混进提交
```
