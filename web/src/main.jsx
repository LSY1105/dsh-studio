// Bundled entry point.
//
// 这个文件是「插件工厂」：导出 build(require)，由 web/scripts/wrap-client.mjs 包成
// `window.__ModuleLoader__.load({ id, factory })`，与手写 client.js 的契约一致。
//
// 2026-11-30：React / ReactDOM 改从宿主模块表取（factory 的 require 参数），不再打进产物。
// 宿主的模块表里有 react / react/jsx-runtime / react-dom / react-dom/client（在 dsh 的 web boot
// 里能读到这份表）。以前把它们打进产物白占 340 kB（占包体 22.9%）。代价是必须与宿主同一个
// React 实例 —— 所以这些包在 vite 里声明为 external。
import * as React from 'react'
import tailwindCss from './index.css?inline'
import { createStudio } from './legacy.js'
import { createBridge } from './bridge.jsx'
import { ShadcnLoginGate } from './components/login-gate.jsx'
import { SheetDrawer, SegGroup, TabsBar, Tip, ProgressBar, DialogBox } from './components/studio-ui.jsx'
import { Badge, Input, Textarea, Label } from './components/studio-ui.jsx'
import { Notification as BoarduiNotification } from './components/base/notification/notification'
import { Select as BoarduiSelect } from './boardui/index'
import { Toaster as BoarduiToaster, toast as boarduiToast } from './components/base/toast/toast'
import { portalRoot } from './lib/portal.js'

const STYLE_ID = 'dsh-studio-tw'

function injectStyles() {
  if (typeof document === 'undefined') return
  if (document.getElementById(STYLE_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = tailwindCss
  // 挂在 body 末尾：legacy 手写样式在自己 apply 时注入，同特异性按文档顺序解析，
  // 我们的放最后才能让 token 层赢。
  ;(document.body ?? document.head).appendChild(style)
}
export default function build(require) {
    injectStyles()

    const hostReact = require('react')
    // The legacy panel keeps using the React copy it was written against; that
    // copy ships inside this bundle, so hooks have a dispatcher even though the
    // host renders the bridge with its own React.
    // 原生 <select> → BoardUI Select：legacy 里还有 h('select', {...}, option…)
    // 这种写法（业务提单表单），补上之后全站就没有原生下拉了。
    const h = (type, props, ...children) => {
      if (type === 'select') {
        const options = []
        const collect = (nodes) => {
          React.Children.forEach(nodes, (child) => {
            if (!React.isValidElement(child)) return
            if (child.type === 'option') {
              options.push({ value: child.props.value ?? '', label: React.Children.toArray(child.props.children).join('') })
            } else if (child.type === 'optgroup') {
              collect(child.props.children)
            }
          })
        }
        collect(children)
        const { className, value, onChange, children: _children, ...restProps } = props ?? {}
        return React.createElement(BoarduiSelect, { ...restProps, className, options, value, onChange })
      }
      return React.createElement(type, props, ...children)
    }
    const studio = createStudio(React, h)
    // Hand the shadcn-based primitives to the legacy panel. It keeps its own
    // markup but swaps the high-traffic controls for the real components.
    const pushToast = (text, tone) => {
      const name = tone === 'error' ? 'error' : (tone === 'warn' || tone === 'warning') ? 'warning' : tone === 'info' ? 'info' : 'success'
      const fn = boarduiToast?.[name] ?? boarduiToast?.info ?? boarduiToast?.success
      if (typeof fn === 'function') fn(String(text))
    }
    const uiKit = { SegGroup, SheetDrawer, TabsBar, Tip, ProgressBar, DialogBox, Badge, Toaster: BoarduiToaster, portalRoot, pushToast, Input, Textarea, Label, Notification: BoarduiNotification }
    if (typeof studio.useUIKit === 'function') studio.useUIKit(uiKit)
    const StudioBridge = createBridge(studio, hostReact, { pageProps: { loginGate: ShadcnLoginGate, ui: uiKit } })

    return {
      inject: ['slots'],
      apply(ctx) {
        const disposers = []
        // 精选插件生态入口（与 legacy 手写半边的 installFeatured 同一份实现）：
        // 未装完整版时引导一键安装 dsh-featured，已装则让位，不会双 tab。
        if (typeof studio.installFeatured === 'function') {
          try { disposers.push(studio.installFeatured(ctx)) } catch (error) {
            console.error('[dsh-studio] featured entry failed to register', error)
          }
        }
        disposers.push(ctx.slots.inject('main', () => ctx.slots.register(
          { name: 'main', key: 'studio' }, StudioBridge,
        )))
        disposers.push(ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
          { name: 'sidebar.panellist', id: 'studio', order: 12, label: () => '需求&任务工作空间' }, studio.StudioIcon,
        )))
        const cleanup = () => { for (const dispose of disposers.splice(0).reverse()) dispose() }
        if (typeof ctx.effect === 'function') ctx.effect(() => cleanup)
        return cleanup
      },
      StudioPage: studio.StudioPage,
      StudioIcon: studio.StudioIcon,
    }
}

// 原样引入的 BoardUI 组件（验证编译通道；后续按需替换 UI 时直接从这里 import）
import "./components/base/buttons/button";

// BoardUI 适配层（Button 等组件原样引入后在这里接线）
import "./boardui/index";

// 原样引入的 BoardUI 组件（验证编译通道）

import "./components/base/input/input";
import "./components/base/textarea/textarea";
import "./components/base/checkbox/checkbox";
