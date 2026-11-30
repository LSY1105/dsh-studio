---
name: studio-layout-overlap-audit
description: 面板"看起来重叠"的排版问题怎么量、怎么修、怎么在真宿主里复验（dsh-studio）
whenToUse: 用户说某个页面「重叠/压在一起/挤在一起」，或改完 CSS 要在真机上证明没压住时。
tags: ui, layout, probe, dsh-studio, deploy
---

# 面板排版「重叠」的量法与修法

## 先纠正一个直觉

用户说「重叠」时，**绝大多数时候不是两个元素相交**，而是**盒子边线重合（间距 0）**：
卡片圆角 + 投影和下面面板的圆角 + 描边并在一块，看起来就是叠的。

所以判据不是「元素相交数」，而是**相邻块的垂直间距**：

```js
// 在同一父节点下、参与文档流、非 absolute/fixed 的兄弟块之间取 top - prev.bottom
const kids = [...parent.children].filter(el => {
  const cs = getComputedStyle(el)
  if (cs.display === 'none' || cs.position === 'absolute' || cs.visibility === 'hidden') return false
  const r = el.getBoundingClientRect(); return r.width > 8 && r.height > 8
})
let prev = null
for (const el of kids) {
  const r = el.getBoundingClientRect()
  if (prev !== null) {
    const pr = prev.getBoundingClientRect()
    const sideBySide = r.left >= pr.right - 2 || pr.left >= r.right - 2   // 并排的不算
    if (!sideBySide) {
      const gap = Math.round(r.top - pr.bottom)
      if (gap < 8) report.push(`${prev.className} → ${el.className} = ${gap}px`)
    }
  }
  prev = el
}
```

**已知的"合法 0 间距"**：`.ds-panel-head → .ds-panel-body`（同一张面板里的标题栏与内容，中间是分隔线）；
`pointer-events:none` 的装饰层（分段控件的滑块）压在自家标签下也不算。

## 复现：把真机数据放进假宿主

不用登进生产页就能量（也不用往生产库造数据）：

1. `client.js` 走本地仓库产物，`/studio-api/*` 反代到正在跑的实例（`tools/visual/panel-probe.mjs` 就是这么写的）；
2. `/dashboard` 可以临时打桩，把 `risks/flow/list` 填成真机的数字，才能复现"有内容时"的排版；
3. 顶部 tab 是 BoardUI，`elementHandle.click()` 才可靠；DOM `.click()` 对 Radix 标签页不生效。

## 修法（dsh-studio 里踩过的两类）

- **KPI 网格写死 4 列**：工作台两组各 5 张卡 → 第 5 张落单，落在第二节末尾，正好贴住下面的面板。
  改成宽屏一行 5 张、`≤1200px` 3 列、`≤720px` 2 列（`[data-dsh-studio] .ds-kpi-section .ds-kpi-grid`）。
- **块自己没下边距**：`.ds-kpi-section` 只有区内 gap、没有 margin-bottom，`.ds-panel` 只有
  `margin-bottom`，于是两节之间是 0。给区块补 `margin-bottom: 14px` 与面板节奏对齐。
- **负边距**：`.ds-an-sec { margin: 6px 0 -2px }` 这类会让标题和下一个栅格重叠 2px —— 负值只在
  「两行同款提示文字」这类真该贴紧的地方用。

## 真宿主复验（唯一能证明宿主 CSS 没捣乱的方式）

```bash
# 1) 从服务日志里取带 token 的地址（dsh web 启动时会打印）
ssh <user>@<host> "journalctl -u dsh-web -n 80 --no-pager | grep -o 'http://[^ ]*token=[A-Za-z0-9_-]*' | tail -1"
# 2) puppeteer 打开 → 点侧栏「需求&任务工作空间」→ 点「工作台」→ 量间距 + 截图
```

坑：
- 侧栏里「需求&任务工作空间」出现**两次以上**（顶上那是插件入口，下面「工作区」里是会话/工作区标签），
  点击必须限定 `r.x < 220 && r.y < 260`，否则点开的是工作区切换下拉；
- token 地址只在服务重启后重排，日志里取 `tail -1`；
- headless 首屏可能报 `client-modules: duplicate factory registration for @deepseek-ai/...`
  —— 那是宿主自己的模块被执行两次（脚本 goto 竞态），**不是插件问题**；以面板挂载 + 渲染内容为准。

## 固化成判据

判据放 `tools/visual/panel-probe.mjs` 的 `check(...)` 列表里（`npm run probe:panel`），
新增两条：正文直接子块间距 ≥ 8px、KPI 末行不许只剩一张。**先把它跑在修复前的产物上确认是红的**，
再跑修复后的产物确认绿的 —— 否则这种判据很容易写成永远绿的空壳。
