# seeds/ —— 内置种子（不是运行时数据）

这里的文件**随包发布**，用来回答一个问题：**换一台机器 / 新装一个实例，默认该带哪些专家与技能。**

| 路径 | 是什么 |
| --- | --- |
| `experts.json` | 内置 5 位专家（产品 / 架构 / 研发 / 测试 / 运营）的名字、人设 prompt、模型、挂的技能。`promptSource` 标明该 prompt 的来源：`instance` = 在真实实例上跑过，`code` = 取自 `src/host/role-playbooks.js` 的 `DEFAULT_ROLES` |
| `teams.json` | 内置**专家团**（「交付专家团」：产品澄清 → 架构方案 → 研发实现 → 测试验证）。成员只写**内置专家 id**；落库时按本实例当前名册再过滤一遍，一个成员都对不上的团不建（自建专家 `expert-xxxx` 换台机器就不存在了） |
| `skills/<name>/SKILL.md` | **76 个真实专家技能**（408 kB，详见文末清单）：既有 dsh-studio 自身的 CI / 部署验证 / 探针取证 / 页面迁移 / 用例编写 / 编号迁移 / worktree 并行，也有四棒的接棒手册与**可迁移方法论**（契约漂移复核、假绿识别、变异负控、签字/收口顺序、写工具静默失效恢复），加上飞书交付物 / GitLab / WeKnora / workspace 分组等集成 |

## 导入规则（`src/host/seed.js`）

1. **按 id / name 匹配**：库里已有同 id 专家、同 name 技能 → **跳过**，不覆盖用户改过的内容；
2. **只播一次**：导入后写 `state.seed = { applied, at, names }`；`applied` 小于 `seedVersion` 才会再跑，且只补新增项；
3. **技能落盘**：导入后调一次 `skills.syncAll()`，把 `state.skills` 物化到 `~/.dsh/skills`；
3b. **专家团也走种子**：按 id 匹配、只补缺的；成员按本实例名册过滤后为空则不建 —— 老实例同样补（`seedMode` 的 skills 档也带团），用户改过的团不会被盖回去；
4. **不进 `client.js`**：种子只走宿主半边，不影响前端产物大小。

## 与「导出/导入种子包」的区别

- 这里的种子是**只读默认值**，随代码版本走；
- 设置页的「导出种子 / 导入种子」是**把当前配置带走**（不含密钥），用于换机器或给同事复用 —— 两者形状相同（`kind: "dsh-studio-seed"`），可以互相导入。
# seeds/skills · 随包发布的专家技能

这里是**真实在用的**专家技能（不是占位）：**76 个，共 408 kB**。
装了这个插件的机器，第一次启动时会把它们写进 `~/.dsh/skills/`；库里已有同名的**不覆盖**。

按角色分：架构 5 · 研发 8 · 平台/集成 41 · 产品 10 · 测试 12。

## 收录口径

- **收**：可迁移的方法论 —— 怎么取证、怎么判断真假绿、怎么写可执行断言、卡在哪个门禁该找谁。
- **不收**：绑定某个具体需求的（`discount-*` / `inventory-*` / `login-lockout-*` / `points-*` 这类），它们对别的团队没用。
- 来源：本机 `~/.dsh/skills` 全量 33 个 + 218 上的 3 个通用技能 + 从 218 的 144 个未挂载技能里挑出的 **40 个可迁移方法论**。

## 加载的硬上限（踩过）

`src/host/seed.js` 里读目录原来写死 `slice(0, 60)`：沉淀到 76 个时**静默丢掉后 16 个**，
表现是「专家引用的技能不存在」。现在上限 300 且按名字排序，并有测试钉住「磁盘数 == 加载数」。

## 清单

