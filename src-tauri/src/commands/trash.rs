// 回收站 IPC：本地优先，读写本地 SQLite，写操作入出站队列由同步引擎对齐服务端

use serde::Deserialize;
use serde_json::json;
use tauri::{AppHandle, State};

use crate::api::trash::{
    TrashEmptyResult, TrashItem, TrashListResult, TrashPurgeResult, TrashRestoreResult,
};
use crate::db;
use crate::error::SerializableError;
use crate::state::AppState;

/// 回收站列表请求
#[derive(Debug, Deserialize)]
pub struct TrashListRequest {
    /// 类型过滤，支持逗号分隔多值
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub q: Option<String>,
    #[serde(default = "default_page")]
    pub page: i64,
    /// 每页条数，0 表示不分页
    #[serde(default)]
    pub page_size: i64,
}

fn default_page() -> i64 {
    1
}

fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}

/// 回收站对象请求
#[derive(Debug, Deserialize)]
pub struct TrashObjectRequest {
    pub kind: String,
    pub pid: String,
}

/// 回收站还原请求
#[derive(Debug, Deserialize)]
pub struct TrashRestoreRequest {
    pub kind: String,
    pub pid: String,
    #[serde(default)]
    pub target_notebook_pid: Option<String>,
}

/// kind 为空或 "all" 时使用的全部对象类型
const ALL_KINDS: [&str; 6] = [
    "note",
    "notebook",
    "todo",
    "folder",
    "mindmap",
    "mindmap_folder",
];

/// 获取回收站列表：唯一数据源是本地 SQLite，离线可用
#[tauri::command]
pub async fn trash_list(
    state: State<'_, AppState>,
    req: TrashListRequest,
) -> Result<TrashListResult, SerializableError> {
    if let Some(kind) = req.kind.as_deref() {
        validate_kinds(kind)?;
    }
    if req.page < 1 {
        return Err(SerializableError::new("VALIDATION_FAILED", "页码无效"));
    }
    if !(0..=200).contains(&req.page_size) {
        return Err(SerializableError::new("VALIDATION_FAILED", "每页条数无效"));
    }

    let kinds: Vec<String> = req
        .kind
        .as_deref()
        .unwrap_or_default()
        .split(',')
        .filter(|kind| !kind.is_empty() && *kind != "all")
        .map(String::from)
        .collect();
    let kinds = if kinds.is_empty() {
        ALL_KINDS.iter().map(|kind| (*kind).to_string()).collect()
    } else {
        kinds
    };

    state
        .sync
        .store()
        .with_connection(|conn| {
            // 保留天数：优先读本地 meta，缺失或非法时用 30 天
            let retention_days = db::meta_get(conn, "trash.retention_days")
                .ok()
                .flatten()
                .and_then(|value| value.parse::<u32>().ok())
                .unwrap_or(30);
            let (items, total) = db::trash_list_local(
                conn,
                &kinds,
                req.q.as_deref().unwrap_or(""),
                req.page,
                req.page_size,
                retention_days,
            )?;
            Ok(TrashListResult {
                retention_days,
                total,
                items: items
                    .into_iter()
                    .map(|item| TrashItem {
                        object_type: item.object_type,
                        pid: item.pid,
                        title: item.title,
                        deleted_at: item.deleted_at,
                        expires_at: item.expires_at,
                        notebook_pid: item.notebook_pid,
                    })
                    .collect(),
            })
        })
        .map_err(|error| error.to_serializable())
}

