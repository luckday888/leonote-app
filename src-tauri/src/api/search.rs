// 在线全局搜索 API：聚合笔记、导图、Todo、标签四种类型，按类型分组返回

use serde::{Deserialize, Serialize};

use super::{query_path, ApiClient};
use crate::error::ClientError;

/// 笔记搜索命中项；snippet 已由服务端 HTML 转义并包裹 <mark> 高亮
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct NoteSearchHit {
    pub pid: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub snippet: String,
    #[serde(default)]
    pub notebook_pid: String,
    #[serde(default)]
    pub updated_at: String,
}

/// 导图搜索命中项
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct MindmapSearchHit {
    pub pid: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub snippet: String,
    #[serde(default)]
    pub updated_at: String,
}

/// Todo 搜索命中项
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct TodoSearchHit {
    pub pid: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub snippet: String,
    #[serde(default)]
    pub done: bool,
    #[serde(default)]
    pub updated_at: String,
}

/// 标签搜索命中项
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct TagSearchHit {
    pub pid: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub usage_count: i64,
}

/// 全局搜索分组结果
#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct GlobalSearchResult {
    #[serde(default)]
    pub notes: Vec<NoteSearchHit>,
    #[serde(default)]
    pub mindmaps: Vec<MindmapSearchHit>,
    #[serde(default)]
    pub todos: Vec<TodoSearchHit>,
    #[serde(default)]
    pub tags: Vec<TagSearchHit>,
}

/// 搜索类型过滤：all（默认）| note | mindmap | todo | tag
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SearchType {
    All,
    Note,
    Mindmap,
    Todo,
    Tag,
}

impl SearchType {
    pub fn as_str(self) -> &'static str {
        match self {
            SearchType::All => "all",
            SearchType::Note => "note",
            SearchType::Mindmap => "mindmap",
            SearchType::Todo => "todo",
            SearchType::Tag => "tag",
        }
    }
}

impl ApiClient {
    /// 全局搜索当前用户可见的笔记、导图、Todo 与标签
    pub async fn search_online(
        &self,
        query: &str,
        search_type: SearchType,
        limit: usize,
    ) -> Result<GlobalSearchResult, ClientError> {
        let mut params = vec![
            ("q".to_string(), query.to_string()),
            ("limit".to_string(), limit.to_string()),
        ];
        if search_type != SearchType::All {
            params.push(("type".to_string(), search_type.as_str().to_string()));
        }
        let path = query_path("/search", &params)?;
        let page = self.get::<GlobalSearchResult>(&path).await?;
        Ok(page)
    }
}