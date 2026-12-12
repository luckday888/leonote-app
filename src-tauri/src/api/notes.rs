// 笔记元数据 API：游标列表与创建，正文保存由编辑器任务扩展

use serde::{Deserialize, Serialize};

use super::{query_path, ApiClient};
use crate::error::ClientError;

fn null_default<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::Deserialize<'de> + Default,
{
    Ok(Option::<T>::deserialize(deserializer)?.unwrap_or_default())
}

/// 笔记元数据，与服务端 NoteView 对齐
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Note {
    pub pid: String,
    pub notebook_pid: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub summary: String,
    pub content_type: String,
    #[serde(default)]
    pub version: i64,
    #[serde(default)]
    pub is_pinned: bool,
    #[serde(default, deserialize_with = "null_default")]
    pub tag_pids: Vec<String>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

/// 笔记正文及当前版本
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct NoteContent {
    pub pid: String,
    #[serde(default)]
    pub title: String,
    pub content_type: String,
    #[serde(default)]
    pub version: i64,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub rendered_html: Option<String>,
    #[serde(default)]
    pub is_pinned: bool,
    #[serde(default)]
    pub updated_at: String,
}

/// 服务端游标笔记列表
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct NoteList {
    pub notes: Vec<Note>,
    #[serde(default)]
    pub has_more: bool,
    #[serde(default)]
    pub next_cursor: Option<String>,
}

/// 笔记移动结果
#[derive(Debug, Deserialize, Serialize)]
pub struct MoveNoteResult {
    pub moved: bool,
}

/// 笔记置顶结果
#[derive(Debug, Deserialize, Serialize)]
pub struct PinNoteResult {
    pub pinned: bool,
}

/// 笔记软删除结果
#[derive(Debug, Deserialize, Serialize)]
pub struct TrashNoteResult {
    pub deleted: bool,
}

/// 列表查询参数，由 commands 校验后传入
#[derive(Debug, Clone)]
pub struct NoteListQuery {
    pub notebook_pid: Option<String>,
    pub tag_pid: Option<String>,
    pub cursor: Option<String>,
    pub limit: u32,
    pub sort: String,
    pub direction: String,
    pub include_sub: bool,
}

impl ApiClient {
    /// 获取一页笔记元数据，不包含正文
    pub async fn notes_list(&self, query: &NoteListQuery) -> Result<NoteList, ClientError> {
        let mut params = vec![
            ("limit".to_string(), query.limit.to_string()),
            ("sort".to_string(), query.sort.clone()),
            ("dir".to_string(), query.direction.clone()),
            ("include_sub".to_string(), query.include_sub.to_string()),
        ];
        if let Some(pid) = &query.notebook_pid {
            params.push(("notebook_pid".to_string(), pid.clone()));
        }
        if let Some(pid) = &query.tag_pid {
            params.push(("tag_pid".to_string(), pid.clone()));
        }
        if let Some(cursor) = &query.cursor {
            params.push(("cursor".to_string(), cursor.clone()));
        }
        let path = query_path("/notes", &params)?;
        self.get(&path).await
    }

    /// 在指定笔记本创建空白笔记
    pub async fn note_create(
        &self,
        notebook_pid: &str,
        content_type: &str,
    ) -> Result<Note, ClientError> {
        self.post(
            "/notes",
            &serde_json::json!({
                "notebook_pid": notebook_pid,
                "content_type": content_type,
                "title": "",
                "content": "",
                "tag_pids": [],
            }),
        )
        .await
    }

    /// 读取一篇笔记的正文和版本
    pub async fn note_content_get(&self, pid: &str) -> Result<NoteContent, ClientError> {
        self.get(&format!("/notes/{pid}/content")).await
    }

    /// 基于指定版本保存标题与正文，冲突由服务端返回 CONFLICT_VERSION
    pub async fn note_save_content(
        &self,
        pid: &str,
        base_version: i64,
        title: &str,
        content: &str,
        content_type: &str,
    ) -> Result<Note, ClientError> {
        self.put(
            &format!("/notes/{pid}/content"),
            &serde_json::json!({
                "base_version": base_version,
                "title": title,
                "content": content,
                "content_type": content_type,
            }),
        )
        .await
    }

    /// 移动笔记到本人其他笔记本
    pub async fn note_move(
        &self,
        pid: &str,
        notebook_pid: &str,
    ) -> Result<MoveNoteResult, ClientError> {
        self.post(
            &format!("/notes/{pid}/move"),
            &serde_json::json!({ "notebook_pid": notebook_pid }),
        )
        .await
    }

    /// 设置笔记置顶状态
    pub async fn note_pin(&self, pid: &str, pinned: bool) -> Result<PinNoteResult, ClientError> {
        self.post(
            &format!("/notes/{pid}/pin"),
            &serde_json::json!({ "pinned": pinned }),
        )
        .await
    }

    /// 将笔记软删除到回收站
    pub async fn note_trash(&self, pid: &str) -> Result<TrashNoteResult, ClientError> {
        self.delete(&format!("/notes/{pid}")).await
    }

    /// 全量覆盖笔记标签
    pub async fn note_set_tags(&self, pid: &str, tag_pids: &[String]) -> Result<Note, ClientError> {
        self.put(
            &format!("/notes/{pid}"),
            &serde_json::json!({ "tag_pids": tag_pids }),
        )
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn note_accepts_null_tag_list() {
        let note: Note = serde_json::from_str(
            r#"{"pid":"01HF7Y3M4Q9N2P8R5T6V7W8X9Y","notebook_pid":"01HF7Y3M4Q9N2P8R5T6V7W8X9Y","content_type":"html","tag_pids":null}"#,
        )
        .unwrap();
        assert!(note.tag_pids.is_empty());
    }
}
