// 思维导图 IPC：文件夹树、导图详情与编辑全部本地优先，写操作原子进入 FIFO
// 附件按服务端契约实时 multipart 上传；附件没有同步事件，不写 outbound_ops。

use std::collections::HashSet;

use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, State};

use crate::api::mindmaps::{
    DeleteResult, Mindmap, MindmapAttachment, MindmapClientConfig, MindmapDetail, MindmapFolder,
    MindmapFolderTree, MindmapList,
};
use crate::db::{self, MindmapAttachmentRecord, MindmapContentRecord, MindmapFolderRecord, MindmapRecord};
use crate::error::{ClientError, SerializableError};
use crate::state::AppState;
use crate::sync::outbound::new_temp_pid;

const DEFAULT_DATA: &str = r#"{"root":{"data":{"text":"中心主题"},"children":[]},"layout":"logicalStructure","theme":{"template":"default","config":{}}}"#;
const MAX_DATA_BYTES: usize = 2 * 1024 * 1024;
const MAX_THUMBNAIL_BYTES: usize = 512 * 1024;
const MAX_ATTACHMENT_BYTES: usize = 100 * 1024 * 1024;

#[derive(Debug, Deserialize)]
pub struct MindmapListRequest {
    #[serde(default)]
    pub folder_pid: Option<String>,
    #[serde(default = "default_include_sub")]
    pub include_sub: bool,
}

#[derive(Debug, Deserialize)]
pub struct CreateMindmapRequest {
    pub title: String,
    #[serde(default)]
    pub folder_pid: Option<String>,
    #[serde(default = "default_data")]
    pub data: String,
    #[serde(default)]
    pub thumbnail: String,
}

#[derive(Debug, Deserialize)]
pub struct SaveMindmapRequest {
    pub pid: String,
    pub title: String,
    #[serde(default)]
    pub folder_pid: Option<String>,
    pub data: String,
    #[serde(default)]
    pub thumbnail: String,
}

#[derive(Debug, Deserialize)]
pub struct MindmapPidRequest {
    pub pid: String,
}

#[derive(Debug, Deserialize)]
pub struct CreateMindmapFolderRequest {
    pub title: String,
    #[serde(default)]
    pub parent_pid: Option<String>,
    #[serde(default)]
    pub sort_order: i64,
}

