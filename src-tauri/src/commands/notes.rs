// 笔记 IPC：本地立即生效并入出站队列，正文缓存缺失时才联网读取

use std::collections::HashSet;

use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, State};

use crate::api::notes::{
    MoveNoteResult, Note, NoteContent, NoteList, PinNoteResult, TrashNoteResult,
};
use crate::db::{self, NoteContentRecord, NoteRecord};
use crate::error::{ClientError, SerializableError};
use crate::state::AppState;
use crate::sync::outbound::new_temp_pid;

#[derive(Debug, Deserialize)]
pub struct NoteListRequest {
    #[serde(default)]
    pub notebook_pid: Option<String>,
    #[serde(default)]
    pub tag_pid: Option<String>,
    #[serde(default)]
    pub cursor: Option<String>,
    #[serde(default = "default_limit")]
    pub limit: u32,
    #[serde(default = "default_sort")]
    pub sort: String,
    #[serde(default = "default_direction")]
    pub direction: String,
    #[serde(default = "default_include_sub")]
    pub include_sub: bool,
}

#[derive(Debug, Deserialize)]
pub struct CreateNoteRequest {
    pub notebook_pid: String,
    pub content_type: String,
}

#[derive(Debug, Deserialize)]
pub struct NotePidRequest {
    pub pid: String,
}

#[derive(Debug, Deserialize)]
pub struct SaveNoteContentRequest {
    pub pid: String,
    pub base_version: i64,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub content: String,
    pub content_type: String,
    /// 是否为用户手动触发的保存；自动保存不写入版本历史、也不递增版本号
    #[serde(default)]
    pub manual: bool,
}

#[derive(Debug, Deserialize)]
pub struct MoveNoteRequest {
    pub pid: String,
    pub notebook_pid: String,
}

#[derive(Debug, Deserialize)]
pub struct PinNoteRequest {
    pub pid: String,
    pub pinned: bool,
}

#[derive(Debug, Deserialize)]
pub struct SetNoteTagsRequest {
    pub pid: String,
    pub tag_pids: Vec<String>,
}

fn default_limit() -> u32 {
    50
}
fn default_sort() -> String {
    "updated_at".to_string()
}
fn default_direction() -> String {
    "desc".to_string()
}
fn default_include_sub() -> bool {
    true
}
fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}

