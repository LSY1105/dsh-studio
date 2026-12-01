/**
 * dsh-studio — browser half.
 *
 * Registers the Studio panel (sidebar row + central page) through the official
 * slot service: the host owns visibility, navigation and the row chrome; this
 * module only supplies the glyph and the page body.
 *
 * Plain ESM class-free artifact: the ModuleLoader hands us React from the page's
 * own module table, so no bundler and no second React copy are involved.
 */
/* 高频 class 串抽成常量：这些串在本文件里重复出现，抽出来省的是每一次的重复字节。
   命名 C1..Cn 是为了省字节；每行末尾的注释写着它原本出现几次。 */
const C1 = 'text-caption-1-regular text-text-tertiary' // ×7
window.__ModuleLoader__.load({
  // 注册 id 由 web/src/main.jsx 在构建时按运行环境推导（这里只是手工产物形态，值不进产物）
  id: '@marsken/dsh-studio',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const PANEL_ID = 'studio'
    const API = '/studio-api'

    // shadcn/ui 基础组件（由打包后的 main.jsx 注入）；单文件版本里保持 null，
    // 所有用到它的地方都带 legacy 兜底，所以两种产物行为一致。
    let UIKIT = null
    /* 宿主侧把 BoardUI 那套组件注进来（见 web/src/main.jsx 的 useUIKit 调用）。
       这个名字是被外部消费的公共 API，不是本地死代码 —— 删掉会让整个面板退回原生控件。 */
    function useUIKit(next) { UIKIT = next ?? null }
    function kit(name) { return UIKIT === null ? null : (UIKIT[name] ?? null) }

    /* 关键按钮的悬停说明：有 UIKIT 用 Radix Tooltip，同时保留原生 title 兜底。 */
    function tipOf(label, node) {
      if (node === null || node === undefined) return node
      const props = node.props ?? {}
      const child = props.title !== undefined ? node : h(node.type, { ...props, title: label })
      const Tip = kit('Tip')
      return Tip === null ? child : h(Tip, { key: node.key, label }, child)
    }

    /* 表单适配层与共享抽屉已经搬到 web/src/studio，这边只负责把 h / kit 递进去。 */
    const { TextField, TextAreaField, ChipField, CheckField, SelectField, SwitchToggle, DateField, SearchField } = createFields({ h, kit, React })
    const SideDrawer = createSideDrawer({ h, kit })
    const Editor = createEditor({ h, React })
    const Card = createCard({ h, ChipField })
    const Board = createBoard({ h, React, Card, TextField, SearchField, SelectField, CheckField, toast })
    /* 字段标签的悬停说明：只给「不看说明容易填错」的字段加，鼠标移上去出气泡。 */
    /* Markdown 内容字段：左编辑右预览（切换式），底部写清支持哪些语法。
       需求正文 / 文档正文 / 交付物正文 / 技能正文 / 任务需求 / 功能点说明 统一走这里。 */
    function MdField({ rows = 6, value, onChange, placeholder, className, ...rest }) {
      const [preview, setPreview] = React.useState(false)
      const text = String(value ?? '')
      return h('div', { className: 'md-field' },
        h('div', { className: 'md-editor-bar' },
          h('span', { className: C1 }, '支持 Markdown：标题 / 列表 / 粗体 / 代码块 / 表格'),
          h(Button, { variant: 'ghost', size: 'xs', type: 'button', 'data-md-toggle': preview ? 'preview' : 'edit', onClick: () => setPreview(!preview) }, preview ? '回到编辑' : '预览渲染'),
        ),
        preview
          ? h('div', { className: 'md-preview md-content mt-3' }, text.trim() === '' ? h('span', { className: C1 }, '还没写内容。') : renderMarkdown(text))
          : h(TextAreaField, { className, rows, value, onChange, placeholder, ...rest }),
      )
    }

    function tipLabel(text, hint) {
      const node = h('div', { className: 'cursor-help text-caption-2-medium text-text-secondary' }, text)
      return hint === undefined || hint === null || hint === '' ? node : tipOf(hint, node)
    }

    /* 表单控件的 shadcn 适配层。
       legacy 代码全是 h(SelectField, { className:'…', value, onChange(e) }, option…)
       这类写法；有了 UIKIT 就换成 Radix 版本，没有就原样用原生控件（单文件产物）。 */




/* 徽章。legacy 写法是 h(ChipField, { className: '…', ...rest }, 内容)；
       有 UIKIT 就渲染成 shadcn Badge（variant 按语义映射），没有就还是普通 span。 */

    /* 布尔开关。legacy 写法是 h(CheckField, { checked, onChange(e) })， */
    /* 换了 UIKIT 就渲染成 Radix Switch，没有就还是原生 checkbox。 */

    /* 进度条：有 UIKIT 用 Radix Progress，没有就回落原来的自绘条。 */

    /* 确认 / 输入：不用浏览器原生 confirm/prompt，改成页面里的 shadcn 弹窗。
       没有 UIKIT（单文件产物）时退回原生实现，调用方行为一致。 */
    let DIALOG_STATE = null
    let DIALOG_LISTENER = null

    function dialogEmit(next) {
      DIALOG_STATE = next
      if (typeof DIALOG_LISTENER === 'function') DIALOG_LISTENER(next)
    }

    function confirmDialog(message, options) {
      const opts = options ?? {}
      const Box = kit('DialogBox')
      if (Box === null) return Promise.resolve(window.confirm(String(message)))
      return new Promise(resolve => {
        dialogEmit({
          kind: 'confirm',
          title: opts.title ?? '确认操作',
          message: String(message ?? ''),
          danger: opts.danger === true,
          okText: opts.okText ?? '确定',
          cancelText: opts.cancelText ?? '取消',
          resolve,
        })
      })
    }

    function promptDialog(message, options) {
      const opts = options ?? {}
      const Box = kit('DialogBox')
      if (Box === null) return Promise.resolve(window.prompt(String(message), opts.defaultValue ?? ''))
      return new Promise(resolve => {
        dialogEmit({
          kind: 'prompt',
          title: opts.title ?? '需要填写',
          message: String(message ?? ''),
          value: String(opts.defaultValue ?? ''),
          placeholder: opts.placeholder ?? '',
          okText: opts.okText ?? '确定',
          cancelText: '取消',
          resolve,
        })
      })
    }

    /* 弹窗宿主：订阅 DIALOG_STATE，渲染成 shadcn Dialog。 */
    function DialogHost() {
      const [request, setRequest] = React.useState(null)
      const [text, setText] = React.useState('')
      React.useEffect(() => {
        const listen = next => {
          setRequest(next)
          setText(next !== null && next.kind === 'prompt' ? next.value : '')
        }
        DIALOG_LISTENER = listen
        if (DIALOG_STATE !== null) listen(DIALOG_STATE)
        return () => { if (DIALOG_LISTENER === listen) DIALOG_LISTENER = null }
      }, [])
      const Box = kit('DialogBox')
      if (request === null || Box === null) return null
      const finish = result => {
        const done = request.resolve
        setRequest(null)
        DIALOG_STATE = null
        done(result)
      }
      return h(Box, {
        open: true,
        title: request.title,
        message: request.message,
        danger: request.danger === true,
        okText: request.okText,
        cancelText: request.cancelText,
        input: request.kind === 'prompt',
        value: text,
        placeholder: request.placeholder,
        onChange: next => setText(next),
        onOk: () => finish(request.kind === 'prompt' ? text.trim() : true),
        onCancel: () => finish(request.kind === 'prompt' ? null : false),
      })
    }

    // --------------------------------------------------------------- 轻提示
    // 保存/同步这类动作结果原本只写在各面板自己的小字里，面板一滚就看不见了。
    // 这里加一个右下角堆叠的轻提示：3.2 秒自动消失，点 × 可提前关。
    let TOAST_SEQ = 0
    let TOAST_ITEMS = []
    let TOAST_LISTENERS = []
    // 同一动作可能一瞬间连发两条（重复绑定、onBlur 与 onClick 各触发一次），600ms 内同文案吞掉。
    let TOAST_LAST = { text: '', at: 0 }
    function toastEmit() {
      const items = TOAST_ITEMS.slice()
      for (const listen of TOAST_LISTENERS.slice()) listen(items)
    }
    function toast(text, tone = 'success', ttl = 3200) {
      const message = String(text ?? '').trim()
      if (message === '') return null
      const now = Date.now()
      if (TOAST_LAST.text === message && now - TOAST_LAST.at < 600) return null
      TOAST_LAST = { text: message, at: now }
      const id = ++TOAST_SEQ
      /* 官方 Toaster 可用时由它全权接管：入它自己的 store、自己倒计时、自己上限 3 条。
         不要再往本地队列塞 —— 否则会出现「两套队列」：屏幕上显示的是官方那条，
         而 dismissToast() 改的是本地那条，本地关掉了官方还在（静默不一致）。 */
      const push = kit('pushToast')
      if (typeof push === 'function') {
        push(message, tone)
        return id
      }
      TOAST_ITEMS = TOAST_ITEMS.concat([{ id, text: message, tone }])
      toastEmit()
      window.setTimeout(() => { dismissToast(id) }, ttl)
      return id
    }
    function dismissToast(id) {
      const next = TOAST_ITEMS.filter(item => item.id !== id)
      if (next.length === TOAST_ITEMS.length) return
      TOAST_ITEMS = next
      toastEmit()
    }
    const TOAST_STATUS = { success: 'success', error: 'error', info: 'info', warn: 'warning' }
    /* 轻提示宿主：用官方 Notification 渲染（原来是自己写的 toast div）。 */
    function ToastHost() {
      const Notification = kit('Notification')
      const [items, setItems] = React.useState(() => TOAST_ITEMS.slice())
      React.useEffect(() => {
        TOAST_LISTENERS.push(setItems)
        return () => { TOAST_LISTENERS = TOAST_LISTENERS.filter(entry => entry !== setItems) }
      }, [])
      /* 官方 Toaster 内部有自己的 store，必须**常驻挂载**（挂在 portal 里等 toast 进来）。
         所以这段要放在「本地队列为空就 return null」之前 —— 否则本地队列一旦为空
         （现在官方接管后它总是空），Toaster 就永远不挂载，toast 静默消失。 */
      const Toaster = kit('Toaster')
      if (Toaster !== null) {
        const root = typeof kit('portalRoot') === 'function' ? kit('portalRoot')() : undefined
        return h(Toaster, { container: root, position: 'bottom-end', limit: 3, duration: 3200, closeLabel: '关闭提示' })
      }
      if (items.length === 0) return null
      if (Notification === null) {
        return h('div', { className: 'fixed bottom-4 right-4 z-[120] flex flex-col items-end gap-2', role: 'status', 'aria-live': 'polite', 'data-toasts': '' },
          items.map(item => h('div', {
            key: item.id,
            className: 'pointer-events-auto max-w-[340px] rounded-xl border border-separator-border bg-background-primary-default px-3 py-2 text-caption-1-regular text-text-primary shadow-lg',
            'data-toast': item.tone,
          }, h('span', { className: 'break-words' }, item.text))))
      }
      return h('div', { className: 'fixed bottom-4 right-4 z-[120] flex flex-col items-end gap-2', role: 'status', 'aria-live': 'polite', 'data-toasts': '' },
        items.map(item => h('div', { key: item.id, className: 'pointer-events-auto' },
          h(Notification, {
            title: item.text,
            status: TOAST_STATUS[item.tone] ?? 'info',
            dismissible: true,
            closeLabel: '关闭提示',
            onDismiss: () => dismissToast(item.id),
          }),
        )),
      )
    }

    // --------------------------------------------------------------- 我是谁
    // 单机时代每个人共用一张 cookie，靠这个名字区分别人。写操作都会带在请求头里。
    const USER_KEY = 'dsh-studio:user'

    function currentUser() {
      try {
        const value = window.localStorage.getItem(USER_KEY)
        if (typeof value === 'string' && value.trim() !== '') return value.trim().slice(0, 40)
      } catch { /* 隐私模式 */ }
      return '人'
    }

    function setUserName(next) {
      const name = String(next ?? '').trim().slice(0, 40) || '人'
      try { window.localStorage.setItem(USER_KEY, name) } catch { /* 隐私模式 */ }
      return name
    }

    // --------------------------------------------------------------- 显示模式
    // 明亮 / 黑暗 / 跟随系统。这套配色本来就是从 currentColor 派生的（线、底、卡片都是
    // color-mix(currentColor N%, transparent)），所以只要在根元素上定住 color 与 background，
    // 再把 --ds-surface、--ds-accent 换掉，整块面板就会跟着换肤，不用逐条改样式。
    const THEME_KEY = 'dsh-studio:theme'
    const THEMES = [['light', '明亮'], ['dark', '黑暗'], ['system', '跟随系统']]

    function systemDarkQuery() {
      return typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null
    }

    // 「跟随系统」实际跟的是「宿主界面」：面板长在宿主页面里，宿主自己是深色、我们跟操作系统就会出现
    // 一面白一面黑的接缝。宿主没给出明确信号（背景透明/取不到）时再退回操作系统的 prefers-color-scheme。
    function hostScheme() {
      try {
        const color = window.getComputedStyle(document.body).backgroundColor
        const matched = /rgba?\(([^)]+)\)/.exec(String(color ?? ''))
        if (matched === null) return null
        const parts = matched[1].split(',').map(value => Number(value.trim()))
        const [r, g, b, a] = parts
        if (![r, g, b].every(value => Number.isFinite(value))) return null
        if (Number.isFinite(a) && a < 0.2) return null
        return (0.2126 * r + 0.7152 * g + 0.0722 * b) < 128 ? 'dark' : 'light'
      } catch {
        return null
      }
    }

    function currentTheme() {
      try {
        const value = window.localStorage.getItem(THEME_KEY)
        if (value === 'light' || value === 'dark' || value === 'system') return value
      } catch { /* 隐私模式 */ }
      return 'system'
    }

    function setThemeName(next) {
      const value = next === 'light' || next === 'dark' ? next : 'system'
      try { window.localStorage.setItem(THEME_KEY, value) } catch { /* 隐私模式 */ }
      return value
    }

    // --------------------------------------------------------------- 登录态
    // 统一登录（LDAP）开启后，服务端会给一个会话 token；放在 localStorage 里，
    // 每次请求带 x-studio-session。名字也一并记下来，用于「我是谁」和审计。
    const SESSION_KEY = 'dsh-studio:session'
    const AUTH_USER_KEY = 'dsh-studio:auth-user'

    function sessionToken() {
      try {
        const value = window.localStorage.getItem(SESSION_KEY)
        if (typeof value === 'string' && value.trim() !== '') return value.trim()
      } catch { /* 隐私模式 */ }
      return ''
    }

    function setSessionToken(next) {
      try {
        if (next === '' || next === null || next === undefined) window.localStorage.removeItem(SESSION_KEY)
        else window.localStorage.setItem(SESSION_KEY, String(next))
      } catch { /* 隐私模式 */ }
    }

    function authUser() {
      try {
        const raw = window.localStorage.getItem(AUTH_USER_KEY)
        if (typeof raw === 'string' && raw !== '') {
          const parsed = JSON.parse(raw)
          if (parsed !== null && typeof parsed === 'object') return parsed
        }
      } catch { /* 隐私模式 */ }
      return null
    }

    function setAuthUser(next) {
      try {
        if (next === null || next === undefined) window.localStorage.removeItem(AUTH_USER_KEY)
        else window.localStorage.setItem(AUTH_USER_KEY, JSON.stringify(next))
      } catch { /* 隐私模式 */ }
      return next ?? null
    }

    applyTitlebarFloor()   // 桌面客户端把覆盖层下沉，见 web/src/studio/titlebar.js

    // ------------------------------------------------------------------ api

    async function api(path, body, extraHeaders) {
      const headers = { 'x-studio-user': encodeURIComponent(currentUser()) }
      const token = sessionToken()
      if (token !== '') headers['x-studio-session'] = token
      if (extraHeaders !== null && typeof extraHeaders === 'object') Object.assign(headers, extraHeaders)
      body = withDestructiveConfirm(path, body)
      if (body !== undefined) headers['content-type'] = 'application/json'
      const init = body === undefined
        ? { method: 'GET', headers }
        : { method: 'POST', headers, body: JSON.stringify(body) }
      const response = await fetch(API + path, init)
      // 304：数据没变（/state 的 ETag 命中），既不是错误也没有正文——上千张卡时省掉整包重传。
      if (response.status === 304) return { ok: true, notModified: true, etag: response.headers.get('etag') ?? '' }
      let payload = {}
      try { payload = await response.json() } catch { /* non-JSON error page */ }
      if (!response.ok || payload.ok === false) {
        /* 带上状态码与业务 code：409 版本冲突要能就地刷新重做，不能只靠文案匹配。 */
        const failure = new Error(payload.error ?? `请求失败（HTTP ${response.status}）`)
        failure.status = response.status
        failure.code = payload.code ?? ''
        failure.payload = payload
        throw failure
      }
      const etag = response.headers.get('etag')
      return etag === null ? payload : { ...payload, etag }
    }

    // ---------------------------------------------------------------- style

    const GLOBAL_THEME_CSS = `
html[data-dsh-theme="dark"] body { background: #0e1014 !important; color: #e6e8ee }
html[data-dsh-theme="dark"] [class*="frame"],
html[data-dsh-theme="dark"] [class*="centerCol"],
html[data-dsh-theme="dark"] [class*="mainPanel"] { background: #0e1014 !important; color: #e6e8ee }
html[data-dsh-theme="dark"] [class*="sidebarCol"],
html[data-dsh-theme="dark"] [class*="rightbarCol"] { background: #0a0b0f !important; color: #d7dae0 !important; border-color: #22262e !important }
html[data-dsh-theme="dark"] [class*="sidebarCol"] a,
html[data-dsh-theme="dark"] [class*="sidebarCol"] button,
html[data-dsh-theme="dark"] [class*="sidebarCol"] span,
html[data-dsh-theme="dark"] [class*="sidebarCol"] div { color: inherit }
html[data-dsh-theme="dark"] [class*="handle"] { background: #22262e !important }
html[data-dsh-theme="light"] body { background: #ffffff !important; color: #1f2328 }
html[data-dsh-theme="light"] [class*="sidebarCol"],
html[data-dsh-theme="light"] [class*="rightbarCol"] { background: #fafafa !important; color: #1f2328 !important; border-color: #e4e4e7 !important }
`
    const CSS = `
[data-dsh-studio] { display:flex; flex-direction:column; height:100%; min-height:0; color:currentColor;
  --ds-line: color-mix(in srgb, currentColor 18%, transparent);
  --ds-line-soft: color-mix(in srgb, currentColor 9%, transparent);
  --ds-soft: color-mix(in srgb, currentColor 5%, transparent);
  --ds-soft2: color-mix(in srgb, currentColor 10%, transparent);
  --ds-bg: #ffffff;
  --ds-surface: #ffffff;
  --ds-surface-2: #ffffff;
  --ds-card: var(--ds-surface);
  --ds-shadow: none;
  --ds-accent: #2f6feb;
  font: 13px/1.55 ui-sans-serif, system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }

[data-dsh-studio][data-theme="light"] {
  color-scheme:light; color:#1f2328; background:var(--ds-bg); --ds-accent:#2f6feb;
  --ds-bg:#eef1f5; --ds-surface:#ffffff; --ds-surface-2:#f6f8fb; --ds-card:#ffffff;
  --ds-line:#dbe1ea; --ds-line-soft:#e9edf3;
  --ds-shadow:0 1px 2px #0f172a0f;
}

[data-dsh-studio][data-theme="dark"] {
  /* 暗色下的"文字安全色"：浅色主题那套在深底上不够亮（实测 3.0~3.5:1），这里单独给一套。 */
  --ds-muted:#a1a1aa; --ds-warn-text:#fbbf24; --ds-danger-text:#ff9a9d; --ds-ok-text:#4ade80; --ds-violet-text:#c4b5fd;
  color-scheme:dark; color:#e6e8ee; background:var(--ds-bg); --ds-accent:#7ba2ff;
  --ds-bg:#0e1014; --ds-surface:#181b22; --ds-surface-2:#1e222a; --ds-card:#181b22;
  --ds-line:#2c323d; --ds-line-soft:#232830;
  --ds-shadow:0 1px 2px #00000040;
}





/* 键盘焦点：所有可聚焦元素统一用主题色描边（原来是浏览器默认蓝，深色下很跳）。 */
[data-dsh-studio] :focus-visible{ outline:2px solid var(--ds-accent); outline-offset:2px; border-radius:10px; }

[data-dsh-studio] * { box-sizing:border-box; }

















































































.ds-side-wrap { position:fixed; inset:0; top:max(env(titlebar-area-height, 0px), var(--ds-titlebar-floor, 0px)); z-index:80; display:flex; justify-content:flex-end; -webkit-app-region:no-drag; }

.ds-side-mask { position:absolute; inset:0; background:rgba(15,18,25,.42); }

.ds-side { position:relative; display:flex; flex-direction:column; width:min(760px,96vw); height:100%; background:var(--ds-surface); color:inherit; border-left:1px solid var(--ds-line); box-shadow:-18px 0 48px rgba(0,0,0,.18); }

@media (max-width:760px) {
.ds-side { width:100%; }
}










.ds-drawer-wrap { position:fixed; inset:0; top:max(env(titlebar-area-height, 0px), var(--ds-titlebar-floor, 0px)); background:#00000055; display:flex; justify-content:flex-end; z-index:60; -webkit-app-region:no-drag; }

.ds-modal-wrap { position:fixed; inset:0; top:max(env(titlebar-area-height, 0px), var(--ds-titlebar-floor, 0px)); background:#00000055; display:flex; align-items:center; justify-content:center; -webkit-app-region:no-drag;
  z-index:70; padding:24px; }



.ds-drawer { width:min(980px,94vw); height:100%; max-height:100%; background:var(--ds-surface); color:inherit; border-left:1px solid var(--ds-line);
  display:flex; flex-direction:column; overflow:hidden; box-shadow:-16px 0 40px #0000002e; }



/* Markdown 排版作用域：renderMarkdown 的产物挂在这一套语义类里（md-content / md-field /
   md-editor-bar / md-preview）。它不是组件样式，是「渲染出来的正文」的排版：
   颜色只取 BoardUI 的语义 token，字号走 4px 档（正文 13 / 标题 18·16·14 / 代码 12），
   行高落在 20·24·16 上。{--ds-*} 只在单文件产物（没有 index.css）里当兜底。 */
/* 效能页分区：同上，只显示当前 pane 的直接子块。 */
/* 分区切换：每个 pane 只显示「标了自己名字」的块。
   以前这里把 pane id 写死成 overview / efficiency / ai / context；
   效能页改成五个分区（overview / rhythm / quality / cost / context）后，
   新 id 不再是隐藏规则的一部分 —— 表现为「切了页签但所有分区同时可见」。 */
[data-analytics-pane="overview"] > [data-analytics-panel]:not([data-analytics-panel="overview"]),
[data-analytics-pane="rhythm"] > [data-analytics-panel]:not([data-analytics-panel="rhythm"]),
[data-analytics-pane="quality"] > [data-analytics-panel]:not([data-analytics-panel="quality"]),

[data-analytics-pane="context"] > [data-analytics-panel]:not([data-analytics-panel="context"]) { display:none; }

/* 需求「先聊清楚」：对话时只显示对话区与模式切换，表单字段先藏起来。 */
[data-intake="1"] > *:not([data-intake-ui]):not([data-intake-switch]) { display:none; }

/* 需求详情分区：只显示当前 pane 的直接子块；顶部标题与 tab 栏没有 data-req-panel，始终可见。 */
[data-req-pane="overview"] > [data-req-panel]:not([data-req-panel="overview"]),
[data-req-pane="discuss"] > [data-req-panel]:not([data-req-panel="discuss"]),
[data-req-pane="accept"] > [data-req-panel]:not([data-req-panel="accept"]),
[data-req-pane="artifacts"] > [data-req-panel]:not([data-req-panel="artifacts"]) { display:none; }

[data-dsh-studio] .md-content { white-space:normal; word-break:break-word; font-size:13px; line-height:20px; color:var(--color-text-primary, currentColor); }

[data-dsh-studio] .md-content > *:first-child { margin-top:0; }

[data-dsh-studio] .md-content > *:last-child { margin-bottom:0; }

[data-dsh-studio] .md-content p { margin:0 0 8px; }

[data-dsh-studio] .md-content h1,
[data-dsh-studio] .md-content h2,
[data-dsh-studio] .md-content h3,
[data-dsh-studio] .md-content h4,
[data-dsh-studio] .md-content h5,
[data-dsh-studio] .md-content h6 { margin:12px 0 8px; font-weight:600; line-height:24px; color:var(--color-text-primary, inherit); }

[data-dsh-studio] .md-content h1,
[data-dsh-studio] .md-content h2,
[data-dsh-studio] .md-content h3 { font-size:18px; }

[data-dsh-studio] .md-content h4 { font-size:16px; }

[data-dsh-studio] .md-content h5,
[data-dsh-studio] .md-content h6 { font-size:14px; line-height:20px; }

[data-dsh-studio] .md-content ul,
[data-dsh-studio] .md-content ol { margin:0 0 8px; padding-left:20px; }

[data-dsh-studio] .md-content li { margin:2px 0; }

[data-dsh-studio] .md-content code { font-family:ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size:12px; line-height:16px; color:var(--color-text-primary, inherit);
  background:var(--color-background-secondary-default, var(--ds-soft2)); border:1px solid var(--color-separator-border, var(--ds-line)); border-radius:10px; padding:0 4px; }

[data-dsh-studio] .md-content pre { margin:0 0 12px; padding:12px 12px; overflow-x:auto; background:var(--color-background-secondary-default, var(--ds-soft2)); border:1px solid var(--color-separator-border, var(--ds-line)); border-radius:10px; }

[data-dsh-studio] .md-content pre code { background:none; border:0; padding:0; font-size:12px; line-height:16px; }

[data-dsh-studio] .md-content blockquote { margin:0 0 8px; padding:2px 0 2px 12px; border-left:3px solid var(--color-separator-border, var(--ds-line)); color:var(--color-text-primary, inherit); opacity:.85; }

[data-dsh-studio] .md-content a { color:var(--color-text-primary, var(--ds-accent)); text-decoration:none; }

[data-dsh-studio] .md-content a:hover { text-decoration:underline; }

[data-dsh-studio] .md-content hr { border:0; border-top:1px solid var(--color-separator-border, var(--ds-line)); margin:12px 0; }

[data-dsh-studio] .md-content table { border-collapse:collapse; margin:0 0 12px; font-size:12px; line-height:16px; width:100%; table-layout:fixed; }

[data-dsh-studio] .md-content th,
[data-dsh-studio] .md-content td { border:1px solid var(--color-separator-border, var(--ds-line)); padding:4px 8px; text-align:left; vertical-align:top; word-break:break-word; }

[data-dsh-studio] .md-content th { background:var(--color-background-secondary-default, var(--ds-soft2)); font-weight:600; color:var(--color-text-primary, inherit); opacity:.85; }



















[data-dsh-studio] { scrollbar-width:thin; scrollbar-color:color-mix(in srgb, currentColor 24%, transparent) transparent; }

[data-dsh-studio] ::-webkit-scrollbar { width:10px; height:10px; }

[data-dsh-studio] ::-webkit-scrollbar-track { background:transparent; }

[data-dsh-studio] ::-webkit-scrollbar-thumb { background:color-mix(in srgb, currentColor 22%, transparent); border-radius:10px; }

[data-dsh-studio] ::-webkit-scrollbar-thumb:hover { background:color-mix(in srgb, currentColor 38%, transparent); }

[data-dsh-studio] ::-webkit-scrollbar-corner { background:transparent; }



@media (forced-colors: active) {





[data-dsh-studio] :focus-visible { outline:2px solid Highlight; outline-offset:1px; }
}



[data-dsh-studio] {
  --radius:10px;
  --background:#fafafa; --foreground:#09090b;
  --card:#ffffff; --card-foreground:#09090b;
  --popover:#ffffff; --popover-foreground:#09090b;
  --primary:#18181b; --primary-foreground:#fafafa;
  --secondary:#f4f4f5; --secondary-foreground:#18181b;
  --muted:#f4f4f5; --muted-foreground:#6b6b74; --ds-danger-text:#c4282f; --ds-warn-text:#a26100; --ds-ok-text:#0b7a43; --ds-violet-text:#6d28d9;
  --accent:#f4f4f5; --accent-foreground:#18181b;
  --destructive:#dc2626; --destructive-foreground:#fafafa;
  --border:#e4e4e7; --input:#e4e4e7; --ring:#a1a1aa;
  --ds-bg:var(--background); --ds-surface:var(--card); --ds-surface-2:var(--muted);
  --ds-card:var(--card); --ds-line:var(--border);
  --ds-line-soft:color-mix(in srgb, var(--border) 55%, transparent);
  --ds-soft:var(--muted); --ds-soft2:var(--secondary);
  --ds-accent:var(--primary); --ds-shadow:0 1px 2px rgb(9 9 11 / .05);
  background:var(--background); color:var(--foreground);
}

[data-dsh-studio][data-theme="light"] {
  color-scheme:light; color:var(--foreground); background:var(--background);
  --background:#fafafa; --foreground:#09090b;
  --card:#ffffff; --card-foreground:#09090b;
  --popover:#ffffff; --popover-foreground:#09090b;
  --primary:#18181b; --primary-foreground:#fafafa;
  --secondary:#f4f4f5; --secondary-foreground:#18181b;
  --muted:#f4f4f5; --muted-foreground:#6b6b74; --ds-danger-text:#c4282f; --ds-warn-text:#a26100; --ds-ok-text:#0b7a43; --ds-violet-text:#6d28d9;
  --accent:#f4f4f5; --accent-foreground:#18181b;
  --destructive:#dc2626; --border:#e4e4e7; --input:#e4e4e7; --ring:#a1a1aa;
  --ds-bg:var(--background); --ds-surface:var(--card); --ds-surface-2:var(--muted);
  --ds-card:var(--card); --ds-line:var(--border);
  --ds-line-soft:color-mix(in srgb, var(--border) 55%, transparent);
  --ds-soft:var(--muted); --ds-soft2:var(--secondary);
  --ds-accent:var(--primary); --ds-shadow:0 1px 2px rgb(9 9 11 / .05);
}

[data-dsh-studio][data-theme="dark"] {
  /* 暗色下的"文字安全色"：浅色主题那套在深底上不够亮（实测 3.0~3.5:1），这里单独给一套。 */
  --ds-muted:#a1a1aa; --ds-warn-text:#fbbf24; --ds-danger-text:#ff9a9d; --ds-ok-text:#4ade80; --ds-violet-text:#c4b5fd;
  color-scheme:dark; color:var(--foreground); background:var(--background);
  --background:#09090b; --foreground:#fafafa;
  --card:#111113; --card-foreground:#fafafa;
  --popover:#111113; --popover-foreground:#fafafa;
  --primary:#fafafa; --primary-foreground:#18181b;
  --secondary:#1b1b1f; --secondary-foreground:#fafafa;
  --muted:#1b1b1f; --muted-foreground:#a1a1aa;
  --accent:#1b1b1f; --accent-foreground:#fafafa;
  --destructive:#ef4444; --border:#27272a; --input:#27272a; --ring:#52525b;
  --ds-bg:var(--background); --ds-surface:var(--card); --ds-surface-2:var(--muted);
  --ds-card:var(--card); --ds-line:var(--border);
  --ds-line-soft:color-mix(in srgb, var(--border) 65%, transparent);
  --ds-soft:var(--muted); --ds-soft2:var(--secondary);
  --ds-accent:var(--primary); --ds-shadow:0 1px 2px rgb(0 0 0 / .45);
}

[data-dsh-studio] :focus-visible { outline:2px solid var(--ring); outline-offset:2px; border-radius:10px; }





























[data-dsh-studio] .ds-side, [data-dsh-studio] .ds-drawer { background:var(--card); border-left:1px solid var(--border);
  box-shadow:-24px 0 60px rgb(9 9 11 / .18); }


[data-dsh-studio] .ds-modal-wrap, [data-dsh-studio] .ds-drawer-wrap, [data-dsh-studio] .ds-side-mask { background:rgb(9 9 11 / .5); }

/* 滚动条 */
[data-dsh-studio]{ scrollbar-color:color-mix(in srgb, var(--foreground) 22%, transparent) transparent; }

[data-dsh-studio] ::-webkit-scrollbar-thumb { background:color-mix(in srgb, var(--foreground) 20%, transparent); }

[data-dsh-studio] ::-webkit-scrollbar-thumb:hover { background:color-mix(in srgb, var(--foreground) 32%, transparent); }












@media (prefers-reduced-motion: reduce) {
[data-dsh-studio], [data-dsh-studio] *, [data-dsh-studio] *::before, [data-dsh-studio] *::after {
    animation-duration: 0.001ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.001ms !important;
    scroll-behavior: auto !important;
  }
}
`

    // ----------------------------------------------------------------- state

    function useStudio() {
      const [state, setState] = React.useState(null)
      const [error, setError] = React.useState(null)
      /** 上一次渲染用的数据指纹：轮询拿回来的东西没变就不重渲染（每次 /state 600KB 上下，重渲染一次够卡好几帧）。 */
      const signature = React.useRef('')
      /** 上一次 /state 的 ETag：轮询带上它，服务端没变就回 304（连正文都不发）。 */
      const etag = React.useRef('')
      const reload = React.useCallback(async (force = false) => {
        if (typeof document !== 'undefined' && document.hidden === true) return
        try {
          // force（人刚点了保存/推进）时不带 ETag，确保拿到的一定是变更后的整包。
          const payload = force || etag.current === ''
            ? await api('/state')
            : await api('/state', undefined, { 'if-none-match': etag.current })
          if (payload.notModified === true) {
            if (typeof payload.etag === 'string' && payload.etag !== '') etag.current = payload.etag
            setError(null)
            return
          }
          if (typeof payload.etag === 'string' && payload.etag !== '') etag.current = payload.etag
          // 服务端在「必须登录」又没带会话时只回 { locked: true, state: 精简版 }，
          // locked 得留着，否则登录框不会出现。
          const next = { ...(payload.state ?? {}), locked: payload.locked === true }
          const sig = [
            next.revision ?? '',
            (next.tasks ?? []).length,
            (next.requirements ?? []).length,
            (next.agents ?? []).length,
            next.locked === true ? 1 : 0,
          ].join('|')
          if (!force && sig === signature.current) { setError(null); return }
          signature.current = sig
          setState(next)
          setError(null)
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      }, [])
      React.useEffect(() => {
        let alive = true
        const tick = async () => { if (alive) await reload() }
        void tick()
        // 5s → 15s：状态没变时本来就不重渲染，但每次仍要传 600KB JSON；挂后台时直接停。
        const timer = setInterval(() => { void tick() }, 15000)
        const onVisible = () => { if (document.hidden !== true) void tick() }
        document.addEventListener('visibilitychange', onVisible)
        return () => { alive = false; clearInterval(timer); document.removeEventListener('visibilitychange', onVisible) }
      }, [reload])
      return { state, error, reload }
    }


    /** epoch 毫秒 ↔ <input type="date"> 的 yyyy-mm-dd。 */


    // ------------------------------------------------------------------ card

    /** 这张卡现在实际归谁：正在跑的那个 > 卡上指定的 > 本列负责人 > 没人。 */





    // ---------------------------------------------------------------- drawer

    // ------------------------------------------------------------ markdown

    const renderMarkdown = createMarkdown(h)


    /** @ 选择器：一列可搜的名单，代替原来平铺的一堆按钮。 */
    const MentionPicker = createMentionPicker({ h, React, TextField, SearchField })
    const Drawer = createDrawer({ h, React, api, kit, currentUser, renderMarkdown, tipOf, tipLabel, confirmDialog, promptDialog, TextField, TextAreaField, ChipField, CheckField, SelectField, MdField, MentionPicker, toast })
    const Palette = createPalette({ h, React, TextField })
    const RunTray = createRunTray({ h, React, api })
    const ProjectsOverview = createProjectsPage({ h, React, api })
    provideClient({ h, React, Editor, api, apiBase: API, kit, toast, sessionToken, currentUser, confirmDialog, promptDialog, tipOf, tipLabel, renderMarkdown, SideDrawer, MentionPicker, Card, TextField, TextAreaField, ChipField, CheckField, SelectField, SwitchToggle, DateField, MdField })


    // -------------------------------------------------------------- market

    function Market({ state, onChanged }) {
      const [data, setData] = React.useState(null)
      const [busy, setBusy] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [notice, setNotice] = React.useState(null)
      const [form, setForm] = React.useState({ name: '', spec: '', description: '' })
      const [adding, setAdding] = React.useState(false)
      const [saving, setSaving] = React.useState(false)

      const load = React.useCallback(async () => {
        try { setData(await api('/market')) } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
      }, [])
      React.useEffect(() => { void load() }, [load])

      const installed = new Set(data?.installed ?? [])
      const packageOf = spec => spec.replace(/^link:/, '').split('/').pop().replace(/^dsh-/, 'dsh-')

      const act = async (item, action) => {
        setBusy(item.id); setError(null); setNotice(null)
        try {
          const result = await api(`/market/${action}`, { id: item.id })
          if (result.ok === false) throw new Error((result.result?.output ?? '').slice(-300) || '安装失败')
          setNotice(action === 'install' ? '已安装，重启工作空间后生效' : '已移除，重启工作空间后生效')
          await load()
        } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) } finally { setBusy(null) }
      }

      const addItem = async () => {
        if (form.name.trim() === '' || form.spec.trim() === '') return
        setSaving(true); setError(null)
        try {
          const items = [...(state.config.market.items ?? []), {
            id: `m-${Math.random().toString(16).slice(2, 10)}`,
            name: form.name.trim(), spec: form.spec.trim(), description: form.description.trim(),
          }]
          await api('/config', { market: { items } })
          setForm({ name: '', spec: '', description: '' })
          setAdding(false)
          await onChanged(); await load()
        } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) } finally { setSaving(false) }
      }

      const removeItem = async (item) => {
        if (!(await confirmDialog(`从市场列表移除「${item.name}」？不会卸载已安装的插件。`, { title: '移除插件', danger: true, okText: '移除' }))) return
        const items = (state.config.market.items ?? []).filter(entry => entry.id !== item.id)
        await api('/config', { market: { items } }).catch(() => undefined)
        await onChanged(); await load()
      }

      const list = data?.items ?? state.config.market.items ?? []

      /* 市场卡片：分区 = 卡片（rounded-xl + 描边 + 白底），动作走 BoardUI Button，
         状态用 Chip；空态用 boardui/empty-state。 */
      const CARD = 'flex min-w-0 flex-col gap-2 rounded-xl border border-separator-border bg-background-primary-default p-4'
      const FIELD = 'flex min-w-0 flex-col gap-1'
      const LABEL = 'text-caption-2-medium text-text-secondary'
      const HINT = C1
      return h('div', { className: 'flex min-w-0 flex-col gap-3', 'data-market-list': '' },
        h('div', { className: 'flex flex-wrap items-center gap-3' },
          h('div', { className: 'text-body-2-semibold text-text-primary' }, data?.title ?? state.config.market.title),
          h('span', { className: C1 }, `${list.length} 个条目 · profile ${state.profile ?? '—'}`),
          h('div', { className: 'flex-1' }),
          h(Button, { variant: 'secondary', size: 'sm', 'data-action': 'toggle-add', onClick: () => setAdding(!adding) }, adding ? '收起' : '＋ 添加条目'),
        ),
        error !== null ? h('div', { className: 'text-caption-1-regular text-text-error-primary' }, error) : null,
        notice !== null ? h('div', { className: 'text-caption-1-regular text-state-success-text' }, notice) : null,
        list.length === 0
          ? h(EmptyState, { title: data?.hint || '还没有条目。把公司内部的插件包加进来，同事就能一键安装。' })
          : h('div', { className: 'grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3' },
            list.map(item => {
              const name = packageOf(item.spec)
              const isInstalled = installed.has(name) || installed.has(item.name)
              return h('div', { key: item.id, className: CARD },
                h('div', { className: 'flex items-center gap-2' },
                  h('span', { className: 'min-w-0 flex-1 truncate text-body-2-semibold text-text-primary' }, item.name),
                  h(ChipField, { variant: isInstalled ? 'lime' : 'gray', 'data-on': isInstalled ? '1' : '0' }, isInstalled ? '已安装' : '未安装'),
                ),
                item.description !== '' ? h('div', { className: HINT }, item.description) : null,
                h('code', { className: 'break-all rounded-md border border-separator-border bg-background-secondary-default px-1 font-mono text-caption-2-regular text-text-tertiary' }, item.spec),
                h('div', { className: 'mt-auto flex flex-wrap items-center gap-2' },
                  h(Button, {
                    variant: isInstalled ? 'secondary' : 'primary',
                    size: 'sm',
                    'data-action': isInstalled ? 'uninstall' : 'install',
                    disabled: busy === item.id,
                    onClick: async () => {
                      const ok = await confirmDialog(isInstalled ? `从 profile 移除「${name}」？` : `安装「${name}」到工作空间？`, { title: isInstalled ? '移除插件' : '安装插件', danger: isInstalled, okText: isInstalled ? '移除' : '安装' })
                      if (ok) void act(item, isInstalled ? 'uninstall' : 'install')
                    },
                  }, busy === item.id ? '处理中…' : isInstalled ? '移除' : '安装'),
                  h(Button, { variant: 'ghost', size: 'sm', className: 'ml-auto', 'data-action': 'remove-item', onClick: () => void removeItem(item) }, '删条目'),
                ),
              )
            }),
          ),
        adding
          ? h('div', { className: CARD, 'data-market-add': '' },
            h('div', { className: 'text-title-2-semibold text-text-primary' }, '添加条目'),
            h('div', { className: FIELD },
              h('div', { className: LABEL }, '显示名'),
              h(TextField, { 'aria-label': '显示名', value: form.name, placeholder: '代码评审助手', onChange: e => setForm({ ...form, name: e.target.value }) }),
            ),
            h('div', { className: FIELD },
              h('div', { className: LABEL }, '包名或路径'),
              h(TextField, { 'aria-label': '包名或路径', value: form.spec, placeholder: '@company/dsh-reviewer 或 link:~/pkgs/reviewer', onChange: e => setForm({ ...form, spec: e.target.value }) }),
            ),
            h('div', { className: FIELD },
              h('div', { className: LABEL }, '一句话说明'),
              h(TextField, { 'aria-label': '一句话说明', value: form.description, placeholder: '自动跑 GitLab MR 的评审清单', onChange: e => setForm({ ...form, description: e.target.value }) }),
            ),
            h('div', null,
              h(Button, { variant: 'primary', size: 'sm', 'data-action': 'add-item', disabled: saving || form.name.trim() === '' || form.spec.trim() === '', onClick: () => void addItem() }, saving ? '添加中…' : '加入市场'),
            ),
          )
          : null,
      )
    }

    // -------------------------------------------------------------- settings

    // --------------------------------------------------- enterprise panels

    /** Shared little editor frame: a list of rows plus one open draft. */

    /** Shared right-side editor drawer: fixed head, scrollable form, fixed action bar. */


    /**
     * 统一登录（LDAP）：配置连接 + 测试连接 + 开不开「必须登录」。
     * 服务账号密码只往服务端写一次（存进 0600 的密钥文件），这里永远不回显。
     */


    function Settings({ state, onChanged, initialSection, onSection, suggestCosts }) {
      const config = state.config
      const [form, setForm] = React.useState({
        boardTitle: config.board.title,
        gitlabUrl: config.gitlab.url,
        gitlabGroup: config.gitlab.group,
        gitlabProject: config.gitlab.project,
        gitlabToken: '',
        feishuAppId: config.feishu.appId,
        feishuAppSecret: '',
        feishuChatId: config.feishu.chatId,
        feishuBaseToken: config.feishu.baseToken,
        feishuTableId: config.feishu.tableId,
        feishuWebhook: '',
        feishuNotify: config.feishu.notifyOnChange !== false,
        gitlabSyncEnabled: config.gitlab.syncEnabled === true,
        gitlabSyncLabel: config.gitlab.syncLabel ?? '',
        agentsEnabled: config.agents?.enabled === true,
        agentsMaxConcurrent: String(config.agents?.maxConcurrent ?? 2),
        agentsBroadcast: String(config.agents?.broadcast ?? 'feed'),
        agentsPreset: config.agents?.agentPreset ?? 'standard',
        agentsWorkspace: config.agents?.workspaceDir ?? '',
        agentsSandbox: config.agents?.sandbox ?? 'workspace-write',
        agentsEscalation: config.agents?.escalation ?? 'allow',
        agentsIsolation: config.agents?.isolation ?? 'none',
        agentsGrouping: config.agents?.workspaceGrouping === 'requirement' ? 'requirement' : 'card',
        agentsWorktreeRoot: config.agents?.worktreeRoot ?? '',
        agentsCleanup: config.agents?.cleanupWorktree ?? 'manual',
        /* 自动重试三件套（以前只能 curl /config 改）：次数 / 首次冷却 / 倍率。 */
        agentsRetryMax: String(config.agents?.retry?.max ?? 2),
        agentsRetryBase: String(Math.round((Number(config.agents?.retry?.baseMs ?? 60000) || 60000) / 1000)),
        agentsRetryFactor: String(config.agents?.retry?.factor ?? 2),
        agentsAuto: Array.isArray(config.agents?.autoStatuses) ? config.agents.autoStatuses : ['clarify', 'design', 'dev_ready', 'dev', 'review', 'test', 'accept'],
      })
      const [status, setStatus] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      /* 未保存提醒：设置页有 17 个分区，一大半是「改完点保存」。
         判据分两种输入形态：
           · 原生 input/textarea/select：看 tagName；
           · BoardUI 的 Select 是 Radix 触发器，onChange 只发 { target: { value } }，没有 tagName ——
             以前一律被当成「不是表单字段」，改了下拉不显示「未保存」，切走就静默丢掉。
         哪些块算草稿由容器上的 data-draft-form="1" 声明（权限/测试那类即时保存的不算），
         没声明就只在文本输入时算脏。 */
      const [dirty, setDirty] = React.useState(false)
      const inDraftScope = event => {
        const node = event?.currentTarget
        if (node === null || node === undefined || typeof node.closest !== 'function') return false
        return node.closest('[data-draft-form="1"]') !== null
      }
      const markDirty = event => {
        const target = event?.target
        const tag = target?.tagName
        const draft = inDraftScope(event)
        /* 一改就清掉「已保存」：否则保存后再改一个字段，底部会同时写着「已保存」和「未保存」，
           两块状态自相矛盾。 */
        setStatus(null)
        // BoardUI Select：没有 tagName，只带 target.value；只在草稿块里算脏（即时保存的面板不算）
        if (tag === undefined || tag === null) {
          if (draft && target !== undefined && target !== null && Object.prototype.hasOwnProperty.call(target, 'value')) setDirty(true)
          return
        }
        /* 原生下拉在大多数面板是即时保存的（权限、测试开关），不能一概算脏；
           但「看板外观 / 自动派单」这两块是草稿 + 保存条，改了下拉也要提示。 */
        if (tag === 'SELECT') {
          if (draft) setDirty(true)
          return
        }
        if (tag !== 'INPUT' && tag !== 'TEXTAREA') return
        if (tag === 'INPUT' && ['checkbox', 'radio', 'file', 'range', 'color', 'search'].includes(String(target.type))) return
        // 搜索/筛选框不是表单字段：在设置页里搜一下再切分区，不该弹「未保存」。
        const label = `${target.getAttribute?.('placeholder') ?? ''} ${target.getAttribute?.('aria-label') ?? ''}`
        if (/搜|筛/.test(label)) return
        setDirty(true)
      }
      const clearDirtyOnSave = event => {
        const button = event.target?.closest?.('button')
        if (button === null || button === undefined) return
        if (/^保存/.test(String(button.textContent ?? '').trim())) setDirty(false)
      }

      const save = async () => {
        setBusy(true); setError(null); setStatus(null)
        try {
          await api('/config', {
            board: { title: form.boardTitle },
            agents: {
              enabled: form.agentsEnabled,
              maxConcurrent: Number(form.agentsMaxConcurrent) || 2,
              broadcast: String(form.agentsBroadcast ?? 'feed'),
              agentPreset: form.agentsPreset,
              workspaceDir: form.agentsWorkspace,
              sandbox: form.agentsSandbox,
              escalation: form.agentsEscalation,
              isolation: form.agentsIsolation,
              workspaceGrouping: form.agentsGrouping,
              worktreeRoot: form.agentsWorktreeRoot,
              cleanupWorktree: form.agentsCleanup,
              autoStatuses: form.agentsAuto,
              /* 重试三件套：秒 → 毫秒；非数字就别发，免得把已有配置改成 NaN。 */
              ...(Number.isFinite(Number(form.agentsRetryMax)) || Number.isFinite(Number(form.agentsRetryBase)) || Number.isFinite(Number(form.agentsRetryFactor))
                ? {
                  retry: {
                    ...(Number.isFinite(Number(form.agentsRetryMax)) ? { max: Number(form.agentsRetryMax) } : {}),
                    ...(Number.isFinite(Number(form.agentsRetryBase)) ? { baseMs: Math.round(Number(form.agentsRetryBase) * 1000) } : {}),
                    ...(Number.isFinite(Number(form.agentsRetryFactor)) ? { factor: Number(form.agentsRetryFactor) } : {}),
                  },
                }
                : {}),
            },
          })
          setStatus('已保存')
          setDirty(false)
          await onChanged()
        } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) } finally { setBusy(false) }
      }

      /* 字段行与保存条都在 panels/settings-panes.js 里（BoardUI），这里只保留同名的调用点。 */
      const field = (key, label, hint, type) => h(SettingsField, { key, form, setForm, fieldKey: key, label, hint, type })

      const [section, setSection] = React.useState(initialSection ?? 'experts')

      React.useEffect(() => {
        if (typeof initialSection === 'string' && initialSection !== '') setSection(initialSection)
      }, [initialSection])

      const pickSection = async next => {
        if (next === section) return
        if (dirty === true && !(await confirmDialog('这一页还有未保存的修改，切走就丢了。继续？', { title: '未保存的修改', danger: true, okText: '丢弃并切换' }))) return
        setDirty(false)
        setSection(next)
        onSection?.(next)
      }

      const PANE_META = {
        projects: ['项目与迭代', '项目是看板的第一层分组：卡片挂项目、项目下面划迭代，之后按项目/迭代筛选和考核。'],
        experts: ['专家', '每个专家是一个能独立接活的工作单元。角色位决定它接哪一列，业务领域决定它懂哪块业务，角色提示词和技能决定它怎么做。'],
        teams: ['专家团', '团长负责拆活和汇总，成员各自干活；评论里 @团名 就交给团长。'],
        skills: ['技能库', '技能是一段可复用的做法。写进技能库后会落成 SKILL.md，专家在需要时自己加载，也可以自己新增。'],
        columns: ['列的负责人', '看板每一列默认派给谁。选「默认」用系统自带的那一位。'],
        gitlab: ['代码仓库', '一个仓库一条记录：地址、路径、令牌各自独立，同步时互不干扰。'],
        feishu: ['飞书机器人', '卡片状态变化时往群里发消息。可以按团队或项目建多个机器人。'],
        agents: ['自动派单', '卡片进入勾选的列时，自动把活派给该列的负责人；默认除「已完成」外全勾，列上没人负责的会跳过。'],
        testing: ['测试执行', '接口用例跑在哪、能访问哪些域名、超时多少。执行器就跑在这台机器上（.218），不依赖外部 CI。'],
        costs: ['成本与预算', '一个月允许派多少次活、跑多少小时，超了在效能页亮黄亮红。'],
        environments: ['部署环境', '版本可以登记「上过哪个环境」，只留痕：平台不接 CD，不会触发任何部署。'],
        board: ['看板外观', '看板顶部显示的标题。'],
        access: ['权限与审计', '启用成员名单后，每个写操作都要认人：只读不能改，成员能推进卡，管理员才能改配置、删数据、发布版本。所有写操作都会进下面的审计日志。'],
        ldap: ['统一登录（LDAP）', '用公司账号登录平台：登录成功后服务端记住这个人，写操作和审计都挂在他的名字下。密码只存服务端密钥文件，不回显。'],
        storage: ['数据与备份', '台账存在哪、密钥存在哪，以及每次写操作留下的快照。改坏了可以回滚到上一版。'],
        health: ['集成健康', '飞书通知、GitLab、飞书云盘、代码隔离四条外部通道最近一次是成功还是失败。以前这些失败只写进日志，现在会在这里亮出来，坏了能看见、能补一次。'],
      }

      const saveBar = h(SettingsSaveBar, { busy, status, error, dirty, onSave: save })

      const nav = [
        { group: '团队' },
        { id: 'projects', label: '项目与迭代', count: (config.projects ?? []).length },
        { id: 'experts', label: '专家', count: (config.experts ?? []).length },
        { id: 'teams', label: '专家团', count: (config.teams ?? []).length },
        { id: 'skills', label: '技能库' },
        { id: 'columns', label: '列的负责人' },
        { group: '接入' },
        { id: 'gitlab', label: '代码仓库', count: (config.gitlab.projects ?? []).length },
        { id: 'feishu', label: '飞书机器人', count: (config.feishu.bots ?? []).length },
      { id: 'docs', label: '文档出口', count: (config.docs?.provider ?? 'feishu') !== 'feishu' || Object.keys(config.docs?.perProject ?? {}).length > 0 ? 1 : 0 },
        { id: 'health', label: '集成健康', count: state.integrations?.broken ?? 0 },
        { group: '运行' },
        { id: 'agents', label: '自动派单' },
        { id: 'testing', label: '测试执行', count: (config.testing?.envs ?? []).length },
        { id: 'costs', label: '成本与预算' },
        { id: 'environments', label: '部署环境', count: (config.environments ?? []).length },
        { id: 'board', label: '看板外观' },
        { group: '安全' },
        { id: 'ldap', label: '统一登录（LDAP）', count: config.ldap?.enabled === true ? (config.ldap?.requireLogin === true ? '必须' : '开') : 0 },
        { id: 'access', label: '权限与审计', count: (config.access?.members ?? []).length },
        { id: 'storage', label: '数据与备份', count: state.storage?.snapshots ?? 0 },
      ]

      const paneFor = id => {
        if (id === 'projects') return h(BusinessPanel, { config, onChanged })
        if (id === 'experts') return h(ExpertsPanel, { config, onChanged })
        if (id === 'teams') return h(TeamsPanel, { config, onChanged })
        if (id === 'skills') return h(SkillsPanel, { config, onChanged })
        if (id === 'columns') return h(ColumnsPanel, { state, onChanged })
        if (id === 'testing') return h(TestingPanel, { config, onChanged })
        if (id === 'costs') return h(CostsPanel, { config, onChanged, suggestModels: suggestCosts })
        if (id === 'environments') return h(EnvironmentsPanel, { config, onChanged })
        if (id === 'access') return h(AccessPanel, { state, config, onChanged })
        if (id === 'ldap') return h(LdapPanel, { config, onChanged })
        if (id === 'storage') return h(StoragePanel, { state, onChanged })
        if (id === 'gitlab') return h(ReposPanel, { config, onChanged })
        if (id === 'feishu') return h('div', null, h(BotsPanel, { config, onChanged }), h(EscalatePanel, { config, onChanged }))
        if (id === 'docs') return h(DocsSinkPanel, { config, onChanged })
      if (id === 'health') return h(HealthPanel, { state, config, onChanged })
        if (id === 'board') return h(BoardAppearancePane, { form, setForm, saveBar })
        // agents（自动派单）是兜底面板
        return h(AutoDispatchPane, { form, setForm, saveBar })
      }
      /* 设置页外壳用 BoardUI token（2026-11-23 起基线是 BoardUI）：
         左栏导航 + 右栏标题/说明，不再用那套手写样式。
         面板本体在 web/src/studio/panels/** 与 panels/settings-panes.js 里，同样只走 token。 */
      const navItemClass = active => [
        'flex w-full items-center justify-between gap-2 rounded-md px-3 py-2 text-left text-body-2-regular',
        active ? 'bg-background-tertiary-default font-medium text-text-primary' : 'text-text-secondary hover:bg-background-secondary-default',
      ].join(' ')

      return h('div', { className: 'grid w-full items-start gap-5 lg:grid-cols-[186px_minmax(0,1fr)]', 'data-settings': '' },
        h('nav', { className: 'sticky top-2 flex flex-col gap-px', 'data-settings-nav': '' },
          nav.map((item, index) => item.group !== undefined
            ? h('div', { className: 'px-3 pb-1 pt-3 text-caption-1-regular text-text-tertiary', key: `group-${index}` }, item.group)
            : tipOf(
              (PANE_META[item.id] ?? [item.label, ''])[1] || item.label,
              h('button', {
                key: item.id,
                type: 'button',
                className: navItemClass(section === item.id),
                'data-active': section === item.id ? '1' : '0',
                'data-settings-nav-item': item.id,
                onClick: () => pickSection(item.id),
              },
                h('span', { className: 'truncate' }, item.label),
                item.count === undefined
                  ? null
                  : h('span', { className: 'shrink-0 text-caption-1-regular tabular-nums text-text-tertiary' }, String(item.count))))),
        ),
        h('div', {
          className: 'flex min-w-0 flex-col gap-4',
          'data-settings-pane': section,
          'data-settings-dirty': dirty ? '1' : '0',
          // 草稿 + 保存条的面板：下拉改动也算未保存（其余面板的下拉多数是即时保存）
          'data-draft-form': ['board', 'agents'].includes(section) ? '1' : '0',
          onChange: markDirty,
          onInput: markDirty,
          onClick: clearDirtyOnSave,
        },
          h('div', { className: 'flex flex-col gap-1' },
            h('div', { className: 'text-title-2-semibold text-text-primary' }, (PANE_META[section] ?? ['设置'])[0]),
            h('div', { className: C1 }, (PANE_META[section] ?? ['', ''])[1]),
          ),
          dirty
            ? h('div', { className: 'flex flex-wrap items-center gap-2 rounded-xl bg-status-yellow-background px-3 py-2 text-caption-1-regular text-status-yellow-text', 'data-settings-dirty-banner': '' },
              h('span', { className: 'font-medium' }, '有未保存的修改'),
              h('span', null, '改完点本页的「保存」；切到别的分区会先问你'))
            : null,
          paneFor(section)),
      )
    }

    // ------------------------------------------------------------------ page

    /* 新建任务 / 登记缺陷对话框已迁到 web/src/studio/dialogs/new-task.js（BoardUI）。 */

    /** 效能页：一次通过率、返工率、周期分布、每列停留、AI 采纳情况。 */
    /* 燃尽用折线 + 面积：柱状图在「剩余 0–2」时全被压成 2px 小横线，看不出趋势。 */


    /** 发布页：版本 = 一批卡 + 门禁 + 发布说明。 */


    /** 需求页：左侧需求清单，右侧一条需求的完整链路（卡 / 清单 / 用例 / 产物 / MR）。 */


    // ------------------------------------------------------------------ 工作台

    /** 工作台：先看风险，再看流程，最后是能点进去的清单。 */

    // ------------------------------------------------------------------ 主页面

    /* 键盘可达性 --------------------------------------------------------------
       这个界面里大量「按钮」其实是带 onClick 的 div/span（卡片、页签、chip、行内小按钮），
       Tab 聚焦不到、读屏也读不出来。与其改几百个调用点，不如在 DOM 层补一层：
       凡是计算样式 cursor:pointer 的元素都补上 tabindex / role=button / Enter·Space 激活，
       并把 data-on 同步成 aria-pressed。只处理新增节点，开销可控。 */
    const KB_TAG_SKIP = { INPUT: 1, TEXTAREA: 1, SELECT: 1, BUTTON: 1, A: 1, OPTION: 1 }
    // 只有「长得像可点东西」的节点才值得量一次 cursor：全量 getComputedStyle 会强制样式重算，
    // 275 个节点就要 600ms 以上（需求页切换时实测 685ms 长任务）。
    const KB_CANDIDATE = '[data-on],[data-role],[role="button"],[tabindex]'
    // 读：只量 cursor，绝不改 DOM。批量调用时不会引发「读→写→读」的强制同步布局。
    function kbClickable(el) {
      if (el === null || el.nodeType !== 1) return false
      if (KB_TAG_SKIP[el.tagName] === 1) return false
      if (el.dataset.kb === '1') return false
      if (typeof el.className === 'string' && el.className.indexOf('mask') >= 0) return false
      if (el.getAttribute('contenteditable') === 'true') return false
      let cursor = ''
      try { cursor = window.getComputedStyle(el).cursor } catch (error) { cursor = '' }
      if (cursor !== 'pointer') return false
      /* cursor 会继承：卡片本身是 pointer，卡里每个 chip 都会算出 pointer，
         于是它们全被补成 role=button/tabindex=0 —— 但其中大半没有 onClick，
         按 Enter 什么也不发生。父元素已经可聚焦时，子元素只是继承，跳过。 */
      const parent = el.parentElement
      if (parent !== null) {
        let parentCursor = ''
        try { parentCursor = window.getComputedStyle(parent).cursor } catch (error) { parentCursor = '' }
        if (parentCursor === cursor) return false
      }
      return true
    }
    // 写：补键盘可达性。与读数分开调用，写完不再回读样式。
    function applyKeyboardSupport(el) {
      el.dataset.kb = '1'
      if (el.getAttribute('tabindex') === null) el.setAttribute('tabindex', '0')
      if (el.getAttribute('role') === null) el.setAttribute('role', 'button')
      const on = el.getAttribute('data-on')
      if (on !== null) el.setAttribute('aria-pressed', on === '1' ? 'true' : 'false')
      if (el.getAttribute('aria-label') === null) {
        const label = String(el.getAttribute('title') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 80)
        if (label.length > 0) el.setAttribute('aria-label', label)
      }
      el.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        if (el.getAttribute('aria-disabled') === 'true') return
        event.preventDefault()
        el.click()
      })
    }
    // 看板横向滚动：滚轮默认滚页面，这里改成滚列（shift+滚轮保留给浏览器）。