#[derive(Debug, Deserialize)]
pub struct UpdateMindmapFolderRequest {
    pub pid: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub sort_order: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct MoveMindmapFolderRequest {
    pub pid: String,
    #[serde(default)]
    pub parent_pid: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CopyMindmapFolderRequest {
    pub pid: String,
    #[serde(default)]
    pub target_pid: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UploadMindmapAttachmentRequest {
    pub file_name: String,
    pub mime: String,
    pub bytes: Vec<u8>,
}

#[derive(Debug, Deserialize)]
pub struct DownloadMindmapAttachmentRequest {
    pub pid: String,
    pub destination: String,
}

#[derive(Debug, Deserialize)]
pub struct WriteMindmapExportRequest {
    pub destination: String,
    pub data_url: String,
}

#[derive(Debug, Deserialize)]
pub struct WriteMindmapZipRequest {
    pub destination: String,
    /// ZIP 字节流的 base64 载荷
    pub data_base64: String,
}

#[derive(Debug, serde::Serialize)]
pub struct WriteMindmapExportResult {
    pub bytes: usize,
    pub destination: String,
}

#[derive(Debug, serde::Serialize)]
pub struct DownloadMindmapAttachmentResult {
    pub bytes: u64,
    pub destination: String,
}

fn default_include_sub() -> bool {
    true
}

fn default_data() -> String {
    DEFAULT_DATA.to_string()
}

#[tauri::command]
pub async fn mindmap_folder_tree(
    state: State<'_, AppState>,
) -> Result<MindmapFolderTree, SerializableError> {
    state
        .sync
        .store()
        .with_connection(|conn| {
            Ok(MindmapFolderTree {
                folders: db::mindmap_folders_list(conn)?
                    .into_iter()
                    .map(folder_view)
                    .collect(),
            })
        })
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn mindmap_folder_get(
    state: State<'_, AppState>,
    req: MindmapPidRequest,
) -> Result<MindmapFolder, SerializableError> {
    validate_pid(&req.pid)?;
    state
        .sync
        .store()
        .with_connection(|conn| {
            let pid = db::pid_map_resolve(conn, &req.pid)?;
            Ok(folder_view(required_folder(conn, &pid)?))
        })
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn mindmap_folder_create(
    app: AppHandle,
    state: State<'_, AppState>,
    req: CreateMindmapFolderRequest,
) -> Result<MindmapFolder, SerializableError> {
    let title = validate_title(&req.title, "文件夹名称")?.to_string();
    let parent_pid = validate_optional_pid(req.parent_pid.as_deref())?;
    let pid = new_temp_pid();
    let created_at = now();
    let folder = state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let parent_pid = resolve_optional_pid(tx, parent_pid.as_deref())?;
                if let Some(parent) = parent_pid.as_deref() {
                    required_folder(tx, parent)?;
                }
                let record = MindmapFolderRecord {
                    pid: pid.clone(),
                    parent_pid: parent_pid.clone(),
                    owner_pid: current_owner(tx)?,
                    title,
                    sort_order: req.sort_order,
                    created_at: created_at.clone(),
                    updated_at: created_at.clone(),
                    deleted_at: None,
                    dirty: true,
                };
                db::mindmap_folder_upsert(tx, &record)?;
                db::outbound_enqueue(
                    tx,
                    &db::NewOutboundOp {
                        op_type: "mindmap_folder_create".to_string(),
                        object_type: "mindmap_folder".to_string(),
                        temp_pid: Some(pid),
                        ref_pid: parent_pid.clone(),
                        base_version: None,
                        payload: json!({
                            "title": record.title,
                            "parent_pid": parent_pid.unwrap_or_default(),
                            "sort_order": record.sort_order,
                        })
                        .to_string(),
                        created_at,
                    },
                )?;
                Ok(folder_view(record))
            })
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(folder)
}

#[tauri::command]
pub async fn mindmap_folder_update(
    app: AppHandle,
    state: State<'_, AppState>,
    req: UpdateMindmapFolderRequest,
) -> Result<MindmapFolder, SerializableError> {
    validate_pid(&req.pid)?;
    if req.title.is_none() && req.sort_order.is_none() {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "没有需要保存的文件夹字段",
        ));
    }
    let title = req
        .title
        .as_deref()
        .map(|title| validate_title(title, "文件夹名称").map(str::to_string))
        .transpose()?;
    let folder = state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let pid = db::pid_map_resolve(tx, &req.pid)?;
                let mut folder = required_folder(tx, &pid)?;
                if let Some(title) = title {
                    folder.title = title;
                }
                if let Some(sort_order) = req.sort_order {
                    folder.sort_order = sort_order;
                }
                folder.updated_at = now();
                folder.dirty = true;
                db::mindmap_folder_upsert(tx, &folder)?;

                let op_type = if pid.starts_with("t_") {
                    "mindmap_folder_create"
                } else {
                    "mindmap_folder_update"
                };
                let payload = if pid.starts_with("t_") {
                    let mut payload = open_payload(tx, op_type, &pid)?;
                    payload["title"] = Value::String(folder.title.clone());
                    payload["sort_order"] = Value::from(folder.sort_order);
                    payload.to_string()
                } else {
                    json!({"title": folder.title, "sort_order": folder.sort_order}).to_string()
                };
                upsert_open_operation(
                    tx,
                    op_type,
                    "mindmap_folder",
                    &pid,
                    folder.parent_pid.as_deref(),
                    &payload,
                )?;
                Ok(folder_view(folder))
            })
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(folder)
}

#[tauri::command]
pub async fn mindmap_folder_move(
    app: AppHandle,
    state: State<'_, AppState>,
    req: MoveMindmapFolderRequest,
) -> Result<MindmapFolder, SerializableError> {
    validate_pid(&req.pid)?;
    let parent_pid = validate_optional_pid(req.parent_pid.as_deref())?;
    let folder = state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let pid = db::pid_map_resolve(tx, &req.pid)?;
                let parent_pid = resolve_optional_pid(tx, parent_pid.as_deref())?;
                if let Some(parent) = parent_pid.as_deref() {
                    required_folder(tx, parent)?;
                }
                validate_folder_parent(tx, &pid, parent_pid.as_deref())?;
                let mut folder = required_folder(tx, &pid)?;
                folder.parent_pid = parent_pid.clone();
                folder.updated_at = now();
                folder.dirty = true;
                db::mindmap_folder_upsert(tx, &folder)?;

                let op_type = if pid.starts_with("t_") {
                    "mindmap_folder_create"
                } else {
                    "mindmap_folder_move"
                };
                let payload = if pid.starts_with("t_") {
                    let mut payload = open_payload(tx, op_type, &pid)?;
                    payload["parent_pid"] = Value::String(parent_pid.clone().unwrap_or_default());
                    payload.to_string()
                } else {
                    json!({"parent_pid": parent_pid.clone().unwrap_or_default()}).to_string()
                };
                upsert_open_operation(
                    tx,
                    op_type,
                    "mindmap_folder",
                    &pid,
                    parent_pid.as_deref(),
                    &payload,
                )?;
                Ok(folder_view(folder))
            })
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(folder)
}