#[tauri::command]
pub async fn notes_list(
    state: State<'_, AppState>,
    req: NoteListRequest,
) -> Result<NoteList, SerializableError> {
    validate_optional_pid(req.notebook_pid.as_deref())?;
    validate_optional_pid(req.tag_pid.as_deref())?;
    if !(10..=100).contains(&req.limit) {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "每页条数必须在 10 到 100 之间",
        ));
    }
    if !matches!(req.sort.as_str(), "updated_at" | "created_at" | "title") {
        return Err(SerializableError::new("VALIDATION_FAILED", "排序字段无效"));
    }
    if !matches!(req.direction.as_str(), "asc" | "desc") {
        return Err(SerializableError::new("VALIDATION_FAILED", "排序方向无效"));
    }
    let offset = match req.cursor.as_deref() {
        None | Some("") => 0,
        Some(value) => value
            .parse::<usize>()
            .map_err(|_| SerializableError::new("VALIDATION_FAILED", "笔记列表游标无效"))?,
    };
    let limit = req.limit as usize;
    state
        .sync
        .store()
        .with_connection(|conn| {
            let allowed = if req.include_sub {
                req.notebook_pid
                    .as_deref()
                    .map(|pid| notebook_and_descendants(conn, pid))
                    .transpose()?
            } else {
                None
            };
            let mut records = db::notes_list_active(conn)?
                .into_iter()
                .filter(|note| {
                    if let Some(selected) = req.notebook_pid.as_deref() {
                        if req.include_sub {
                            if !allowed
                                .as_ref()
                                .map(|ids| ids.contains(note.notebook_pid.as_str()))
                                .unwrap_or(false)
                            {
                                return false;
                            }
                        } else if note.notebook_pid != selected {
                            return false;
                        }
                    }
                    true
                })
                .filter(|note| {
                    req.tag_pid.as_deref().is_none_or(|tag| {
                        db::note_tags_get(conn, &note.pid)
                            .map(|tags| tags.iter().any(|pid| pid == tag))
                            .unwrap_or(false)
                    })
                })
                .collect::<Vec<_>>();
            records.sort_by(|left, right| {
                right.is_pinned.cmp(&left.is_pinned).then_with(|| {
                    let ordering = match req.sort.as_str() {
                        "title" => left.title.to_lowercase().cmp(&right.title.to_lowercase()),
                        "created_at" => left.created_at.cmp(&right.created_at),
                        _ => left.updated_at.cmp(&right.updated_at),
                    };
                    if req.direction == "desc" {
                        ordering.reverse()
                    } else {
                        ordering
                    }
                    .then_with(|| left.pid.cmp(&right.pid))
                })
            });
            let has_more = records.len().saturating_sub(offset) > limit;
            let notes = records
                .into_iter()
                .skip(offset)
                .take(limit)
                .map(|note| note_view(conn, note, None))
                .collect::<Result<Vec<_>, _>>()?;
            Ok(NoteList {
                notes,
                has_more,
                next_cursor: has_more.then(|| (offset + limit).to_string()),
            })
        })
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn note_create(
    app: AppHandle,
    state: State<'_, AppState>,
    req: CreateNoteRequest,
) -> Result<Note, SerializableError> {
    validate_pid(&req.notebook_pid)?;
    validate_content_type(&req.content_type)?;
    let created_at = now();
    let pid = new_temp_pid();
    let note = state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let owner_pid = db::meta_get(tx, "current_user_pid")?.unwrap_or_default();
                let record = NoteRecord {
                    pid: pid.clone(),
                    server_pid: None,
                    notebook_pid: req.notebook_pid.clone(),
                    owner_pid,
                    title: String::new(),
                    summary: String::new(),
                    content_type: req.content_type.clone(),
                    version: 0,
                    is_pinned: false,
                    is_deleted: false,
                    deleted_at: None,
                    content_state: "dirty".to_string(),
                    is_conflict_copy: false,
                    created_at: created_at.clone(),
                    updated_at: created_at.clone(),
                };
                let content = NoteContentRecord {
                    note_pid: pid.clone(),
                    content: String::new(),
                    rendered_html: None,
                    fetched_version: None,
                    updated_at: created_at.clone(),
                };
                let op = db::NewOutboundOp {
                    op_type: "note_create".to_string(),
                    object_type: "note".to_string(),
                    temp_pid: Some(pid.clone()),
                    ref_pid: Some(req.notebook_pid.clone()),
                    base_version: None,
                    payload: json!({
                        "notebook_pid": req.notebook_pid,
                        "content_type": req.content_type,
                        "title": "",
                        "content": "",
                        "tag_pids": [],
                    })
                    .to_string(),
                    created_at: created_at.clone(),
                };
                db::note_save_with_outbound_in_transaction(tx, &record, &content, "", &op)?;
                note_view(tx, record, Some(1))
            })
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(note)
}

