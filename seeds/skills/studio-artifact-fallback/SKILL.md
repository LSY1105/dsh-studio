---
name: studio-artifact-fallback
description: 交付物登记/回填失败、被 task_update.artifacts 冲掉、或需要从 SQLite 快照逐字节找回正文时加载。
whenToUse: studio_task_artifact 报错、交付物正文为空壳、或卡上交付物被 studio_task_update(artifacts) 清空需要恢复时。
tags: studio, artifact, feishu, fallback, sqlite
---
# 交付物登记失败时的兜底路径（Studio）

## 症状
`studio_task_artifact` 对某张卡**稳定**返回：

```
Error: Cannot read properties of undefined (reading 'length')
```

已验证最小参数（只给 `id`/`kind`/`title`）和 `sync:false` **同样失败**。
**关键**：这个报错发生在**变更已经写入之后**（返回阶段才抛），所以「失败」的调用可能已经建了重复交付物。**先核对再重试，不要盲目重试原参数。**

实测补充：失败的调用不仅建了 artifact，还会把文件同步进飞书需求文件夹（`created_time` 早于报错时刻），云端会留下**孤儿 .md**，需要单独清理（见坑 6）。

## 症状变体：artifact 建了但 `content` 是空壳（t-70bca688 实测）
`Error: recordAudit is not defined` 之后回读：artifact 的 `kind/title/ref/stage/by` 都对，**正文长度 0** —— 不是 add 失败，是正文没落库。

- `/studio-api/state` 里 **`content` 被剥离成空串**，只看 `contentLength`；要看正文必须用 `studio_task_get`（它返回完整 content）。别拿 state 的 `"content":""` 当"没写进去"的证据。
- 回填只需一次 `POST /studio-api/task/artifact`，`action=update` + `artifactId` + `patch.content`（+ 顺手补 `ref` 指向本地 md 全文），**不要重新 add**（会多一条重复交付物）：
  ```bash
  python3 - <<'PY'
  import json
  p='/abs/docs/t-xxx.md'
  json.dump({"id":"t-xxx","action":"update","artifactId":"a1-xxxx","by":"专家名",
             "patch":{"content":open(p,encoding='utf-8').read(),"ref":p}},
            open('/tmp/art-upd.json','w'), ensure_ascii=False)
  PY
  curl -s -X POST $BASE/studio-api/task/artifact -H 'content-type: application/json' \
       --data-binary @/tmp/art-upd.json | python3 -c "import json,sys;print(json.load(sys.stdin)['task']['artifacts'][0]['contentLength'])"
  ```
- 终检口径：`contentLength` 与 `wc -m <文件>` 相等（中文按字符计，别用 `wc -c`）。

## 兜底：走面板用的 HTTP 接口
Studio 面板接口挂在宿主 IP 上（`127.0.0.1` 不监听，连 000）：

```bash
BASE=http://192.168.120.218:18080          # 用 runtime context 里的 GUI 地址，端口一致
curl -s -o /dev/null -w '%{http_code}\n' $BASE/studio-api/state   # 先探活，应 200

# 登记交付物（带 ref 时正文从文件读，不必内联 content）
cat > /tmp/artifact.json <<'JSON'
{"id":"t-xxx","action":"add","by":"专家名","artifact":{"kind":"requirement",
 "title":"标题（会当文件名）","ref":"/abs/path/docs/t-xxx-yyy.md",
 "stage":"clarify","status":"delivered"}}
JSON
curl -s -X POST $BASE/studio-api/task/artifact -H 'content-type: application/json' \
     --data-binary @/tmp/artifact.json -o /tmp/resp.json -w '%{http_code}\n'
python3 -c "import json;d=json.load(open('/tmp/resp.json'));print([(a['id'],a['title'],len(a.get('content',''))) for a in d['task']['artifacts']])"
```

- `remove`：`{"id","action":"remove","artifactId"}`
- `update`：`{"id","action":"update","artifactId","patch":{...}}`（patch 与旧条目合并，**doc 会保留**）
- 归档飞书云盘仍用工具：`studio_requirement_folder(id:<reqId>, sync:true)`，看「共 N 件，成功 N 件」。

