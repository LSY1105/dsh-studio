# seeds/ —— 内置种子（不是运行时数据）

这里的文件**随包发布**，用来回答一个问题：**换一台机器 / 新装一个实例，默认该带哪些专家与技能。**

| 路径 | 是什么 |
| --- | --- |
| `experts.json` | 内置 5 位专家（产品 / 架构 / 研发 / 测试 / 运营）的名字、人设 prompt、模型、挂的技能。`promptSource` 标明该 prompt 的来源：`instance` = 在真实实例上跑过，`code` = 取自 `src/host/role-playbooks.js` 的 `DEFAULT_ROLES` |
| `skills/<name>/SKILL.md` | **36 个真实在用的专家技能**（详见文末清单）：dsh-studio 自己的 CI / 部署验证 / 探针取证 / 页面迁移 / 建卡清单 / 用例编写 / 编号迁移 / worktree 并行，加上四棒的接棒手册（产品澄清、方案评审、研发自验、测试复验、验收收口）与外部集成（飞书交付物、GitLab、WeKnora、workspace 分组） |

## 导入规则（`src/host/seed.js`）

1. **按 id / name 匹配**：库里已有同 id 专家、同 name 技能 → **跳过**，不覆盖用户改过的内容；
2. **只播一次**：导入后写 `state.seed = { applied, at, names }`；`applied` 小于 `seedVersion` 才会再跑，且只补新增项；
3. **技能落盘**：导入后调一次 `skills.syncAll()`，把 `state.skills` 物化到 `~/.dsh/skills`；
4. **不进 `client.js`**：种子只走宿主半边，不影响前端产物大小。

## 与「导出/导入种子包」的区别

- 这里的种子是**只读默认值**，随代码版本走；
- 设置页的「导出种子 / 导入种子」是**把当前配置带走**（不含密钥），用于换机器或给同事复用 —— 两者形状相同（`kind: "dsh-studio-seed"`），可以互相导入。
# seeds/skills · 随包发布的专家技能

这里是**真实在用的**专家技能（不是占位）：36 个，共 182 kB。
装了这个插件的机器，第一次启动时会把它们写进 `~/.dsh/skills/`；库里已有同名的**不覆盖**。

来源：本机 `~/.dsh/skills` 的全量沉淀 + 218 上的通用技能（`gitlab-mr-review` / `requirement-elicitation` / `qa-testability-gate`）。
业务专用的一次性技能（某个需求卡上长出来的，例如 `discount-*` / `inventory-*`）**没有**收进来 —— 它们对别的团队没用。

专家与技能的绑定在 `seeds/experts.json` 的 `skills: []` 里；`seedVersion` 变了才会给老库补新增技能。

