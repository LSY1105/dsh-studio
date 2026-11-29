---
name: dsh-studio-boardui-page-migration
description: 把 dsh-studio 的 studio 页面从手写 .ds-* 迁到 BoardUI 时照这个做：机械替换脚本、必须保留的 ds-md、CRLF、Select/Button 的语义坑与验证顺序。
whenToUse: 收到「把某页 .ds-* 迁到 BoardUI」的任务时；需要判断哪些 .ds-* 规则能删、页面探针为什么红、BoardUI Select/Button 为什么点了没反应时。
tags: ui, boardui, migration, dsh-studio
---

# dsh-studio：页面迁 BoardUI（.ds-* → token + Tailwind）

样板是 `web/src/studio/pages/projects.js`（0.9.73）。目标是「只换表现层」：props 语义、数据流、功能都不动。

## 1. 先摸清可用的组件

- `web/src/boardui/index.tsx`：Button / Input / Textarea / Select / Chip / SwitchField / DateField / SearchInput。
  - `Button`、`Chip`、`Select` 都是**适配层**：variant/size 名字被翻译；`Select` 要 `options: [{value,label}]`，
    不再收 `<option>` 子节点。
  - `Button` 渲染的是**原生 button**：用 `onClick` / `disabled`，**不要用 `onPress`**（react-aria 的写法在这层不生效，
    只会得到 React 未知事件警告）。
- `web/src/boardui/empty-state`：EmptyState（title/hint/action）。
- `web/src/components/base/**`：ProgressTrack（`components/base/progress/progress`）、table、tabs…
- `client()` 里的 `TextField/SelectField/ChipField/CheckField` 早就走 BoardUI 了（`studio/fields.js`），
  所以页面里把这些换掉主要是为了去掉 `className: 'ds-*'`，行为一致。

## 2. 机械替换（别手抄 400 处）

写一个 `tmp/mig-<page>.mjs`：读文件 → 一串 `[find, replace]` 字面替换（split/join，不用正则）→ 写回。
每个 find 命中不到就 throw，迭代几次就能清干净。常用映射：

| 原来 | 换成 |
| --- | --- |
| `className: 'ds-panel'`（+ `style:{marginTop:12/16}`） | `` `${PANEL} mt-3/mt-4` `` |
| `ds-panel-head` / `ds-panel-body` | PANEL_HEAD / PANEL_BODY 常量 |
| `ds-hint` / `ds-label` / `ds-field` / `ds-row` | `text-caption-1-regular text-text-tertiary` / `text-caption-1-medium text-text-secondary` / `flex flex-col gap-1` / `flex flex-wrap items-center gap-2` |
| `ds-body` | `flex min-w-0 flex-col gap-4 overflow-auto p-4` + `data-xxx-page` |
| `h('button', {className:'ds-btn ds-btn-primary'})` | `h(Button, {variant:'primary', size:'sm'})`（ghost→ghost、ds-btn→secondary、删 `data-danger` 换 destructive） |
| `ds-chip` / `-code` / `-blocked` / `-bug` | `h(Chip, {color:'gray'|'soft'|'rose'|'lime'|'yellow'|'blue'})`；code 加 `className:'font-mono'` |
| `ds-check-bar` + 内层 span width | `h(ProgressTrack, {percentage: pct, size:'sm'})` |
| `ds-empty` | `h(EmptyState, {title})` |
| `ds-stat-box` | 常量 STATBOX + `b` 用 `text-title-2-semibold tabular-nums`、`span` 用 caption |
| `ds-chip-code` plain span | `rounded-md border border-separator-border bg-background-secondary-default px-1 font-mono` |
| 写死 hex（图表分类色） | `var(--color-chart-1..5)`；warn 用 `var(--color-status-rose-text)` / `--color-status-yellow-text` |

`data-on` / `data-req` / `data-sla` / `data-kind` 这类属性可以留着当语义钩子，但样式要改成显式 color，别再指望 `.ds-chip[data-on]`。

## 3. 必须保留的 `.ds-*`

- **`ds-md`**：`renderMarkdown` 的产物靠它那套富文本排版（标题/列表/表格/代码块）。BoardUI 没有等价作用域，
  删了正文就变浏览器默认样式。保留并在清单里注明「不是组件样式」。
- `ds-md-preview`、`ds-md-bar` 在 `client.src.js` 的 MdField 内部，也删不得。

## 4. 判断「能不能删 CSS」

对每个从页面消失的类，全仓扫「非选择器用法」：正则 `(?<![a-z0-9.-])<name>(?![a-z0-9-])`
（前面的 `.` 排除 CSS 选择器、`-` 排除 `--ds-line` 这类变量）。
- 只剩 CSS 定义 → 可以删；
- 还有 `client.src.js` / `studio/*.js` / `panels/*.js` 的字符串用法 → 规则不能删（drawer、panels 还在用同一套）。

## 5. 坑

1. **行尾**：`pages/releases.js` 是 CRLF，其余是 LF。脚本里先 `\r\n → \n` 匹配、写回时还原，否则整份文件都算改过。
2. **`Select` 不能包在 `document.getElementById(...).value` 的读法里**：RAC Select 不渲染原生 `<select>`。
   表单靠 DOM id 读值的地方（公开提单页）保留原生 `<select>`，只换 Tailwind 类。
3. **`CheckField` 无 children 时没有可访问名**：给 `aria-label`（探针会查 AX 名字）。
4. **探针 marker 可能靠 `.ds-body` 兜底**：页面载入态若只剩一行灰字，`verify:pages` 会红（找不到元素）。
   把载入态改成真组件骨架（比如 StatCard 占位）比加假属性诚实。
5. **RAC 的 `TableRow` 能透传 `data-*`**（实测 `data-case-row` 出现在 DOM 上），矩阵/用例表可以用行级钩子。
6. 颜色一律 token，不写 hex/rgb；`var(--ds-*)` 也要换掉（`--ds-line` → `--color-separator-border`）。

## 6. 验证顺序（缺一不可）

```bash
cd web && node <pnpm> run build        # 产物
cd .. && cmp -s dist/client.js client.js && echo SAME
npm test                               # 413 项基线
npm run verify:pages                   # 45 项：真 Chrome，8 页 + 抽屉 + 800px
npm run verify:tdz
```

再补一个带数据夹具的钩子探针（复制 `tools/visual/pages-probe.mjs` 到 `tmp/`）：
给 `/releases`、`/requirement/matrix`、`/cases`、`/dashboard` 返回真实形状，断言 `data-*-page` / `data-*-row` /
`data-*-detail` 都在，并检查 800px 无横向溢出、控制台无 React 报错、下拉能弹出 `[role="listbox"]`。
