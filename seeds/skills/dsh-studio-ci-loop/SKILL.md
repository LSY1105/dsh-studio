---
name: dsh-studio-ci-loop
description: 在 dsh-studio 仓库改完代码后：推送、等这一提交的 CI 结论、红了直接拿失败日志。不要用 sleep 轮询。
whenToUse: 在 dsh-studio 仓库提交代码并 push 前后；或 CI 变红需要看失败日志时。
tags: ci, github, dsh-studio, gh-cli
---

# dsh-studio：推完等 CI

## 一条命令

```bash
npm run ci:watch                 # 盯 HEAD 这一提交
npm run ci:watch -- --sha <sha>  # 盯别的提交
```

它做三件事：`gh run list --commit=<sha>` 找到这次 run → `gh run watch <id> --exit-status --interval 10` 阻塞到结束 →
绿了退出 0；红了自动 `gh run view <id> --log-failed` 打印日志尾巴。超时/找不到 run 退出 2。

实测：跑完的流水线 8 秒确认；正在跑的 23 秒（等于流水线本身时长）。

## 为什么不能用 sleep 轮询

- 每次多等 1~2 分钟（`sleep 75` + 2~3 次轮询）；
- 失败时**拿不到日志**：未认证的 `/actions/runs/<id>/logs` 是 403，只能靠猜；
- 2026-11-20 连推 5 个提交 CI 全红，就是这么漏掉的（没人看灯）。

## 红了怎么查

```bash
gh run view --log-failed            # 最近一次失败的完整失败步骤日志
gh run list --limit 5               # 最近的 run 与结论
gh run view <id> --json jobs        # 每个 step 的 conclusion（定位哪一步红）
```

`--log-failed` 的输出带时间戳和 job 名前缀，用 `tail -40` 看结尾的断言信息就够。

## 两个已踩过的坑

1. **`ci.yml` 在跑 `npm test` 之前不装依赖**（契约测试本来就不该依赖 node_modules）。
   所以测试里不能 `import` 任何 devDependency：浏览器用例那条就是这么红的（有 Chrome、没 `puppeteer-core`）。
   正确写法是「缺依赖就 skip 并打印原因」，不是让它 fail。
2. **`git diff --exit-code`**：改了前端必须先在 `web/` 里 `pnpm build` 并提交产物，否则 CI 红在产物不一致。

## 发版侧还能用 gh 的地方（可选）

- `gh release view vX.Y.Z`：确认 tag 触发的 Release 真的建出来了（`release.yml` 用 CHANGELOG 正文）；
- `gh api repos/<owner>/<repo>/actions/runs?per_page=5`：脚本里取运行状态；
- `gh issue list --state open`：发版前清 issue。
