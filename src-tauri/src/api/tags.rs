// 用户标签 API：列表、创建、改名、删除

use serde::{Deserialize, Serialize};

use super::ApiClient;
use crate::error::ClientError;

/// 标签及使用计数
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Tag {
    pub pid: String,
    pub name: String,
    #[serde(default)]
    pub sort_order: i64,
    #[serde(default)]
    pub usage_count: i64,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Deserialize)]
struct TagList {
    tags: Vec<Tag>,
}

/// 标签删除结果
#[derive(Debug, Deserialize, Serialize)]
pub struct DeleteTagResult {
    pub deleted: bool,
}

impl ApiClient {
    /// 获取当前用户全部标签
    pub async fn tags_list(&self) -> Result<Vec<Tag>, ClientError> {
        Ok(self.get::<TagList>("/tags").await?.tags)
    }

    /// 创建标签
    pub async fn tag_create(&self, name: &str) -> Result<Tag, ClientError> {
        self.post("/tags", &serde_json::json!({ "name": name }))
            .await
    }

    /// 重命名标签
    pub async fn tag_rename(&self, pid: &str, name: &str) -> Result<Tag, ClientError> {
        self.put(
            &format!("/tags/{pid}"),
            &serde_json::json!({ "name": name }),
        )
        .await
    }

    /// 删除标签但保留笔记
    pub async fn tag_delete(&self, pid: &str) -> Result<DeleteTagResult, ClientError> {
        self.delete(&format!("/tags/{pid}")).await
    }
}