## 坑（踩过，务必看）
1. **`studio_task_update(artifacts:[...])` 是整体替换**，不是追加。它会把已有带正文的交付物冲成 `title=路径、ref=""、content=""` 的空壳。只在首次登记（卡上还没有交付物）时用；已有交付物时**只用 artifact 接口**。真实事故：t-a5939564 上被这一下冲掉 5 条记录，只能靠 `docs/` 本地文件重建。
2. 冲掉后想修回：先 `update` 回 `kind/title/ref/stage/status`，**并且回填 `doc.token`**，否则下次 sync 会在云盘里再建一份同名新文档，文件夹里出现重复。
3. 找回已有云盘文档 token：

   ```bash
   lark-cli api GET /open-apis/drive/v1/files \
     --params '{"folder_token":"<folderToken>","page_size":50}' \
     --jq '.data.files[] | {name,token,type}'
   ```

   文件名规则：`<卡编号>-<kind标签>-<标题去标点>.md`，例如 `REQ-003-需求-下载有效期 需求说明（业务规则-验收口径-影响范围）.md`。
4. 别把中文摘要塞进 `artifacts` 数组：`studio_requirement_folder` 会把它当文件路径，报 `--file must end with .md`。摘要写进评论。
5. `sync` 后正文会从 `ref` 文件读回并写进 `artifact.content`（`content` 长度>0 说明文件读到了）。核对方式：

   ```bash
   curl -s $BASE/studio-api/state | python3 -c "import json,sys;s=json.load(sys.stdin)['state'];t=[x for x in s['tasks'] if x['id']=='t-xxx'][0];print(t['status'],t['role']);[print(a['id'],a['kind'],a['title'],len(a.get('content','')),(a.get('doc') or {}).get('token')) for a in t['artifacts']]" 
   ```

   ⚠️ 这条管道写法会被 heredoc 吞掉 stdin，脚本写到 `/tmp/state.json` 再解析更稳。
6. **孤儿云盘文件清理**（失败调用/被冲掉的条目留下的空壳）：先 `list files` 按 token 核对，确认卡上已无对应 artifact，再删；`+delete` 必须带 `--type file`，否则静默不生效：

   ```bash
   lark-cli drive +delete --file-token <token> --type file --yes
   lark-cli api GET /open-apis/drive/v1/files --params '{"folder_token":"<folder>","page_size":50}' --jq '.data.files[].name'
   ```

   一次误用 `task_update.artifacts` 会留下多个 `REQ-XXX-交付物-...md` 空壳，清到文件夹只剩「卡编号-类型-标题」的真实交付物为止。

## 更省事的兜底：`/task/artifact/sync` 单条归档（t-cf8e381d 实测）
报错调用其实**已经把 artifact 与正文写进卡**（先 `GET /studio-api/state` 核对：该条 `content` 长度>0、`doc` 为空）。
此时**不要**重试 `studio_task_artifact`、也**不要**跑整个需求的 `/requirement/sync`（会给同需求其他卡的交付物补建文档 = 动了别的卡），
改用面板的单条归档接口（只影响这一条）：

```bash
# 1) 只同步这一条交付物 → 建云盘文档并回填 doc.token
echo '{"id":"t-cf8e381d","artifactId":"a1-2829"}' \
  | curl -s -X POST $BASE/studio-api/task/artifact/sync -H 'content-type: application/json' --data-binary @- \
  | python3 -c "import json,sys;d=json.load(sys.stdin);print(d['ok'],[(w['id'],w['doc'].get('token')) for w in d['written']],d['errors'])"

# 2) 若正文是精简版，用本地文件覆盖 content，再用同 token 覆盖写（不会新建文档）
python3 - <<'PY'
import json
body={"id":"t-cf8e381d","action":"update","artifactId":"a1-2829",
      "patch":{"content":open('/abs/docs/t-xxx-yyy.md',encoding='utf-8').read()}}
open('/tmp/art-upd.json','w').write(json.dumps(body,ensure_ascii=False))
PY
curl -s -X POST $BASE/studio-api/task/artifact -H 'content-type: application/json' --data-binary @/tmp/art-upd.json >/dev/null
echo '{"id":"t-cf8e381d","artifactId":"a1-2829"}' \
  | curl -s -X POST $BASE/studio-api/task/artifact/sync -H 'content-type: application/json' --data-binary @- >/dev/null   # 有 doc.token 时走 +overwrite
```

终检两件事：卡上 `content` 字数 == `python3 -c "print(len(open(path).read()))"`；`lark-cli api GET /open-apis/drive/v1/files` 里该卡只有 1 份文档（token 未变 = 覆盖而非新建）。

## 完整修复流程：误用 `task_update.artifacts` 冲掉交付物（t-fcc19304 实测，可照抄）