#[tauri::command]
pub async fn note_content_get(
    state: State<'_, AppState>,
    req: NotePidRequest,
) -> Result<NoteContent, SerializableError> {
    validate_pid(&req.pid)?;
    let cached = state
        .sync
        .store()
        .with_connection(|conn| {
            let pid = db::pid_map_resolve(conn, &req.pid)?;
            let note = required_note(conn, &pid)?;
            let content = db::note_content_get(conn, &pid)?;
            Ok(content.map(|content| content_view(conn, note.clone(), content)))
        })
        .map_err(|error| error.to_serializable())?;
    if let Some(content) = cached {
        return content.map_err(|error| error.to_serializable());
    }

    // 缓存缺失时读取服务端正文并写回本地；dirty 笔记一定已有本地正文，不会走此分支
    let server = state
        .api
        .note_content_get(&req.pid)
        .await
        .map_err(|error| error.to_serializable())?;
    state
        .sync
        .store()
        .with_connection(|conn| {
            let pid = db::pid_map_resolve(conn, &req.pid)?;
            let mut note = required_note(conn, &pid)?;
            note.title = server.title.clone();
            note.version = server.version;
            note.content_state = "cached".to_string();
            let content = NoteContentRecord {
                note_pid: pid.clone(),
                content: server.content.clone(),
                rendered_html: server.rendered_html.clone(),
                fetched_version: Some(server.version),
                updated_at: server.updated_at.clone(),
            };
            let search_text = format!("{} {}", note.summary, content.content);
            db::note_snapshot_upsert(conn, &note, Some(&content), None, Some(&search_text))?;
            content_view(conn, note, content)
        })
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn note_save_content(
    app: AppHandle,
    state: State<'_, AppState>,
    req: SaveNoteContentRequest,
) -> Result<Note, SerializableError> {
    validate_pid(&req.pid)?;
    validate_content_type(&req.content_type)?;
    let saved_at = now();
    let server_content = crate::files::files_to_server(&req.content);
    let note = state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let pid = db::pid_map_resolve(tx, &req.pid)?;
                let mut note = required_note(tx, &pid)?;
                note.title = req.title.clone();
                note.summary = plain_summary(&req.content);
                note.content_type = req.content_type.clone();
                note.content_state = "dirty".to_string();
                note.updated_at = saved_at.clone();
                let content = NoteContentRecord {
                    note_pid: pid.clone(),
                    content: req.content.clone(),
                    rendered_html: None,
                    fetched_version: None,
                    updated_at: saved_at.clone(),
                };
                db::note_upsert(tx, &note)?;
                db::note_content_upsert(tx, &content)?;
                db::note_fts_replace(tx, &pid, &note.title, &content.content)?;

                let optimistic_version = if note.server_pid.is_none() {
                    let create = db::outbound_latest_open_for(tx, "note_create", &pid)?
                        .ok_or_else(|| ClientError::Storage("本地笔记创建操作不存在".to_string()))?;
                    let mut payload: Value = serde_json::from_str(&create.payload)
                        .map_err(|error| ClientError::Storage(error.to_string()))?;
                    payload["title"] = Value::String(req.title.clone());
                    payload["content"] = Value::String(server_content.clone());
                    payload["content_type"] = Value::String(req.content_type.clone());
                    if !db::outbound_update_open(
                        tx,
                        create.id,
                        Some(&note.notebook_pid),
                        &payload.to_string(),
                        &saved_at,
                    )? {
                        return Err(ClientError::Storage("笔记创建正在发送，请稍后保存".to_string()));
                    }
                    1
                } else {
                    // 该笔记仍有未处理的版本冲突时禁止再次保存：
                    // 冲突出站项已被标记为 conflict，不会再被复用，
                    // 此时新保存只能退回用前端传来的版本号（可能是乐观版本），
                    // 一旦与服务端版本撞号就会静默覆盖远端变更。
                    // 强制用户先在冲突中心处理，才能继续保存。
                    if db::note_has_open_conflict(tx, &pid)? {
                        log::warn!(
                            "[notes] 笔记存在未处理的版本冲突，阻止保存: {}",
                            pid
                        );
                        return Err(ClientError::Server {
                            code: "CONFLICT_VERSION".to_string(),
                            message: "该笔记存在未处理的版本冲突，请先在同步冲突中处理后再保存".to_string(),
                            fields: None,
                            request_id: None,
                        });
                    }
                    let existing = db::outbound_latest_open_for(tx, "note_save_content", &pid)?;
                    let base_version = existing
                        .as_ref()
                        .and_then(|op| op.base_version)
                        .unwrap_or(req.base_version);
                    // 同一待发送的保存会被后续保存合并覆盖。手动保存的标记不能被
                    // 随后的自动保存抹掉，否则用户点了保存又继续打字，版本历史就丢了。
                    let existing_manual = existing
                        .as_ref()
                        .and_then(|op| serde_json::from_str::<Value>(&op.payload).ok())
                        .and_then(|value| value.get("manual").and_then(Value::as_bool))
                        .unwrap_or(false);
                    let manual = req.manual || existing_manual;
                    let payload = json!({
                        "title": req.title,
                        "content": server_content,
                        "content_type": req.content_type,
                        "manual": manual,
                    })
                    .to_string();
                    if let Some(existing) = existing {
                        if !db::outbound_update_open(
                            tx,
                            existing.id,
                            existing.ref_pid.as_deref(),
                            &payload,
                            &saved_at,
                        )? {
                            return Err(ClientError::Storage("上一保存正在发送，请稍后重试".to_string()));
                        }
                    } else {
                        db::outbound_enqueue(
                            tx,
                            &db::NewOutboundOp {
                                op_type: "note_save_content".to_string(),
                                object_type: "note".to_string(),
                                temp_pid: Some(pid.clone()),
                                ref_pid: None,
                                base_version: Some(base_version),
                                payload,
                                created_at: saved_at.clone(),
                            },
                        )?;
                        log::info!(
                            "[notes] 保存已入队: {} base_version={} manual={}",
                            pid,
                            base_version,
                            manual
                        );
                    }
                    // 手动保存才递增版本号并写入版本历史；自动保存沿用当前版本号。
                    if manual {
                        base_version + 1
                    } else {
                        base_version
                    }
                };
                note_view(tx, note, Some(optimistic_version))
            })
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(note)
}

