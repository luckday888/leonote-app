// 个人偏好 IPC：本地读取、在线刷新，以及本地优先保存并唤醒后台同步

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::api::preferences::{
    drop_unsupported_last_notebook, filter_server_preference_keys, preferences_from_cache,
    preferences_write_cache, valid_richtext_toolbar_item, Preferences,
};
use crate::db::{self, NewOutboundOp};
use crate::error::{ClientError, SerializableError};
use crate::state::AppState;

const PREFERENCE_OUTBOUND_PID: &str = "workspace";

/// 七类设置对应的保存 DTO；最近笔记本只随缓存保留，不由本表单修改。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SavePreferencesRequest {
    pub default_editor: String,
    pub theme: String,
    pub notes_sort: String,
    pub page_size: u32,
    pub default_notebook_pid: Option<String>,
    pub markdown_live_preview: bool,
    pub richtext_toolbar_icon_size: u32,
    pub richtext_toolbar_items: Vec<String>,
    /// Web 端会把最近使用的笔记本作为局部偏好写回；桌面端跟随该行为。
    #[serde(default)]
    pub last_notebook_pid: Option<String>,
}

impl SavePreferencesRequest {
    fn apply_to(&self, preferences: &mut Preferences) {
        preferences.default_editor = self.default_editor.clone();
        preferences.theme = self.theme.clone();
        preferences.notes_sort = self.notes_sort.clone();
        preferences.page_size = self.page_size;
        preferences.default_notebook_pid = self.default_notebook_pid.clone();
        preferences.markdown_live_preview = self.markdown_live_preview;
        preferences.richtext_toolbar_icon_size = self.richtext_toolbar_icon_size;
        preferences.richtext_toolbar_items = self.richtext_toolbar_items.clone();
        if let Some(pid) = &self.last_notebook_pid {
            preferences.last_notebook_pid = Some(pid.clone());
        }
    }
}

/// 只读本地缓存，离线和未登录初始化时也不会触发网络请求。
#[tauri::command]
pub async fn preferences_get(
    state: State<'_, AppState>,
) -> Result<Preferences, SerializableError> {
    state
        .sync
        .store()
        .with_connection(preferences_from_cache)
        .map_err(|error| error.to_serializable())
}

/// 显式在线刷新；有待同步修改时保留并返回本地值，网络错误由调用方决定是否回落。
#[tauri::command]
pub async fn preferences_refresh(
    state: State<'_, AppState>,
) -> Result<Preferences, SerializableError> {
    state
        .api
        .preferences_fetch_and_cache(state.sync.store())
        .await
        .map_err(|error| error.to_serializable())
}

/// 保存完整设置快照：同一事务更新缓存并写 FIFO，服务端确认不阻塞 IPC 返回。
#[tauri::command]
pub async fn preferences_save(
    app: AppHandle,
    state: State<'_, AppState>,
    req: SavePreferencesRequest,
) -> Result<Preferences, SerializableError> {
    validate_save_request(&req)?;
    // 出站只带服务端白名单内的键：default_notebook_pid 是本地专用键，
    // 服务端不认，发过去会整单 400「未知偏好键」。
    let mut payload_value = serde_json::to_value(&req)
        .map_err(|error| ClientError::Storage(format!("序列化个人偏好失败：{error}")).to_serializable())?;
    filter_server_preference_keys(&mut payload_value);
    drop_unsupported_last_notebook(&mut payload_value);
    let payload = payload_value.to_string();
    let saved_at = chrono::Utc::now().to_rfc3339();

    let preferences = state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                validate_default_notebook(tx, req.default_notebook_pid.as_deref())?;
                let mut preferences = preferences_from_cache(tx)?;
                req.apply_to(&mut preferences);
                preferences_write_cache(tx, &preferences, &saved_at)?;
                enqueue_or_update_save(tx, &payload, &saved_at)?;
                Ok(preferences)
            })
        })
        .map_err(|error| error.to_serializable())?;

    super::sync::wake_sync(&app);
    Ok(preferences)
}

/// 未发送的连续保存合并到原 FIFO 位置；sending 期间的新修改追加到队尾。
fn enqueue_or_update_save(
    conn: &rusqlite::Connection,
    payload: &str,
    saved_at: &str,
) -> Result<(), ClientError> {
    if let Some(existing) = db::outbound_latest_open_for(
        conn,
        "preference_save",
        PREFERENCE_OUTBOUND_PID,
    )? {
        if db::outbound_update_open(conn, existing.id, None, payload, saved_at)? {
            return Ok(());
        }
    }
    db::outbound_enqueue(
        conn,
        &NewOutboundOp {
            op_type: "preference_save".to_string(),
            object_type: "preference".to_string(),
            temp_pid: Some(PREFERENCE_OUTBOUND_PID.to_string()),
            ref_pid: None,
            base_version: None,
            payload: payload.to_string(),
            created_at: saved_at.to_string(),
        },
    )?;
    Ok(())
}

