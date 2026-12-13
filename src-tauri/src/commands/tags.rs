// 标签 IPC：本地即时维护，标签事件通过全量对账与出站回放同步

use serde::Deserialize;
use tauri::{AppHandle, State};

use crate::api::tags::{same_tag_name, DeleteTagResult, Tag};
use crate::db::{self, TagRecord};
use crate::error::{ClientError, SerializableError};
use crate::state::AppState;
use crate::sync::outbound::new_temp_pid;

#[derive(Debug, Deserialize)]
pub struct CreateTagRequest {
    pub name: String,
}

#[derive(Debug, Deserialize)]
pub struct RenameTagRequest {
    pub pid: String,
    pub name: String,
}

#[derive(Debug, Deserialize)]
pub struct TagPidRequest {
    pub pid: String,
}

#[tauri::command]
pub async fn tags_list(state: State<'_, AppState>) -> Result<Vec<Tag>, SerializableError> {
    // 本地优先：标签列表的唯一数据源是本地 SQLite。
    // 服务端标签的拉取与对账由同步引擎的 pull/reconcile 负责，不在此处直连远程。
    state
        .sync
        .store()
        .with_connection(|conn| {
            let active = db::notes_list_active(conn)?
                .into_iter()
                .map(|note| note.pid)
                .collect::<std::collections::HashSet<_>>();
            let tags = db::tags_list(conn)?
                .into_iter()
                .map(|tag| {
                    let usage_count = active
                        .iter()
                        .filter(|note_pid| {
                            db::note_tags_get(conn, note_pid)
                                .map(|pids| pids.contains(&tag.pid))
                                .unwrap_or(false)
                        })
                        .count() as i64;
                    Tag {
                        pid: tag.pid,
                        name: tag.name,
                        sort_order: 0,
                        usage_count,
                        created_at: String::new(),
                        updated_at: String::new(),
                    }
                })
                .collect();
            Ok(tags)
        })
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn tag_create(
    app: AppHandle,
    state: State<'_, AppState>,
    req: CreateTagRequest,
) -> Result<Tag, SerializableError> {
    let name = validate_name(&req.name)?.to_string();
    let tag = state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                // 同名标签已存在：直接复用现有关联，不再建本地临时标签。
                // 否则本地会多出一条同名标签，同步时服务端按同名返回 409 报冲突。
                if let Some(existing) = find_same_name_tag(tx, &name)? {
                    return Ok(tag_view(existing));
                }
                let pid = new_temp_pid();
                let tag = TagRecord {
                    pid: pid.clone(),
                    name,
                    dirty: true,
                };
                db::tag_upsert(tx, &tag)?;
                db::outbound_enqueue(
                    tx,
                    &db::NewOutboundOp {
                        op_type: "tag_create".to_string(),
                        object_type: "tag".to_string(),
                        temp_pid: Some(pid),
                        ref_pid: None,
                        base_version: None,
                        payload: serde_json::json!({"name": tag.name}).to_string(),
                        created_at: now(),
                    },
                )?;
                Ok(tag_view(tag))
            })
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(tag)
}

/// 按服务端口径查同名标签（去首尾空格 + 不区分大小写）。
fn find_same_name_tag(
    conn: &rusqlite::Connection,
    name: &str,
) -> Result<Option<TagRecord>, ClientError> {
    Ok(db::tags_list(conn)?
        .into_iter()
        .find(|tag| same_tag_name(&tag.name, name)))
}

#[tauri::command]
pub async fn tag_rename(
    app: AppHandle,
    state: State<'_, AppState>,
    req: RenameTagRequest,
) -> Result<Tag, SerializableError> {
    validate_pid(&req.pid)?;
    let name = validate_name(&req.name)?.to_string();
    let tag = state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let pid = db::pid_map_resolve(tx, &req.pid)?;
                let mut tag = db::tag_get(tx, &pid)?
                    .ok_or_else(|| ClientError::Storage("标签不存在".to_string()))?;
                tag.name = name;
                tag.dirty = true;
                db::tag_upsert(tx, &tag)?;
                let op_type = if pid.starts_with("t_") {
                    "tag_create"
                } else {
                    "tag_rename"
                };
                let payload = serde_json::json!({"name": tag.name}).to_string();
                if let Some(existing) = db::outbound_latest_open_for(tx, op_type, &pid)? {
                    db::outbound_update_open(
                        tx,
                        existing.id,
                        existing.ref_pid.as_deref(),
                        &payload,
                        &now(),
                    )?;
                } else {
                    db::outbound_enqueue(
                        tx,
                        &db::NewOutboundOp {
                            op_type: op_type.to_string(),
                            object_type: "tag".to_string(),
                            temp_pid: Some(pid),
                            ref_pid: None,
                            base_version: None,
                            payload,
                            created_at: now(),
                        },
                    )?;
                }
                Ok(tag_view(tag))
            })
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(tag)
}

#[tauri::command]
pub async fn tag_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    req: TagPidRequest,
) -> Result<DeleteTagResult, SerializableError> {
    validate_pid(&req.pid)?;
    state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let pid = db::pid_map_resolve(tx, &req.pid)?;
                if pid.starts_with("t_") {
                    db::outbound_delete_open_for(tx, &pid)?;
                    db::outbound_remove_tag_reference(tx, &pid)?;
                } else {
                    db::outbound_enqueue(
                        tx,
                        &db::NewOutboundOp {
                            op_type: "tag_delete".to_string(),
                            object_type: "tag".to_string(),
                            temp_pid: Some(pid.clone()),
                            ref_pid: None,
                            base_version: None,
                            payload: "{}".to_string(),
                            created_at: now(),
                        },
                    )?;
                }
                db::tag_delete_in_transaction(tx, &pid)?;
                Ok(())
            })
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(DeleteTagResult { deleted: true })
}

fn tag_view(tag: TagRecord) -> Tag {
    Tag {
        pid: tag.pid,
        name: tag.name,
        sort_order: 0,
        usage_count: 0,
        created_at: String::new(),
        updated_at: String::new(),
    }
}

fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}

fn validate_name(raw: &str) -> Result<&str, SerializableError> {
    let name = raw.trim();
    if name.is_empty() || name.chars().count() > 64 {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "标签名长度必须在 1 到 64 个字符之间",
        ));
    }
    Ok(name)
}

fn validate_pid(pid: &str) -> Result<(), SerializableError> {
    let server_pid = pid.len() == 26 && pid.chars().all(|c| c.is_ascii_alphanumeric());
    let temp_pid = pid.starts_with("t_")
        && pid.len() == 28
        && pid[2..].chars().all(|c| c.is_ascii_alphanumeric());
    if server_pid || temp_pid {
        return Ok(());
    }
    Err(SerializableError::new("VALIDATION_FAILED", "标签标识无效"))
}
