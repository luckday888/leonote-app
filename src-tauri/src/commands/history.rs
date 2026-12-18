// 历史版本 IPC：本地优先，先读本地缓存，未命中时联网补全并写回本地

use serde::Deserialize;
use serde_json::json;
use tauri::{AppHandle, State};

use crate::api::history::{HistoryDetail, HistorySummary};
use crate::api::notes::Note;
use crate::db::{self, HistoryRow, NoteContentRecord};
use crate::error::SerializableError;
use crate::state::AppState;

/// 历史列表请求
#[derive(Debug, Deserialize)]
pub struct HistoryPidRequest {
    pub pid: String,
}

/// 历史版本请求
#[derive(Debug, Deserialize)]
pub struct HistoryVersionRequest {
    pub pid: String,
    pub version: i64,
}

fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}

fn summary_from_row(row: HistoryRow) -> HistorySummary {
    HistorySummary {
        version: row.version,
        title: row.title,
        created_by: row.created_by,
        created_at: row.created_at,
    }
}

fn detail_from_row(row: HistoryRow) -> HistoryDetail {
    HistoryDetail {
        version: row.version,
        title: row.title,
        created_by: row.created_by,
        created_at: row.created_at,
        content: row.content,
        rendered_html: row.rendered_html,
    }
}

fn row_from_summary(summary: &HistorySummary) -> HistoryRow {
    HistoryRow {
        version: summary.version,
        title: summary.title.clone(),
        created_by: summary.created_by.clone(),
        created_at: summary.created_at.clone(),
        content: None,
        rendered_html: None,
    }
}

fn row_from_detail(version: i64, detail: &HistoryDetail) -> HistoryRow {
    HistoryRow {
        version,
        title: detail.title.clone(),
        created_by: detail.created_by.clone(),
        created_at: detail.created_at.clone(),
        content: detail.content.clone(),
        rendered_html: detail.rendered_html.clone(),
    }
}

/// 获取历史版本列表：本地缓存优先，本地为空且已同步时联网补全
#[tauri::command]
pub async fn history_list(
    state: State<'_, AppState>,
    req: HistoryPidRequest,
) -> Result<Vec<HistorySummary>, SerializableError> {
    validate_pid(&req.pid)?;
    let server_pid = state
        .sync
        .store()
        .with_connection(|conn| db::pid_map_resolve(conn, &req.pid))
        .map_err(|e| e.to_serializable())?;

    // 本地缓存（含 t_ 临时 PID）直接返回，离线可用；未同步笔记不请求服务端
    let local = state
        .sync
        .store()
        .with_connection(|conn| db::history_list(conn, &server_pid))
        .map_err(|e| e.to_serializable())?;
    if server_pid.starts_with("t_") {
        return Ok(local.into_iter().map(summary_from_row).collect());
    }

    // 每次都向服务端拉取权威历史并覆盖本地缓存，避免本地旧快照挡住服务端新增的版本；
    // 拉取失败（离线等）时回落到本地缓存，保证历史面板仍可离线查看。
    let remote = match state.api.history_list(&server_pid).await {
        Ok(rows) => rows,
        Err(error) => {
            log::warn!("拉取历史摘要失败，返回本地缓存：{}", error);
            return Ok(local.into_iter().map(summary_from_row).collect());
        }
    };
    let cached = state
        .sync
        .store()
        .with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let versions: Vec<i64> = remote.iter().map(|summary| summary.version).collect();
                db::history_delete_missing(tx, &server_pid, &versions)?;
                for summary in &remote {
                    db::history_upsert(tx, &server_pid, &row_from_summary(summary))?;
                }
                Ok(())
            })
        })
        .is_ok();
    if !cached {
        return Ok(remote);
    }
    let local = state
        .sync
        .store()
        .with_connection(|conn| db::history_list(conn, &server_pid))
        .map_err(|e| e.to_serializable())?;
    Ok(local.into_iter().map(summary_from_row).collect())
}