#[tauri::command]
pub async fn mindmap_folder_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    req: MindmapPidRequest,
) -> Result<DeleteResult, SerializableError> {
    validate_pid(&req.pid)?;
    state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let pid = db::pid_map_resolve(tx, &req.pid)?;
                let mut folder = required_folder(tx, &pid)?;
                let has_children = db::mindmap_folders_list(tx)?
                    .iter()
                    .any(|item| item.parent_pid.as_deref() == Some(pid.as_str()));
                let has_mindmaps = !db::mindmaps_list_by_folder(tx, Some(&pid))?.is_empty();
                if has_children || has_mindmaps {
                    return Err(invalid("文件夹中仍有导图或子文件夹，无法删除"));
                }
                ensure_not_sending(tx, &pid)?;
                if pid.starts_with("t_") {
                    db::outbound_delete_open_for(tx, &pid)?;
                    db::mindmap_folder_delete(tx, &pid)?;
                } else {
                    folder.deleted_at = Some(now());
                    folder.updated_at = now();
                    folder.dirty = true;
                    db::mindmap_folder_upsert(tx, &folder)?;
                    enqueue_simple(
                        tx,
                        "mindmap_folder_delete",
                        "mindmap_folder",
                        &pid,
                        folder.parent_pid.as_deref(),
                        json!({}),
                    )?;
                }
                Ok(())
            })
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(DeleteResult { deleted: true })
}

/// 复制导图文件夹子树。
///
/// 服务端生成全新 PID 与整棵副本子树，客户端无法预生成副本 pid，
/// 因此不走本地出站队列：直连 HTTP 触发复制后，把返回的副本根节点落本地，
/// 子树其余对象由随后的增量 pull 回流。
#[tauri::command]
pub async fn mindmap_folder_copy(
    app: AppHandle,
    state: State<'_, AppState>,
    req: CopyMindmapFolderRequest,
) -> Result<MindmapFolder, SerializableError> {
    validate_pid(&req.pid)?;
    let target_pid = validate_optional_pid(req.target_pid.as_deref())?;
    let (source_pid, target) = state
        .sync
        .store()
        .with_connection(|conn| {
            let source = db::pid_map_resolve(conn, &req.pid)?;
            let target = match target_pid.as_deref() {
                Some(target) => db::pid_map_resolve(conn, target).map(Some),
                None => Ok(None),
            }?;
            Ok((source, target))
        })
        .map_err(|error: ClientError| error.to_serializable())?;

    let copied = state
        .api
        .mindmap_folder_copy(&source_pid, target.as_deref())
        .await
        .map_err(|error| error.to_serializable())?;

    state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                db::mindmap_folder_upsert(
                    tx,
                    &MindmapFolderRecord {
                        pid: copied.pid.clone(),
                        parent_pid: copied.parent_pid.clone(),
                        // 服务端文件夹视图不返回属主，与新建流程一致取当前用户。
                        owner_pid: current_owner(tx)?,
                        title: copied.title.clone(),
                        sort_order: copied.sort_order,
                        created_at: copied.created_at.clone(),
                        updated_at: copied.updated_at.clone(),
                        deleted_at: copied.deleted_at.clone(),
                        dirty: false,
                    },
                )?;
                Ok(())
            })
        })
        .map_err(|error| error.to_serializable())?;

    super::sync::wake_sync(&app);
    Ok(copied)
}

#[tauri::command]
pub async fn mindmaps_list(
    state: State<'_, AppState>,
    req: MindmapListRequest,
) -> Result<MindmapList, SerializableError> {
    // 列表空串是有效筛选值（仅未分类），不能复用会丢弃空串的可选 pid 规范化。
    let folder_pid = match req.folder_pid.as_deref() {
        Some("") => Some(String::new()),
        value => validate_optional_pid(value)?,
    };
    state
        .sync
        .store()
        .with_connection(|conn| {
            let folder_pid = resolve_optional_pid(conn, folder_pid.as_deref())?;
            let allowed = match (folder_pid.as_deref(), req.include_sub) {
                (Some(""), _) => None,
                (Some(pid), true) => Some(folder_and_descendants(conn, pid)?),
                _ => None,
            };
            let mut records = db::mindmaps_list(conn)?;
            if let Some(selected) = folder_pid.as_deref() {
                records.retain(|mindmap| match selected {
                    "" => is_uncategorized(mindmap.folder_pid.as_deref()),
                    _ if req.include_sub => allowed
                        .as_ref()
                        .map(|ids| {
                            mindmap
                                .folder_pid
                                .as_ref()
                                .map(|folder| ids.contains(folder))
                                .unwrap_or(false)
                        })
                        .unwrap_or(false),
                    pid => mindmap.folder_pid.as_deref() == Some(pid),
                });
            }
            Ok(MindmapList {
                mindmaps: records.into_iter().map(mindmap_view).collect(),
            })
        })
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn mindmap_create(
    app: AppHandle,
    state: State<'_, AppState>,
    req: CreateMindmapRequest,
) -> Result<MindmapDetail, SerializableError> {
    let title = validate_title(&req.title, "思维导图标题")?.to_string();
    let folder_pid = validate_optional_pid(req.folder_pid.as_deref())?;
    let data = normalize_data(&req.data)?;
    validate_thumbnail(&req.thumbnail)?;
    let pid = new_temp_pid();
    let created_at = now();
    let detail = state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let folder_pid = resolve_optional_pid(tx, folder_pid.as_deref())?;
                if let Some(folder) = folder_pid.as_deref() {
                    required_folder(tx, folder)?;
                }
                let record = MindmapRecord {
                    pid: pid.clone(),
                    server_pid: None,
                    folder_pid: folder_pid.clone(),
                    owner_pid: current_owner(tx)?,
                    title,
                    data_state: "dirty".to_string(),
                    created_at: created_at.clone(),
                    updated_at: created_at.clone(),
                    deleted_at: None,
                    dirty: true,
                };
                let content = MindmapContentRecord {
                    mindmap_pid: pid.clone(),
                    data: data.clone(),
                    thumbnail: req.thumbnail.clone(),
                    data_state: "dirty".to_string(),
                    updated_at: created_at.clone(),
                };
                db::mindmap_upsert(tx, &record)?;
                db::mindmap_content_upsert(tx, &content)?;
                db::outbound_enqueue(
                    tx,
                    &db::NewOutboundOp {
                        op_type: "mindmap_create".to_string(),
                        object_type: "mindmap".to_string(),
                        temp_pid: Some(pid),
                        ref_pid: folder_pid.clone(),
                        base_version: None,
                        payload: json!({
                            "title": record.title,
                            "folder_pid": folder_pid.unwrap_or_default(),
                            "data": data,
                            "thumbnail": req.thumbnail,
                        })
                        .to_string(),
                        created_at,
                    },
                )?;
                detail_view(record, content)
            })
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(detail)
}

