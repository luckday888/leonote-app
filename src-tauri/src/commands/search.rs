// 在线全局搜索 IPC：关键词与类型过滤校验

use serde::Deserialize;
use tauri::State;

use crate::api::search::{GlobalSearchResult, SearchType};
use crate::error::SerializableError;
use crate::state::AppState;

/// 在线搜索请求
#[derive(Debug, Deserialize)]
pub struct SearchRequest {
    pub query: String,
    #[serde(default = "default_type")]
    pub search_type: String,
    #[serde(default)]
    pub limit: Option<usize>,
}

fn default_type() -> String {
    "all".to_string()
}

/// 在线全局搜索，对应 GET /search?q=&type=
#[tauri::command]
pub async fn search_online(
    state: State<'_, AppState>,
    req: SearchRequest,
) -> Result<GlobalSearchResult, SerializableError> {
    let query = req.query.trim();
    if query.is_empty() {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "搜索关键词不能为空",
        ));
    }
    let search_type = match req.search_type.as_str() {
        "all" => SearchType::All,
        "note" => SearchType::Note,
        "mindmap" => SearchType::Mindmap,
        "todo" => SearchType::Todo,
        "tag" => SearchType::Tag,
        _ => {
            return Err(SerializableError::new(
                "VALIDATION_FAILED",
                "搜索类型无效",
            ))
        }
    };
    let limit = req.limit.unwrap_or(50).clamp(10, 100);
    state
        .api
        .search_online(query, search_type, limit)
        .await
        .map_err(|e| e.to_serializable())
}