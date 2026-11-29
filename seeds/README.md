# seeds/ —— 内置种子（不是运行时数据）

这里的文件**随包发布**，用来回答一个问题：**换一台机器 / 新装一个实例，默认该带哪些专家与技能。**

| 路径 | 是什么 |
| --- | --- |
| `experts.json` | 内置 5 位专家（产品 / 架构 / 研发 / 测试 / 运营）的名字、人设 prompt、模型、挂的技能。`promptSource` 标明该 prompt 的来源：`instance` = 在真实实例上跑过，`code` = 取自 `src/host/role-playbooks.js` 的 `DEFAULT_ROLES` |
| `skills/<name>/SKILL.md` | 10 个与 dsh-studio 强相关的技能（CI、部署验证、探针取证、页面迁移、建卡清单、用例编写、编号迁移、worktree 并行、飞书交付物、GitLab 真机） |

## 导入规则（`src/host/seed.js`）

1. **按 id / name 匹配**：库里已有同 id 专家、同 name 技能 → **跳过**，不覆盖用户改过的内容；
2. **只播一次**：导入后写 `state.seed = { applied, at, names }`；`applied` 小于 `seedVersion` 才会再跑，且只补新增项；
3. **技能落盘**：导入后调一次 `skills.syncAll()`，把 `state.skills` 物化到 `~/.dsh/skills`；
4. **不进 `client.js`**：种子只走宿主半边，不影响前端产物大小。

## 与「导出/导入种子包」的区别

- 这里的种子是**只读默认值**，随代码版本走；
- 设置页的「导出种子 / 导入种子」是**把当前配置带走**（不含密钥），用于换机器或给同事复用 —— 两者形状相同（`kind: "dsh-studio-seed"`），可以互相导入。
