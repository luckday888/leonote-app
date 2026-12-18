// 离线同步、冲突中心与本地全文搜索 IPC

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::db;
use crate::error::{ClientError, SerializableError};
use crate::state::AppState;
use crate::sync::outbound;
use crate::sync::{SyncError, SyncState};

#[derive(Debug, Clone, Serialize)]
pub struct SyncStatus {
    pub state: String,
    pub last_sync_at: Option<String>,
    pub pending_outbound: i64,
    pub last_error: Option<String>,
    /// 未处理的冲突留档条数；只作为冲突入口的角标数量，不影响同步状态本身
    pub conflict_count: i64,
}

#[derive(Debug, Serialize)]
pub struct ConflictView {
    pub id: i64,
    pub note_pid: String,
    pub note_title: Option<String>,
    pub server_version: i64,
    pub server_content: Option<String>,
    pub local_content: String,
    pub state: String,
    pub created_at: String,
    /// 冲突副本笔记标题：告诉用户「我的内容存到哪里去了」
    pub copy_title: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ConflictResolveResult {
    pub id: i64,
    pub state: String,
}

#[derive(Debug, Deserialize)]
pub struct ConflictResolveRequest {
    pub id: i64,
    pub resolution: String,
}

#[derive(Debug, Deserialize)]
pub struct SyncSetAutoRequest {
    pub auto_sync_enabled: bool,
    pub auto_sync_interval_seconds: i64,
}

#[derive(Debug, Deserialize)]
pub struct SearchLocalRequest {
    pub query: String,
    #[serde(default = "default_search_type")]
    pub search_type: String,
    #[serde(default)]
    pub limit: Option<usize>,
}

fn default_search_type() -> String {
    "all".to_string()
}

#[derive(Debug, Serialize)]
pub struct LocalNoteSearchResult {
    pub pid: String,
    pub title: String,
    pub snippet: String,
    pub notebook_pid: String,
    pub updated_at: String,
}

#[derive(Debug, Serialize)]
pub struct LocalMindmapSearchResult {
    pub pid: String,
    pub title: String,
    pub snippet: String,
    pub updated_at: String,
}

#[derive(Debug, Serialize)]
pub struct LocalTodoSearchResult {
    pub pid: String,
    pub title: String,
    pub snippet: String,
    pub done: bool,
    pub updated_at: String,
}

#[derive(Debug, Serialize)]
pub struct LocalTagSearchResult {
    pub pid: String,
    pub name: String,
    pub usage_count: i64,
}

#[derive(Debug, Serialize)]
pub struct LocalSearchResult {
    pub notes: Vec<LocalNoteSearchResult>,
    pub mindmaps: Vec<LocalMindmapSearchResult>,
    pub todos: Vec<LocalTodoSearchResult>,
    pub tags: Vec<LocalTagSearchResult>,
}

#[tauri::command]
pub async fn sync_status(state: State<'_, AppState>) -> Result<SyncStatus, SerializableError> {
    read_status(&state).await
}

#[tauri::command]
pub async fn sync_now(app: AppHandle) -> Result<SyncStatus, SerializableError> {
    run_sync(&app).await
}

// 自动同步的本地设置键与默认值：默认关闭自动同步，间隔默认 300 秒。
const AUTO_SYNC_ENABLED_KEY: &str = "sync.auto_enabled";
const AUTO_SYNC_INTERVAL_KEY: &str = "sync.auto_interval_seconds";
const AUTO_SYNC_DEFAULT_INTERVAL: i64 = 300;

/// 同步设置：是否开启自动同步，以及自动同步间隔（秒）。默认关闭。
#[derive(Debug, Clone, Serialize)]
pub struct SyncSettings {
    pub auto_sync_enabled: bool,
    pub auto_sync_interval_seconds: i64,
}

/// 读取本地同步设置；缺省时为默认值（关闭自动同步）。
#[tauri::command]
pub async fn sync_get_settings(state: State<'_, AppState>) -> Result<SyncSettings, SerializableError> {
    read_sync_settings(&state).await
}

/// 更新自动同步设置并持久化到本地 meta。
#[tauri::command]
pub async fn sync_set_auto(
    state: State<'_, AppState>,
    req: SyncSetAutoRequest,
) -> Result<SyncSettings, SerializableError> {
    let interval = req.auto_sync_interval_seconds.clamp(30, 86_400);
    state
        .sync
        .store()
        .with_connection(|conn| {
            crate::db::meta_set(
                conn,
                AUTO_SYNC_ENABLED_KEY,
                if req.auto_sync_enabled { "true" } else { "false" },
            )?;
            crate::db::meta_set(conn, AUTO_SYNC_INTERVAL_KEY, &interval.to_string())
        })
        .map_err(|error| error.to_serializable())?;
    read_sync_settings(&state).await
}

pub async fn read_sync_settings(state: &AppState) -> Result<SyncSettings, SerializableError> {
    let (enabled, interval) = state
        .sync
        .store()
        .with_connection(|conn| {
            Ok((
                crate::db::meta_get(conn, AUTO_SYNC_ENABLED_KEY)?,
                crate::db::meta_get(conn, AUTO_SYNC_INTERVAL_KEY)?,
            ))
        })
        .map_err(|error| error.to_serializable())?;
    Ok(SyncSettings {
        auto_sync_enabled: enabled.as_deref().map_or(false, |v| v != "false" && v != "0"),
        auto_sync_interval_seconds: interval
            .and_then(|v| v.parse::<i64>().ok())
            .unwrap_or(AUTO_SYNC_DEFAULT_INTERVAL),
    })
}

/// 本地写操作后的自动同步入口。
///
/// 产品策略改为「本地优先」：本地写操作只落库与入出站队列，不主动上传。
/// 同步仅在下述时机触发：打开应用登录后一次、用户手动点顶栏同步、
/// 以及用户在设置中开启自动同步并配置间隔后由主控定时器触发。
/// 因此此处不再唤醒同步，保留函数签名以免改动全部调用点。
pub fn wake_sync(_app: &AppHandle) {}

/// 手动同步和后台调度共用的单轮入口；离线是状态而不是需要打断用户的 IPC 异常
pub async fn run_sync(app: &AppHandle) -> Result<SyncStatus, SerializableError> {
    let state = app.state::<AppState>();
    emit_status(app, read_status(&state).await?).ok();
    let uploads_before = state
        .sync
        .store()
        .with_connection(|conn| Ok(db::pending_uploads_list_retryable(conn)?.len()))
        .map_err(|error: ClientError| error.to_serializable())?;

    let result = state.sync.sync_once().await;
    match result {
        Ok(report) => {
            let now = chrono::Utc::now().to_rfc3339();
            state
                .sync
                .store()
                .with_connection(|conn| {
                    if report.outbound.attempted > 0 {
                        db::sync_meta_mark_push(conn, &now)?;
                    }
                    if report.outbound.failed_op.is_none() {
                        db::sync_meta_mark_success(conn, &now)?;
                    } else {
                        db::sync_meta_set_error(conn, report.outbound.last_error.as_deref())?;
                    }
                    Ok(())
                })
                .map_err(|error| error.to_serializable())?;

            let uploads_after = state
                .sync
                .store()
                .with_connection(|conn| Ok(db::pending_uploads_list_retryable(conn)?.len()))
                .map_err(|error: ClientError| error.to_serializable())?;
            if uploads_after < uploads_before {
                emit_notify(
                    app,
                    "info",
                    "附件上传完成",
                    &format!("已完成 {} 个附件上传", uploads_before - uploads_after),
                );
            }
            if report.initial_pull.applied > 0 {
                emit_notify(app, "info", "收到同步更新", "其他设备的更改已写入本地");
            }
            if report.outbound.conflicts > 0
                || report.initial_pull.skipped_dirty > 0
                || report
                    .final_pull
                    .as_ref()
                    .map_or(false, |pull| pull.skipped_dirty > 0)
            {
                emit_notify(
                    app,
                    "warning",
                    "发现同步冲突",
                    "本地修改与远端变更不一致，请在冲突中心处理",
                );
                let conflicts = state
                    .sync
                    .store()
                    .with_connection(db::conflicts_list_open)
                    .map_err(|error| error.to_serializable())?;
                for conflict in conflicts {
                    app.emit(
                        "sync://conflict",
                        serde_json::json!({
                            "conflict_id": conflict.id,
                            "note_pid": conflict.note_pid,
                        }),
                    )
                    .map_err(|error| ClientError::Storage(error.to_string()).to_serializable())?;
                }
            }
        }
        Err(error) => {
            let retryable = outbound::is_retryable(&error);
            let message = sync_error_text(&error);
            state
                .sync
                .store()
                .with_connection(|conn| db::sync_meta_set_error(conn, Some(&message)))
                .map_err(|storage| storage.to_serializable())?;
            let mut status = read_status(&state).await?;
            if retryable {
                status.state = "offline".to_string();
            } else {
                status.state = "error".to_string();
            }
            status.last_error = Some(message);
            emit_status(app, status.clone()).ok();
            return Ok(status);
        }
    }

    let status = read_status(&state).await?;
    emit_status(app, status.clone()).ok();
    app.emit(
        "sync://event",
        serde_json::json!({
            "object_type": "preference",
            "pid": "workspace",
            "change_type": "upsert",
        }),
    )
    .ok();
    Ok(status)
}

async fn read_status(state: &AppState) -> Result<SyncStatus, SerializableError> {
    let engine_state = state.sync.state().await;
    let (meta, pending, conflicts) = state
        .sync
        .store()
        .with_connection(|conn| {
            Ok((
                db::sync_meta_get(conn)?,
                db::outbound_pending_count(conn)?,
                db::conflicts_list_open(conn)?.len(),
            ))
        })
        .map_err(|error| error.to_serializable())?;
    let last_error = meta.last_error;
    let state_name = sync_state_name(engine_state, last_error.is_some());
    Ok(SyncStatus {
        state: state_name.to_string(),
        last_sync_at: meta.last_success_at,
        pending_outbound: pending,
        last_error,
        conflict_count: conflicts as i64,
    })
}

/// 同步徽标的状态名，只反映「同步本身」的状态。
///
/// 冲突留档不算同步失败：409 处理完成后原笔记已回滚到服务端版本、冲突副本已上传，
/// 内容与云端一致。若把留档条数当成错误，顶栏会同时出现「已同步」与「存在 N 条待处理冲突」，
/// 自相矛盾；冲突数量改由冲突入口的角标单独提示。
///
/// 引擎的 Conflict 只是「上一轮出过冲突」的标记，与 Idle 同义；
/// 但真的同步失败（last_error 有值）仍要显示成错误，两者不冲突。
fn sync_state_name(engine_state: SyncState, has_error: bool) -> &'static str {
    match engine_state {
        SyncState::Idle | SyncState::Conflict => {
            if has_error {
                "error"
            } else {
                "idle"
            }
        }
        SyncState::Pulling => "pulling",
        SyncState::Pushing => "pushing",
        SyncState::Offline => "offline",
    }
}