| 技能 | 体积 | 一句话 |
| --- | --- | --- |
| `arch-contract-drift-and-baseline-recheck` | 5.3 kB | 再次引用自己的契约裁决/验收门槛前用：跨卡契约会随别人改代码过期，先 grep 复核断言再写；PRD 门槛查 requirement.bas |
| `arch-design-non-author-review-and-unblock` | 4.3 kB | 以非作者评审人身份下设计 approved 并解阻塞时用：磁盘稿 vs 卡片副本漂移、typecheck 与 vitest 假绿、独立探针与 |
| `arch-review-revert-and-transplant-port` | 6.2 kB | 架构师评审「移植已评审实现」类缺陷卡（revert+cherry-pick）时加载：验证已评审前提、树级逐字节一致、独立探针+变异负控、部署 |
| `arch-review-verification-suite-mutation-and-diff-scope` | 7.4 kB | 代评审「只补测试/回归」类卡、或要被「设计不能自审」挡住时加载：正负控、变异盲区、diff 证据收窄、自审的真实字符串判据与人工补签路径。 |
| `arch-verification-only-card-tier-and-preexisting-triage` | 4.8 kB | 出「只补验证/回归」的架构设计卡、或要在方案轮裁决测试分层与 pre-existing 缺陷定界时加载。 |
| `deployed-service-branch-mismatch-bug-triage` | 7.6 kB | 自动缺陷卡「a4=401 / a5=200、锁定实现不在部署分支」时用：systemd+git 取证、移植已验收实现、同一探针负控、部署动作 |
| `dev-audit-write-failure-failclosed` | 5.8 kB | 研发收到「审计/DB 写入失败导致登录进程退出（HTTP 000）」类缺陷卡时加载：事务化修复、顶层兜底、真子进程回归与负控套路。 |
| `dev-changes-requested-fix-round` | 5.7 kB | 评审 changes_requested 返工：先复现再修、变异负控、契约改名与跨卡资产收口 |
| `dev-concurrency-bug-repro-negative-control` | 6.9 kB | 开发收到「1000 并发不超卖」类缺陷卡时用：先查被测物与辨别力，再用真 HTTP 1000 并发 + 故意写坏的负控证明缺陷是否存在于现行 |
| `dev-contract-drift-revert-and-port` | 7.1 kB | 研发收到「部署分支已有实现但与需求口径不符」（时长/持久化/审计/计数键偏差）的缺陷卡时加载：revert 分叉实现 + cherry-pi |
| `dev-false-premise-card-verification` | 5.2 kB | 研发卡前提与仓库不符（声称已有字段/已有列）时，如何取证、做最小改动并收口 |
| `dev-metadata-field-silent-noop-fix` | 4.4 kB | 研发收到「PUT/PATCH 返回 200 但只改非业务字段（name/备注/描述）不落库」类缺陷卡时用：幂等短路误判定位、元数据独立分支修 |
| `dev-multistep-case-missing-cookie-401` | 8.1 kB | 研发收到「多步接口用例第 2 步实际 401、期望 503/业务码」类自动缺陷卡时加载：5 分钟判定「用例缺 Cookie 头 / extr |
| `dsh-studio-boardui-page-migration` | 5.6 kB | 把 dsh-studio 的 studio 页面从手写 .ds-* 迁到 BoardUI 时照这个做：机械替换脚本、必须保留的 ds-md、 |
| `dsh-studio-card-creation-checklist-paths` | 5.2 kB | 改 dsh-studio 建卡/验收清单/准出门禁前先看：两条建卡入口、sanitizeChecklist 30 条上限与 id 去重、ta |
| `dsh-studio-case-authoring` | 3.2 kB | 在 Studio 卡上补可执行用例并真跑：case/run 的接口、url 必须用绝对地址（env baseUrl 带路径时会 404）、判 |
| `dsh-studio-ci-loop` | 2.2 kB | 在 dsh-studio 仓库改完代码后：推送、等这一提交的 CI 结论、红了直接拿失败日志。不要用 sleep 轮询。 |
| `dsh-studio-deploy-verify` | 4.1 kB | 部署 dsh-studio 到目标机并真机验证：deploy.mjs 四行输出怎么读、token 怎么安全取、验证的五个层次，以及部署链上三 |
| `dsh-studio-numbering-and-schema-migration` | 4.4 kB | 改 dsh-studio 的编号规则/数据形状并带老库迁移时用：2000 行闸门拆模块、AGENTS.md 登记、schema 版本、真库副 |
| `dsh-studio-probe-forensics` | 3.8 kB | 面板探针报的红与产品行为不符（假红）时：读活库确认数据、假宿主+真浏览器复跑判据、修「量错元素」的判据；以及沙箱禁 spawn/仓库只读时的 |
| `dsh-workspace-session-grouping` | 3.5 kB | DSH 侧栏里会话落在「未分组」时怎么定位与修：工作区成员资格是显式名单，只把会话跑进目录不够，还要 workspace.attachSes |
| `feishu-artifact-sync-traps` | 3.6 kB | 交付物同步到飞书云盘时的四个静默失败坑：路径白名单、cmd 参数引号、子目录漏传参数、同名目录堆积 |
| `gitlab-mr-review` | 0.8 kB | 评审 GitLab MR 时用：怎么读 diff、怎么留评论、什么算阻塞 |
| `gitlab-real-instance-checklist` | 3.0 kB | GitLab 真机联调：CE 能力边界、最小场景搭建、版本坑与清理。 |
| `product-accept-human-signoff-predates-fix` | 4.7 kB | 产品验收缺陷修复卡时，卡上人签早于实现提交 / 门禁已 ready：核时间线、不补签、只 update(done)，并把越界遗留挡在自己的子 |
| `product-accept-probe-blindspot-and-bom` | 3.7 kB | 产品验收未挂载模块/CSV 导出类卡时：自写探针、4 条判别力对照、BOM 与排序并列的盲区、准出只认人签的收口顺序 |
| `product-accept-real-child-bug-gate-order` | 5.4 kB | 产品在「待验收」遇到子卡是真实缺陷（还在待测试）时的收口顺序：独立探针+两条负控、signoff 预期被拒、block 放最后与门禁原文取证 |
| `product-acceptance-ai-signoff-human-gate` | 8.6 kB | 卡在待验收、AI 签字不被平台计入准出时：独立复核后签字并保持阻塞等人工签；人签落地后直接 update(done) 且不要再签，含纯逻辑切 |
| `product-acceptance-child-card-signoff-order` | 5.4 kB | 产品在「待验收」给主卡签字时，被自动派生的子缺陷卡（未收口）拦住时用：收口顺序、范围限定签字、不 override 的两步人工动作。 |
| `product-acceptance-clear-env-red-cases` | 4.7 kB | 验收卡（待验收）因 ECONNREFUSED 环境性红用例卡住准出时用：新库单条重跑清红、独立探针+负控、签字边界与门禁收口。 |
| `product-caliber-ratification-on-dev-card` | 5.7 kB | 架构定稿把口径写成「待产品追认」、或需求页挂了澄清问题且被 @ 到研发卡时：用一棒关闭业务口径（0 行代码）+ 独立探针复算 + 文档/问答 |
| `product-convergence-after-arch-review` | 4.1 kB | 架构师交方案并反驳需求文档（伪二选一/工期低估/前置缺口）后，产品侧怎么收敛：撤回表、Effort/RICE 重算、切可开工切片、编号化阻塞 |
| `product-duplicate-bug-closure` | 7.7 kB | 产品按重复关闭「[用例失败]」缺陷卡时加载：复测、判重、c3 两变体、AI 签字 override 与 artifact 正文回填。 |
| `product-false-defect-signoff-close` | 5.5 kB | 产品侧关闭「缺陷不成立于现行代码」bug 卡（非重复）时加载：独立复测+负控、0 代码自证、artifact 全文回填、signoff+ov |
| `qa-ac-shell-probe-unmounted-module` | 3.6 kB | 对「已实现但未挂载」的模块做 AC 级验收时加载：自包含真 HTTP 宿主、一 AC 一订单、add_cases 的 shell 字段在顶层 |
| `qa-audit-failure-failclosed-acceptance` | 5.6 kB | 验收「审计/DB 写失败导致登录进程退出（HTTP 000）」类 fail-closed 缺陷卡时加载：自包含真子进程探针、故障注入、负控必 |
| `qa-batch-close-derivative-bug-cards` | 4.6 kB | 一次测试运行因用例定义缺陷误派生一批同源缺陷卡时，如何逐卡取证、按重复关闭并把 override 代价说清楚。 |
| `qa-duplicate-bug-triage` | 11.1 kB | QA 收到「[用例失败]」自动缺陷卡、怀疑是重复误开时用：独立复核、判据探针、去重成立标准、关闭口径（QA 签字+override 先例）与 |
| `qa-load-acceptance-oracle` | 8.8 kB | 压测/并发类验收卡在没有可测环境时用：三面取证、真探针、三态判据执行器、订单表交叉核对、面板接口改用例元数据。 |
| `qa-own-probe-flake-triage` | 3.3 kB | QA 收到「判据探针/测试资产自身假失败」（平台 29/30、重跑又绿）时用：定位跨秒断言、确定性复现、修基准而不放松断言、收口误派生缺陷卡 |
| `qa-pure-logic-slice-mutation-acceptance` | 5.3 kB | 待测试卡交付的是纯逻辑模块（状态机/判定/扫描编排）、零 HTTP 未挂载时，用进程内探针 + 变异负控做 AC 级验收 |
| `qa-real-browser-and-platform-cases` | 5.3 kB | 在有 Web 前端的验收卡上，用真 Firefox 做 UI 断言、用平台接口用例跑真实请求，并绕开 studio_task_add_cas |
| `qa-single-request-case-scenario-host` | 4.8 kB | 待测试卡要用平台单请求接口用例覆盖「多步才能到达的状态」（未审批/已通过/已拒绝/已过期/改价后）时加载：自建场景重置宿主、seed 走真实 |
| `qa-stale-deploy-fix-verification` | 5.3 kB | QA 验收「修复在分支、部署仍跑旧代码」类缺陷卡时加载：部署取证、自起实例探针、master 负控、平台 shell 用例登记、避免盲跑来源 |
| `qa-stateful-source-case-rerun` | 3.6 kB | 复跑「只断言第 6 次」这类有状态来源用例、而部署物是内存计数时的确定性做法（预置锁定/避免阶梯假红/审计基线坑） |
| `qa-testability-gate` | 5.0 kB | 卡进「待测试」但无实现/无 MR/无交付物时的可测性核查与回退交接：三面取证、skip 不假 fail、退回开发。 |
| `requirement-elicitation` | 2.6 kB | 需求挖掘与澄清：五问、JTBD、故事地图、RICE 打分与产出模板 |
| `runzeyuan-homework-automation` | 6.9 kB | 在 MuMu 模拟器里用 adb 批量完成润泽园 App 课后作业：连接、导航、每份的四步固定流程、满分公式与九个真踩过的坑。 |
| `studio-acceptance-env-blocked` | 6.2 kB | 验收棒遇到「代码已合但未重启」「验收依赖未来真实样本」时：如何核版本事实、拆分行为层与部署时点、正确阻塞，以及样本卡到了之后怎么复核收口。 |
| `studio-acceptance-plugin-external-service` | 4.5 kB | 验收「DSH 插件 + 外部服务」类卡时用：三条条件的取证配方（工具可调用性=已加载、403=无越权）、上游记录过期复核、只读口径放宽怎么判 |
| `studio-acceptance-signoff-human-and-stale-cases` | 6.4 kB | 卡在「待验收」收口时用：AI 签字必被平台拒（要人签）、补需求文档会把通过用例标 stale 的真实机制、本类 BUG 卡的独立取证顺序，以 |
| `studio-artifact-fallback` | 11.4 kB | 交付物登记/回填失败、被 task_update.artifacts 冲掉、或需要从 SQLite 快照逐字节找回正文时加载。 |
| `studio-bugfix-probe-vs-regression` | 5.2 kB | BUG 卡修复交付时：区分复现探针与回归探针、口径与既有测试冲突怎么定、老断言没被改松的机器证据、无 worktree 时挂 PR。 |
| `studio-card-lossless-json-repair` | 3.9 kB | studio_task_get 报 value is not lossless JSON（整卡不可读）时：判据、三种修法（首选失败 muta |
| `studio-clarify-existing-impl-gap-audit` | 5.5 kB | 上游说「实现已存在」时，澄清棒用它把「已有什么 / 还缺什么」量出来（真机探测、真空绿定位、活库 sqlite 回读） |
| `studio-concurrent-writes-and-state-io` | 6.0 kB | 在 Studio 看板评审/收口卡时用：/state 的正确读法、用例与清单要从 /task/parts 取、评论 id 只能从快照库取、并 |
| `studio-config-write-gate-design` | 5.9 kB | 在 dsh-studio 给 /config 配置写入加校验闸门/设置面板/回读时，方案棒用它落点、取证、排闸门顺序（含 index.js  |
| `studio-design-review-probe-first` | 5.0 kB | 被 @ 做 Studio 方案评审时用：探针证用例可执行与断言承重、核对回滚配方与发布定稿冲突、卡被并行会话推进后怎么落结论与更正证据 |
| `studio-http-integration-probe` | 5.2 kB | 需要在不部署的情况下对 dsh-studio 的建卡/路由/门禁链路跑真 HTTP 集成用例时加载 |
| `studio-layout-overlap-audit` | 4.1 kB | 面板"看起来重叠"的排版问题怎么量、怎么修、怎么在真宿主里复验（dsh-studio） |
| `studio-panel-e2e-shell-tier` | 5.9 kB | 面板类改动卡在 allowBrowser 关闭时做真浏览器 e2e：假宿主+真 bundle+真后端的结构、React-Aria Selec |
| `studio-product-clarify-relay` | 7.9 kB | Studio 看板产品/澄清棒：先读测试与上游、写后必回读（questions/doc 静默失效、问题 300 字截断、task_updat |
| `studio-pure-function-executable-cases` | 3.4 kB | Studio 纯函数卡上把「没有可执行断言的空壳用例」换成 shell 断言：node -e + file URL 的写法、七类标配断言、- |
| `studio-qa-bugfix-three-point-red-green` | 6.5 kB | BUG 卡进入待测试时用：三点红绿证明每个提交必要、探针自身能红的写法、一个脚本映射多条验收条件、真 HTTP 失败注入与推列坑。 |
| `studio-qa-tree-pinning-and-gated-acceptance` | 3.8 kB | 测试棒取证时用：确认被测工作树没被别的卡切走、探针要钉在卡专属树、以及某条验收卡业务决策时怎么判/怎么阻塞 |
| `studio-relay-design-verify` | 6.1 kB | Studio 看板「方案」棒：先证可行再写方案、识别真空绿、并发探针、裁定与设计登记（含派单快照过期与不能自审两条硬规则）。 |
| `studio-relay-dev-verify` | 8.4 kB | Studio 卡片研发/自验棒：纯函数边界需求怎么实现、沙箱禁 spawn 时怎么取红绿证据、三个假红坑与交付取证顺序 |
| `studio-relay-test-verify` | 7.2 kB | 纯函数卡的独立复验、用例登记与真跑、三层 test_plan、准出结论与并发会话坑。 |
| `studio-review-boot-migration-gap` | 5.8 kB | 评审「迁移/落盘/启动期」类安全 BUG 时加载：首启不落盘假证据怎么抓、只读探针骨架、设计闸门对 BUG 卡的 override、并发上限 |
| `studio-review-bugfix-mr` | 6.7 kB | 评审 BUG 修复 MR（架构师棒）：自己复跑取数、溯源被改写的旧用例、找未覆盖组合补探针、核对执行记录三处、裁定上游未决 |
| `studio-review-note-600-char-cap` | 2.4 kB | 评审卡写 studio_task_coding action=review 结论时用：reviewNote 超过 600 字符会被静默截断， |
| `studio-secret-surface-hardening` | 8.8 kB | 在 dsh-studio 收紧密钥输出面（400 回显白名单 + 快照/磁盘明文迁移）时加载：改法、迁移顺序、红绿与现网盘点取证；含测试棒复 |
| `studio-stale-dispatch-after-own-completion` | 4.0 kB | 收到「当前列/评审意见」与自己刚完成的事实不符的派单（派单在完成后才投递）时用：三条时间戳定过期、三不做一要做、handoff 竞态更正与评 |
| `studio-task-update-artifacts-clobber` | 3.0 kB | 推卡时用了 studio_task_update 的 artifacts 字段，把卡上已登记（带正文）的交付物整体冲成字符串占位时，用它恢复 |
| `weknora-selfhost-retrieval` | 6.5 kB | 自建 WeKnora 接入与排障：source 三坑、Ollama shim(embed+chat)、SSRF、API Key 能力与轮换、 |
| `worktree-parallel-dev` | 3.6 kB | 用 git worktree 并行开发多个功能、并在合并后清理分支与工作树时的完整做法与坑（dsh-studio 仓库） |
