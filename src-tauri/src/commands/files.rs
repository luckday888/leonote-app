// 文件 IPC：图片、附件与头像先落 pending，经 FIFO 上传并换绑正式文件 PID

use serde::Deserialize;
use tauri::{AppHandle, State};

use crate::db::{self, FileRecord, NewOutboundOp, NewPendingUpload};
use crate::error::{ClientError, SerializableError};
use crate::files::FileMetadata;
use crate::state::AppState;
use crate::sync::outbound::new_temp_pid;

const IMAGE_MAX_BYTES: usize = 10 * 1024 * 1024;
const ATTACHMENT_MAX_BYTES: usize = 100 * 1024 * 1024;
const AVATAR_MAX_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Deserialize)]
pub struct FilePidRequest {
    pub pid: String,
}

#[derive(Debug, Deserialize)]
pub struct UploadImageRequest {
    pub file_name: String,
    pub mime: String,
    pub bytes: Vec<u8>,
    #[serde(default)]
    pub note_pid: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UploadAttachmentRequest {
    pub file_name: String,
    pub mime: String,
    pub bytes: Vec<u8>,
    pub note_pid: String,
}

#[derive(Debug, Deserialize)]
pub struct UploadAvatarRequest {
    pub file_name: String,
    pub mime: String,
    pub bytes: Vec<u8>,
}

#[derive(Debug, Deserialize)]
pub struct DownloadFileRequest {
    pub pid: String,
    pub destination: String,
}

#[derive(Debug, serde::Serialize)]
pub struct DownloadFileResult {
    pub bytes: u64,
    pub destination: String,
}

#[tauri::command]
pub fn file_url(req: FilePidRequest) -> Result<String, SerializableError> {
    crate::files::file_protocol_url(&req.pid).map_err(|e| e.to_serializable())
}

#[tauri::command]
pub async fn upload_image(
    app: AppHandle,
    state: State<'_, AppState>,
    req: UploadImageRequest,
) -> Result<FileMetadata, SerializableError> {
    if req.bytes.is_empty() {
        return Err(SerializableError::new("VALIDATION_FAILED", "图片内容为空"));
    }
    if req.bytes.len() > IMAGE_MAX_BYTES {
        return Err(SerializableError::new(
            "FILE_TOO_LARGE",
            "图片不能超过 10MB",
        ));
    }
    if !matches!(
        req.mime.as_str(),
        "image/jpeg" | "image/png" | "image/gif" | "image/webp"
    ) {
        return Err(SerializableError::new(
            "FILE_TYPE_REJECTED",
            "图片类型不被允许",
        ));
    }
    enqueue_upload(
        &app,
        &state,
        "image",
        &req.file_name,
        &req.mime,
        &req.bytes,
        req.note_pid,
    )
    .await
}

#[tauri::command]
pub async fn upload_attachment(
    app: AppHandle,
    state: State<'_, AppState>,
    req: UploadAttachmentRequest,
) -> Result<FileMetadata, SerializableError> {
    if req.bytes.is_empty() {
        return Err(SerializableError::new("VALIDATION_FAILED", "附件内容为空"));
    }
    if req.bytes.len() > ATTACHMENT_MAX_BYTES {
        return Err(SerializableError::new(
            "FILE_TOO_LARGE",
            "附件不能超过 100MB",
        ));
    }
    let mime = if req.mime.is_empty() {
        "application/octet-stream"
    } else {
        &req.mime
    };
    enqueue_upload(
        &app,
        &state,
        "attachment",
        &req.file_name,
        mime,
        &req.bytes,
        Some(req.note_pid),
    )
    .await
}

#[tauri::command]
pub async fn upload_avatar(
    app: AppHandle,
    state: State<'_, AppState>,
    req: UploadAvatarRequest,
) -> Result<FileMetadata, SerializableError> {
    if req.bytes.is_empty() || req.bytes.len() > AVATAR_MAX_BYTES {
        return Err(SerializableError::new("FILE_TOO_LARGE", "头像不能超过 2MB"));
    }
    if !matches!(
        req.mime.as_str(),
        "image/jpeg" | "image/png" | "image/gif" | "image/webp"
    ) {
        return Err(SerializableError::new(
            "FILE_TYPE_REJECTED",
            "头像图片类型不被允许",
        ));
    }
    enqueue_upload(
        &app,
        &state,
        "avatar",
        &req.file_name,
        &req.mime,
        &req.bytes,
        None,
    )
    .await
}

async fn enqueue_upload(
    app: &AppHandle,
    state: &AppState,
    kind: &str,
    file_name: &str,
    mime: &str,
    bytes: &[u8],
    note_pid: Option<String>,
) -> Result<FileMetadata, SerializableError> {
    if let Some(pid) = note_pid.as_deref() {
        crate::files::validate_pid(pid).map_err(|error| error.to_serializable())?;
    }
    let pending = crate::files::write_pending(app, file_name, bytes)
        .map_err(|error| error.to_serializable())?;
    let pid = new_temp_pid();
    let created_at = chrono::Utc::now().to_rfc3339();
    let local_path = pending.to_string_lossy().to_string();
    let operation = match kind {
        "image" => "file_upload_image",
        "attachment" => "file_upload_attachment",
        _ => "file_upload_avatar",
    };
    let result = state.sync.store().with_connection(|conn| {
        db::with_transaction(conn, |tx| {
            db::file_upsert(
                tx,
                &FileRecord {
                    pid: pid.clone(),
                    kind: kind.to_string(),
                    note_pid: note_pid.clone(),
                    original_name: file_name.to_string(),
                    mime: mime.to_string(),
                    size_bytes: bytes.len() as i64,
                    local_path: Some(local_path.clone()),
                    cached_at: Some(created_at.clone()),
                },
            )?;
            let pending_id = db::pending_upload_enqueue(
                tx,
                &NewPendingUpload {
                    kind: kind.to_string(),
                    note_temp_pid: note_pid.clone(),
                    local_path: local_path.clone(),
                    original_name: file_name.to_string(),
                    mime: mime.to_string(),
                    created_at: created_at.clone(),
                },
            )?;
            db::pending_upload_bind_file(tx, pending_id, &pid)?;
            db::outbound_enqueue(
                tx,
                &NewOutboundOp {
                    op_type: operation.to_string(),
                    object_type: "file".to_string(),
                    temp_pid: Some(pid.clone()),
                    ref_pid: note_pid.clone(),
                    base_version: None,
                    payload: serde_json::json!({
                        "pending_id": pending_id,
                        "local_path": local_path,
                        "original_name": file_name,
                        "mime": mime,
                        "note_pid": note_pid,
                    })
                    .to_string(),
                    created_at: created_at.clone(),
                },
            )?;
            Ok(())
        })
    });
    if let Err(error) = result {
        let _ = std::fs::remove_file(&pending);
        return Err(error.to_serializable());
    }
    super::sync::wake_sync(app);
    Ok(FileMetadata {
        url: crate::files::file_protocol_url(&pid).map_err(|error| error.to_serializable())?,
        pid,
        kind: kind.to_string(),
        original_name: file_name.to_string(),
        mime: mime.to_string(),
        size_bytes: bytes.len() as u64,
        width_px: None,
        height_px: None,
        note_pid,
    })
}

#[tauri::command]
pub async fn download_file(
    state: State<'_, AppState>,
    req: DownloadFileRequest,
) -> Result<DownloadFileResult, SerializableError> {
    crate::files::validate_pid(&req.pid).map_err(|e| e.to_serializable())?;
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
    let local = state
        .sync
        .store()
        .with_connection(|conn| {
            let pid = db::pid_map_resolve(conn, &req.pid)?;
            Ok(db::file_get(conn, &pid)?.and_then(|file| file.local_path))
        })
        .map_err(|error| error.to_serializable())?;
    let bytes = if let Some(path) = local.filter(|path| std::path::Path::new(path).is_file()) {
        std::fs::copy(&path, &destination)
            .map_err(|error| ClientError::Storage(error.to_string()).to_serializable())?
    } else {
        let pid = state
            .sync
            .store()
            .with_connection(|conn| db::pid_map_resolve(conn, &req.pid))
            .map_err(|error| error.to_serializable())?;
        state
            .api
            .download_to_file(&format!("/files/{pid}?download=1"), &destination)
            .await
            .map_err(|e| e.to_serializable())?
    };
    Ok(DownloadFileResult {
        bytes,
        destination: req.destination,
    })
}