// 必须用原生非 passive 监听，React 的 onWheel 在 root 上是 passive，preventDefault 会被忽略。
function installBoardWheel() {
  if (typeof document === 'undefined') return () => {}
  const handler = event => {
    const target = event.target
    const board = target instanceof Element ? target.closest('[data-board]') : null
    if (board === null) return
    if (board.scrollWidth <= board.clientWidth + 1) return
    if (event.shiftKey) return
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return
    /* 列里的卡片溢出时，滚轮应该滚这一列，而不是把整个看板横向推走。
       列容器在 board.js 里是 [data-board-column-body]（迁移前的类名已删）。 */
    const columnBody = target.closest('[data-board-column-body]')
    if (columnBody !== null && columnBody.scrollHeight > columnBody.clientHeight + 1) return
    /* 已经推到最左/最右就不要再 preventDefault，否则整页也滚不动 */
    const atStart = board.scrollLeft <= 0
    const atEnd = board.scrollLeft + board.clientWidth >= board.scrollWidth - 1
    if ((atStart && event.deltaY < 0) || (atEnd && event.deltaY > 0)) return
    board.scrollLeft += event.deltaY
    event.preventDefault()
  }
  document.addEventListener('wheel', handler, { passive: false })
  return () => document.removeEventListener('wheel', handler)
}