/// 导图运行期配置；服务端实时读站点设置，取不到时由前端回落到库默认值。
#[tauri::command]
pub async fn mindmap_client_config(
    state: State<'_, AppState>,
) -> Result<MindmapClientConfig, SerializableError> {
    state
        .api
        .mindmap_client_config()
        .await
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn mindmap_get(
    state: State<'_, AppState>,
    req: MindmapPidRequest,
) -> Result<MindmapDetail, SerializableError> {    validate_pid(&req.pid)?;
    let (cached, resolved_pid) = state
        .sync
        .store()
        .with_connection(|conn| {
            let pid = db::pid_map_resolve(conn, &req.pid)?;
            let record = required_mindmap(conn, &pid)?;
            let detail = db::mindmap_content_get(conn, &pid)?
                .map(|content| detail_view(record, content))
                .transpose()?;
            Ok((detail, pid))
        })
        .map_err(|error| error.to_serializable())?;
    if let Some(detail) = cached {
        return Ok(detail);
    }

    let remote = state
        .api
        .mindmap_get(&resolved_pid)
        .await
        .map_err(|error| error.to_serializable())?;
    state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let pid = db::pid_map_resolve(tx, &req.pid)?;
                let record = MindmapRecord {
                    pid: pid.clone(),
                    server_pid: Some(pid.clone()),
                    folder_pid: remote.folder_pid.clone(),
                    owner_pid: current_owner(tx)?,
                    title: remote.title.clone(),
                    data_state: "cached".to_string(),
                    created_at: remote.created_at.clone(),
                    updated_at: remote.updated_at.clone(),
                    deleted_at: None,
                    dirty: false,
                };
                let content = MindmapContentRecord {
                    mindmap_pid: pid,
                    data: remote.data.to_string(),
                    thumbnail: remote.thumbnail.clone(),
                    data_state: "cached".to_string(),
                    updated_at: remote.updated_at.clone(),
                };
                db::mindmap_snapshot_upsert_in_transaction(tx, &record, Some(&content))?;
                detail_view(record, content)
            })
        })
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn mindmap_save(
    app: AppHandle,
    state: State<'_, AppState>,
    req: SaveMindmapRequest,
) -> Result<MindmapDetail, SerializableError> {
    validate_pid(&req.pid)?;
    let title = validate_title(&req.title, "思维导图标题")?.to_string();
    let folder_pid = validate_optional_pid(req.folder_pid.as_deref())?;
    let data = normalize_data(&req.data)?;
    validate_thumbnail(&req.thumbnail)?;
    let saved_at = now();
    let detail = state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let pid = db::pid_map_resolve(tx, &req.pid)?;
                let folder_pid = resolve_optional_pid(tx, folder_pid.as_deref())?;
                if let Some(folder) = folder_pid.as_deref() {
                    required_folder(tx, folder)?;
                }
                let mut record = required_mindmap(tx, &pid)?;
                record.title = title;
                record.folder_pid = folder_pid.clone();
                record.data_state = "dirty".to_string();
                record.updated_at = saved_at.clone();
                record.dirty = true;
                let content = MindmapContentRecord {
                    mindmap_pid: pid.clone(),
                    data: data.clone(),
                    thumbnail: req.thumbnail.clone(),
                    data_state: "dirty".to_string(),
                    updated_at: saved_at.clone(),
                };
                db::mindmap_upsert(tx, &record)?;
                db::mindmap_content_upsert(tx, &content)?;

                let op_type = if record.server_pid.is_none() {
                    "mindmap_create"
                } else {
                    "mindmap_save"
                };
                let payload = if record.server_pid.is_none() {
                    let mut payload = open_payload(tx, op_type, &pid)?;
                    payload["title"] = Value::String(record.title.clone());
                    payload["folder_pid"] = Value::String(folder_pid.clone().unwrap_or_default());
                    payload["data"] = Value::String(data);
                    payload["thumbnail"] = Value::String(req.thumbnail.clone());
                    payload.to_string()
                } else {
                    json!({
                        "title": record.title,
                        "folder_pid": folder_pid.clone().unwrap_or_default(),
                        "data": data,
                        "thumbnail": req.thumbnail,
                    })
                    .to_string()
                };
                upsert_open_operation(
                    tx,
                    op_type,
                    "mindmap",
                    &pid,
                    folder_pid.as_deref(),
                    &payload,
                )?;
                detail_view(record, content)
            })
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(detail)
}