#[tauri::command]
pub async fn note_move(
    app: AppHandle,
    state: State<'_, AppState>,
    req: MoveNoteRequest,
) -> Result<MoveNoteResult, SerializableError> {
    validate_pid(&req.pid)?;
    validate_pid(&req.notebook_pid)?;
    state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let pid = db::pid_map_resolve(tx, &req.pid)?;
                let mut note = required_note(tx, &pid)?;
                note.notebook_pid = req.notebook_pid.clone();
                note.updated_at = now();
                db::note_upsert(tx, &note)?;
                if note.server_pid.is_none() {
                    let create = db::outbound_latest_open_for(tx, "note_create", &pid)?
                        .ok_or_else(|| ClientError::Storage("本地笔记创建操作不存在".to_string()))?;
                    let mut payload: Value = serde_json::from_str(&create.payload)
                        .map_err(|error| ClientError::Storage(error.to_string()))?;
                    payload["notebook_pid"] = Value::String(req.notebook_pid.clone());
                    db::outbound_update_open(
                        tx,
                        create.id,
                        Some(&req.notebook_pid),
                        &payload.to_string(),
                        &now(),
                    )?;
                } else {
                    db::outbound_enqueue(
                        tx,
                        &db::NewOutboundOp {
                            op_type: "note_move".to_string(),
                            object_type: "note".to_string(),
                            temp_pid: Some(pid),
                            ref_pid: Some(req.notebook_pid.clone()),
                            base_version: None,
                            payload: json!({"notebook_pid": req.notebook_pid}).to_string(),
                            created_at: now(),
                        },
                    )?;
                }
                Ok(())
            })
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(MoveNoteResult { moved: true })
}