| 技能 | 体积 | 一句话 |
| --- | --- | --- |
| `dsh-studio-boardui-page-migration` | 5.6 kB | 把 dsh-studio 的 studio 页面从手写 .ds-* 迁到 BoardUI 时照这个做：机械替换脚本、必须 |
| `dsh-studio-card-creation-checklist-paths` | 5.2 kB | 改 dsh-studio 建卡/验收清单/准出门禁前先看：两条建卡入口、sanitizeChecklist 30 条上限 |
| `dsh-studio-case-authoring` | 3.2 kB | 在 Studio 卡上补可执行用例并真跑：case/run 的接口、url 必须用绝对地址（env baseUrl 带路 |
| `dsh-studio-ci-loop` | 2.2 kB | 在 dsh-studio 仓库改完代码后：推送、等这一提交的 CI 结论、红了直接拿失败日志。不要用 sleep 轮询。 |
| `dsh-studio-deploy-verify` | 4.1 kB | 部署 dsh-studio 到目标机并真机验证：deploy.mjs 四行输出怎么读、token 怎么安全取、验证的五个 |
| `dsh-studio-numbering-and-schema-migration` | 4.4 kB | 改 dsh-studio 的编号规则/数据形状并带老库迁移时用：2000 行闸门拆模块、AGENTS.md 登记、sch |
| `dsh-studio-probe-forensics` | 3.8 kB | 面板探针报的红与产品行为不符（假红）时：读活库确认数据、假宿主+真浏览器复跑判据、修「量错元素」的判据；以及沙箱禁 sp |
| `dsh-workspace-session-grouping` | 3.5 kB | DSH 侧栏里会话落在「未分组」时怎么定位与修：工作区成员资格是显式名单，只把会话跑进目录不够，还要 workspace |
| `feishu-artifact-sync-traps` | 3.6 kB | 交付物同步到飞书云盘时的四个静默失败坑：路径白名单、cmd 参数引号、子目录漏传参数、同名目录堆积 |
| `gitlab-mr-review` | 0.8 kB | 评审 GitLab MR 时用：怎么读 diff、怎么留评论、什么算阻塞 |
| `gitlab-real-instance-checklist` | 3.0 kB | GitLab 真机联调：CE 能力边界、最小场景搭建、版本坑与清理。 |
| `qa-testability-gate` | 5.0 kB | 卡进「待测试」但无实现/无 MR/无交付物时的可测性核查与回退交接：三面取证、skip 不假 fail、退回开发。 |
| `requirement-elicitation` | 2.6 kB | 需求挖掘与澄清：五问、JTBD、故事地图、RICE 打分与产出模板 |
| `runzeyuan-homework-automation` | 6.9 kB | 在 MuMu 模拟器里用 adb 批量完成润泽园 App 课后作业：连接、导航、每份的四步固定流程、满分公式与九个真踩过 |
| `studio-acceptance-env-blocked` | 6.2 kB | 验收棒遇到「代码已合但未重启」「验收依赖未来真实样本」时：如何核版本事实、拆分行为层与部署时点、正确阻塞，以及样本卡到了 |
| `studio-acceptance-plugin-external-service` | 4.5 kB | 验收「DSH 插件 + 外部服务」类卡时用：三条条件的取证配方（工具可调用性=已加载、403=无越权）、上游记录过期复核 |
| `studio-acceptance-signoff-human-and-stale-cases` | 6.4 kB | 卡在「待验收」收口时用：AI 签字必被平台拒（要人签）、补需求文档会把通过用例标 stale 的真实机制、本类 BUG  |
| `studio-bugfix-probe-vs-regression` | 5.2 kB | BUG 卡修复交付时：区分复现探针与回归探针、口径与既有测试冲突怎么定、老断言没被改松的机器证据、无 worktree  |
| `studio-clarify-existing-impl-gap-audit` | 5.5 kB | 上游说「实现已存在」时，澄清棒用它把「已有什么 / 还缺什么」量出来（真机探测、真空绿定位、活库 sqlite 回读） |
| `studio-config-write-gate-design` | 5.9 kB | 在 dsh-studio 给 /config 配置写入加校验闸门/设置面板/回读时，方案棒用它落点、取证、排闸门顺序（含 |
| `studio-design-review-probe-first` | 5.0 kB | 被 @ 做 Studio 方案评审时用：探针证用例可执行与断言承重、核对回滚配方与发布定稿冲突、卡被并行会话推进后怎么落 |
| `studio-http-integration-probe` | 5.2 kB | 需要在不部署的情况下对 dsh-studio 的建卡/路由/门禁链路跑真 HTTP 集成用例时加载 |
| `studio-layout-overlap-audit` | 4.1 kB | 面板"看起来重叠"的排版问题怎么量、怎么修、怎么在真宿主里复验（dsh-studio） |
| `studio-panel-e2e-shell-tier` | 5.9 kB | 面板类改动卡在 allowBrowser 关闭时做真浏览器 e2e：假宿主+真 bundle+真后端的结构、React- |
| `studio-product-clarify-relay` | 7.9 kB | Studio 看板产品/澄清棒：先读测试与上游、写后必回读（questions/doc 静默失效、问题 300 字截断、 |
| `studio-pure-function-executable-cases` | 3.4 kB | Studio 纯函数卡上把「没有可执行断言的空壳用例」换成 shell 断言：node -e + file URL 的写 |
| `studio-qa-bugfix-three-point-red-green` | 6.5 kB | BUG 卡进入待测试时用：三点红绿证明每个提交必要、探针自身能红的写法、一个脚本映射多条验收条件、真 HTTP 失败注入 |
| `studio-qa-tree-pinning-and-gated-acceptance` | 3.8 kB | 测试棒取证时用：确认被测工作树没被别的卡切走、探针要钉在卡专属树、以及某条验收卡业务决策时怎么判/怎么阻塞 |
| `studio-relay-design-verify` | 6.1 kB | Studio 看板「方案」棒：先证可行再写方案、识别真空绿、并发探针、裁定与设计登记（含派单快照过期与不能自审两条硬规则 |
| `studio-relay-dev-verify` | 8.4 kB | Studio 卡片研发/自验棒：纯函数边界需求怎么实现、沙箱禁 spawn 时怎么取红绿证据、三个假红坑与交付取证顺序 |
| `studio-relay-test-verify` | 7.2 kB | 纯函数卡的独立复验、用例登记与真跑、三层 test_plan、准出结论与并发会话坑。 |
| `studio-review-boot-migration-gap` | 5.8 kB | 评审「迁移/落盘/启动期」类安全 BUG 时加载：首启不落盘假证据怎么抓、只读探针骨架、设计闸门对 BUG 卡的 ove |
| `studio-review-bugfix-mr` | 6.7 kB | 评审 BUG 修复 MR（架构师棒）：自己复跑取数、溯源被改写的旧用例、找未覆盖组合补探针、核对执行记录三处、裁定上游未 |
| `studio-secret-surface-hardening` | 8.8 kB | 在 dsh-studio 收紧密钥输出面（400 回显白名单 + 快照/磁盘明文迁移）时加载：改法、迁移顺序、红绿与现网 |
| `weknora-selfhost-retrieval` | 6.5 kB | 自建 WeKnora 接入与排障：source 三坑、Ollama shim(embed+chat)、SSRF、API  |
| `worktree-parallel-dev` | 3.6 kB | 用 git worktree 并行开发多个功能、并在合并后清理分支与工作树时的完整做法与坑（dsh-studio 仓库） |