#[tauri::command]
pub async fn mindmap_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    req: MindmapPidRequest,
) -> Result<DeleteResult, SerializableError> {
    validate_pid(&req.pid)?;
    state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let pid = db::pid_map_resolve(tx, &req.pid)?;
                let mut record = required_mindmap(tx, &pid)?;
                ensure_not_sending(tx, &pid)?;
                if record.server_pid.is_none() {
                    db::outbound_delete_open_for(tx, &pid)?;
                    db::mindmap_delete(tx, &pid)?;
                } else {
                    record.deleted_at = Some(now());
                    record.updated_at = now();
                    record.dirty = true;
                    db::mindmap_upsert(tx, &record)?;
                    enqueue_simple(
                        tx,
                        "mindmap_delete",
                        "mindmap",
                        &pid,
                        record.folder_pid.as_deref(),
                        json!({}),
                    )?;
                }
                Ok(())
            })
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(DeleteResult { deleted: true })
}

#[tauri::command]
pub async fn mindmap_attachment_upload(
    state: State<'_, AppState>,
    req: UploadMindmapAttachmentRequest,
) -> Result<MindmapAttachment, SerializableError> {
    let file_name = req.file_name.trim();
    if file_name.is_empty() || file_name.chars().count() > 255 {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "附件名称不能为空且不能超过 255 个字符",
        ));
    }
    if req.bytes.is_empty() {
        return Err(SerializableError::new("VALIDATION_FAILED", "附件内容为空"));
    }
    if req.bytes.len() > MAX_ATTACHMENT_BYTES {
        return Err(SerializableError::new(
            "FILE_TOO_LARGE",
            "单个附件不能超过 100MB",
        ));
    }
    let mime = if req.mime.trim().is_empty() {
        "application/octet-stream"
    } else {
        req.mime.trim()
    };
    let attachment = state
        .api
        .mindmap_attachment_upload(file_name, req.bytes, mime)
        .await
        .map_err(|error| error.to_serializable())?;
    let created_at = now();
    state
        .sync
        .store()
        .with_connection(|conn| {
            db::mindmap_attachment_upsert(
                conn,
                &MindmapAttachmentRecord {
                    pid: attachment.pid.clone(),
                    owner_pid: current_owner(conn)?,
                    name: attachment.name.clone(),
                    mime_type: attachment.mime.clone(),
                    size_bytes: attachment.size,
                    created_at: created_at.clone(),
                    updated_at: created_at,
                    deleted_at: None,
                },
            )
        })
        .map_err(|error| error.to_serializable())?;
    Ok(attachment)
}

#[tauri::command]
pub async fn mindmap_attachment_download(
    state: State<'_, AppState>,
    req: DownloadMindmapAttachmentRequest,
) -> Result<DownloadMindmapAttachmentResult, SerializableError> {
    validate_pid(&req.pid)?;
    if req.destination.trim().is_empty() {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "保存路径不能为空",
        ));
    }
    let destination = std::path::PathBuf::from(&req.destination);
    if destination.is_dir() {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "保存目标是目录",
        ));
    }
    let pid = state
        .sync
        .store()
        .with_connection(|conn| db::pid_map_resolve(conn, &req.pid))
        .map_err(|error| error.to_serializable())?;
    let bytes = state
        .api
        .mindmap_attachment_download(&pid, &destination)
        .await
        .map_err(|error| error.to_serializable())?;
    Ok(DownloadMindmapAttachmentResult {
        bytes,
        destination: req.destination,
    })
}

/// 将编辑器生成的 dataURL 写入用户经原生保存框选择的绝对路径。
#[tauri::command]
pub fn mindmap_export_write(req: WriteMindmapExportRequest) -> Result<WriteMindmapExportResult, SerializableError> {
    let destination = std::path::PathBuf::from(req.destination.trim());
    if !destination.is_absolute() || destination.is_dir() {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "导图导出路径必须是可写文件的绝对路径",
        ));
    }
    let bytes = decode_export_data_url(&req.data_url)?;
    std::fs::write(&destination, &bytes).map_err(|error| {
        SerializableError::new("STORAGE", format!("写入导图导出文件失败：{error}"))
    })?;
    Ok(WriteMindmapExportResult {
        bytes: bytes.len(),
        destination: destination.to_string_lossy().into_owned(),
    })
}