/// 还原回收站对象：先写本地，再入队同步
#[tauri::command]
pub async fn trash_restore(
    app: AppHandle,
    state: State<'_, AppState>,
    req: TrashRestoreRequest,
) -> Result<TrashRestoreResult, SerializableError> {
    validate_kind(&req.kind)?;
    validate_pid(&req.pid)?;
    if let Some(pid) = &req.target_notebook_pid {
        validate_pid(pid)?;
    }

    let pid = state
        .sync
        .store()
        .with_connection(|conn| {
            let resolved = db::pid_map_resolve(conn, &req.pid)?;
            db::trash_restore_local(
                conn,
                &req.kind,
                &resolved,
                req.target_notebook_pid.as_deref(),
            )?;
            // 笔记还原走既有 note_restore 出站类型；其余对象用 note_restore 之外的通用还原标记
            let op_type = if req.kind == "note" {
                "note_restore".to_string()
            } else {
                "trash_restore".to_string()
            };
            db::outbound_enqueue(
                conn,
                &db::NewOutboundOp {
                    op_type,
                    object_type: req.kind.clone(),
                    temp_pid: Some(resolved.clone()),
                    ref_pid: None,
                    base_version: None,
                    payload: json!({ "kind": req.kind, "target_notebook_pid": req.target_notebook_pid }).to_string(),
                    created_at: now(),
                },
            )?;
            Ok::<String, crate::error::ClientError>(resolved)
        })
        .map_err(|error| error.to_serializable())?;
    let _ = pid;
    super::sync::wake_sync(&app);
    Ok(TrashRestoreResult { restored: true })
}

/// 彻底删除回收站对象：先写本地，再入队同步
#[tauri::command]
pub async fn trash_purge(
    app: AppHandle,
    state: State<'_, AppState>,
    req: TrashObjectRequest,
) -> Result<TrashPurgeResult, SerializableError> {
    validate_kind(&req.kind)?;
    validate_pid(&req.pid)?;

    state
        .sync
        .store()
        .with_connection(|conn| {
            let resolved = db::pid_map_resolve(conn, &req.pid)?;
            db::trash_purge_local(conn, &req.kind, &resolved)?;
            db::outbound_enqueue(
                conn,
                &db::NewOutboundOp {
                    op_type: "trash_purge".to_string(),
                    object_type: req.kind.clone(),
                    temp_pid: Some(resolved),
                    ref_pid: None,
                    base_version: None,
                    payload: json!({ "kind": req.kind }).to_string(),
                    created_at: now(),
                },
            )?;
            Ok(())
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(TrashPurgeResult { purged: true })
}

/// 清空当前账号回收站：先写本地，再入队同步
#[tauri::command]
pub async fn trash_empty(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<TrashEmptyResult, SerializableError> {
    let cleared = state
        .sync
        .store()
        .with_connection(|conn| {
            let count = db::trash_empty_local(conn)?;
            db::outbound_enqueue(
                conn,
                &db::NewOutboundOp {
                    op_type: "trash_empty".to_string(),
                    object_type: "trash".to_string(),
                    temp_pid: None,
                    ref_pid: None,
                    base_version: None,
                    payload: "{}".to_string(),
                    created_at: now(),
                },
            )?;
            Ok::<u64, crate::error::ClientError>(count)
        })
        .map_err(|error| error.to_serializable())?;
    super::sync::wake_sync(&app);
    Ok(TrashEmptyResult {
        notes_purged: cleared,
        todos_purged: 0,
        folders_purged: 0,
        mindmaps_purged: 0,
        mindmap_folders_purged: 0,
        notebooks_purged: 0,
        notebooks_skipped: 0,
    })
}

fn validate_kinds(kinds: &str) -> Result<(), SerializableError> {
    for kind in kinds.split(',') {
        validate_kind(kind)?;
    }
    Ok(())
}

fn validate_kind(kind: &str) -> Result<(), SerializableError> {
    if matches!(
        kind,
        "all" | "note" | "notebook" | "todo" | "folder" | "mindmap" | "mindmap_folder"
    ) {
        return Ok(());
    }
    Err(SerializableError::new(
        "VALIDATION_FAILED",
        "回收站对象类型无效",
    ))
}

fn validate_pid(pid: &str) -> Result<(), SerializableError> {
    if pid.len() == 26 && pid.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Ok(());
    }
    Err(SerializableError::new("VALIDATION_FAILED", "对象标识无效"))
}
