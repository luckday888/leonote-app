# Leonote Desktop

Leonote 自托管云笔记服务的跨平台桌面客户端。基于 [Tauri 2](https://tauri.app/) 构建，复用系统 WebView，轻量、快速，支持完整离线编辑与多端同步。

## ✨ 特性

- **跨平台** — 同时支持 Windows / macOS / Linux 三端
- **轻量化** — 复用系统 WebView（WebView2 / WKWebView / WebKitGTK），不捆绑浏览器内核
- **本地优先** — 数据本地存储（SQLite），完整离线编辑能力
- **多端同步** — 完整离线编辑与多端同步
- **安全** — 关键凭证存储于系统钥匙串（keyring），不落明文

## 📦 下载安装

从 [Releases](https://github.com/luckday888/leonote-app/releases) 页面下载对应平台的安装包：

| 平台 | 安装包 |
|------|--------|
| Windows | `.exe`（NSIS 安装程序） |
| macOS | `.dmg` |
| Linux | `.deb` / `.AppImage` |

> 注：macOS 安装包当前为未签名构建，首次打开请在 Finder 中「右键 → 打开」以绕过 Gatekeeper 提示。

## 🛠 技术栈

| 层 | 选型 |
|---|---|
| 桌面框架 | [Tauri 2.x](https://tauri.app/) |
| 核心语言 | Rust |
| 本地数据库 | SQLite（rusqlite + FTS5 全文检索） |
| 前端 | Vite + TypeScript（strict），无 UI 框架 |
| 富文本编辑器 | TinyMCE 7（本地打包自托管） |
| 密钥存储 | keyring（系统钥匙串） |

## 🚀 从源码构建

### 环境要求

- **Node.js** ≥ 22
- **Rust** 工具链（stable）
- 平台依赖（见下方各平台说明）

### 安装依赖

```bash
npm install
```

### 开发模式

```bash
npm run tauri dev
```

### 生成安装包

```bash
npm run tauri build
```

产物输出到 `src-tauri/target/release/bundle/`。

### 平台依赖

**Linux（Debian / Ubuntu）**

```bash
sudo apt install libwebkit2gtk-4.1-dev \
  build-essential curl wget file libxdo-dev \
  libssl-dev libayatana-appindicator3-dev librsvg2-dev
```

**Windows**

需要 [Microsoft C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) 与 [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/)（Windows 10/11 一般已内置）。

**macOS**

需要 Xcode Command Line Tools：

```bash
xcode-select --install
```

## 📁 目录结构

```
src-tauri/          Rust 核心（Tauri 主进程）
  src/              命令注册、认证、API 封装、数据库、同步引擎
  migrations/       版本化 SQLite 迁移
  capabilities/     Tauri 最小授权
src/                前端（WebView 层，Vite + TypeScript）
public/vendor/      自托管第三方资源（TinyMCE、KaTeX、DOMPurify 等）
scripts/            构建辅助脚本
```

## 🤝 贡献

欢迎提交 Issue 与 Pull Request。

## 📄 许可证

本项目采用 [GNU General Public License v3.0](LICENSE) 授权。你可以自由使用、修改和分发，但分发修改后的版本时必须以相同许可证开源。