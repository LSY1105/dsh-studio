---
name: weknora-selfhost-retrieval
description: 自建 WeKnora 接入与排障：source 三坑、Ollama shim(embed+chat)、SSRF、API Key 能力与轮换、幂等写入、knowledge-search 用法
whenToUse: 要把自建 WeKnora 接进 DSH、文档入库后检索不到、RAG 问答报 unsupported source/403、或重复同步堆切片时
tags: weknora, rag, embedding, selfhost, troubleshooting
---

---
name: weknora-selfhost-retrieval
description: 自建 WeKnora 接入与排障：source 三坑、Ollama shim(embed+chat)、SSRF 白名单、入库与 knowledge-search、API Key 能力
whenToUse: 要把自建 WeKnora 接进 DSH、文档入库后检索不到、RAG 问答报 unsupported source 或 403 时
tags: weknora, rag, embedding, selfhost, troubleshooting
---

# WeKnora 接入与排障（自建部署）

适用：把自建 WeKnora 接进 DSH、让文档真正入库可检索、让 RAG 问答能答。
真机来源：WeKnora v0.9.0 @ 192.168.120.200 + vLLM 内网模型（Qwen3-Embedding-0.6B / Ornith-1.5-35B-A3B）。

## 0. 结论先行：三个 source 都是坑

| 用途 | 界面上选 | 实际能用的 source | 为什么 |
|---|---|---|---|
| Embedding | 自定义(OpenAI兼容) = `generic` | **`local`** | `generic` 报 `unsupported embedder source` |
| 对话 | 同上 | **`local`** | `openai`/`generic` 都报 `unsupported chat model source` |
| base_url | vLLM 的 `/v1` | **宿主机 shim 的 `http://host.docker.internal:11434`** | `local` 走 **Ollama 协议**（/api/embed、/api/chat），指到 vLLM 会 404 |

改模型只能 `PUT /api/v1/models/:id`（全量，必须带 `display_name` 或 `description`）；`PATCH` 会**静默忽略 source**。

## 1. SSRF 白名单（两处都要）

`PUT /api/v1/system/admin/settings/ssrf.whitelist` body `{"value":["10.0.5.102","10.0.0.0/8","host.docker.internal","172.17.0.0/16"]}`
界面同位置：设置 → 系统设置 → 网络安全 → SSRF 防护白名单（`requires_restart=false`）。
**内网 IP 和 host.docker.internal 都要加**，否则保存模型直接被拒。

## 2. 向量写入失败的真因：Postgres 混合索引器走 Ollama

症状：`parse_status=failed`、stage `embedding=failed`、
`VECTORSTORE_WRITE_FAILED` / `batch index failed`。
容器日志里才有真话：
`docker logs WeKnora-app | grep keywords_vector_hybrid_indexer`
→ `Post "http://host.docker.internal:11434/api/embed": connection refused`

**不管界面注册了什么 embedding 模型，`RETRIEVE_DRIVER=postgres` 的混合索引器都按 `OLLAMA_BASE_URL` 取向量。**

## 3. 宿主机 Ollama 兼容 shim（同时代理 embed 和 chat）

`/opt/weknora-embed-shim.py`，Python 标准库，监听 11434，systemd `weknora-embed-shim`（Restart=always）。
实现：
- `GET /api/tags` → 列出两个模型名
- `POST /api/embed` → 转发 vLLM `/v1/embeddings`，返回 `{"embeddings":[[...]]}`
- `POST /api/embeddings`（旧接口，**判断顺序要放在 /api/embed 前面**）→ `{"embedding":[...]}`
- `POST /api/chat` → 转发 `/v1/chat/completions`；`stream=true` 时必须按 **NDJSON + Transfer-Encoding: chunked** 逐块下发
  `{"message":{"role":"assistant","content":"..."},"done":false}`，最后一条 `done:true`