/// 将前端打包好的 ZIP 字节流写入用户经原生保存框选择的绝对路径。
#[tauri::command]
pub fn mindmap_export_write_zip(
    req: WriteMindmapZipRequest,
) -> Result<WriteMindmapExportResult, SerializableError> {
    let destination = std::path::PathBuf::from(req.destination.trim());
    if !destination.is_absolute() || destination.is_dir() {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "导图导出路径必须是可写文件的绝对路径",
        ));
    }
    let bytes = decode_base64(&req.data_base64)?;
    if bytes.len() > 256 * 1024 * 1024 {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "导图批量导出内容不能超过 256MB",
        ));
    }
    std::fs::write(&destination, &bytes).map_err(|error| {
        SerializableError::new("STORAGE", format!("写入导图导出文件失败：{error}"))
    })?;
    Ok(WriteMindmapExportResult {
        bytes: bytes.len(),
        destination: destination.to_string_lossy().into_owned(),
    })
}

fn decode_export_data_url(input: &str) -> Result<Vec<u8>, SerializableError> {
    if input.len() > 96 * 1024 * 1024 {
        return Err(SerializableError::new("VALIDATION_FAILED", "导图导出内容不能超过 64MB"));
    }
    let (metadata, payload) = input.split_once(',').ok_or_else(|| {
        SerializableError::new("VALIDATION_FAILED", "导图导出 dataURL 格式无效")
    })?;
    if !metadata.starts_with("data:") {
        return Err(SerializableError::new("VALIDATION_FAILED", "导图导出内容不是 dataURL"));
    }
    let bytes = if metadata.to_ascii_lowercase().ends_with(";base64") {
        decode_base64(payload)?
    } else {
        percent_decode(payload)?
    };
    if bytes.len() > 64 * 1024 * 1024 {
        return Err(SerializableError::new("VALIDATION_FAILED", "导图导出内容不能超过 64MB"));
    }
    Ok(bytes)
}

fn decode_base64(input: &str) -> Result<Vec<u8>, SerializableError> {
    let clean: Vec<u8> = input.bytes().filter(|byte| !byte.is_ascii_whitespace()).collect();
    if clean.len() % 4 != 0 {
        return Err(SerializableError::new("VALIDATION_FAILED", "Base64 导出内容长度无效"));
    }
    let mut output = Vec::with_capacity(clean.len() / 4 * 3);
    let chunk_count = clean.len() / 4;
    for (index, chunk) in clean.chunks_exact(4).enumerate() {
        let last = index + 1 == chunk_count;
        let pad = match (chunk[2], chunk[3]) {
            (b'=', b'=') => 2,
            (_, b'=') => 1,
            (b'=', _) => return Err(SerializableError::new("VALIDATION_FAILED", "Base64 填充位置无效")),
            _ => 0,
        };
        if pad > 0 && !last {
            return Err(SerializableError::new("VALIDATION_FAILED", "Base64 填充只能出现在末尾"));
        }
        let mut values = [0u8; 4];
        for (offset, byte) in chunk.iter().enumerate() {
            if *byte == b'=' {
                if offset < 2 {
                    return Err(SerializableError::new("VALIDATION_FAILED", "Base64 填充位置无效"));
                }
                continue;
            }
            values[offset] = match *byte {
                b'A'..=b'Z' => *byte - b'A',
                b'a'..=b'z' => *byte - b'a' + 26,
                b'0'..=b'9' => *byte - b'0' + 52,
                b'+' => 62,
                b'/' => 63,
                _ => return Err(SerializableError::new("VALIDATION_FAILED", "Base64 字符无效")),
            };
        }
        output.push((values[0] << 2) | (values[1] >> 4));
        if pad < 2 {
            output.push((values[1] << 4) | (values[2] >> 2));
        }
        if pad == 0 {
            output.push((values[2] << 6) | values[3]);
        }
    }
    Ok(output)
}

fn percent_decode(input: &str) -> Result<Vec<u8>, SerializableError> {
    let raw = input.as_bytes();
    let mut output = Vec::with_capacity(raw.len());
    let mut index = 0;
    while index < raw.len() {
        if raw[index] != b'%' {
            output.push(raw[index]);
            index += 1;
            continue;
        }
        if index + 2 >= raw.len() {
            return Err(SerializableError::new("VALIDATION_FAILED", "导出内容转义不完整"));
        }
        let high = hex_value(raw[index + 1])?;
        let low = hex_value(raw[index + 2])?;
        output.push((high << 4) | low);
        index += 3;
    }
    Ok(output)
}

