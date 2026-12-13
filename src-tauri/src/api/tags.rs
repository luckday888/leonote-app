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

/// 标签名是否同名。
///
/// 服务端按「去首尾空格 + 不区分大小写」判重，同名 `POST /tags` 返回 409「标签已存在」；
/// 本地去重必须用同一口径，否则会重复建标签、并在同步时报冲突。
pub fn same_tag_name(left: &str, right: &str) -> bool {
    left.trim().to_lowercase() == right.trim().to_lowercase()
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

#[cfg(test)]
mod tests {
    use super::*;

    /// 护栏：同名判定必须与服务端口径一致（去首尾空格 + 不区分大小写），
    /// 否则本地会去重失败，建出重复标签，同步时与服务端撞 409。
    #[test]
    fn tag_name_same_ignores_case_and_spaces() {
        assert!(same_tag_name("Git", "git"));
        assert!(same_tag_name("  git  ", "GIT"));
        assert!(same_tag_name("读书", " 读书 "));
        assert!(!same_tag_name("git", "github"));
        assert!(!same_tag_name("读书", "读书笔记"));
    }
}