现场：卡上原有 2 条带 doc 的 report 被压成 1 条 `kind=other, ref="", content=""` 空壳，云盘多出
`BUG-006-交付物--home-lyf-dsh-workspace-docs-t-fcc19304-bug006-qa-verify.md.md`（路径被当文件名）。

**关键发现：`action=add` 的 payload 可以直接带 `doc`，服务端会原样保存** —— 这样重建后云盘 token 不变，
不会产生重复文档，比「先 add 再 update 回填 token」少一次 sync 风险。

```python
# 1) 逐条重建：正文从本地 docs/ 读回，doc 带原 token/url/name
item = {"id":"t-xxx","action":"add","by":"原始作者名","artifact":{
  "kind":"report","title":"<原标题，一字不改>","ref":"/abs/docs/xxx.md",
  "stage":"dev","status":"delivered","content":open(path,encoding='utf-8').read(),
  "doc":{"token":"<原 token>","url":"<原 url>","name":"<原 doc 名>"}}}
# POST /studio-api/task/artifact  --data-binary
# 2) remove 掉空壳 artifactId
# 3) 删孤儿云盘文件（空壳那次 add 会给它自己同步一个新 token！）
#    lark-cli drive +delete --file-token <newtoken> --type file --yes
# 4) 终检：卡上 N 条交付物 content 长度与本地 wc -m 基本一致、by 正确、doc token=原件；
#    云盘 folder list 里该卡只有「卡编号-类型-标题」的真实文档
```

坑：**空壳 artifact 被 add/sync 过也会拿到自己的 `doc.token`**（本次 `ApEBbuW28oiH2QxaSAlctvq8nVg`），
只 remove artifact 不会删云盘文件，必须 `+delete --type file` 单独清。

## 没本地文件也能逐字节找回：从 SQLite 快照恢复（t-438a9e73 实测，2026-11-20）

最稳的一招：**Studio 的持久化是 SQLite，`snapshots` 表保留最近 10 版完整 state**。被冲掉的正文只要在
过去某个快照里，就能**逐字节**取回，不依赖本地 `docs/` 是否还在（连别人的报告也能救回来）。

```bash
DB=/home/lyf/.dsh/dsh-studio.db     # 路径见 GET /studio-api/state → state.storage.db
# 表结构：snapshots(id, at, revision, bytes, blob) / meta / sessions / locks
# 注意：没有 state 列，正文在 blob 里；sqlite3 CLI 可能没装，用 Node 内置 node:sqlite（Node 22+）
node -e '
const {DatabaseSync}=require("node:sqlite");
const db=new DatabaseSync("/home/lyf/.dsh/dsh-studio.db",{readOnly:true});
for(const r of db.prepare("select id,at,blob from snapshots order by at desc limit 6").all()){
  const t=(JSON.parse(r.blob.toString("utf8")).tasks||[]).find(x=>x.id==="t-xxx");
  console.log(r.id,r.at,(t.artifacts||[]).map(a=>`${a.id}:${a.kind}:${(a.content||"").length}`).join(" | "));
}'
```

挑出「冲掉之前」那个快照（上例会看到某几行还是 `a1-d2c3:report:5038 | a2-bb82:cases:4071`），取出原文写盘：

```bash
node -e '
const fs=require("fs");const {DatabaseSync}=require("node:sqlite");
const db=new DatabaseSync("/home/lyf/.dsh/dsh-studio.db",{readOnly:true});
const st=JSON.parse(db.prepare("select blob from snapshots where id=18687").get().blob.toString("utf8"));
const t=st.tasks.find(x=>x.id==="t-438a9e73");
for(const a of t.artifacts) fs.writeFileSync(`/tmp/recover-${a.id}.md`,a.content,"utf8");
'
diff -q /tmp/recover-a2-bb82.md /home/lyf/repos/demo-order/docs/t-438a9e73-qa-test-report.md   # 期望无差异
```

再按上面 `action=update` + `patch` 原位回填，最后用 `content===原文` 做逐字节断言（不是只比长度）。
**要点**：先 `diff` 确认本地文件与快照原文一致，再回填 —— 这样「谁的正文」不会张冠李戴。

## 记住
正文永远先落到 `docs/<taskId>-<slug>.md`；`artifacts` 只登记路径。评论里写明「工具异常 + 原始报错 + 改走的路径」，并把交付物 id 写对（重登记后 id 会变）。
**推进状态时永远不要顺手传 `artifacts` 字段**——推进和登记是两件事，分开做。
