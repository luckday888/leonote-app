// 个人偏好 DTO 与缓存：字段、默认值和工具栏白名单严格对齐服务端 /me/preferences

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use super::ApiClient;
use crate::db::{self, PreferencesRecord};
use crate::error::ClientError;
use crate::sync::local_store::LocalStore;

/// 服务端个人偏好完整 DTO。
///
/// `last_notebook_pid` 虽不在七项设置表单中，仍必须保留，避免本地保存时丢字段。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Preferences {
    pub default_editor: String,
    pub theme: String,
    pub notes_sort: String,
    pub page_size: u32,
    pub default_notebook_pid: Option<String>,
    pub markdown_live_preview: bool,
    pub last_notebook_pid: Option<String>,
    pub richtext_toolbar_icon_size: u32,
    pub richtext_toolbar_items: Vec<String>,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            default_editor: "html".to_string(),
            theme: "system".to_string(),
            notes_sort: "updated_desc".to_string(),
            page_size: 50,
            default_notebook_pid: None,
            markdown_live_preview: true,
            last_notebook_pid: None,
            richtext_toolbar_icon_size: 12,
            richtext_toolbar_items: default_richtext_toolbar_items(),
        }
    }
}

/// 服务端默认工具栏；空数组与默认数组含义不同，不能用空值代替。
pub fn default_richtext_toolbar_items() -> Vec<String> {
    DEFAULT_RICHTEXT_TOOLBAR_ITEMS
        .iter()
        .map(|item| (*item).to_string())
        .collect()
}

/// 判断工具名是否在服务端白名单内，竖线是显式分隔符。
pub fn valid_richtext_toolbar_item(item: &str) -> bool {
    item == "|" || RICHTEXT_TOOLBAR_TOOLS.contains(&item)
}

const DEFAULT_RICHTEXT_TOOLBAR_ITEMS: &[&str] = &[
    "undo",
    "redo",
    "|",
    "blocks",
    "fontfamily",
    "fontsize",
    "bold",
    "italic",
    "underline",
    "strikethrough",
    "superscript",
    "subscript",
    "forecolor",
    "backcolor",
    "removeformat",
    "lealign",
    "bullist",
    "numlist",
    "outdent",
    "indent",
    "lequote",
    "lecode",
    "hr",
    "link",
    "unlink",
    "leimage",
    "leattachment",
    "table",
    "searchreplace",
    "charmap",
    "insertdatetime",
    "nonbreaking",
    "visualblocks",
    "preview",
    "fullscreen",
    "help",
];

const RICHTEXT_TOOLBAR_TOOLS: &[&str] = &[
    "undo",
    "redo",
    "blocks",
    "fontfamily",
    "fontsize",
    "bold",
    "italic",
    "underline",
    "strikethrough",
    "superscript",
    "subscript",
    "forecolor",
    "backcolor",
    "removeformat",
    "lealign",
    "bullist",
    "numlist",
    "outdent",
    "indent",
    "lequote",
    "lecode",
    "hr",
    "link",
    "unlink",
    "leimage",
    "leattachment",
    "table",
    "searchreplace",
    "charmap",
    "insertdatetime",
    "nonbreaking",
    "visualblocks",
    "preview",
    "fullscreen",
    "help",
];

/// 只读本地偏好缓存；无缓存时返回服务端同款默认值，旧缓存缺字段也按默认值补齐。
pub fn preferences_from_cache(conn: &Connection) -> Result<Preferences, ClientError> {
    let Some(record) = db::preferences_get(conn)? else {
        return Ok(Preferences::default());
    };
    let mut preferences: Preferences = serde_json::from_str(&record.payload)
        .map_err(|error| ClientError::Storage(format!("个人偏好缓存格式无效：{error}")))?;
    // 笔记本创建换绑只更新出站 JSON；读取时同步映射缓存中的临时 pid。
    if let Some(pid) = preferences.default_notebook_pid.clone() {
        preferences.default_notebook_pid = Some(db::pid_map_resolve(conn, &pid)?);
    }
    if let Some(pid) = preferences.last_notebook_pid.clone() {
        preferences.last_notebook_pid = Some(db::pid_map_resolve(conn, &pid)?);
    }
    Ok(preferences)
}

/// 将完整 DTO 写入单行 JSON 缓存，调用方可在事务中组合其他写操作。
pub fn preferences_write_cache(
    conn: &Connection,
    preferences: &Preferences,
    updated_at: &str,
) -> Result<(), ClientError> {
    let payload = serde_json::to_string(preferences)
        .map_err(|error| ClientError::Storage(format!("序列化个人偏好失败：{error}")))?;
    db::preferences_upsert(
        conn,
        &PreferencesRecord {
            payload,
            updated_at: updated_at.to_string(),
        },
    )
}

impl ApiClient {
    /// 在线拉取并写入本地缓存。
    ///
    /// 尚有 preference_save（含 sending/failed）时返回本地缓存而不覆盖，等待 FIFO 完成后再刷新。
    pub async fn preferences_fetch_and_cache(
        &self,
        store: &LocalStore,
    ) -> Result<Preferences, ClientError> {
        let remote = self.get::<Preferences>("/me/preferences").await?;
        store.with_connection(|conn| {
            let has_local_writes = db::outbound_list(conn)?.iter().any(|op| {
                matches!(op.op_type.as_str(), "preference_save" | "preferences_save")
            });
            if has_local_writes {
                return preferences_from_cache(conn);
            }
            preferences_write_cache(conn, &remote, &chrono::Utc::now().to_rfc3339())?;
            preferences_from_cache(conn)
        })
    }
}
