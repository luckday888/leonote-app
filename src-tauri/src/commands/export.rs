// 导出 IPC：格式、来源与保存路径校验

use serde::Deserialize;
use tauri::State;

use crate::api::export::ExportTask;
use crate::error::SerializableError;
use crate::state::AppState;

/// 单篇导出请求
#[derive(Debug, Deserialize)]
pub struct ExportSingleRequest {
    pub pid: String,
    pub format: String,
    pub destination: String,
}

/// 批量导出请求
#[derive(Debug, Deserialize)]
pub struct ExportBatchRequest {
    #[serde(default)]
    pub notebook_pid: Option<String>,
    #[serde(default)]
    pub note_pids: Vec<String>,
    pub format: String,
    pub destination: String,
}

/// 后台任务下载请求
#[derive(Debug, Deserialize)]
pub struct ExportTaskRequest {
    pub task_id: String,
    #[serde(default)]
    pub destination: Option<String>,
}

/// 单篇或直接 ZIP 下载结果
#[derive(Debug, serde::Serialize)]
pub struct ExportFileResult {
    pub bytes: u64,
    pub destination: String,
}

/// 批量导出可能直接完成或返回后台任务
#[derive(Debug, serde::Serialize)]
pub struct ExportBatchResult {
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<ExportFileResult>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task: Option<ExportTask>,
}

/// 导出单篇笔记
#[tauri::command]
pub async fn export_notes(
    state: State<'_, AppState>,
    req: ExportSingleRequest,
) -> Result<ExportFileResult, SerializableError> {
    crate::files::validate_pid(&req.pid).map_err(|e| e.to_serializable())?;
    validate_format(&req.format)?;
    let destination = validate_destination(&req.destination)?;
    let bytes = state
        .api
        .export_single(&req.pid, &req.format, &destination)
        .await
        .map_err(|e| e.to_serializable())?;
    Ok(ExportFileResult {
        bytes,
        destination: req.destination,
    })
}

/// 启动批量导出
#[tauri::command]
pub async fn export_batch_start(
    state: State<'_, AppState>,
    req: ExportBatchRequest,
) -> Result<ExportBatchResult, SerializableError> {
    validate_format(&req.format)?;
    if req.notebook_pid.is_none() && req.note_pids.is_empty() {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "请选择导出范围",
        ));
    }
    if let Some(pid) = &req.notebook_pid {
        crate::files::validate_pid(pid).map_err(|e| e.to_serializable())?;
    }
    for pid in &req.note_pids {
        crate::files::validate_pid(pid).map_err(|e| e.to_serializable())?;
    }
    let destination = validate_destination(&req.destination)?;
    let task = state
        .api
        .export_batch(
            req.notebook_pid.as_deref(),
            &req.note_pids,
            &req.format,
            &destination,
        )
        .await
        .map_err(|e| e.to_serializable())?;
    Ok(match task {
        Some(task) => ExportBatchResult {
            kind: "task".to_string(),
            file: None,
            task: Some(task),
        },
        None => ExportBatchResult {
            kind: "file".to_string(),
            file: Some(ExportFileResult {
                bytes: 0,
                destination: req.destination,
            }),
            task: None,
        },
    })
}

/// 查询后台导出任务
#[tauri::command]
pub async fn export_tasks_get(
    state: State<'_, AppState>,
    req: ExportTaskRequest,
) -> Result<ExportTask, SerializableError> {
    validate_task_id(&req.task_id)?;
    state
        .api
        .export_task_get(&req.task_id)
        .await
        .map_err(|e| e.to_serializable())
}

/// 下载已完成后台任务
#[tauri::command]
pub async fn export_tasks_download(
    state: State<'_, AppState>,
    req: ExportTaskRequest,
) -> Result<ExportFileResult, SerializableError> {
    validate_task_id(&req.task_id)?;
    let destination = validate_destination(req.destination.as_deref().unwrap_or(""))?;
    let bytes = state
        .api
        .export_task_download(&req.task_id, &destination)
        .await
        .map_err(|e| e.to_serializable())?;
    Ok(ExportFileResult {
        bytes,
        destination: req.destination.unwrap_or_default(),
    })
}

fn validate_format(format: &str) -> Result<(), SerializableError> {
    if matches!(format, "markdown" | "html" | "pdf") {
        return Ok(());
    }
    Err(SerializableError::new("VALIDATION_FAILED", "导出格式无效"))
}

fn validate_destination(raw: &str) -> Result<std::path::PathBuf, SerializableError> {
    if raw.trim().is_empty() {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "保存路径不能为空",
        ));
    }
    Ok(std::path::PathBuf::from(raw))
}

fn validate_task_id(task_id: &str) -> Result<(), SerializableError> {
    if !task_id.is_empty()
        && task_id.len() <= 80
        && task_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Ok(());
    }
    Err(SerializableError::new(
        "VALIDATION_FAILED",
        "导出任务标识无效",
    ))
}