fn emit_status(app: &AppHandle, status: SyncStatus) -> Result<(), SerializableError> {
    app.emit("sync://status", status)
        .map_err(|error| ClientError::Storage(error.to_string()).to_serializable())
}

/// 向前端推送一条轻提示（右下角 toast，自动消失），替代系统原生桌面通知。
/// kind 取 success / info / warning / error，前端据此选择图标与配色。
fn emit_notify(app: &AppHandle, kind: &str, title: &str, body: &str) {
    app.emit(
        "app://notify",
        serde_json::json!({ "kind": kind, "title": title, "body": body }),
    )
    .ok();
}

fn sync_error_text(error: &SyncError) -> String {
    match error {
        SyncError::Client(ClientError::Network(_)) => {
            "网络不可达，本地修改已保留，联网后会继续同步".to_string()
        }
        SyncError::Client(error) => error.to_serializable().message,
        _ => error.to_string(),
    }
}

#[tauri::command]
pub async fn conflicts_list(
    state: State<'_, AppState>,
) -> Result<Vec<ConflictView>, SerializableError> {
    state
        .sync
        .store()
        .with_connection(|conn| {
            let conflicts = db::conflicts_list_open(conn)?;
            let mut views = Vec::with_capacity(conflicts.len());
            for conflict in conflicts {
                let copy_title = db::conflict_copy_title(conn, &conflict.created_at)?;
                views.push(ConflictView {
                    id: conflict.id,
                    note_title: db::note_get(conn, &conflict.note_pid)
                        .ok()
                        .flatten()
                        .map(|note| note.title),
                    note_pid: conflict.note_pid,
                    server_version: conflict.server_version,
                    server_content: conflict.server_content,
                    local_content: conflict.local_content,
                    state: conflict.state,
                    created_at: conflict.created_at,
                    copy_title,
                });
            }
            Ok(views)
        })
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn conflict_resolve(
    app: AppHandle,
    state: State<'_, AppState>,
    req: ConflictResolveRequest,
) -> Result<ConflictResolveResult, SerializableError> {
    if req.id <= 0 {
        return Err(SerializableError::new("VALIDATION_FAILED", "冲突标识无效"));
    }
    if !matches!(
        req.resolution.as_str(),
        "keep_copy" | "discard_local" | "copy_local"
    ) {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "冲突处理方式无效",
        ));
    }
    state
        .sync
        .store()
        .resolve_conflict(req.id, &req.resolution)
        .map_err(|error| error.to_serializable())?;
    wake_sync(&app);
    Ok(ConflictResolveResult {
        id: req.id,
        state: match req.resolution.as_str() {
            "keep_copy" => "kept_copy",
            "discard_local" => "discarded",
            _ => "copied",
        }
        .to_string(),
    })
}