fn hex_value(byte: u8) -> Result<u8, SerializableError> {
    match byte {
        b'0'..=b'9' => Ok(byte - b'0'),
        b'a'..=b'f' => Ok(byte - b'a' + 10),
        b'A'..=b'F' => Ok(byte - b'A' + 10),
        _ => Err(SerializableError::new("VALIDATION_FAILED", "导出内容包含无效转义")),
    }
}

fn folder_view(folder: MindmapFolderRecord) -> MindmapFolder {
    MindmapFolder {
        pid: folder.pid,
        parent_pid: folder.parent_pid,
        owner_pid: folder.owner_pid,
        title: folder.title,
        sort_order: folder.sort_order,
        created_at: folder.created_at,
        updated_at: folder.updated_at,
        deleted_at: folder.deleted_at,
    }
}

fn mindmap_view(mindmap: MindmapRecord) -> Mindmap {
    Mindmap {
        pid: mindmap.pid,
        folder_pid: mindmap.folder_pid,
        title: mindmap.title,
        created_at: mindmap.created_at,
        updated_at: mindmap.updated_at,
    }
}

fn detail_view(
    record: MindmapRecord,
    content: MindmapContentRecord,
) -> Result<MindmapDetail, ClientError> {
    let data = serde_json::from_str(&content.data)
        .map_err(|error| ClientError::Storage(format!("本地导图数据损坏：{error}")))?;
    Ok(MindmapDetail {
        pid: record.pid,
        folder_pid: record.folder_pid,
        title: record.title,
        data,
        thumbnail: content.thumbnail,
        created_at: record.created_at,
        updated_at: record.updated_at,
    })
}

fn is_uncategorized(folder_pid: Option<&str>) -> bool {
    matches!(folder_pid, None | Some(""))
}

fn resolve_optional_pid(
    conn: &Connection,
    pid: Option<&str>,
) -> Result<Option<String>, ClientError> {
    pid.map(|value| db::pid_map_resolve(conn, value)).transpose()
}

fn required_folder(
    conn: &Connection,
    pid: &str,
) -> Result<MindmapFolderRecord, ClientError> {
    db::mindmap_folder_get(conn, pid)?
        .filter(|folder| folder.deleted_at.is_none())
        .ok_or_else(|| ClientError::Storage("思维导图文件夹不存在".to_string()))
}

fn required_mindmap(conn: &Connection, pid: &str) -> Result<MindmapRecord, ClientError> {
    db::mindmap_get(conn, pid)?
        .filter(|mindmap| mindmap.deleted_at.is_none())
        .ok_or_else(|| ClientError::Storage("思维导图不存在或尚未完成本地初始化".to_string()))
}

fn current_owner(conn: &Connection) -> Result<String, ClientError> {
    Ok(db::meta_get(conn, "current_user_pid")?.unwrap_or_default())
}

fn open_payload(conn: &Connection, op_type: &str, pid: &str) -> Result<Value, ClientError> {
    let operation = db::outbound_latest_open_for(conn, op_type, pid)?
        .ok_or_else(|| ClientError::Storage(format!("本地操作 {op_type} 不存在或正在发送")))?;
    serde_json::from_str(&operation.payload)
        .map_err(|error| ClientError::Storage(format!("出站请求体损坏：{error}")))
}

fn upsert_open_operation(
    conn: &Connection,
    op_type: &str,
    object_type: &str,
    pid: &str,
    ref_pid: Option<&str>,
    payload: &str,
) -> Result<(), ClientError> {
    if let Some(existing) = db::outbound_latest_open_for(conn, op_type, pid)? {
        if !db::outbound_update_open(conn, existing.id, ref_pid, payload, &now())? {
            return Err(ClientError::Storage(
                "上一操作正在发送，请稍后重试".to_string(),
            ));
        }
    } else {
        db::outbound_enqueue(
            conn,
            &db::NewOutboundOp {
                op_type: op_type.to_string(),
                object_type: object_type.to_string(),
                temp_pid: Some(pid.to_string()),
                ref_pid: ref_pid.map(str::to_string),
                base_version: None,
                payload: payload.to_string(),
                created_at: now(),
            },
        )?;
    }
    Ok(())
}

fn enqueue_simple(
    conn: &Connection,
    op_type: &str,
    object_type: &str,
    pid: &str,
    ref_pid: Option<&str>,
    payload: Value,
) -> Result<(), ClientError> {
    db::outbound_enqueue(
        conn,
        &db::NewOutboundOp {
            op_type: op_type.to_string(),
            object_type: object_type.to_string(),
            temp_pid: Some(pid.to_string()),
            ref_pid: ref_pid.map(str::to_string),
            base_version: None,
            payload: payload.to_string(),
            created_at: now(),
        },
    )?;
    Ok(())
}

fn ensure_not_sending(conn: &Connection, pid: &str) -> Result<(), ClientError> {
    if db::outbound_list(conn)?
        .iter()
        .any(|op| op.temp_pid.as_deref() == Some(pid) && op.status == "sending")
    {
        return Err(ClientError::Storage(
            "对象正在同步，请同步完成后重试".to_string(),
        ));
    }
    Ok(())
}