/// 查看历史版本完整内容：本地缓存优先，缺正文时联网补齐
#[tauri::command]
pub async fn history_get(
    state: State<'_, AppState>,
    req: HistoryVersionRequest,
) -> Result<HistoryDetail, SerializableError> {
    validate(&req)?;
    let server_pid = state
        .sync
        .store()
        .with_connection(|conn| db::pid_map_resolve(conn, &req.pid))
        .map_err(|e| e.to_serializable())?;

    let local = state
        .sync
        .store()
        .with_connection(|conn| db::history_get(conn, &server_pid, req.version))
        .map_err(|e| e.to_serializable())?;
    if let Some(row) = local
        .as_ref()
        .filter(|row| row.content.is_some() || row.rendered_html.is_some())
    {
        return Ok(detail_from_row(row.clone()));
    }
    if server_pid.starts_with("t_") {
        return local
            .map(detail_from_row)
            .ok_or_else(|| SerializableError::new("NOT_FOUND", "历史版本不存在"));
    }

    let detail = state
        .api
        .history_get(&server_pid, req.version)
        .await
        .map_err(|e| e.to_serializable())?;
    state
        .sync
        .store()
        .with_connection(|conn| db::history_upsert(conn, &server_pid, &row_from_detail(req.version, &detail)))
        .ok();
    Ok(detail)
}

/// 回滚到历史版本：先写本地，再入队同步，服务端确认后写回本地
#[tauri::command]
pub async fn history_rollback(
    app: AppHandle,
    state: State<'_, AppState>,
    req: HistoryVersionRequest,
) -> Result<Note, SerializableError> {
    validate(&req)?;
    let server_pid = state
        .sync
        .store()
        .with_connection(|conn| db::pid_map_resolve(conn, &req.pid))
        .map_err(|e| e.to_serializable())?;

    // 本地优先：目标版本正文存在即可立即落到本地编辑器
    let local_row = state
        .sync
        .store()
        .with_connection(|conn| db::history_get(conn, &server_pid, req.version))
        .map_err(|e| e.to_serializable())?;
    if let Some(row) = local_row {
        if let Some(content) = row.content.clone() {
            state
                .sync
                .store()
                .with_connection(|conn| {
                    db::with_transaction(conn, |tx| {
                        if let Some(mut note) = db::note_get(tx, &req.pid)? {
                            note.title = row.title.clone();
                            note.content_state = "dirty".to_string();
                            note.updated_at = now();
                            db::note_upsert(tx, &note)?;
                            let saved_at = now();
                            db::note_content_upsert(
                                tx,
                                &NoteContentRecord {
                                    note_pid: req.pid.clone(),
                                    content,
                                    rendered_html: row.rendered_html.clone(),
                                    fetched_version: None,
                                    updated_at: saved_at,
                                },
                            )?;
                        }
                        Ok(())
                    })
                })
                .map_err(|e| e.to_serializable())?;
        }
    }

    // 入队回滚操作，离线也能排队等待同步
    state
        .sync
        .store()
        .with_connection(|conn| {
            db::outbound_enqueue(
                conn,
                &db::NewOutboundOp {
                    op_type: "history_rollback".to_string(),
                    object_type: "note".to_string(),
                    temp_pid: Some(server_pid.clone()),
                    ref_pid: None,
                    base_version: None,
                    payload: json!({ "version": req.version }).to_string(),
                    created_at: now(),
                },
            )
        })
        .map_err(|e| e.to_serializable())?;
    super::sync::wake_sync(&app);

    // 服务端可达时用权威结果写回本地并刷新历史缓存
    match state.api.history_rollback(&server_pid, req.version).await {
        Ok(note) => {
            state
                .sync
                .store()
                .with_connection(|conn| {
                    db::history_clear(conn, &server_pid)?;
                    Ok::<(), crate::error::ClientError>(())
                })
                .ok();
            Ok(note)
        }
        Err(error) => {
            // 本地回滚已完成，服务端失败不向用户报错（由后台队列重试）
            log::warn!("服务端历史回滚失败，本地已回滚并排队重试：{}", error);
            state
                .sync
                .store()
                .with_connection(|conn| db::note_get(conn, &req.pid))
                .map_err(|e| e.to_serializable())?
                .ok_or_else(|| SerializableError::new("NOT_FOUND", "笔记不存在"))
                .map(note_to_api)
        }
    }
}

fn note_to_api(record: db::NoteRecord) -> Note {
    Note {
        pid: record.pid,
        notebook_pid: record.notebook_pid,
        title: record.title,
        summary: record.summary,
        content_type: record.content_type,
        version: record.version,
        is_pinned: record.is_pinned,
        tag_pids: Vec::new(),
        created_at: record.created_at,
        updated_at: record.updated_at,
    }
}

fn validate(req: &HistoryVersionRequest) -> Result<(), SerializableError> {
    validate_pid(&req.pid)?;
    if req.version < 1 {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "历史版本号无效",
        ));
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
    Err(SerializableError::new("VALIDATION_FAILED", "笔记标识无效"))
}
