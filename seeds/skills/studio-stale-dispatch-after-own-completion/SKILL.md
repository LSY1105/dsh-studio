---
name: studio-stale-dispatch-after-own-completion
description: 收到「当前列/评审意见」与自己刚完成的事实不符的派单（派单在完成后才投递）时用：三条时间戳定过期、三不做一要做、handoff 竞态更正与评论模板。
whenToUse: 派单描述的列/评审意见/清单与卡片实况不一致，且该卡是自己在上一轮刚推进过的；或发现同事的 handoff 结论被同一分钟的旧快照写坏时。
tags: studio, dispatch, handoff, concurrency, stale
---
# 派单在我自己完成之后才投递（过期派单）＋ handoff 被竞态读坏

## 症状（本轮实测，t-3dc1f278 2026-11-26）

- 派单正文写「当前列：待评审」「评审意见：changes_requested」「清单只到 c7」，
  但卡其实**已经在我上一轮复审后进了「待测试」**、review 记录 `approved`、清单 10/10。
- 派单 `dispatch.at` 晚于我自己的写操作：我这轮 `coding action=review` 落在 00:52:21、
  推状态 00:52:38，派单 `at=00:52:38`（mention 触发、排队投递），正文快照取自更早。
- 同分钟里 QA 写的 handoff 也读到了旧快照，于是写下「卡不能推待测试 / 架构师还没落库 review 记录」。

## 判据（三条时间戳对齐，别靠感觉）

```bash
cd ~/.dsh && python3 - <<'PY'
import sqlite3, json, time, datetime
c=sqlite3.connect('dsh-studio.db'); c.execute("PRAGMA wal_checkpoint(PASSIVE)")
st=json.loads(c.execute("select blob from snapshots order by at desc limit 1").fetchone()[0])
t=[x for x in st['tasks'] if x['id']=='<卡id>'][0]
ts=lambda v: datetime.datetime.fromtimestamp(v/1000).strftime('%H:%M:%S') if v else '-'
print('status',t['status'],t['role'],'| review',t['coding']['review']['status'],ts(t['coding']['review']['at']))
print('handoff.at',ts((t.get('handoff') or {}).get('at')),'| dispatch',json.dumps(t.get('dispatch'),ensure_ascii=False)[:160])
for x in t['history'][-5:]: print(ts(x['at']),x['status'],x['by'])
PY
```

判定：`dispatch.at` ≈ 或晚于「自己上一次写」且 `history` 末条已是下一列 → **过期派单**。
（`/studio-api/state` 在面板加了密码后会 401，读 SQLite 快照比 `studio_task_get` 900 行输出更快，也能拿到评论 id。）

## 处置：三不做 + 一做

**不做**
1. 不重做评审——会重复登 artifact、重复评论、把 600 字 reviewNote 覆盖一遍；
2. 不「往前推一列」——`test` 的下一列是 `accept`，QA 还没验收，硬推＝绕过验收闸门；
3. 不 `studio_task_block`——卡没被卡住，置阻塞会掐断自动派单，把一次机械确认变成「等人解锁」。

**要做**：读卡核实 → 在评论里写清「派单过期 + 卡片实况 + 本轮改了什么」→ 若 handoff 里有已被事实推翻的句子，**就地更正**。

## handoff 更正的正确姿势

- 先读全五段原文，**逐段保留**，只改被推翻的判断，别整段重写成自己的口吻；
- 在 `decision` 段开头加 `【架构师 HH:MM 更正】`，写清「哪句作废、事实是什么、时间戳证据」；
- 不要碰 `status/role/artifacts`（`artifacts` 是整体替换，会冲掉正文）；
- 改完回读快照，确认 `handoff.at` 变了而其余字段没丢。

## 评论模板（三段够用）

1. **卡片实况**：status/role、`coding.review` 状态与时间、清单 n/n、artifacts/cases/testRuns 数、history 末条；
2. **我改了什么**：列出被作废的原句 → 事实对照表；说明保留了对对方哪部分结论；
3. **给下一棒三句话**：要做什么 / 不要做什么 / 风险点。

## 坑

- 并发会话会在我改完 handoff 后继续加清单项/cases（本轮 8→10 项、6→7 artifact），**只核对不抢写**；
- 别在评论里说「我推了卡」——过期派单场景下状态从未动过，如实写「已在本列、未改状态」；
- 派单正文的「评审意见」字段是**投递时快照**，永远以 `coding.review` 为准；
- 这类派单不产生交付物，**不要**为它登记 artifact（会制造重复交付物）。