fn validate_folder_parent(
    conn: &Connection,
    pid: &str,
    parent: Option<&str>,
) -> Result<(), ClientError> {
    let folders = db::mindmap_folders_list(conn)?;
    let mut current = parent;
    let mut visited = HashSet::new();
    while let Some(candidate) = current {
        if candidate == pid || !visited.insert(candidate) {
            return Err(invalid("不能把文件夹移动到它自己或其子级下"));
        }
        current = folders
            .iter()
            .find(|folder| folder.pid == candidate)
            .and_then(|folder| folder.parent_pid.as_deref());
    }
    Ok(())
}

fn folder_and_descendants(
    conn: &Connection,
    selected: &str,
) -> Result<HashSet<String>, ClientError> {
    required_folder(conn, selected)?;
    let folders = db::mindmap_folders_list(conn)?;
    let mut allowed = HashSet::from([selected.to_string()]);
    let mut changed = true;
    while changed {
        changed = false;
        for folder in &folders {
            if folder
                .parent_pid
                .as_ref()
                .map(|parent| allowed.contains(parent))
                .unwrap_or(false)
                && allowed.insert(folder.pid.clone())
            {
                changed = true;
            }
        }
    }
    Ok(allowed)
}

fn normalize_data(raw: &str) -> Result<String, SerializableError> {
    let source = if raw.trim().is_empty() { DEFAULT_DATA } else { raw };
    if source.len() > MAX_DATA_BYTES {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "思维导图数据不能超过 2MB",
        ));
    }
    let value: Value = serde_json::from_str(source).map_err(|_| {
        SerializableError::new("VALIDATION_FAILED", "思维导图数据不是合法 JSON")
    })?;
    let valid = value
        .get("root")
        .and_then(Value::as_object)
        .and_then(|root| root.get("data"))
        .and_then(Value::as_object)
        .and_then(|data| data.get("text"))
        .and_then(Value::as_str)
        .map(|text| !text.is_empty())
        .unwrap_or(false);
    if !valid {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "思维导图数据缺少 root.data.text",
        ));
    }
    Ok(value.to_string())
}

fn validate_thumbnail(thumbnail: &str) -> Result<(), SerializableError> {
    if thumbnail.is_empty() {
        return Ok(());
    }
    if !thumbnail.starts_with("data:image/") {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "缩略图必须是 data:image/ 前缀的 dataURL",
        ));
    }
    if thumbnail.len() > MAX_THUMBNAIL_BYTES {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "缩略图不能超过 512KB",
        ));
    }
    Ok(())
}

fn invalid(message: &str) -> ClientError {
    ClientError::Server {
        code: "VALIDATION_FAILED".to_string(),
        message: message.to_string(),
        fields: None,
        request_id: None,
    }
}

fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}

fn validate_title<'a>(raw: &'a str, label: &str) -> Result<&'a str, SerializableError> {
    let title = raw.trim();
    if title.is_empty() || title.chars().count() > 200 {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            format!("{label}不能为空且不能超过 200 个字符"),
        ));
    }
    Ok(title)
}

fn validate_optional_pid(raw: Option<&str>) -> Result<Option<String>, SerializableError> {
    match raw.map(str::trim).filter(|pid| !pid.is_empty()) {
        Some(pid) => {
            validate_pid(pid)?;
            Ok(Some(pid.to_string()))
        }
        None => Ok(None),
    }
}

fn validate_pid(pid: &str) -> Result<(), SerializableError> {
    let server_pid = pid.len() == 26 && pid.chars().all(|c| c.is_ascii_alphanumeric());
    let temp_pid = pid.starts_with("t_")
        && pid.len() == 28
        && pid[2..].chars().all(|c| c.is_ascii_alphanumeric());
    if server_pid || temp_pid {
        return Ok(());
    }
    Err(SerializableError::new("VALIDATION_FAILED", "对象标识无效"))
}

#[cfg(test)]
mod tests {
    use super::{decode_export_data_url, is_uncategorized};

    #[test]
    fn unclassified_accepts_null_and_empty_folder_pid() {
        assert!(is_uncategorized(None));
        assert!(is_uncategorized(Some("")));
        assert!(!is_uncategorized(Some("folder")));
    }

    #[test]
    fn export_data_url_decodes_base64_and_percent_text() {
        assert_eq!(
            decode_export_data_url("data:text/plain;base64,Zm9vYmFy").unwrap(),
            b"foobar"
        );
        assert_eq!(
            decode_export_data_url("data:text/plain;charset=utf-8,%E4%B8%AD%E5%BF%83%0A100%25").unwrap(),
            "中心\n100%".as_bytes()
        );
    }

    #[test]
    fn export_data_url_rejects_invalid_input() {
        assert!(decode_export_data_url("https://example.com/a").is_err());
        assert!(decode_export_data_url("data:text/plain;base64,abc").is_err());
        assert!(decode_export_data_url("data:text/plain,%ZZ").is_err());
    }
}
