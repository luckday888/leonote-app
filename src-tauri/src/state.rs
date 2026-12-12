// 应用级共享状态：API 客户端、认证管理器、本地数据库连接
// 由 lib.rs 在 setup 阶段构建并注册为 Tauri managed state，commands 通过 State 注入读取
//
// 依赖方向：commands → api/auth/db/config（单向，commands 不写业务逻辑）

use std::sync::Arc;

use rusqlite::Connection;

use crate::api::{ApiClient, TokenSlot};
use crate::auth::AuthManager;
use crate::sync::local_store::LocalStore;
use crate::sync::SyncEngine;

/// 应用共享状态
pub struct AppState {
    /// API 客户端（唯一网络出口）
    pub api: ApiClient,
    /// 认证管理器（令牌存 keyring）
    pub auth: Arc<AuthManager>,
    /// 离线同步引擎（内部共享唯一 SQLite 连接与全局同步锁）
    pub sync: SyncEngine<LocalStore>,
}

impl AppState {
    /// 构造应用状态：按配置中的服务器地址初始化 API 客户端、认证管理器与本地库
    pub fn new(
        base_url: String,
        db_path: &std::path::Path,
    ) -> Result<Self, crate::error::ClientError> {
        let tokens = Arc::new(TokenSlot::default());
        // 先建 api（持有 tokens），再建 auth（持有 api 用于 /auth/refresh）
        let api = ApiClient::new(base_url.clone(), tokens.clone());
        let server_host = host_of(&base_url);
        let auth = Arc::new(AuthManager::new(server_host, tokens.clone(), api.clone()));

        // 把 auth 的刷新钩子注入 api：命中 401 时回调 auth.refresh() 取新 access
        let auth_for_hook = auth.clone();
        api.set_refresh_hook(Arc::new(move || {
            let auth = auth_for_hook.clone();
            Box::pin(async move {
                match auth.refresh().await {
                    Ok(pair) => Some(pair.access),
                    Err(_) => None,
                }
            })
        }));

        // 本地库文件所在目录需先创建
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| crate::error::ClientError::Storage(e.to_string()))?;
        }
        let conn = Connection::open(db_path)
            .map_err(|e| crate::error::ClientError::Storage(e.to_string()))?;
        conn.pragma_update(None, "journal_mode", "WAL")
            .map_err(|e| crate::error::ClientError::Storage(e.to_string()))?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| crate::error::ClientError::Storage(e.to_string()))?;
        conn.busy_timeout(std::time::Duration::from_secs(5))
            .map_err(|e| crate::error::ClientError::Storage(e.to_string()))?;
        crate::db::migrate(&conn)?;
        let store = LocalStore::new(conn);
        let sync = SyncEngine::new(api.clone(), store, crate::sync::SyncConfig::default());

        Ok(Self { api, auth, sync })
    }
}

/// 从服务器地址提取 host 部分（用于 keyring 账号区分与钥匙串条目）
/// 解析失败时回退为原字符串，避免因地址格式问题导致条目错乱
pub fn host_of(base_url: &str) -> String {
    let trimmed = base_url.trim();
    let without_scheme = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .unwrap_or(trimmed);
    // 去掉路径部分与末尾斜杠
    let host = without_scheme.split('/').next().unwrap_or(without_scheme);
    host.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_of_extracts_host_from_url() {
        assert_eq!(host_of("https://notes.example.com"), "notes.example.com");
        assert_eq!(host_of("https://notes.example.com/"), "notes.example.com");
        assert_eq!(host_of("http://192.168.1.10:8080"), "192.168.1.10:8080");
        assert_eq!(
            host_of("https://notes.example.com/some/path"),
            "notes.example.com"
        );
        // 无 scheme 时按原样取 host 部分
        assert_eq!(host_of("notes.example.com"), "notes.example.com");
    }
}
