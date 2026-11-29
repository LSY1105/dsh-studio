import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'

// Builds the whole Studio panel into one IIFE file (dist/client.js) so the
// deployment story stays "copy one file and restart".
export default defineConfig({
  plugins: [react()],
  // BoardUI 的源码用 @/ 作路径根，加个别名就能原样 copy 进来
  resolve: { alias: { '@': new URL('./src', import.meta.url).pathname } },
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
    /* 2026-11-30：原来这里定义 __STUDIO_PKG_NAME__ 给入口解析模块 id 用；现在那件事搬到
       web/scripts/wrap-client.mjs（生成的 loader shim 里内联包名），产物里不再需要这个常量。 */
  },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    cssCodeSplit: false,
    target: 'es2020',
    /* 2026-11-30：产出改成 CJS，React / ReactDOM 声明 external —— 它们从宿主的模块表取
       （react、react/jsx-runtime、react-dom、react-dom/client 都在表里），不再打进产物，
       省 340 kB（占原来包体 22.9%）。产物再由 web/scripts/wrap-client.mjs 包成
       window.__ModuleLoader__.load({ id, factory: require => … }) 的形状。 */
    lib: { entry: 'src/main.jsx', name: 'DshStudio', formats: ['cjs'], fileName: () => 'client.js' },
    rollupOptions: {
      external: [/^react$/, /^react\/jsx-runtime$/, /^react-dom$/, /^react-dom\/client$/],
      /* 默认 lib 构建会把入口导出的函数当成「没人用」整段摇掉（产物只剩副作用的 import），
         必须显式保留入口签名。 */
      preserveEntrySignatures: 'strict',
      output: { inlineDynamicImports: true, exports: 'auto' },
    },
  },
})
