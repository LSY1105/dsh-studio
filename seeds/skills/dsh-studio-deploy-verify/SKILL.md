---
name: dsh-studio-deploy-verify
description: 部署 dsh-studio 到目标机并真机验证：deploy.mjs 四行输出怎么读、token 怎么安全取、验证的五个层次，以及部署链上三个静默失败坑（重启被吞、smoke 数老类名、shots 出全白图）
whenToUse: 要把 dsh-studio 部署到目标机、或部署后要证明「新代码真的在跑」时
tags: deploy, verify, ssh, dsh-studio
---

# 部署 dsh-studio 到目标机并做真机验证

目标机示例：`192.168.120.218`（Ubuntu 24.04，`dsh-web` 监听 `18080`，nginx `:80` 反代）。

## 0. 权限：用公钥，不要用密码

```bash
ssh-copy-id -i ~/.ssh/id_ed25519.pub lyf@<host>      # 用户自己跑一次
ssh -o BatchMode=yes lyf@<host> 'hostname; systemctl is-active dsh-web'
```

密码永远不要进命令行/参数/日志。确实只有密码时，用 Node + `ssh2` 把密码经 **stdin** 喂给 `sudo -S`
（`stream.end(pw + '\n')`），并只打印长度与前 4 位做核对。

## 1. 部署

```bash
DSH_DEPLOY_HOST=<host> DSH_DEPLOY_USER=<user> DSH_DEPLOY_PASSWORD=*** node tools/deploy.mjs
DSH_DEPLOY_HOST=<host> DSH_DEPLOY_USER=<user> node tools/deploy.mjs --key ~/.ssh/id_ed25519   # key 模式
node tools/deploy.mjs --key ... --dry-run                                                     # 先看清单
DSH_DEPLOY_HOST=... DSH_DEPLOY_USER=... DSH_DEPLOY_PASSWORD=*** node tools/deploy.mjs --no-restart  # 只传文件
```

看输出四行：

| 行 | 期望 | 不对时 |
| --- | --- | --- |
| `version=` | 等于 `package.json` 的版本 | 元数据没传（0.9.60 前的脚本不传 `package.json`） |
| `restart=` | `sudo` / `sudo-nopass` / `direct` / `applied` | `NOT-APPLIED` = 文件传上去了、进程还在跑旧代码，脚本退出码 **4** |
| `active=` | `active` | 退出码 1，去看 `journalctl -u dsh-web` |
| `files=` / `state=` | 79 / 200 | 502 基本是漏传 `src/`（`ReferenceError: ... is not defined`） |

**为什么 key 模式会 `NOT-APPLIED`**：重启那步是 `sudo -S systemctl restart`，key 模式没有密码 → 失败；
`systemctl restart` 不带 sudo 也没权限 → 一起失败。早先这里被 `|| true` 吞掉，`active` 照样是 active，
但进程是旧的（真机实测启动时间停在前一天）。现在脚本对比 `ExecMainStartTimestamp` 并退出 4。

## 2. 取 token（不进命令行）

```bash
sudo journalctl -u dsh-web -n 120 --no-pager | grep -o 'token=[A-Za-z0-9_-]*' | tail -1
```

## 3. 验证顺序（每一层都别跳）

1. **API**：`curl -s -o /dev/null -w '%{http_code}' http://<host>:18080/studio-api/state` → 200
2. **远端页面探针**（这是唯一能证明「新代码真的在跑」的一层）：puppeteer 打开 `/?token=…`，
   点侧栏「需求&任务工作空间」，再 `elementHandle.click()` 切页签（DOM `.click()` 对 BoardUI/Radix 页签无效），
   断言新版本的**具体文案/组件**（例如页头是否还有 `rev`、面板里 svg 数量、某开关是否存在），并收集 `console` error。
3. **preflight**：`STUDIO_TOKEN=… STUDIO_BASE=http://<host>:18080 npm run release:preflight`（13 项）
4. **smoke**：`STUDIO_TOKEN=… node tools/visual/smoke.mjs --base http://<host>:18080`（9 项）
5. **版本对齐**：`npm run verify:release`（tag / npm / GitHub Release 三处一致）

## 4. 三个「静默失败」坑

| 现象 | 真因 |
| --- | --- |
| 部署说成功、界面还是旧的 | 重启被 `|| true` 吞；看 `restart=` |
| `smoke` 报「用例库有行 — 0 行」但页面上明明有 | 探针数的是 `.ds-case-lib-row`，这个类早就没了；改成数 `table tbody tr`，再退回 `[role=row]` |
| `npm run shots` 拍出 6989 字节的全白图 | 假宿主的 `/react.js` 404（工作树 `web/node_modules` 缺 React UMD）→ 面板渲染空白，而 `pageerror` 不报；`capture.mjs` 现在会记 console error |

## 5. 回滚

```bash
git archive v<上一个版本> | tar -x -C /tmp/rollback     # 取旧版文件
DSH_DEPLOY_... node tools/deploy.mjs --key ~/.ssh/id_ed25519
```

`deploy.mjs` 每次会在目标机 `/tmp` 留 `index.js` / `client.js` / `package.json` 的 `.bak`，也可以直接回拷。