验证：
```bash
curl -s http://127.0.0.1:11434/api/tags
curl -s -X POST http://127.0.0.1:11434/api/chat -d '{"messages":[{"role":"user","content":"hi"}],"stream":false}'
sudo docker exec WeKnora-app curl -s http://host.docker.internal:11434/api/tags
```

## 4. 入库与检索的正确调用

- 入库：`POST /api/v1/knowledge-bases/{kb}/knowledge/manual` body `{title,content,knowledge_type:"manual"}`
  → 返回 `draft`，**必须再** `POST /api/v1/knowledge/{id}/reparse`。
- 检索要求 `enable_status=enabled`（`PUT /api/v1/knowledge/{id} {"enable_status":"enabled"}`）。
- 绑模型：`PATCH /api/v1/knowledge-bases/{kb} {"embedding_model_id":"..."}`。
- **检索是 `POST /api/v1/knowledge-search`**（body `{query, knowledge_base_ids}`）；
  `GET /api/v1/knowledge/search` 是按标题找文档，别拿它验语义检索。

## 5. API Key 能力

`POST /api/v1/tenants/{tenant}/api-keys` body `{name, capabilities:[...], knowledge_base_ids:[...]}`
- 只做检索：`["retrieve"]`
- 要 `weknora_ask`（RAG 问答）：**必须加 `"chat"` 和 `"message_history"`**，否则 403 `API key scope does not allow this operation`
调用时同时带 `X-API-Key` 与 `X-Tenant-ID`。

## 6. DSH 插件配置

`dshm_install id=dsh-weknora` → 在 `~/.dsh/profiles/<profile>/cordis.patch.yml` 追加：
```yaml
- id: weknora
  name: "@wxg-prc-cpg/dsh-weknora"
  config:
    baseUrl: http://<host>:8080/api/v1
    apiKey: sk-...
    tenantId: "<tenant>"
    knowledgeBaseIds: ["<kb id>"]
```
**必须重启 DSH**（desktop 版 agent 不能自己重启，要人工重启）。重启后四个工具：
`listKnowledgeBases / search / readDocument / ask`，插件**只读，没有上传能力**。

## 7. 教训

- 没有服务端日志时别急着改维度/索引开关：这一轮在接口层排除了「维度脏数据」「缺 pgvector 扩展」两个假设，最后靠一行 `docker logs` 定位。
- `echo <密码> | sudo -S tee <文件>` **不能和数据接在同一根管线**，否则 sudo 吃掉 stdin、文件写成空；先把数据写到 /tmp 再 `sudo cp`。

## 8. 补记：三个真机上才暴露的坑（2026-11-21）

1. **写文档要 `ingest` 能力，删文档也要**。只读 Key（retrieve）调 manual 入库直接
   `403 Forbidden: API key scope does not allow this operation`。桩测抓不到这种坑——必须真机跑一次。
2. **改 capabilities 会让旧 Key 立即失效**。`PUT /tenants/{id}/api-keys/{keyId}` 追加能力后，
   原 `sk-...` 立刻变 `401 Unauthorized: invalid API key`（列表里还在、能力也对，就是不认）。
   做法：**直接新建一把 Key**（`POST /tenants/{id}/api-keys`），别在旧的上面改，然后把新 Key
   同步到所有使用方（Studio 的 `config.docs.weknora.apiKey` + DSH 插件的 `weknora.apiKey`）。
3. **DELETE 是异步任务**：`DELETE /knowledge/{id}` 返回 `200 {"message":"Delete task submitted"}`，
   刚删完立刻 `GET` 仍可能 200 —— 别拿它判成败，看知识库列表更可靠。

### 幂等写入（WeKnora 没有覆盖同名文档）

同一份交付物反复同步会堆出多份切片，污染检索。做法：拿台账里的 `knowledgeId` **先删旧再建新**。
`uploadToWeknora({ ..., previousKnowledgeId })`：DELETE → POST manual → reparse；
旧文档已不存在（404）视为已删；删失败不阻塞新建，但把原因写进 `warning`。
