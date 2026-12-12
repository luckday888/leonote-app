// 回收站 API：聚合列表、还原、彻底删除与清空

use serde::{Deserialize, Serialize};

use super::{query_path, ApiClient};
use crate::error::ClientError;

/// 回收站条目
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct TrashItem {
    #[serde(rename = "type")]
    pub object_type: String,
    pub pid: String,
    #[serde(default)]
    pub title: String,
    pub deleted_at: String,
    pub expires_at: String,
    #[serde(default)]
    pub notebook_pid: Option<String>,
}

/// 回收站列表响应：站点当前保留天数 + 筛选后总条数 + 当前页条目
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct TrashListResult {
    #[serde(default)]
    pub retention_days: u32,
    #[serde(default)]
    pub total: u32,
    pub items: Vec<TrashItem>,
}

/// 回收站还原结果
#[derive(Debug, Deserialize, Serialize)]
pub struct TrashRestoreResult {
    pub restored: bool,
}

/// 回收站彻底删除结果
#[derive(Debug, Deserialize, Serialize)]
pub struct TrashPurgeResult {
    pub purged: bool,
}

/// 一键清空统计
#[derive(Debug, Deserialize, Serialize)]
pub struct TrashEmptyResult {
    #[serde(default)]
    pub notes_purged: u64,
    #[serde(default)]
    pub todos_purged: u64,
    #[serde(default)]
    pub folders_purged: u64,
    #[serde(default)]
    pub mindmaps_purged: u64,
    #[serde(default)]
    pub mindmap_folders_purged: u64,
    #[serde(default)]
    pub notebooks_purged: u64,
    #[serde(default)]
    pub notebooks_skipped: u64,
}

impl ApiClient {
    /// 获取回收站条目：type 支持逗号分隔多值，q 为标题关键字，
    /// page 从 1 开始，page_size<=0 表示不分页（服务端返回全部）。
    pub async fn trash_list(
        &self,
        kind: Option<&str>,
        q: Option<&str>,
        page: i64,
        page_size: i64,
    ) -> Result<TrashListResult, ClientError> {
        let mut params: Vec<(String, String)> = Vec::new();
        if let Some(kind) = kind.filter(|value| !value.is_empty() && *value != "all") {
            params.push(("type".to_string(), kind.to_string()));
        }
        if let Some(q) = q.filter(|value| !value.is_empty()) {
            params.push(("q".to_string(), q.to_string()));
        }
        params.push(("page".to_string(), page.to_string()));
        if page_size > 0 {
            params.push(("page_size".to_string(), page_size.to_string()));
        }
        let path = query_path("/trash", &params)?;
        self.get::<TrashListResult>(&path).await
    }

    /// 还原回收站对象，笔记可指定新的目标笔记本
    pub async fn trash_restore(
        &self,
        kind: &str,
        pid: &str,
        target_notebook_pid: Option<&str>,
    ) -> Result<TrashRestoreResult, ClientError> {
        self.post(
            &format!("/trash/{}/{pid}/restore", route_segment(kind)),
            &serde_json::json!({ "target_notebook_pid": target_notebook_pid }),
        )
        .await
    }

    /// 彻底删除单个回收站对象
    pub async fn trash_purge(
        &self,
        kind: &str,
        pid: &str,
    ) -> Result<TrashPurgeResult, ClientError> {
        self.delete(&format!("/trash/{}/{pid}", route_segment(kind)))
            .await
    }

    /// 清空当前账号回收站
    pub async fn trash_empty(&self) -> Result<TrashEmptyResult, ClientError> {
        self.post("/trash/empty", &serde_json::json!({})).await
    }
}

/// 把回收站对象类型映射为服务端路由段。
///
/// 服务端路由用连字符（mindmap-folder），而列表返回的类型值是下划线
/// （mindmap_folder），两者不一致时直接透传会导致 404。
fn route_segment(kind: &str) -> &str {
    match kind {
        "mindmap_folder" => "mindmap-folder",
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use super::route_segment;

    #[test]
    fn mindmap_folder_uses_hyphen_route_segment() {
        assert_eq!(route_segment("mindmap_folder"), "mindmap-folder");
    }

    #[test]
    fn other_kinds_keep_original_segment() {
        for kind in ["note", "notebook", "todo", "folder", "mindmap"] {
            assert_eq!(route_segment(kind), kind);
        }
    }
}