#[tauri::command]
pub async fn search_local(
    state: State<'_, AppState>,
    req: SearchLocalRequest,
) -> Result<LocalSearchResult, SerializableError> {
    let query = req.query.trim();
    if query.is_empty() || query.chars().count() > 200 {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "搜索词长度必须为 1 到 200 字",
        ));
    }
    if !matches!(
        req.search_type.as_str(),
        "all" | "note" | "mindmap" | "todo" | "tag"
    ) {
        return Err(SerializableError::new("VALIDATION_FAILED", "搜索类型无效"));
    }
    let limit = req.limit.unwrap_or(50).clamp(10, 100);
    let search_type = req.search_type.as_str();

    state
        .sync
        .store()
        .with_connection(|conn| {
            let mut result = LocalSearchResult {
                notes: Vec::new(),
                mindmaps: Vec::new(),
                todos: Vec::new(),
                tags: Vec::new(),
            };

            if search_type == "all" || search_type == "note" {
                result.notes = db::notes_search_local(conn, query, None, None)?
                    .into_iter()
                    .take(limit)
                    .map(|row| LocalNoteSearchResult {
                        pid: row.pid,
                        title: row.title,
                        snippet: row.snippet,
                        notebook_pid: row.notebook_pid,
                        updated_at: row.updated_at,
                    })
                    .collect();
            }
            if search_type == "all" || search_type == "mindmap" {
                result.mindmaps = db::mindmaps_search_local(conn, query)?
                    .into_iter()
                    .take(limit)
                    .map(|row| LocalMindmapSearchResult {
                        pid: row.pid,
                        title: row.title,
                        snippet: row.snippet,
                        updated_at: row.updated_at,
                    })
                    .collect();
            }
            if search_type == "all" || search_type == "todo" {
                result.todos = db::todos_search_local(conn, query)?
                    .into_iter()
                    .take(limit)
                    .map(|row| LocalTodoSearchResult {
                        pid: row.pid,
                        title: row.title,
                        snippet: row.snippet,
                        done: row.done,
                        updated_at: row.updated_at,
                    })
                    .collect();
            }
            if search_type == "all" || search_type == "tag" {
                result.tags = db::tags_search_local(conn, query)?
                    .into_iter()
                    .take(limit)
                    .map(|row| LocalTagSearchResult {
                        pid: row.pid,
                        name: row.name,
                        usage_count: row.usage_count,
                    })
                    .collect();
            }

            Ok(result)
        })
        .map_err(|error: ClientError| error.to_serializable())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 同步徽标状态只反映同步本身：
    /// 冲突留档不等于同步失败，必须映射成 idle，
    /// 否则顶栏会同时出现「已同步」和红色错误提示，自相矛盾。
    #[test]
    fn sync_state_name_does_not_treat_conflict_as_failure() {
        assert_eq!(sync_state_name(SyncState::Idle, false), "idle");
        assert_eq!(sync_state_name(SyncState::Idle, true), "error");
        assert_eq!(sync_state_name(SyncState::Conflict, false), "idle");
        assert_eq!(sync_state_name(SyncState::Conflict, true), "error");
        assert_eq!(sync_state_name(SyncState::Offline, false), "offline");
        assert_eq!(sync_state_name(SyncState::Pulling, false), "pulling");
        assert_eq!(sync_state_name(SyncState::Pushing, false), "pushing");
    }
}
