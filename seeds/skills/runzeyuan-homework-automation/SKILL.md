---
name: runzeyuan-homework-automation
description: 在 MuMu 模拟器里用 adb 批量完成润泽园 App 课后作业：连接、导航、每份的四步固定流程、满分公式与九个真踩过的坑。
whenToUse: 收到「在 MuMu 模拟器里完成润泽园 App 的课程作业 / 经典一刻作业」类任务时加载；也适用于需要装这个 App、核对历史提交得分是否满分的场景。
tags: mumu, android, adb, homework, automation, 润泽园
---

# 润泽园 App 作业批处理（MuMu 模拟器 + adb）

适用：用户要求「在 MuMu 模拟器里完成润泽园 App 的课后作业」，或核对历史提交是否满分。
课程是「经典一刻」系列：《传习录》1–21、《中庸》1–22、《孙子兵法》1–22、《论语》1–21、《素书》1–22 课，一天一课。

---

## 0. 环境与连接（第一步永远是这一步）

MuMu 12（Nx）装在 `D:\Program Files\Netease\MuMu`。

```powershell
# 查哪个实例在跑、adb 端口是多少（端口每个实例不同，重建实例会变）
cd "D:\Program Files\Netease\MuMu\nx_main"
./MuMuManager.exe info -v all    # 看 is_process_started=true 那条的 adb_port
```

**关键坑：`ops_bash` 每次调用结束时会把子进程树杀掉，adb server 跟着死。**
所以必须在常驻终端里连接，并定义一个短命令：

```powershell
# terminal_open -> 在 nx_main 目录
./adb.exe start-server
./adb.exe connect 127.0.0.1:<adb_port>
function A { & "D:\Program Files\Netease\MuMu\nx_main\adb.exe" -s 127.0.0.1:<adb_port> @args }
A shell echo ready
```

之后所有操作都用 `A shell ...` / `A pull ...` / `A shell screencap ...`。

设备信息参考：Android 12（或 15），1080×1920，480dpi。

---

## 1. 需要重装 App 时怎么拿包

1. `https://download.runzeyuan.cn/` 的手机版只是二维码，解出来是 `https://h5-s1.sibuqu.com/download`（Vue SPA，前端分包里搜不到 `.apk`）。
2. 真链接在版本接口：
   `curl -s https://h5-s1.sibuqu.com/login-api/version/latestVersion`
   → `data.android` = `https://resource.sibuqu.com/apk/sibuqu_update.apk`（约 258MB）
3. 安装（MuMuManager 的 `-c "shell xxx 参数"` 常失效，`install` 可靠）：
   `./MuMuManager.exe adb -v <index> -c "install -r E:\path\runzeyuan.apk"`
4. 包名 `com.xdds.conscience`，启动页 `com.xdds.home.activity.SplashActivity`，登录后进 `LoginAct`。

---

## 2. 导航到作业列表

作业列表 Activity 是 `MyhwTemplateAct`，顶部三个 tab：**今日作业 / 已完成 / 未完成**。

进入路径（按可靠度排序）：
- 班级页 → 点「写作业」图标 → 作业列表（默认落在「今日作业」tab）→ 点「未完成」
- 提交成功后 App 会自动跳班级页，从那里再点「写作业」回列表

**列表有强缓存**：刚提交的那条不会立刻从「未完成」消失，`uiautomator dump` 也常滞后一两步。
判断真实状态：用截图，或切一次「已完成 → 未完成」强制刷新。

---

## 3. 单份作业的四步固定流程（缺一不可，每步都要核验）

### 第 1 步：听课打卡（+5 分，最容易漏）
滚到页面顶部，点「做到请打卡」。
**核验**：按钮文字必须变成「已完成」，且「+5分」两侧爱心变红。
> 真实事故：第 19 课第一次只做题没打卡，被用户当场指出。

