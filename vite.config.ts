import { defineConfig } from 'vite';

// Vite 前端构建配置：产物输出到 dist/，Tauri 构建时通过 beforeBuildCommand 触发
// 仅做 TS 编译与资源打包，无重型插件；tauri 环境固定端口供主进程连接
export default defineConfig({
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: false,
  },
  envPrefix: ['VITE_', 'TAURI_'],
  build: {
    // Tauri 官方建议：ES2021 产物，避免旧 WebView 兼容问题
    target: 'es2021',
    minify: 'esbuild',
    sourcemap: false,
  },
});