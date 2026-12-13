// 个人偏好 DTO 与缓存：字段、默认值和工具栏白名单严格对齐服务端 /me/preferences

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::ApiClient;
use crate::db::{self, PreferencesRecord};
use crate::error::ClientError;
use crate::sync::local_store::LocalStore;

/// 服务端 /me/preferences 接受的键白名单（与服务端 GET 返回的键一致）。
///
/// 服务端遇到白名单外的键会整单 400「未知偏好键」，出站 payload 只能包含这些键。
pub const SERVER_PREFERENCE_KEYS: &[&str] = &[
    "default_editor",
    "theme",
    "notes_sort",
    "page_size",
    "markdown_live_preview",
    "last_notebook_pid",
    "richtext_toolbar_icon_size",
    "richtext_toolbar_items",
];

/// 桌面端本地专用偏好键：只留在本机缓存，不发给服务端。
///
/// default_notebook_pid 用于本机新建笔记时选默认笔记本；服务端不识别这个键，
/// 发过去会整单 400，服务端回传的偏好里也没有它，直接覆盖会把本机设置清空。
pub const LOCAL_ONLY_PREFERENCE_KEYS: &[&str] = &["default_notebook_pid"];

/// 过滤出站偏好 payload：只保留服务端白名单内的键。
pub fn filter_server_preference_keys(payload: &mut Value) {
    let Some(object) = payload.as_object_mut() else {
        return;
    };
    object.retain(|key, _| SERVER_PREFERENCE_KEYS.contains(&key.as_str()));
}

/// last_notebook_pid 为空或仍是本地临时 pid 时不带该键。
///
/// 服务端是局部更新：带 null 会把服务端已有的「最近笔记本」清空；
/// 临时 pid（t_ 前缀）是本机刚建、服务端还不认识的笔记本，带过去服务端会整单 400。
pub fn drop_unsupported_last_notebook(payload: &mut Value) {
    let Some(object) = payload.as_object_mut() else {
        return;
    };
    let unusable = match object.get("last_notebook_pid") {
        Some(Value::String(pid)) => pid.is_empty() || pid.starts_with("t_"),
        _ => true,
    };
    if unusable {
        object.remove("last_notebook_pid");
    }
}

/// 把服务端偏好写回本地缓存：服务端没有的本地专用键保留本机值。
pub fn preferences_write_remote(
    conn: &Connection,
    remote: &Value,
    updated_at: &str,
) -> Result<(), ClientError> {
    let mut value = remote.clone();
    if let Some(object) = value.as_object_mut() {
        let local = db::preferences_get(conn)?;
        let local_value = local
            .and_then(|record| serde_json::from_str::<Value>(&record.payload).ok())
            .unwrap_or(Value::Null);
        for key in LOCAL_ONLY_PREFERENCE_KEYS {
            if object.contains_key(*key) {
                continue;
            }
            if let Some(item) = local_value.get(*key) {
                object.insert((*key).to_string(), item.clone());
            }
        }
    }
    db::preferences_upsert(
        conn,
        &PreferencesRecord {
            payload: value.to_string(),
            updated_at: updated_at.to_string(),
        },
    )
}

/// 服务端个人偏好完整 DTO。
///
/// `last_notebook_pid` 虽不在七项设置表单中，仍必须保留，避免本地保存时丢字段。
/// `default_notebook_pid` 是桌面端本地专用键：服务端不认这个键（发过去整单 400），
/// 服务端回传时也没有它，本地缓存要自己保留，详见 `LOCAL_ONLY_PREFERENCE_KEYS`。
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
            let remote_value = serde_json::to_value(&remote).map_err(|error| {
                ClientError::Storage(format!("序列化服务端个人偏好失败：{error}"))
            })?;
            preferences_write_remote(conn, &remote_value, &chrono::Utc::now().to_rfc3339())?;
            preferences_from_cache(conn)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    const LOCAL_PID: &str = "01J8Z0QK9F5T6R7V8W9X0Y1Z2A";

    /// 护栏：服务端偏好里没有 default_notebook_pid，回写时必须保留本机值，
    /// 否则本机「默认笔记本」会被服务端数据清空。
    #[test]
    fn remote_preferences_keep_local_default_notebook() {
        let conn = Connection::open_in_memory().unwrap();
        db::migrate(&conn).unwrap();

        let mut local = Preferences::default();
        local.default_notebook_pid = Some(LOCAL_PID.to_string());
        preferences_write_cache(&conn, &local, "2026-12-13T00:00:00Z").unwrap();

        let remote = serde_json::json!({
            "default_editor": "markdown",
            "theme": "light",
            "notes_sort": "title_asc",
            "page_size": 30,
            "markdown_live_preview": true,
            "last_notebook_pid": null,
            "richtext_toolbar_icon_size": 17,
            "richtext_toolbar_items": ["bold"]
        });
        preferences_write_remote(&conn, &remote, "2026-12-13T00:00:01Z").unwrap();

        let cached = preferences_from_cache(&conn).unwrap();
        assert_eq!(
            cached.default_notebook_pid.as_deref(),
            Some(LOCAL_PID),
            "服务端回流不能清空本地默认笔记本"
        );
        assert_eq!(cached.theme, "light", "服务端偏好仍应正常写入");
    }

    /// 护栏：本地专用键不在服务端白名单内，出站必须被过滤掉。
    #[test]
    fn server_preference_keys_exclude_local_only_keys() {
        for key in LOCAL_ONLY_PREFERENCE_KEYS {
            assert!(
                !SERVER_PREFERENCE_KEYS.contains(key),
                "{key} 是本地专用键，不能出现在服务端白名单里"
            );
        }
    }
}