#[tauri::command]
pub async fn note_pin(
    app: AppHandle,
    state: State<'_, AppState>,
    req: PinNoteRequest,
) -> Result<PinNoteResult, SerializableError> {
    validate_pid(&req.pid)?;
    state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let pid = db::pid_map_resolve(tx, &req.pid)?;
                let mut note = required_note(tx, &pid)?;
                note.is_pinned = req.pinned;
                note.updated_at = now();
                db::note_upsert(tx, &note)?;
                let payload = json!({"pinned": req.pinned}).to_string();
                if let Some(existing) = db::outbound_latest_open_for(tx, "note_pin", &pid)? {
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
                            op_type: "note_pin".to_string(),
                            object_type: "note".to_string(),
                            temp_pid: Some(pid),
                            ref_pid: None,
                            base_version: None,
                            payload,
                            created_at: now(),
                        },
                    )?;
                }
                Ok(())
            })
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(PinNoteResult {
        pinned: req.pinned,
    })
}

#[tauri::command]
pub async fn note_trash(
    app: AppHandle,
    state: State<'_, AppState>,
    req: NotePidRequest,
) -> Result<TrashNoteResult, SerializableError> {
    validate_pid(&req.pid)?;
    state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let pid = db::pid_map_resolve(tx, &req.pid)?;
                let mut note = required_note(tx, &pid)?;
                if note.server_pid.is_none() {
                    db::outbound_delete_open_for(tx, &pid)?;
                    db::note_delete_in_transaction(tx, &pid)?;
                } else {
                    note.is_deleted = true;
                    note.deleted_at = Some(now());
                    note.updated_at = now();
                    db::note_upsert(tx, &note)?;
                    db::outbound_enqueue(
                        tx,
                        &db::NewOutboundOp {
                            op_type: "note_trash".to_string(),
                            object_type: "note".to_string(),
                            temp_pid: Some(pid),
                            ref_pid: None,
                            base_version: None,
                            payload: "{}".to_string(),
                            created_at: now(),
                        },
                    )?;
                }
                Ok(())
            })
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(TrashNoteResult { deleted: true })
}

#[tauri::command]
pub async fn note_set_tags(
    app: AppHandle,
    state: State<'_, AppState>,
    req: SetNoteTagsRequest,
) -> Result<Note, SerializableError> {
    validate_pid(&req.pid)?;
    for pid in &req.tag_pids {
        validate_pid(pid)?;
    }
    let note = state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let pid = db::pid_map_resolve(tx, &req.pid)?;
                let note = required_note(tx, &pid)?;
                db::note_tags_replace(tx, &pid, &req.tag_pids)?;
                let payload = json!({"tag_pids": req.tag_pids}).to_string();
                let op_type = if note.server_pid.is_none() {
                    "note_create"
                } else {
                    "note_set_tags"
                };
                if let Some(existing) = db::outbound_latest_open_for(tx, op_type, &pid)? {
                    let payload = if op_type == "note_create" {
                        let mut create: Value = serde_json::from_str(&existing.payload)
                            .map_err(|error| ClientError::Storage(error.to_string()))?;
                        create["tag_pids"] = json!(req.tag_pids);
                        create.to_string()
                    } else {
                        payload
                    };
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
                            object_type: "note".to_string(),
                            temp_pid: Some(pid.clone()),
                            ref_pid: None,
                            base_version: None,
                            payload,
                            created_at: now(),
                        },
                    )?;
                }
                note_view(tx, note, None)
            })
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(note)
}

fn required_note(conn: &Connection, pid: &str) -> Result<NoteRecord, ClientError> {
    db::note_get(conn, pid)?
        .ok_or_else(|| ClientError::Storage("笔记不存在或尚未完成本地初始化".to_string()))
}