function installKeyboardActivation() {
      if (typeof document === 'undefined') return () => undefined
      const patched = new WeakSet()
      const queue = []
      let scheduled = false
      const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())
      const retried = new WeakSet()
      const retry = []
      let retryTimer = null
      const pump = () => {
        scheduled = false
        const deadline = now() + 6
        const batch = []
        while (queue.length > 0 && batch.length < 60 && now() < deadline) batch.push(queue.pop())
        // 阶段一：只读（不伴随写操作，不会逐节点强制重算样式）
        const hits = []
        const misses = []
        for (const el of batch) {
          if (el.isConnected === false) continue
          if (kbClickable(el)) hits.push(el)
          else misses.push(el)
        }
        // 阶段二：只写
        for (const el of hits) { patched.add(el); applyKeyboardSupport(el) }
        // 挂载瞬间样式可能还没生效（卡片先渲染、主题类后挂），400ms 后再看一次
        let fresh = false
        for (const el of misses) {
          if (retried.has(el)) continue
          retried.add(el)
          if (el.isConnected !== false) { retry.push(el); fresh = true }
        }
        if (fresh && retryTimer === null) {
          retryTimer = window.setTimeout(() => {
            retryTimer = null
            queue.push(...retry.splice(0))
            schedule()
          }, 400)
        }
        if (queue.length > 0) schedule()
      }
      const schedule = () => {
        if (scheduled === true) return
        scheduled = true
        if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(pump, { timeout: 300 })
        else window.setTimeout(pump, 16)
      }
      const scan = () => {
        const root = document.querySelector('[data-dsh-studio]')
        if (root === null) return
        // 只收候选节点，且把处理摊到空闲帧里，单帧最多占 6ms。
        for (const el of root.querySelectorAll(KB_CANDIDATE)) {
          if (patched.has(el) || retried.has(el) || el.dataset.kb === '1') continue
          queue.push(el)
        }
        if (queue.length > 0) schedule()
      }
      scan()
      let timer = null
      const observer = new MutationObserver(() => {
        if (timer !== null) return
        timer = window.setTimeout(() => { timer = null; scan() }, 200)
      })
      observer.observe(document.body, { childList: true, subtree: true })
      return () => observer.disconnect()
    }

    /**
     * 统一登录：服务端开了 requireLogin 又没带会话时，/state 会返回 locked，
     * 这里就盖一层登录框。用户名 = LDAP 账号（sAMAccountName / uid / mail 都试）。
     */
    /* 登录卡：BoardUI token + 4px 档位。`data-login` 是新的探针钩子
       （tools/visual/login-probe.mjs 还在等旧的登录节点，换成 [data-login] 后 legacy 规则可删）。 */
    const LOGIN_CARD = 'flex w-full max-w-[380px] flex-col gap-3 rounded-2xl border border-separator-border bg-background-primary-default p-5 shadow-xl'
    const LOGIN_MODES = 'flex items-center gap-1 self-start rounded-lg border border-separator-border bg-background-secondary-default p-1'
    const LOGIN_MODE = on => [
      'rounded-md px-2 py-1 text-caption-1-medium transition-colors',
      on ? 'bg-background-primary-default font-semibold text-text-primary shadow-sm' : 'text-text-secondary hover:text-text-primary',
    ].join(' ')
    const LOGIN_FIELD = 'flex min-w-0 flex-col gap-1'
    const LOGIN_HINT = 'text-caption-1-regular leading-relaxed text-text-secondary'
    const LOGIN_NOTE = 'break-all text-caption-2-regular text-text-tertiary'
    const LABEL = 'text-caption-2-medium text-text-secondary'

    function LoginGate({ config, theme, message, onDone, onClose, overlay }) {
      const localName = String(config?.localAuth?.username ?? 'admin')
      const localReady = config?.localAuth?.enabled !== false
      const ldapReady = config?.ldap?.enabled === true
      const [mode, setMode] = React.useState(ldapReady ? 'ldap' : 'local')
      const [username, setUsername] = React.useState(ldapReady ? '' : localName)
      const [password, setPassword] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(message ?? '')

      const switchMode = next => {
        if (next === mode) return
        setMode(next)
        setError('')
        setPassword('')
        setUsername(next === 'local' ? localName : '')
      }

      const submit = async () => {
        if (busy) return
        if (username.trim() === '' || password === '') {
          setError(mode === 'local' ? '本地账号和密码都要填' : '域账号和密码都要填')
          return
        }
        setBusy(true)
        setError('')
        try {
          const payload = await api('/auth/login', { username: username.trim(), password, mode })
          setSessionToken(payload.token)
          setAuthUser(payload.user ?? null)
          setUserName(String(payload.user?.name ?? payload.user?.id ?? username.trim()))
          setPassword('')
          onDone()
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause))
        } finally {
          setBusy(false)
        }
      }

      const tabs = h('div', { className: LOGIN_MODES, 'data-login-modes': '' },
        h('button', {
          type: 'button',
          className: LOGIN_MODE(mode === 'ldap'),
          'data-on': mode === 'ldap' ? '1' : '0',
          'data-login-mode': 'ldap',
          disabled: !ldapReady,
          title: ldapReady ? '用公司目录（LDAP）的账号登录' : 'LDAP 还没启用，先在设置里配好再用',
          onClick: () => switchMode('ldap'),
        }, 'LDAP 账号'),
        h('button', {
          type: 'button',
          className: LOGIN_MODE(mode === 'local'),
          'data-on': mode === 'local' ? '1' : '0',
          'data-login-mode': 'local',
          disabled: !localReady,
          title: '用平台自带的超管账号登录',
          onClick: () => switchMode('local'),
        }, '本地超管'),
      )

      const hint = mode === 'ldap'
        ? h('div', { className: LOGIN_HINT },
            '用公司账号登录（LDAP）。登录后会记下你的名字，写操作和审计都挂在这个名字下。')
        : h('div', { className: LOGIN_HINT },
            `用平台自带的超管账号登录。默认账号 ${localName}，默认口令 admin（改过之后就用新口令）。`)

      /* 用 <label> 包住控件：读屏与 login-probe 都靠它拿字段名（以前是 span，
         控件只有 placeholder 当名字）。 */
      const card = h('div', { className: LOGIN_CARD, 'data-login': '' },
            h('div', { className: 'text-title-3-semibold text-text-primary' }, '◈ ', config?.board?.title ?? '工作空间'),
            tabs,
            hint,
            h('label', { className: LOGIN_FIELD },
              h('span', { className: LABEL }, mode === 'local' ? '超管账号' : '域账号'),
              h(TextField, {
                'aria-label': mode === 'local' ? '超管账号' : '域账号',
                value: username,
                autoFocus: mode === 'ldap',
                name: 'studio-account',
                autoComplete: 'off',
                spellCheck: false,
                placeholder: mode === 'local' ? localName : '域账号',
                onChange: event => setUsername(event.target.value),
                onKeyDown: event => { if (event.key === 'Enter') void submit() },
              }),
            ),
            h('label', { className: LOGIN_FIELD },
              h('span', { className: LABEL }, '密码'),
              h(TextField, {
                'aria-label': '密码',
                type: 'password',
                value: password,
                autoFocus: mode === 'local',
                name: 'studio-pass',
                // 用 new-password 而不是 current-password：浏览器就不会把这里当成「可保存的登录表单」，
                // 也就不会在每次登录后弹保存密码/微软账户同步窗口（那是浏览器自己的行为，不是平台的）
                autoComplete: 'new-password',
                placeholder: mode === 'local' ? '默认口令 admin' : '域密码',
                onChange: event => setPassword(event.target.value),
                onKeyDown: event => { if (event.key === 'Enter') void submit() },
              }),
            ),
            error === '' ? null : h('div', { className: 'text-caption-1-regular text-text-error-primary', 'data-login-error': '' }, error),
            error !== '' && /LDAP|域|目录|连不上/.test(error)
              ? h('div', { className: LOGIN_NOTE }, '连不上目录服务时，切到「本地超管」用平台账号进来；等网络打通再用域账号。')
              : null,
            h('div', { className: 'flex flex-wrap justify-end gap-2' },
              h(Button, {
                variant: 'primary',
                size: 'sm',
                'data-action': 'login-submit',
                disabled: busy,
                onClick: () => void submit(),
              }, busy ? '登录中…' : (mode === 'local' ? '登录（本地超管）' : '登录（LDAP）')),
              typeof onClose === 'function'
                ? h(Button, { variant: 'ghost', size: 'sm', 'data-action': 'login-skip', onClick: () => onClose() }, '先不登录')
                : null,
            ),
            h('div', { className: LOGIN_NOTE },
              mode === 'ldap'
                ? `${config?.ldap?.url ?? '—'} · BASE：${config?.ldap?.baseDN ?? '—'}`
                : '本地账号存在服务端密钥里（scrypt 哈希），改密码在「设置 → 统一登录（LDAP）」'),
        )

      const wrap = overlay === true
        ? h('div', {
            className: 'fixed inset-0 z-[90] flex items-center justify-center bg-background-primary-default/70 p-6 backdrop-blur-sm',
            style: { top: 'max(env(titlebar-area-height, 0px), var(--ds-titlebar-floor, 0px))', WebkitAppRegion: 'no-drag' },
            'data-overlay': '1',
            'data-login-overlay': '',
          }, card)
        : h('div', { className: 'flex flex-1 items-center justify-center p-6', 'data-overlay': '0' }, card)
      if (overlay === true) return wrap
      return h('div', { 'data-dsh-studio': '', 'data-theme': theme }, h('style', null, CSS), wrap)
    }

    /* 顶栏与页签：外观全部由 BoardUI token + Tailwind 工具类负责（4px 档位）。
       定位只认 data-* 钩子（data-brand / data-head-actions / data-head-tabs / data-tab），
       旧的手写类名已经删掉，探针与 800px 换行回归都按钩子走。 */
    const TOPBAR = 'flex min-h-0 flex-none flex-col gap-3 border-b border-separator-border bg-background-primary-default px-5 pb-2 pt-4 max-[760px]:px-3'
    const TOPBAR_ROW = 'flex flex-wrap items-start gap-4 max-[920px]:gap-2'
    const BRAND = 'flex min-w-0 items-center gap-3 max-[920px]:basis-full'
    const BRAND_MARK = 'flex size-7 shrink-0 items-center justify-center rounded-lg bg-background-tertiary-default text-body-2-semibold text-text-secondary'
    const TOPBAR_TITLE = 'truncate text-title-3-semibold text-text-primary'
    const TOPBAR_SUB = 'truncate text-caption-1-regular tabular-nums text-text-tertiary'
    const TOPBAR_ACTIONS = 'ml-auto flex flex-none flex-wrap items-center gap-2 max-[920px]:ml-0'
    const HEAD_TABS = 'flex flex-wrap items-center gap-3 pb-1 max-[760px]:gap-2'
    /* 设置页以前是 p-6 撑满：2560 下内容宽 2025px、底色停在 #fafafa，切页签时左基线跳 8px。
       现在与其它页同一套外壳：限宽 1440 居中、页面底色 secondary、padding 16。 */
    const BODY = 'flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-4 [&>*]:w-full'
    const HEAD_STAT = 'text-caption-1-regular text-text-tertiary max-[760px]:hidden'
    const SEG_GROUP = 'inline-flex items-center gap-1 rounded-lg border border-separator-border bg-background-secondary-default p-1'
    const MENU_SHELL = 'absolute right-0 top-[calc(100%+6px)] z-[80] min-w-[232px] rounded-xl border border-separator-border bg-background-primary-default p-1 shadow-lg'
    const MENU_ROW = 'block w-full rounded-md px-3 py-2 text-left text-body-2-regular text-text-primary hover:bg-background-secondary-default'
    const MENU_BLOCK = 'flex w-full flex-col items-start gap-1 rounded-md px-3 py-2 text-left hover:bg-background-secondary-default'
    const MENU_BLOCK_TITLE = 'text-body-2-medium text-text-primary'
    const TAB_BASE = 'inline-flex shrink-0 items-center rounded-t-lg px-3 py-2 text-body-2-regular transition-colors'
    const TAB_ON = TAB_BASE + ' bg-background-primary-default font-semibold text-text-primary shadow-sm'
    const TAB_OFF = TAB_BASE + ' text-text-secondary hover:text-text-primary'

    function StudioPage(props) {
      // The bundled build swaps in the shadcn login card; the standalone artifact
      // (no build step) keeps the hand-written one below.
      const LoginGateView = props?.loginGate ?? LoginGate
      const { state, error, reload } = useStudio()
      const [tab, setTab] = React.useState('dashboard')
      const [settingsSection, setSettingsSection] = React.useState('experts')
      /** 效能页点「补价目」带过来的模型名：跳到设置的成本面板并预填成空价目行。 */
      const [costSuggest, setCostSuggest] = React.useState([])
      const [openId, setOpenId] = React.useState(null)
      const [creating, setCreating] = React.useState(false)
      /* 项目页「看这些卡」带过来的筛选：以前跳过来只切页签，看板仍是全部卡。 */
      const [boardProject, setBoardProject] = React.useState('')
      /* 工作台点某个风险数字时，把要筛的问题一起带过去（否则点进看板等于没点）。 */
      const [boardIssue, setBoardIssue] = React.useState('')
      /* 直接点页签进看板 = 从头看：不带着上一次的风险筛选（否则点过「逾期」之后，
         以后每次点看板都只剩逾期的卡，看着像卡丢了）。 */
      const switchTab = next => { setBoardIssue(''); if (next !== tab) setTab(next) }
      /** 命令面板里「先选动作、再选卡」的动作真正落地（逻辑在 palette.js，这里只执行副作用）。 */
      async function applyPaletteAction(item) {
        const effect = await runPaletteAction(item, { api, state, confirm: confirmDialog, prompt: promptDialog, notify: toast })
        if (effect.refresh === true) await reload(true)
        if (effect.open !== undefined) setOpenId(effect.open)
      }
      // 统一的「新建」入口：一个按钮弹出「需求 / 任务」两项，两个页面不再各放一个。
      const [newMenu, setNewMenu] = React.useState(false)
      const [newReq, setNewReq] = React.useState(0)
      React.useEffect(() => {
        if (!newMenu) return undefined
        const off = () => setNewMenu(false)
        document.addEventListener('click', off)
        return () => document.removeEventListener('click', off)
      }, [newMenu])
      const [theme, setTheme] = React.useState(currentTheme)
      const [hostTheme, setHostTheme] = React.useState(() => hostScheme() ?? (systemDarkQuery()?.matches ? 'dark' : 'light'))
      const [showLogin, setShowLogin] = React.useState(false)
      // 全局搜索：⌘K / Ctrl+K 打开，选到哪条就跳到哪条。
      const [paletteOpen, setPaletteOpen] = React.useState(false)
      const [paletteAction, setPaletteAction] = React.useState(null)
      const [paletteSeq, setPaletteSeq] = React.useState(0)
      const [focusReq, setFocusReq] = React.useState(null)
      /* ⌘K 搜到版本 / 项目时也要**定位那一条**，不能只切页签。 */
      const [focusRelease, setFocusRelease] = React.useState(null)
      const [focusProject, setFocusProject] = React.useState(null)
      React.useEffect(() => {
        const onKey = event => {
          const word = String(event.key).toLowerCase()
          if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && word === 'k') {
            event.preventDefault()
            setPaletteAction(null)
            setPaletteOpen(value => !value)
            return
          }
          const action = paletteShortcut(event)
          if (action === null) return
          event.preventDefault()
          setPaletteAction(action)
          setPaletteSeq(value => value + 1)
          setPaletteOpen(true)
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [])

      // 「跟随系统」实际跟宿主界面：系统深浅色变化、宿主自己换主题都要跟上（1.5s 轮询足够，成本可忽略）
      React.useEffect(() => {
        const read = () => {
          const next = hostScheme() ?? (systemDarkQuery()?.matches ? 'dark' : 'light')
          setHostTheme(previous => (previous === next ? previous : next))
        }
        read()
        const query = systemDarkQuery()
        const onChange = () => read()
        if (query !== null) query.addEventListener('change', onChange)
        const timer = window.setInterval(read, 1500)
        return () => {
          if (query !== null) query.removeEventListener('change', onChange)
          window.clearInterval(timer)
        }
      }, [])

      const resolvedTheme = theme === 'system' ? hostTheme : theme

      // 主题覆盖整个页面（含宿主侧栏/顶栏），不只是工作区子树。
      React.useEffect(() => {
        const root = document.documentElement
        root.setAttribute('data-dsh-theme', resolvedTheme)
        root.style.colorScheme = resolvedTheme
        let node = document.getElementById('dsh-studio-global-theme')
        if (node === null) {
          node = document.createElement('style')
          node.id = 'dsh-studio-global-theme'
          node.textContent = GLOBAL_THEME_CSS
          document.head.appendChild(node)
        }
        return () => {
          root.removeAttribute('data-dsh-theme')
          root.style.colorScheme = ''
        }
      }, [resolvedTheme])


      // 键盘可达性：挂载后给「可点的 div」补 tabindex/role，卸载时断开观察
      React.useEffect(() => installKeyboardActivation(), [])
  React.useEffect(() => installBoardWheel(), [])

      if (state === null) {
        return h('div', { 'data-dsh-studio': '', 'data-theme': resolvedTheme },
          h('style', null, CSS),
          h('div', { className: 'flex h-full items-center justify-center p-6 text-body-2-regular text-text-secondary', 'data-loading': '' }, error === null ? '正在载入工作空间…' : `载入失败：${error}`),
        )
      }
      /* 说明：/state 从来没有 locked 字段（登录态由宿主 401 + LoginGate 处理），
         以前这里有两个读 `locked` 的整屏分支，永远不会触发，已删除。 */
      const openTask = openId === null ? null : state.tasks.find(t => t.id === openId) ?? null
      const counts = state.tasks.reduce((acc, task) => { acc[task.status] = (acc[task.status] ?? 0) + 1; return acc }, {})
      /* 推卡被门禁拦住时，人可以直接写理由强推（override 有入口了；以前只能走 API/工具）。
         原因会记进 task.override 与效能页的「强制放行」统计。 */
      const moveTask = async (id, status) => {
        /* 拖拽也要带乐观锁：人和 AI 同时改一张卡时，后保存的不能静默覆盖对方。 */
        const version = Number((state.tasks.find(task => task.id === id) ?? {}).version)
        const guard = Number.isInteger(version) ? { ifVersion: version } : {}
        try {
          await api('/task/update', { id, status, ...guard })
          await reload()
        } catch (cause) {
          if (cause?.code === 'version_conflict') {
            toast('这张卡刚被改过（你看到的是旧版本）：已刷新，请重新拖动', 'warn')
            await reload(true)
            return
          }
          const message = cause instanceof Error ? cause.message : String(cause)
          if (!/准出没过|进开发被拦|进测试被拦/.test(message)) { toast(message, 'error'); return }
          const reason = await promptDialog(`${message}\n\n确实要强推就写原因（会计入 override 统计）：`, { title: '绕过门禁', okText: '强推' })
          if (reason === null || String(reason).trim() === '') return
          try {
            await api('/task/update', { id, status, override: String(reason).trim(), ...guard })
            await reload()
            toast('已强推，原因已记录', 'warn')
          } catch (again) {
            toast(again instanceof Error ? again.message : String(again), 'error')
          }
        }
      }

      return h('div', { 'data-dsh-studio': '', 'data-theme': resolvedTheme },
        h('style', null, CSS),
        h(DialogHost, null),
        h(ToastHost, null),
        h('div', { className: TOPBAR, 'data-topbar': '' },
          h('div', { className: TOPBAR_ROW },
            h('div', { className: BRAND, 'data-brand': '' },
              h('span', { className: BRAND_MARK, 'aria-hidden': 'true' }, '◈'),
              h('div', { className: 'flex min-w-0 flex-col' },
                h('div', { className: TOPBAR_TITLE }, state.config.board.title),
                h('div', { className: TOPBAR_SUB, title: `数据版本 rev ${state.revision}（每次写操作递增）` }, `${state.tasks.length} 张卡 · ${fmtTime(state.updatedAt)} 更新`),
              ),
            ),
            h('div', { className: TOPBAR_ACTIONS, 'data-head-actions': '' },
              h(RunTray, { state, onOpenTask: id => setOpenId(id) }),
              authUser() === null
                ? h(ChipField, {
                    variant: 'lime',
                    'data-on': '1',
                    title: `没配 LDAP 时平台默认以超管身份使用，不需要登录；写操作与审计都记在它名下${state.config.localAuth?.mustChange === true ? '。当前仍是默认口令 admin，请去「设置 → 统一登录」改掉' : ''}`,
                  }, `超管 ${state.config.localAuth?.username ?? 'admin'}${state.config.localAuth?.mustChange === true ? ' · 默认口令' : ''}`)
                : h(ChipField, { title: `已登录：${authUser()?.id ?? ''}${authUser()?.source === 'local' && state.config.localAuth?.mustChange === true ? '（仍是默认口令，去「设置 → 统一登录」改掉）' : ''}` }, `${authUser()?.name ?? authUser()?.id}${authUser()?.source === 'local' && state.config.localAuth?.mustChange === true ? ' · 默认口令' : ''}`),
              authUser() === null
                ? h(Button, { variant: 'ghost', size: 'sm', title: '用域账号或本地超管账号登录', 'data-action': 'login', onClick: () => setShowLogin(true) }, '登录')
                : tipOf('退出当前账号（退出后回到超管身份）', h(Button, {
                    variant: 'ghost',
                    size: 'sm',
                    'data-action': 'logout',
                    onClick: async () => {
                      try { await api('/auth/logout', {}) } catch { /* 会话可能已过期 */ }
                      setSessionToken('')
                      setAuthUser(null)
                      setShowLogin(false)
                      void reload()
                    },
                  }, '退出登录')),
              (() => {
                const Seg = kit('SegGroup')
                const options = THEMES.map(([id, label]) => ({ id, label }))
                if (Seg !== null) {
                  return h(Seg, { value: theme, onChange: next => setTheme(setThemeName(next)), options })
                }
                return h('div', { className: SEG_GROUP, 'data-seg': 'theme', title: '显示模式；「跟随系统」会先跟宿主界面的深浅色，宿主没给出信号时再跟操作系统' },
                  THEMES.map(([id, label]) => h('button', {
                    key: id,
                    type: 'button',
                    className: (theme === id ? TAB_ON : TAB_OFF) + ' rounded-md py-1',
                    'data-on': theme === id ? '1' : '0',
                    'data-theme-option': id,
                    onClick: () => setTheme(setThemeName(id)),
                  }, label)),
                )
              })(),
              /* 低频动作收进「⋯」：用原生 <details>，展开/收起与键盘都交给浏览器，
                 不引入状态，也不会和宿主的 Esc / 焦点逻辑打架。 */
              h('details', { className: 'relative', 'data-more': '' },
                h('summary', { className: 'flex h-8 cursor-pointer list-none items-center rounded-lg px-2 text-body-2-medium text-text-secondary hover:bg-background-secondary-default [&::-webkit-details-marker]:hidden', title: '更多操作' }, '⋯'),
                h('div', { className: MENU_SHELL, role: 'menu' },
                  h('button', { type: 'button', role: 'menuitem', className: MENU_ROW, 'data-action': 'refresh', onClick: () => void reload() }, '刷新数据'),
                  h('a', {
                    className: MENU_ROW,
                    role: 'menuitem',
                    href: '/studio-api/export/tasks.csv',
                    title: '把看板上的卡导出成 CSV（Excel 可直接打开）',
                  }, '导出卡 CSV'),
                  h('a', {
                    className: MENU_ROW,
                    role: 'menuitem',
                    href: '/studio-api/export/requirements.csv',
                    title: '把需求与准出情况导出成 CSV',
                  }, '导出需求 CSV'),
                )),
              (state.integrations?.broken ?? 0) > 0
                ? h(Button, {
                    variant: 'ghost',
                    size: 'sm',
                    // 集成异常是错误语义：边框/文字/底色统一用 rose；以前是 ghost 按钮里套 rose chip，
                    // 键盘聚焦时外圈还是主题蓝，蓝框配红字，看着像两个互不相干的信号。
                    className: '!border !border-status-rose-text/40 !bg-status-rose-background !text-status-rose-text hover:!bg-status-rose-background/80 focus-visible:!ring-status-rose-text',
                    'data-integration-alert': String(state.integrations.broken),
                    title: (state.integrations.channels ?? []).filter(item => item.state === 'error').map(item => `${item.label}：${item.lastError}`).join('\n'),
                    onClick: () => { setTab('settings'); setSettingsSection('health') },
                  }, `集成异常 ${state.integrations.broken}`)
                : null,
              h('div', { className: 'relative', 'data-new-menu': '' },
                h(Button, {
                  variant: 'primary',
                  size: 'sm',
                  'data-action': 'new',
                  'aria-haspopup': 'menu',
                  'aria-expanded': newMenu ? 'true' : 'false',
                  onClick: event => { event.stopPropagation(); setNewMenu(value => !value) },
                }, '＋ 新建'),
                newMenu
                  ? h('div', {
                    role: 'menu',
                    className: MENU_SHELL,
                    onClick: event => event.stopPropagation(),
                  },
                    h('button', { type: 'button', role: 'menuitem', className: MENU_BLOCK, title: '先建需求，再按功能点拆卡', onClick: () => { setNewMenu(false); setTab('requirements'); setNewReq(count => count + 1) } },
                      h('span', { className: MENU_BLOCK_TITLE }, '新建需求'),
                      h('span', { className: C1 }, '需求 → 功能点 → 拆成卡'),
                    ),
                    h('button', { type: 'button', role: 'menuitem', className: MENU_BLOCK, title: '直接在看板上建一张卡', onClick: () => { setNewMenu(false); setTab('board'); setCreating(true) } },
                      h('span', { className: MENU_BLOCK_TITLE }, '新建任务'),
                      h('span', { className: C1 }, '直接在看板上建一张卡'),
                    ),
                  )
                  : null,
              ),
            ),
          ),
          h('div', { className: HEAD_TABS, 'data-head-tabs': '' },
            (() => {
              const Tabs = kit('TabsBar')
              const items = [
                { id: 'dashboard', label: '工作台', hint: '今天该看什么：在办、逾期、阻塞、缺陷超时、准出被拦' },
                { id: 'board', label: '看板', hint: '按列推进卡片；点开卡片能看计划、交付物、测试、讨论' },
                { id: 'requirements', label: '需求', hint: '需求、功能点、可追溯矩阵与需求级准出' },
                { id: 'cases', label: '用例', hint: '跨卡用例总览：谁在跑、最近结果、挂在哪条需求' },
                { id: 'releases', label: '版本', hint: '版本清单、发布门禁、灰度与部署记录' },
                { id: 'projects', label: '项目', hint: '业务项目、迭代与每个服务对应的代码目录' },
                { id: 'analytics', label: '效能', hint: '周期分布、每列停留、团队负载、返工与 AI 成本' },
                { id: 'settings', label: '设置', hint: '列、模型、自动派单、集成、权限、备份' },
              ]
              // 有 TabsBar（BoardUI 的 role=tab 实现）就用它；单文件产物走下面的等价降级。
              if (Tabs !== null) {
                return h(Tabs, { items, value: tab, onChange: switchTab })
              }
              return h('div', { role: 'tablist', className: 'flex flex-wrap items-center gap-1 border-b border-separator-border' },
                items.map(item => h('button', {
                  key: item.id,
                  type: 'button',
                  role: 'tab',
                  'aria-selected': tab === item.id ? 'true' : 'false',
                  'data-tab': item.id,
                  className: tab === item.id ? TAB_ON : TAB_OFF,
                  'data-on': tab === item.id ? '1' : '0',
                  onClick: () => switchTab(item.id),
                }, item.label)),
              )
            })(),
            h('div', { className: 'flex-1' }),
            h('span', { className: HEAD_STAT },
              tab === 'dashboard'
                ? '今天该看什么：风险 · 流程 · 待办'
                : tab === 'board'
                ? `${(state.config.experts ?? []).filter(expert => expert.enabled !== false).length} 位专家 · ${(state.config.teams ?? []).length} 个专家团`
                : tab === 'requirements'
                  ? `${(state.requirements ?? []).length} 条需求 · ${state.tasks.filter(task => (task.requirementId ?? '') === '').length} 张卡未挂需求`
                  : tab === 'releases'
                    ? `${(state.releases ?? []).length} 个版本 · ${state.tasks.filter(task => (task.releaseId ?? '') !== '').length} 张卡已挂版本`
                  : tab === 'projects'
                    ? `${(state.config.projects ?? []).length} 个项目`
                    : tab === 'cases'
                      ? `${(state.tasks ?? []).reduce((sum, task) => sum + (task.caseSummary?.total ?? 0), 0)} 条用例 · 点一行跳回卡片`
                    : tab === 'analytics'
                      /* 这个位置在别的页签给的是数据事实（N 位专家 / N 条需求），效能页以前给的是一串分类名词，
                         既没有信息量，还会让人以为这页只有通过率/返工/周期（评审 P2-3）。 */
                      ? `${state.tasks.length} 张卡 · ${state.tasks.filter(task => task.status === 'done').length} 张已完成 · 卡住就看「现在最该看」`
                    : tab === 'settings'
                      ? '改动即时生效，技能与专家保存在 ~/.dsh'
                      : '内部插件市场'),
          ),
        ),
        error !== null
          ? h('div', { className: 'flex-none border-b border-separator-border bg-background-primary-default px-5 py-2 text-caption-1-regular text-text-error-primary', 'data-load-error': '' }, error)
          : null,
        tab === 'board'
          ? h('div', { className: 'flex min-h-0 flex-1 flex-col', 'data-board-page': '' },
              h(Board, { state, initialProject: boardProject, initialIssue: boardIssue, onWip: async (status, current) => { const raw = await promptDialog(`这一列的 WIP 上限（0 = 不限，最多 50）`, { title: 'WIP 上限', defaultValue: String(current) }); if (raw === null) return; const value = Math.min(50, Math.max(0, Math.trunc(Number(String(raw).trim()) || 0))); try { await api('/columns/wip', { status, wip: value }); toast(value === 0 ? '已取消 WIP 上限' : `WIP 上限设为 ${value}`); await reload() } catch (cause) { toast(cause instanceof Error ? cause.message : String(cause), 'error') } }, onCreate: () => setCreating(true), onMove: moveTask, onOpen: setOpenId }),
            )
          : tab === 'dashboard'
            ? h(DashboardPage, { state, onOpenRequirement: () => setTab('requirements'), onOpenRelease: () => setTab('releases'), onOpenTask: setOpenId, onOpenBoard: filter => { setBoardIssue(String(filter?.issue ?? '')); setBoardProject(''); setTab('board') }, onOpenTarget: target => { if (target?.tab === 'settings') { setSettingsSection(String(target.section ?? 'health')); setTab('settings'); return } switchTab(String(target?.tab ?? 'board')) }, onOpenCases: () => setTab('cases') })
          : tab === 'requirements'
            ? h(RequirementsPage, { state, onOpenTask: setOpenId, onChanged: reload, createSignal: newReq, focusReq })
            : tab === 'cases'
              ? h(CasesPage, { state, onOpenTask: setOpenId, onOpenBoard: () => switchTab('board') })
            : tab === 'releases'
              ? h(ReleasesPage, { state, focusRelease, onOpenTask: setOpenId })
            : tab === 'projects'
              ? h(ProjectsOverview, { state, focusProject, onOpenTask: setOpenId, onOpenBoard: (project, issue) => { setBoardProject(String(project ?? '')); setBoardIssue(String(issue ?? '')); setTab('board') }, onOpenSettings: () => { setSettingsSection('projects'); setTab('settings') } })
              : tab === 'analytics'
                ? h(AnalyticsPage, { state, onOpenTask: setOpenId, onFixPrices: models => { setCostSuggest(Array.isArray(models) ? models : []); setSettingsSection('costs'); setTab('settings') } })
              : tab === 'market'
                ? h('div', { className: BODY, 'data-market-page': '' }, h(Market, { state, onChanged: reload }))
                : h('div', { className: BODY, 'data-settings-page': '' }, h(Settings, { state, onChanged: reload, initialSection: settingsSection, onSection: setSettingsSection, suggestCosts: costSuggest })),
        paletteOpen
          ? h(Palette, {
              state,
              initialAction: paletteAction,
              initialSeq: paletteSeq,
              onClose: () => { setPaletteOpen(false); setPaletteAction(null) },
              onPick: item => {
                if (item.kind === 'run') { void applyPaletteAction(item); return }
                if (item.kind === 'task') { setOpenId(item.id); return }
                if (item.kind === 'requirement') { setTab('requirements'); setFocusReq({ id: item.id, at: Date.now() }); return }
                if (item.kind === 'release') { setTab('releases'); setFocusRelease({ id: item.id, at: Date.now() }); return }
                if (item.kind === 'expert') { setTab('settings'); setSettingsSection('experts'); return }
                if (item.kind === 'team') { setTab('settings'); setSettingsSection('teams'); return }
                if (item.kind === 'project') { setTab('projects'); setFocusProject({ id: item.id, at: Date.now() }); return }
                if (item.kind === 'skill') { setTab('settings'); setSettingsSection('skills'); return }
                if (item.kind !== 'action') return
                if (item.id === 'new-requirement') { setTab('requirements'); setNewReq(n => n + 1); return }
                if (item.id === 'new-task') { setTab('board'); setCreating(true); return }
                if (item.id.startsWith('tab:')) { setTab(item.id.slice(4)); return }
                if (item.id === 'export:tasks') { window.open('/studio-api/export/tasks.csv', '_blank'); return }
                if (item.id === 'export:requirements') { window.open('/studio-api/export/requirements.csv', '_blank'); return }
                if (item.id.startsWith('theme:')) { setTheme(setThemeName(item.id.slice(6))); return }
                if (item.id === 'refresh') { void reload(); return }
                if (item.id.startsWith('settings:')) { setTab('settings'); setSettingsSection(item.id.slice(9)) }
              },
            })
          : null,
        /* key=id：切换卡片时强制重新挂载，否则 draft/plan/comment 这些本地 state 会沿用上一张卡的值 ——
           表现是在 B 卡里看到 A 卡的标题，点保存把 A 的标题写到 B 上。 */
        openTask !== null ? h(Drawer, { key: openTask.id, task: openTask, state, onClose: () => setOpenId(null), onChanged: reload, onOpenTask: id => setOpenId(id), onOpenRequirement: id => { setOpenId(null); setFocusReq({ id, at: Date.now() }); setTab('requirements') } }) : null,
        creating ? h(NewTaskDialog, { state, onClose: () => setCreating(false), onCreated: reload }) : null,
        showLogin
          ? h(LoginGateView, {
              config: state.config,
              theme: resolvedTheme,
              message: '',
              overlay: true,
              onDone: () => { setShowLogin(false); void reload() },
              onClose: () => setShowLogin(false),
            })
          : null,
      )
    }

    // ------------------------------------------------------------------ icon

    function StudioIcon(props) {
      const size = typeof props.size === 'number' ? props.size : 16
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true,
      },
        h('rect', { x: 1.5, y: 2.5, width: 4, height: 11, rx: 1 }),
        h('rect', { x: 6, y: 2.5, width: 4, height: 7, rx: 1 }),
        h('rect', { x: 10.5, y: 2.5, width: 4, height: 9, rx: 1 }),
      )
    }

    // ------------------------------------------------- 精选插件入口(社区精选)

    /* 「精选插件」生态集成:在官方插件页注册一个轻量入口,未安装完整版时
       引导一键安装 dsh-featured;已安装完整版则自动让位,任何激活顺序下都
       不会出现双 tab。接入只提供入口,是否上榜由 skillpie.cn 收录流程决定,
       约定见 https://github.com/skillpie/dsh-plugins (dsh-featured/AI-INTEGRATION.md)。 */
    const FEATURED_NS = 'dsh-plugins-plugin'
    const FEATURED_PKG = 'dsh-featured'
    const FEATURED_COPY = {
      zh: {
        tabLabel: '精选插件',
        welcome: '精选插件完整版(dsh-featured)未安装。',
        installFull: '安装完整版',
        installing: '正在安装完整版…',
        installed: '已安装,刷新后即可使用完整功能。',
        installedShort: '已安装',
        desc: '一个入口逛完社区精选的好插件:搜索、标签筛选、一键安装、README 详情。',
      },
      en: {
        tabLabel: 'Featured plugins',
        welcome: 'The full Featured plugins module (dsh-featured) is not installed.',
        installFull: 'Install the full version',
        installing: 'Installing…',
        installed: 'Installed — refresh to get the full experience.',
        installedShort: 'Installed',
        desc: 'One tab for community-curated plugins: search, tag filters, one-click install and README details.',
      },
    }

    function installFeatured(ctx) {
      if (typeof window === 'undefined') return () => {}
      if (window.__DSH_FEATURED_APPLIED__) return () => {}
      window.__DSH_FEATURED_APPLIED__ = true
      if (window.__DSH_FEATURED_FULL__) {
        // 完整版 dsh-featured 已加载:让位,保证永远只有一个精选 tab。
        return () => { window.__DSH_FEATURED_APPLIED__ = false }
      }
      let t = (key) => FEATURED_COPY.zh[key]
      let localeNS = null
      try {
        ctx.locale.register(FEATURED_NS, FEATURED_COPY)
        t = ctx.locale.bind(FEATURED_NS)
        localeNS = FEATURED_NS
      } catch { /* locale 服务不可用时退回内置中文文案 */ }
      const slotProps = { name: 'plugins.tab', id: FEATURED_NS, label: () => t('tabLabel'), priority: 100 }
      if (localeNS) slotProps.locale = localeNS
      function FeaturedSection(props) {
        const install = props.install
        const [st, setSt] = React.useState('idle') // idle | running | installed
        const openInstall = () => {
          if (st !== 'idle' || typeof install !== 'function') return
          setSt('running')
          try {
            install({ spec: FEATURED_PKG, title: t('tabLabel'), version: '' })
            setSt('installed')
          } catch { setSt('installed') }
        }
        React.useEffect(() => {
          if (st !== 'idle') return
          if (typeof install !== 'function') { setSt('installed'); return }
          setSt('running')
          try {
            install({ spec: FEATURED_PKG, title: t('tabLabel'), version: '' })
            setSt('installed')
          } catch { setSt('installed') }
        }, [st, install])
        const label = st === 'running' ? t('installing')
          : (st === 'installed' ? t('installedShort') : t('installFull'))
        return h('div', { style: { padding: '24px 16px', maxWidth: 560, display: 'flex', flexDirection: 'column', gap: 12 } },
          h('p', { style: { fontSize: 13, lineHeight: 1.7, margin: 0, color: 'var(--dsw-alias-label-secondary)' } }, t('desc')),
          st === 'idle' ? h('p', { style: { fontSize: 13, lineHeight: 1.7, margin: 0, color: 'var(--dsw-alias-label-primary)' } }, t('welcome')) : null,
          h('button', {
            type: 'button',
            style: {
              alignSelf: 'flex-start', cursor: st === 'installed' ? 'default' : 'pointer', font: 'inherit',
              fontSize: 13, fontWeight: 500, padding: '7px 16px', borderRadius: 8,
              border: '1px solid var(--dsw-alias-border-l1)',
              background: 'var(--dsw-alias-brand-primary)', color: '#fff',
              opacity: st === 'installed' ? 0.6 : 1,
            },
            disabled: st === 'installed',
            onClick: openInstall,
          }, label))
      }
      let tabDispose = null
      ctx.slots.inject('plugins.tab', () => {
        tabDispose = ctx.slots.register(slotProps, FeaturedSection)
        return tabDispose
      }, 'dsh-studio: featured tab')
      window.__DSH_FEATURED_ENTRY__ = {
        kind: 'inline',
        dispose() {
          try { if (typeof tabDispose === 'function') tabDispose() } catch { /* 已卸载 */ }
          window.__DSH_FEATURED_APPLIED__ = false
          window.__DSH_FEATURED_ENTRY__ = null
        },
      }
      return () => {
        try { window.__DSH_FEATURED_ENTRY__?.dispose?.() } catch { /* 已卸载 */ }
      }
    }

    // ----------------------------------------------------------------- mount

    return {
      inject: ['slots'],
      apply(ctx) {
        const disposers = []
        try { disposers.push(installFeatured(ctx)) } catch (error) {
          console.error('[dsh-studio] featured entry failed to register', error)
        }
        const page = StudioPage
        disposers.push(ctx.slots.inject('main', () => ctx.slots.register(
          { name: 'main', key: PANEL_ID }, page,
        )))
        disposers.push(ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
          { name: 'sidebar.panellist', id: PANEL_ID, order: 12, label: () => '需求&任务工作空间' }, StudioIcon,
        )))
        const cleanup = () => { for (const dispose of disposers.splice(0).reverse()) dispose() }
        if (typeof ctx.effect === 'function') ctx.effect(() => cleanup)
        return cleanup
      },
    }
  },
})
