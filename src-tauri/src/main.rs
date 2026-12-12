// Leonote 桌面客户端：Tauri 主进程入口
// 职责：组装日志→配置→数据库→API 客户端→同步引擎→命令注册，并启动窗口与托盘

// 阻止在缺少特定平台依赖时编译失败（Linux 需要 webkit2gtk 等，在 C1 阶段仅声明）
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    leonote_lib::run();
}