fn note_view(
    conn: &Connection,
    note: NoteRecord,
    version: Option<i64>,
) -> Result<Note, ClientError> {
    let optimistic = match version {
        Some(version) => version,
        None if note.server_pid.is_none() => 1,
        None => db::outbound_latest_open_for(conn, "note_save_content", &note.pid)?
            .and_then(|op| {
                let base = op.base_version?;
                // 出站负载标记为手动保存时才推高版本号；自动保存沿用当前版本。
                let manual = serde_json::from_str::<Value>(&op.payload)
                    .ok()
                    .and_then(|value| value.get("manual").and_then(Value::as_bool))
                    .unwrap_or(false);
                Some(if manual { base + 1 } else { base })
            })
            .unwrap_or(note.version),
    };
    let tag_pids = db::note_tags_get(conn, &note.pid)?;
    Ok(Note {
        pid: note.pid,
        notebook_pid: note.notebook_pid,
        title: note.title,
        summary: note.summary,
        content_type: note.content_type,
        version: optimistic,
        is_pinned: note.is_pinned,
        tag_pids,
        created_at: note.created_at,
        updated_at: note.updated_at,
    })
}

fn content_view(
    conn: &Connection,
    note: NoteRecord,
    content: NoteContentRecord,
) -> Result<NoteContent, ClientError> {
    let version = note_view(conn, note.clone(), None)?.version;
    Ok(NoteContent {
        pid: note.pid,
        title: note.title,
        content_type: note.content_type,
        version,
        content: content.content,
        rendered_html: content.rendered_html,
        is_pinned: note.is_pinned,
        updated_at: note.updated_at,
    })
}

fn notebook_and_descendants(
    conn: &Connection,
    selected: &str,
) -> Result<HashSet<String>, ClientError> {
    let notebooks = db::notebooks_list(conn)?;
    let mut allowed = HashSet::from([selected.to_string()]);
    let mut changed = true;
    while changed {
        changed = false;
        for notebook in &notebooks {
            if notebook
                .parent_pid
                .as_ref()
                .map(|parent| allowed.contains(parent))
                .unwrap_or(false)
                && allowed.insert(notebook.pid.clone())
            {
                changed = true;
            }
        }
    }
    Ok(allowed)
}

fn plain_summary(content: &str) -> String {
    let mut text = String::new();
    let mut inside_tag = false;
    for character in content.chars() {
        match character {
            '<' => inside_tag = true,
            '>' => inside_tag = false,
            _ if !inside_tag => text.push(character),
            _ => {}
        }
        if text.chars().count() >= 200 {
            break;
        }
    }
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn validate_content_type(content_type: &str) -> Result<(), SerializableError> {
    if matches!(content_type, "html" | "markdown") {
        Ok(())
    } else {
        Err(SerializableError::new(
            "VALIDATION_FAILED",
            "编辑器类型无效",
        ))
    }
}

fn validate_optional_pid(raw: Option<&str>) -> Result<(), SerializableError> {
    if let Some(pid) = raw.map(str::trim).filter(|pid| !pid.is_empty()) {
        validate_pid(pid)?;
    }
    Ok(())
}

fn validate_pid(pid: &str) -> Result<(), SerializableError> {
    let server_pid = pid.len() == 26 && pid.chars().all(|c| c.is_ascii_alphanumeric());
    let temp_pid = pid.starts_with("t_")
        && pid.len() == 28
        && pid[2..].chars().all(|c| c.is_ascii_alphanumeric());
    if server_pid || temp_pid {
        return Ok(());
    }
    Err(SerializableError::new(
        "VALIDATION_FAILED",
        "笔记或笔记本标识无效",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_server_and_temp_identifiers() {
        assert!(validate_pid("01HF7Y3M4Q9N2P8R5T6V7W8X9Y").is_ok());
        assert!(validate_pid("t_01HF7Y3M4Q9N2P8R5T6V7W8X9Y").is_ok());
        assert!(validate_pid("../notes").is_err());
    }

    #[test]
    fn summary_removes_markup_and_limits_length() {
        assert_eq!(plain_summary("<p>你好</p><b>世界</b>"), "你好世界");
        assert!(plain_summary(&"长".repeat(300)).chars().count() <= 200);
    }
}
