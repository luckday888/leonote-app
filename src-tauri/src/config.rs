// 非敏感配置：服务器地址等，存于 app config 目录
// 敏感项（令牌）只进 keyring，绝不落此文件（见 auth 模块）

use std::path::PathBuf;

use tauri::Manager;

/// 服务器地址配置（非敏感，可明文存配置文件）
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct ServerConfig {
    /// 服务器基地址，例如 https://notes.example.com
    pub base_url: String,
}

/// 应用配置根对象
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct AppConfig {
    /// 服务器地址
    pub server: Option<ServerConfig>,
}

/// 配置目录解析：返回应用配置 JSON 文件的完整路径
/// 不同平台由 Tauri 提供的 app_config_dir 决定，本函数仅做拼接
pub fn config_file_path(app: &tauri::AppHandle) -> PathBuf {
    app.path()
        .app_config_dir()
        .expect("获取应用配置目录失败")
        .join("config.json")
}

/// 从磁盘读取配置，不存在或解析失败时返回默认空配置
pub fn load(app: &tauri::AppHandle) -> AppConfig {
    let path = config_file_path(app);
    if !path.exists() {
        return AppConfig::default();
    }
    std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<AppConfig>(&s).ok())
        .unwrap_or_default()
}

/// 将配置写入磁盘（JSON 格式化）
pub fn save(app: &tauri::AppHandle, config: &AppConfig) -> Result<(), crate::error::ClientError> {
    let path = config_file_path(app);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| crate::error::ClientError::Storage(e.to_string()))?;
    }
    let text = serde_json::to_string_pretty(config)
        .map_err(|e| crate::error::ClientError::Storage(e.to_string()))?;
    std::fs::write(&path, text).map_err(|e| crate::error::ClientError::Storage(e.to_string()))
}