fn validate_save_request(req: &SavePreferencesRequest) -> Result<(), SerializableError> {
    if !matches!(req.default_editor.as_str(), "html" | "markdown") {
        return Err(validation("默认编辑器仅支持 html 或 markdown"));
    }
    if !matches!(req.theme.as_str(), "system" | "light" | "dark") {
        return Err(validation("主题仅支持 system、light 或 dark"));
    }
    if !matches!(
        req.notes_sort.as_str(),
        "updated_desc" | "updated_asc" | "title_asc" | "title_desc" | "created_desc" | "created_asc"
    ) {
        return Err(validation("笔记排序方式无效"));
    }
    if !(10..=100).contains(&req.page_size) {
        return Err(validation("page_size 必须是 10 到 100 的整数"));
    }
    if let Some(pid) = req.default_notebook_pid.as_deref() {
        validate_notebook_pid(pid)?;
    }
    if !(8..=24).contains(&req.richtext_toolbar_icon_size) {
        return Err(validation("富文本工具栏图标大小必须是 8 到 24 的整数"));
    }
    if req
        .richtext_toolbar_items
        .iter()
        .any(|item| !valid_richtext_toolbar_item(item))
    {
        return Err(validation("富文本工具栏包含未知工具名"));
    }
    Ok(())
}

/// 离线保存也要确认默认笔记本在本地存在、未删除且属于本人；服务端仍会再次校验归属。
fn validate_default_notebook(
    conn: &rusqlite::Connection,
    pid: Option<&str>,
) -> Result<(), ClientError> {
    let Some(pid) = pid else {
        return Ok(());
    };
    let resolved = db::pid_map_resolve(conn, pid)?;
    let valid = db::notebook_get(conn, &resolved)?
        .map(|notebook| notebook.deleted_at.is_none() && notebook.shared_role == "none")
        .unwrap_or(false);
    if valid {
        return Ok(());
    }
    Err(ClientError::Server {
        code: "VALIDATION_FAILED".to_string(),
        message: "默认笔记本不存在、已删除或不属于当前用户".to_string(),
        fields: None,
        request_id: None,
    })
}

fn validate_notebook_pid(pid: &str) -> Result<(), SerializableError> {
    let server_pid = pid.len() == 26 && pid.chars().all(|c| c.is_ascii_alphanumeric());
    let temp_pid = pid.starts_with("t_")
        && pid.len() == 28
        && pid[2..].chars().all(|c| c.is_ascii_alphanumeric());
    if server_pid || temp_pid {
        return Ok(());
    }
    Err(validation("默认笔记本标识无效"))
}

fn validation(message: &str) -> SerializableError {
    SerializableError::new("VALIDATION_FAILED", message)
}

#[cfg(test)]
mod tests {
    use super::*;
    // 服务端偏好白名单只在护栏断言里用到；放在测试模块内，避免正式构建报未使用导入
    use crate::api::preferences::SERVER_PREFERENCE_KEYS;

    fn request_with_default_notebook() -> SavePreferencesRequest {
        SavePreferencesRequest {
            default_editor: "markdown".to_string(),
            theme: "system".to_string(),
            notes_sort: "updated_desc".to_string(),
            page_size: 50,
            default_notebook_pid: Some("01J8Z0QK9F5T6R7V8W9X0Y1Z2A".to_string()),
            markdown_live_preview: true,
            richtext_toolbar_icon_size: 16,
            richtext_toolbar_items: vec!["bold".to_string()],
            last_notebook_pid: None,
        }
    }

    /// 按出站规则生成服务端 payload（过滤白名单外键 + 处理最近笔记本）
    fn outbound_payload(req: &SavePreferencesRequest) -> serde_json::Value {
        let mut payload = serde_json::to_value(req).expect("偏好可序列化");
        filter_server_preference_keys(&mut payload);
        drop_unsupported_last_notebook(&mut payload);
        payload
    }

    /// 护栏：出站偏好 payload 只能含服务端白名单内的键。
    /// 服务端遇到白名单外的键会整单 400「未知偏好键」，
    /// 其中 default_notebook_pid 是桌面端本地专用键，绝不能发给服务端。
    #[test]
    fn outbound_preference_payload_only_contains_server_keys() {
        let payload = outbound_payload(&request_with_default_notebook());
        let object = payload.as_object().expect("偏好 payload 必须是对象");
        for key in SERVER_PREFERENCE_KEYS {
            if *key == "last_notebook_pid" {
                continue;
            }
            assert!(object.contains_key(*key), "缺少服务端接受的键 {key}");
        }
        assert!(
            !object.contains_key("default_notebook_pid"),
            "默认笔记本只保留在本地，不能发给服务端"
        );
        for key in object.keys() {
            assert!(
                SERVER_PREFERENCE_KEYS.contains(&key.as_str()),
                "出站偏好 payload 出现了服务端不接受的键 {key}"
            );
        }
    }

    /// 护栏：最近笔记本为空或仍是本地临时 pid 时不能发给服务端。
    /// 服务端是局部更新，带 null 会清空服务端已有值；临时 pid 服务端不认识会整单 400。
    #[test]
    fn outbound_preference_payload_skips_unusable_last_notebook() {
        let mut req = request_with_default_notebook();

        let payload = outbound_payload(&req);
        assert!(
            !payload.as_object().unwrap().contains_key("last_notebook_pid"),
            "空最近笔记本不应发给服务端"
        );

        req.last_notebook_pid = Some("t_01J8Z0QK9F5T6R7V8W9X0Y1Z2A".to_string());
        let payload = outbound_payload(&req);
        assert!(
            !payload.as_object().unwrap().contains_key("last_notebook_pid"),
            "本地临时 pid 不能发给服务端"
        );

        req.last_notebook_pid = Some("01J8Z0QK9F5T6R7V8W9X0Y1Z2A".to_string());
        let payload = outbound_payload(&req);
        assert_eq!(
            payload
                .as_object()
                .unwrap()
                .get("last_notebook_pid")
                .and_then(|v| v.as_str()),
            Some("01J8Z0QK9F5T6R7V8W9X0Y1Z2A"),
            "服务端已存在的笔记本可以正常同步"
        );
    }
}
