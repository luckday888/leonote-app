// 笔记历史版本 API：列表、详情与回滚

use serde::{Deserialize, Serialize};

use super::ApiClient;
use crate::api::notes::Note;
use crate::error::ClientError;

/// 历史版本摘要
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct HistorySummary {
    pub version: i64,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub created_by: Option<String>,
    pub created_at: String,
}

/// 历史版本完整正文
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct HistoryDetail {
    pub version: i64,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub created_by: Option<String>,
    pub created_at: String,
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default)]
    pub rendered_html: Option<String>,
}

#[derive(Debug, Deserialize)]
struct HistoryList {
    histories: Vec<HistorySummary>,
}

impl ApiClient {
    /// 获取一篇笔记的全部历史摘要
    pub async fn history_list(&self, pid: &str) -> Result<Vec<HistorySummary>, ClientError> {
        Ok(self
            .get::<HistoryList>(&format!("/notes/{pid}/histories"))
            .await?
            .histories)
    }

    /// 获取指定历史版本完整内容
    pub async fn history_get(&self, pid: &str, version: i64) -> Result<HistoryDetail, ClientError> {
        self.get(&format!("/notes/{pid}/histories/{version}")).await
    }

    /// 回滚到指定历史版本并生成新版本
    pub async fn history_rollback(&self, pid: &str, version: i64) -> Result<Note, ClientError> {
        self.post(
            &format!("/notes/{pid}/rollback"),
            &serde_json::json!({ "version": version }),
        )
        .await
    }
}