### 第 2 步：选择题（每题 1 分）
先用 `uiautomator dump` 拿到每题选项的**真实 bounds** 再点，别用记忆坐标。
**核验**：每题都有红色实心圆 + 「+1分」爱心变红。

### 第 3 步：填空题（每段 2 分）
点输入框 → `A shell "input text '<中文内容>'"`（中文直接可用）。
**核验**：dump 回读，确认文字落在**正确的那个框**里，且不是占位符「填写今日行动思考 / 请输入2字以上」。

### 第 4 步：提交闸门（只在这个分数才允许提交）
点「确认提交」→ 弹出「作业获得：N学分」。**只有 N 等于该课满分**才点弹窗里的「确认提交」。
**最终核验**：出现「作业提交成功 / 学习分 +N / 优秀！」以及「作业已提交」toast。
弹窗分数不足 → 点「再检查一下」回去补，**绝不硬交**。

### 满分公式
```
满分 = 5（听课打卡） + 题数×1（每题 1 分） + 文字栏数×2（每段 2 分）
例：《中庸》第20课 = 5 + 3 + 2 + 2 = 12
    只有一段文字的课        = 5 + 3 + 2     = 10
```
弹窗分数与公式不符，就是有题没选中或有栏没写进去。

---

## 4. 已知的坑（全部真踩过）

| 坑 | 现象 | 对策 |
|---|---|---|
| 选项可反选 | 重复点同一题会把已选中**取消** | 同一题只点一次；先截图确认再决定补不补 |
| dump 滞后 | `uiautomator dump` 拿到的是上一屏 | 与截图冲突时**信截图** |
| 列表缓存 | 提交后条目仍在「未完成」 | 截图判断，或切 tab 刷新 |
| 确认弹窗点空 | 点了「确认提交」但没提交 | 必须等「作业已提交」toast，没出现就重提 |
| 底部按钮被裁 | `确认提交` 在 y=1896–1920 时点不中 | 先 `input swipe` 上移，再 dump 取新坐标 |
| 语音条抢焦点 | 点偏会弹「说话时间太短」 | 「问题直通车」下方有「按住可语音写作业」，点输入区而不是语音条 |
| 清空输入框 | `input keyevent 67` 连发会被限流 | 多参数一次传 `input keyevent 67 67 67`，每批约 80 个事件后要停；`keycombination 113 29`（Ctrl+A）在该框无效 |
| 提交后不可改 | 交完就不能编辑 | 所以闸门必须在提交前卡住；逾期作业仍可补交，但可能不计学分 |
| 并发踩点 | 后台脚本和手工操作抢同一终端队列 | **绝不同时跑**；第 16 课就是这样交成 7/10，改不回来 |

---

## 5. 批量推进纪律

- 一次只做一份，一份约 5–8 分钟；中途插入别的操作会点错位置。
- 每批 8–10 份，做完给用户一张核对表：`课次 / 打卡 / 选择题 / 填空 / 得分`。
- 报告要如实写「哪份没满分、为什么、能不能补救」——不要只报成功的。

## 6. 验收清单（每份都要过）

- [ ] 打卡按钮已变「已完成」，+5 爱心变红
- [ ] 每道选择题都有选中项（截图核过）
- [ ] 每段填空都非空且位置正确（dump 核过）
- [ ] 评分弹窗 = 该课满分
- [ ] 看到「作业已提交」toast
- [ ] 汇总表与用户核对无误

## 7. 常用命令片段

```powershell
# 取当前页面控件树
A shell uiautomator dump /sdcard/ui.xml | Out-Null
A pull /sdcard/ui.xml E:\deepseekWorkSpace\ui.xml
# 解析（python 一行版，注意中文要 PYTHONIOENCODING=utf-8）
# 截图（判断真实状态优先用它）
A shell screencap -p /sdcard/s.png
A pull /sdcard/s.png E:\deepseekWorkSpace\s.png
# 当前 Activity
A shell "dumpsys activity activities | grep topResumedActivity"
# 输入中文
A shell "input text '今天先把这件小事做正。'"
```
