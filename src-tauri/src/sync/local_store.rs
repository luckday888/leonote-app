// 同步 store trait 的 SQLite 生产实现
// 网络算法只依赖 sync::store；本文件负责把快照、队列状态与 seq 原子落入本地库

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use chrono::{Duration, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;

use crate::db::{self, *};
use crate::error::ClientError;

use super::api::{
    BootstrapPage, MindmapSnapshot, NoteContentSnapshot, NoteMetaSnapshot, NoteSnapshot,
    NotebookSnapshot, ObjectType, ReconciliationData, TodoFolderSnapshot, TodoSnapshot,
};
use super::store::*;

/// 可克隆的本地仓储；克隆只共享同一连接锁，不会打开第二条 SQLite 连接
#[derive(Clone)]
pub struct LocalStore {
    conn: Arc<Mutex<Connection>>,
}

impl LocalStore {
    pub fn new(conn: Connection) -> Self {
        Self {
            conn: Arc::new(Mutex::new(conn)),
        }
    }

    /// 本地命令复用同一连接；锁中毒只表示此前线程 panic，不能继续假定事务状态安全
    pub fn connection(&self) -> Result<MutexGuard<'_, Connection>, ClientError> {
        self.conn
            .lock()
            .map_err(|_| ClientError::Storage("本地数据库连接锁已失效".to_string()))
    }

    pub fn with_connection<T>(
        &self,
        operation: impl FnOnce(&Connection) -> Result<T, ClientError>,
    ) -> Result<T, ClientError> {
        let conn = self.connection()?;
        operation(&conn)
    }

    /// 换账号或换服务器时清空所有用户数据与同步水位，保留迁移版本
    pub fn clear_account_data(&self) -> Result<(), ClientError> {
        self.with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                for table in [
                    "notes_fts",
                    "note_contents",
                    "note_tags",
                    "notes",
                    "notebooks",
                    "tags",
                    "files",
                    "pending_uploads",
                    "outbound_ops",
                    "pid_map",
                    "conflicts",
                    "todos",
                    "todo_folders",
                    "mindmaps",
                    "mindmap_folders",
                    "mindmap_attachments",
                    "preferences_cache",
                    "received_shares",
                    "users",
                    "meta",
                ] {
                    tx.execute(&format!("DELETE FROM {table}"), [])
                        .map_err(storage)?;
                }
                sync_meta_reset(tx)?;
                Ok(())
            })
        })
    }

    /// 冲突中心处理：保留副本只解除原冲突 op；放弃本地同时删除尚未上传的副本
    pub fn resolve_conflict(&self, id: i64, resolution: &str) -> Result<(), ClientError> {
        if !matches!(resolution, "keep_copy" | "discard_local" | "copy_local") {
            return Err(ClientError::Storage("冲突处理方式无效".to_string()));
        }
        self.with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let conflict = conflict_get(tx, id)?
                    .ok_or_else(|| ClientError::Storage("冲突记录不存在".to_string()))?;
                if !matches!(conflict.state.as_str(), "open" | "inbound_skipped") {
                    return Err(ClientError::Storage("冲突已经处理".to_string()));
                }
                // inbound_skipped 的本地笔记仍是 dirty 且没有冲突副本，
                // 409 专用的副本清理与冲突 op 清理不适用，只更新留档状态。
                if conflict.state == "inbound_skipped" {
                    conflict_set_state(tx, id, "kept_copy")?;
                    return Ok(());
                }
                if resolution == "discard_local" {
                    let copy = tx
                        .query_row(
                            "SELECT pid, server_pid FROM notes
                             WHERE is_conflict_copy = 1 AND created_at = ?1
                             ORDER BY pid LIMIT 1",
                            [&conflict.created_at],
                            |row| {
                                Ok((
                                    row.get::<_, String>(0)?,
                                    row.get::<_, Option<String>>(1)?,
                                ))
                            },
                        )
                        .optional()
                        .map_err(storage)?;
                    if let Some((copy_pid, server_pid)) = copy {
                        tx.execute(
                            "DELETE FROM outbound_ops WHERE temp_pid = ?1",
                            [&copy_pid],
                        )
                        .map_err(storage)?;
                        if server_pid.is_some() {
                            // 副本可能已经自动上传；放弃本地也必须删除服务端副本
                            tx.execute(
                                "UPDATE notes SET is_deleted = 1, deleted_at = ?2 WHERE pid = ?1",
                                params![copy_pid, now()],
                            )
                            .map_err(storage)?;
                            outbound_enqueue(
                                tx,
                                &NewOutboundOp {
                                    op_type: "note_trash".to_string(),
                                    object_type: "note".to_string(),
                                    temp_pid: Some(copy_pid),
                                    ref_pid: None,
                                    base_version: None,
                                    payload: "{}".to_string(),
                                    created_at: now(),
                                },
                            )?;
                        } else {
                            delete_note_in_transaction(tx, &copy_pid)?;
                        }
                    }
                }
                // 原正文保存已被服务端版本替代，本地内容只存在于副本/留档中
                tx.execute(
                    "DELETE FROM outbound_ops
                     WHERE temp_pid = ?1 AND op_type = 'note_save_content' AND status = 'conflict'",
                    [&conflict.note_pid],
                )
                .map_err(storage)?;
                let state = match resolution {
                    "keep_copy" => "kept_copy",
                    "discard_local" => "discarded",
                    _ => "copied",
                };
                if resolution == "discard_local" {
                    conflict_delete(tx, id)?;
                } else {
                    conflict_set_state(tx, id, state)?;
                }
                Ok(())
            })
        })
    }
}

fn storage(error: rusqlite::Error) -> ClientError {
    ClientError::Storage(error.to_string())
}

fn now() -> String {
    Utc::now().to_rfc3339()
}

fn current_owner(conn: &Connection) -> String {
    meta_get(conn, "current_user_pid")
        .ok()
        .flatten()
        .unwrap_or_default()
}

fn notebook_record(conn: &Connection, snapshot: &NotebookSnapshot, dirty: bool) -> NotebookRecord {
    NotebookRecord {
        pid: snapshot.pid.clone(),
        parent_pid: snapshot.parent_pid.clone(),
        owner_pid: if snapshot.owner_pid.is_empty() {
            current_owner(conn)
        } else {
            snapshot.owner_pid.clone()
        },
        title: snapshot.title.clone(),
        sort_order: snapshot.sort_order,
        shared_role: snapshot.shared_role.clone(),
        deleted_at: snapshot.deleted_at.clone(),
        updated_at: snapshot.updated_at.clone(),
        dirty,
    }
}

fn note_record(
    conn: &Connection,
    snapshot: &NoteMetaSnapshot,
    content_state: &str,
    dirty_created: bool,
) -> NoteRecord {
    let previous = note_get(conn, &snapshot.pid).ok().flatten();
    NoteRecord {
        pid: snapshot.pid.clone(),
        server_pid: if snapshot.pid.starts_with("t_") {
            None
        } else {
            Some(snapshot.pid.clone())
        },
        notebook_pid: snapshot.notebook_pid.clone(),
        owner_pid: if snapshot.owner_pid.is_empty() {
            current_owner(conn)
        } else {
            snapshot.owner_pid.clone()
        },
        title: snapshot.title.clone(),
        summary: snapshot.summary.clone(),
        content_type: snapshot.content_type.clone(),
        version: snapshot.version,
        is_pinned: snapshot.is_pinned,
        is_deleted: snapshot.is_deleted,
        deleted_at: snapshot.deleted_at.clone(),
        content_state: content_state.to_string(),
        is_conflict_copy: previous
            .as_ref()
            .map(|note| note.is_conflict_copy)
            .unwrap_or(dirty_created),
        created_at: if snapshot.created_at.is_empty() {
            previous
                .map(|note| note.created_at)
                .unwrap_or_else(|| snapshot.updated_at.clone())
        } else {
            snapshot.created_at.clone()
        },
        updated_at: snapshot.updated_at.clone(),
    }
}

fn content_record(snapshot: &NoteContentSnapshot) -> NoteContentRecord {
    NoteContentRecord {
        note_pid: snapshot.pid.clone(),
        content: snapshot.content.clone(),
        rendered_html: snapshot.rendered_html.clone(),
        fetched_version: Some(snapshot.version),
        updated_at: snapshot.updated_at.clone(),
    }
}

fn note_has_pending_writes(conn: &Connection, pid: &str) -> Result<bool, ClientError> {
    Ok(outbound_list(conn)?
        .iter()
        .any(|op| op.temp_pid.as_deref() == Some(pid)))
}

fn note_is_dirty(conn: &Connection, pid: &str) -> Result<bool, ClientError> {
    Ok(note_get(conn, pid)?
        .map(|note| note.content_state == "dirty")
        .unwrap_or(false)
        || note_has_pending_writes(conn, pid)?)
}

/// 远端事件因本地 dirty 被跳过时留档，仅写 conflicts 供 UI 提示；
/// 不覆盖任何本地字段，与 seq 推进在同一事务内完成。
/// 幂等：同一 note_pid + server_version 的 open/inbound_skipped 已存在则跳过。
fn record_inbound_skipped(
    tx: &Connection,
    note_pid: &str,
    server_version: i64,
    server_content: Option<String>,
    event_created_at: &str,
) -> Result<(), ClientError> {
    let already = db::conflicts_list_by_note(tx, note_pid)?.iter().any(|conflict| {
        matches!(conflict.state.as_str(), "open" | "inbound_skipped")
            && conflict.server_version == server_version
    });
    if already {
        return Ok(());
    }
    let local_content = db::note_content_get(tx, note_pid)?
        .map(|content| content.content)
        .unwrap_or_default();
    let created_at = if event_created_at.is_empty() {
        now()
    } else {
        event_created_at.to_string()
    };
    let id = db::conflict_create(
        tx,
        &db::NewConflict {
            note_pid: note_pid.to_string(),
            server_version,
            server_content,
            local_content,
            created_at,
        },
    )?;
    db::conflict_set_state(tx, id, "inbound_skipped")
}

/// 外层事务内写入服务端笔记；调用前必须完成 dirty 判定
fn apply_note_snapshot(
    conn: &Connection,
    snapshot: &NoteSnapshot,
) -> Result<(), ClientError> {
    let state = if snapshot.content.is_some() {
        "cached"
    } else {
        "missing"
    };
    let note = note_record(conn, &snapshot.meta, state, false);
    let content = snapshot.content.as_ref().map(content_record);
    let text = content
        .as_ref()
        .map(|body| format!("{} {}", snapshot.meta.summary, body.content));
    note_snapshot_upsert_in_transaction(
        conn,
        &note,
        content.as_ref(),
        Some(&snapshot.meta.tag_pids),
        text.as_deref(),
    )
}

fn apply_bootstrap_note(conn: &Connection, snapshot: &NoteMetaSnapshot) -> Result<(), ClientError> {
    if note_is_dirty(conn, &snapshot.pid)? {
        return Ok(());
    }
    let state = note_get(conn, &snapshot.pid)?
        .map(|note| note.content_state)
        .filter(|state| state == "cached")
        .unwrap_or_else(|| "missing".to_string());
    let note = note_record(conn, snapshot, &state, false);
    note_snapshot_upsert_in_transaction(conn, &note, None, Some(&snapshot.tag_pids), None)
}

fn todo_folder_record(conn: &Connection, snapshot: &TodoFolderSnapshot) -> TodoFolderRecord {
    TodoFolderRecord {
        pid: snapshot.pid.clone(),
        parent_pid: snapshot.parent_pid.clone(),
        owner_pid: current_owner(conn),
        title: snapshot.title.clone(),
        sort_order: snapshot.sort_order,
        created_at: snapshot.created_at.clone(),
        updated_at: snapshot.updated_at.clone(),
        deleted_at: snapshot.deleted_at.clone(),
        dirty: false,
    }
}

fn todo_record(conn: &Connection, snapshot: &TodoSnapshot) -> TodoRecord {
    TodoRecord {
        pid: snapshot.pid.clone(),
        server_pid: Some(snapshot.pid.clone()),
        folder_pid: snapshot.folder_pid.clone(),
        owner_pid: current_owner(conn),
        title: snapshot.title.clone(),
        note: snapshot.note.clone(),
        done: snapshot.done,
        priority: snapshot.priority,
        due_at: snapshot.due_at.clone(),
        sort_order: snapshot.sort_order,
        created_at: snapshot.created_at.clone(),
        updated_at: snapshot.updated_at.clone(),
        deleted_at: snapshot.deleted_at.clone(),
        dirty: false,
    }
}

fn mindmap_record(conn: &Connection, snapshot: &MindmapSnapshot) -> MindmapRecord {
    MindmapRecord {
        pid: snapshot.pid.clone(),
        server_pid: Some(snapshot.pid.clone()),
        folder_pid: snapshot.folder_pid.clone(),
        owner_pid: current_owner(conn),
        title: snapshot.title.clone(),
        data_state: if snapshot.data.is_some() { "cached" } else { "missing" }.to_string(),
        created_at: snapshot.created_at.clone(),
        updated_at: snapshot.updated_at.clone(),
        deleted_at: snapshot.deleted_at.clone(),
        dirty: false,
    }
}

fn apply_reconciliation_in_transaction(
    conn: &Connection,
    data: &ReconciliationData,
) -> Result<(), ClientError> {
    match data {
        ReconciliationData::Tags(snapshots) => {
            let incoming: HashSet<&str> = snapshots.iter().map(|tag| tag.pid.as_str()).collect();
            for existing in tags_list(conn)? {
                if !existing.dirty && !incoming.contains(existing.pid.as_str()) {
                    conn.execute("DELETE FROM note_tags WHERE tag_pid = ?1", [&existing.pid])
                        .map_err(storage)?;
                    conn.execute("DELETE FROM tags WHERE pid = ?1", [&existing.pid])
                        .map_err(storage)?;
                }
            }
            for snapshot in snapshots {
                if tag_get(conn, &snapshot.pid)?.map(|tag| tag.dirty).unwrap_or(false) {
                    continue;
                }
                tag_upsert(
                    conn,
                    &TagRecord {
                        pid: snapshot.pid.clone(),
                        name: snapshot.name.clone(),
                        dirty: false,
                    },
                )?;
            }
        }
        ReconciliationData::TodoFolders(snapshots) => {
            let incoming: HashSet<&str> = snapshots.iter().map(|row| row.pid.as_str()).collect();
            for existing in todo_folders_list(conn)? {
                if !existing.dirty && !incoming.contains(existing.pid.as_str()) {
                    conn.execute("DELETE FROM todo_folders WHERE pid = ?1", [&existing.pid])
                        .map_err(storage)?;
                }
            }
            for snapshot in snapshots {
                if todo_folder_get(conn, &snapshot.pid)?.map(|row| row.dirty).unwrap_or(false) {
                    continue;
                }
                todo_folder_upsert(conn, &todo_folder_record(conn, snapshot))?;
            }
        }
        ReconciliationData::Todos(snapshots) => {
            let incoming: HashSet<&str> = snapshots.iter().map(|row| row.pid.as_str()).collect();
            for existing in todos_list(conn)? {
                if !existing.dirty && !incoming.contains(existing.pid.as_str()) {
                    conn.execute("DELETE FROM todos WHERE pid = ?1", [&existing.pid])
                        .map_err(storage)?;
                }
            }
            for snapshot in snapshots {
                if todo_get(conn, &snapshot.pid)?.map(|row| row.dirty).unwrap_or(false) {
                    continue;
                }
                todo_upsert(conn, &todo_record(conn, snapshot))?;
            }
        }
        ReconciliationData::MindmapFolders(snapshots) => {
            let incoming: HashSet<&str> = snapshots.iter().map(|row| row.pid.as_str()).collect();
            for existing in mindmap_folders_list(conn)? {
                if !existing.dirty && !incoming.contains(existing.pid.as_str()) {
                    conn.execute("DELETE FROM mindmap_folders WHERE pid = ?1", [&existing.pid])
                        .map_err(storage)?;
                }
            }
            for snapshot in snapshots {
                if mindmap_folder_get(conn, &snapshot.pid)?.map(|row| row.dirty).unwrap_or(false) {
                    continue;
                }
                mindmap_folder_upsert(
                    conn,
                    &MindmapFolderRecord {
                        pid: snapshot.pid.clone(),
                        parent_pid: snapshot.parent_pid.clone(),
                        owner_pid: current_owner(conn),
                        title: snapshot.title.clone(),
                        sort_order: snapshot.sort_order,
                        created_at: snapshot.created_at.clone(),
                        updated_at: snapshot.updated_at.clone(),
                        deleted_at: snapshot.deleted_at.clone(),
                        dirty: false,
                    },
                )?;
            }
        }
        ReconciliationData::Mindmaps(snapshots) => {
            for snapshot in snapshots {
                if mindmap_get(conn, &snapshot.pid)?.map(|row| row.dirty).unwrap_or(false) {
                    continue;
                }
                let record = mindmap_record(conn, snapshot);
                let content = snapshot.data.as_ref().map(|data| MindmapContentRecord {
                    mindmap_pid: snapshot.pid.clone(),
                    data: data.to_string(),
                    thumbnail: String::new(),
                    data_state: "cached".to_string(),
                    updated_at: snapshot.updated_at.clone(),
                });
                mindmap_snapshot_upsert_in_transaction(conn, &record, content.as_ref())?;
            }
        }
        ReconciliationData::Trash(items) => {
            for item in items {
                match item.object_type.as_str() {
                    "note" => {
                        if let Some(mut note) = note_get(conn, &item.pid)? {
                            if note.content_state != "dirty" && !note_has_pending_writes(conn, &item.pid)? {
                                note.is_deleted = true;
                                note.deleted_at = Some(item.deleted_at.clone());
                                note_upsert(conn, &note)?;
                            }
                        }
                    }
                    "notebook" => {
                        if let Some(mut notebook) = notebook_get(conn, &item.pid)? {
                            if !notebook.dirty {
                                notebook.deleted_at = Some(item.deleted_at.clone());
                                notebook_upsert(conn, &notebook)?;
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
    }
    Ok(())
}

impl BootstrapStore for LocalStore {
    fn bootstrap_done(&self) -> Result<bool, ClientError> {
        self.with_connection(|conn| Ok(sync_meta_get(conn)?.bootstrap_done))
    }

    fn apply_bootstrap_page(&self, page: &BootstrapPage) -> Result<(), ClientError> {
        self.with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                for snapshot in &page.notebooks {
                    if notebook_get(tx, &snapshot.pid)?.map(|row| row.dirty).unwrap_or(false) {
                        continue;
                    }
                    notebook_upsert(tx, &notebook_record(tx, snapshot, false))?;
                }
                for snapshot in &page.notes {
                    apply_bootstrap_note(tx, snapshot)?;
                }
                // bootstrap 分页只做幂等 upsert：不能按当前页 tag 集合删除本地记录，
                // 否则后续页才出现的 tag 或本地未同步 tag 会被误删。删除交给周期对账。
                for snapshot in &page.tags {
                    if tag_get(tx, &snapshot.pid)?.map(|tag| tag.dirty).unwrap_or(false) {
                        continue;
                    }
                    tag_upsert(
                        tx,
                        &TagRecord {
                            pid: snapshot.pid.clone(),
                            name: snapshot.name.clone(),
                            dirty: false,
                        },
                    )?;
                }
                if !page.preferences.is_null()
                    && !outbound_list(tx)?.iter().any(|op| {
                        matches!(op.op_type.as_str(), "preference_save" | "preferences_save")
                    })
                {
                    preferences_upsert(
                        tx,
                        &PreferencesRecord {
                            payload: page.preferences.to_string(),
                            updated_at: now(),
                        },
                    )?;
                }
                Ok(())
            })
        })
    }

    fn finish_bootstrap(&self) -> Result<(), ClientError> {
        self.with_connection(|conn| sync_meta_mark_bootstrap(conn, true, Some(&now())))
    }
}

impl InboundStore for LocalStore {
    fn last_pull_seq(&self) -> Result<i64, ClientError> {
        self.with_connection(|conn| Ok(sync_meta_get(conn)?.last_pull_seq))
    }

    fn apply_inbound(&self, apply: &InboundApply) -> Result<InboundMerge, ClientError> {
        self.with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                if apply.event.seq <= sync_meta_get(tx)?.last_pull_seq {
                    return Ok(InboundMerge::Ignored);
                }
                let mut outcome = InboundMerge::Applied;
                match &apply.snapshot {
                    InboundSnapshot::Notebook(snapshot) => {
                        if notebook_get(tx, &snapshot.pid)?.map(|row| row.dirty).unwrap_or(false) {
                            outcome = InboundMerge::SkippedDirty;
                        } else {
                            notebook_upsert(tx, &notebook_record(tx, snapshot, false))?;
                        }
                    }
                    InboundSnapshot::Note(snapshot) => {
                        if note_is_dirty(tx, &snapshot.meta.pid)? {
                            outcome = InboundMerge::SkippedDirty;
                            record_inbound_skipped(
                                tx,
                                &snapshot.meta.pid,
                                snapshot.meta.version,
                                snapshot.content.as_ref().map(|content| content.content.clone()),
                                &apply.event.created_at,
                            )?;
                        } else {
                            apply_note_snapshot(tx, snapshot)?;
                        }
                    }
                    InboundSnapshot::Preferences(value) => {
                        if outbound_list(tx)?.iter().any(|op| {
                            matches!(op.op_type.as_str(), "preference_save" | "preferences_save")
                        }) {
                            outcome = InboundMerge::SkippedDirty;
                            sync_meta_advance_pull_seq(tx, apply.event.seq, &now())?;
                            return Ok(outcome);
                        }
                        preferences_upsert(
                            tx,
                            &PreferencesRecord {
                                payload: value.to_string(),
                                updated_at: now(),
                            },
                        )?;
                    }
                    InboundSnapshot::Mindmap(snapshot) => {
                        if mindmap_get(tx, &snapshot.pid)?.map(|row| row.dirty).unwrap_or(false) {
                            outcome = InboundMerge::SkippedDirty;
                        } else {
                            let record = mindmap_record(tx, snapshot);
                            let content = snapshot.data.as_ref().map(|data| MindmapContentRecord {
                                mindmap_pid: snapshot.pid.clone(),
                                data: data.to_string(),
                                thumbnail: String::new(),
                                data_state: "cached".to_string(),
                                updated_at: snapshot.updated_at.clone(),
                            });
                            mindmap_snapshot_upsert_in_transaction(tx, &record, content.as_ref())?;
                        }
                    }
                    InboundSnapshot::Reconciliation(data) => {
                        apply_reconciliation_in_transaction(tx, data)?;
                    }
                    InboundSnapshot::Deleted { object_type, object_pid } => {
                        match object_type {
                            ObjectType::Note => {
                                if note_is_dirty(tx, object_pid)? {
                                    outcome = InboundMerge::SkippedDirty;
                                    record_inbound_skipped(tx, object_pid, 0, None, &apply.event.created_at)?;
                                } else if let Some(mut note) = note_get(tx, object_pid)? {
                                    note.is_deleted = true;
                                    note.deleted_at = Some(apply.event.created_at.clone());
                                    note_upsert(tx, &note)?;
                                }
                            }
                            ObjectType::Notebook => {
                                if notebook_get(tx, object_pid)?.map(|row| row.dirty).unwrap_or(false) {
                                    outcome = InboundMerge::SkippedDirty;
                                } else if let Some(mut notebook) = notebook_get(tx, object_pid)? {
                                    notebook.deleted_at = Some(apply.event.created_at.clone());
                                    notebook_upsert(tx, &notebook)?;
                                }
                            }
                            ObjectType::Mindmap => {
                                if let Some(mut mindmap) = mindmap_get(tx, object_pid)? {
                                    if mindmap.dirty {
                                        outcome = InboundMerge::SkippedDirty;
                                    } else {
                                        mindmap.deleted_at = Some(apply.event.created_at.clone());
                                        mindmap_upsert(tx, &mindmap)?;
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                    InboundSnapshot::Notification => {}
                }
                sync_meta_advance_pull_seq(tx, apply.event.seq, &now())?;
                Ok(outcome)
            })
        })
    }

    fn apply_reconciliation(&self, data: &ReconciliationData) -> Result<(), ClientError> {
        // Todo 文件夹使用专用对账函数，额外推进下一次周期对账时间
        if let ReconciliationData::TodoFolders(snapshots) = data {
            return self.with_connection(|conn| {
                let records = snapshots
                    .iter()
                    .map(|snapshot| todo_folder_record(conn, snapshot))
                    .collect::<Vec<_>>();
                let at = Utc::now();
                todo_folders_reconcile(
                    conn,
                    &records,
                    &at.to_rfc3339(),
                    &(at + Duration::minutes(5)).to_rfc3339(),
                )
            });
        }
        self.with_connection(|conn| {
            db::with_transaction(conn, |tx| apply_reconciliation_in_transaction(tx, data))
        })
    }
}

fn parse_outbound(record: OutboundOpRecord) -> Result<OutboundOp, ClientError> {
    let payload = serde_json::from_str(&record.payload)
        .map_err(|error| ClientError::Storage(format!("出站请求体损坏：{error}")))?;
    Ok(OutboundOp {
        id: record.id,
        op_type: record.op_type,
        object_type: ObjectType::from(record.object_type.as_str()),
        temp_pid: record.temp_pid,
        ref_pid: record.ref_pid,
        base_version: record.base_version,
        payload,
        status: serde_json::from_value(Value::String(record.status))
            .unwrap_or(OutboundStatus::Unknown),
        retries: record.retries.max(0) as u32,
        last_error: record.last_error,
        next_attempt_at: record.next_attempt_at,
        created_at: record.created_at,
    })
}

impl OutboundStore for LocalStore {
    fn recover_outbound_claims(&self) -> Result<(), ClientError> {
        self.with_connection(|conn| {
            outbound_recover_sending(conn, &now())?;
            Ok(())
        })
    }

    fn claim_next_outbound(&self, at: &str) -> Result<Option<OutboundOp>, ClientError> {
        self.with_connection(|conn| outbound_claim_next(conn, at)?.map(parse_outbound).transpose())
    }

    fn resolve_pid(&self, pid: &str) -> Result<String, ClientError> {
        self.with_connection(|conn| pid_map_resolve(conn, pid))
    }

    fn complete_outbound(&self, completion: &OutboundCompletion) -> Result<(), ClientError> {
        self.with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let mut saved_note = None;
                let mut completed_op = None;
                if let Some(op) = outbound_get(tx, completion.op_id)? {
                    if op.op_type == "note_save_content" {
                        saved_note = op.temp_pid.clone();
                    }
                    completed_op = Some((op.op_type, op.temp_pid));
                }
                if !outbound_complete(tx, completion.op_id)? {
                    return Err(ClientError::Storage("出站项不在可完成状态".to_string()));
                }
                if let Some(pid) = saved_note {
                    if let Some(mut note) = note_get(tx, &pid)? {
                        note.version = completion
                            .response
                            .get("version")
                            .and_then(Value::as_i64)
                            .unwrap_or(note.version);
                        // sending 期间可能又产生新草稿；旧响应只确认版本，不覆盖最新标题或 dirty 状态
                        note.content_state = if outbound_latest_open_for(tx, "note_save_content", &pid)?
                            .is_some()
                        {
                            "dirty"
                        } else {
                            "cached"
                        }
                        .to_string();
                        note_upsert(tx, &note)?;
                        if let Some(content) = note_content_get(tx, &pid)? {
                            let text = format!("{} {}", note.summary, content.content);
                            note_fts_replace(tx, &pid, &note.title, &text)?;
                        }
                    }
                }
                if let Some((op_type, Some(pid))) = completed_op {
                    let has_more = outbound_list(tx)?
                        .iter()
                        .any(|op| op.temp_pid.as_deref() == Some(pid.as_str()));
                    match op_type.as_str() {
                        "notebook_rename" | "notebook_move" | "notebook_delete" => {
                            if let Some(mut notebook) = notebook_get(tx, &pid)? {
                                notebook.dirty = has_more;
                                notebook_upsert(tx, &notebook)?;
                            }
                        }
                        "tag_rename" => {
                            if let Some(mut tag) = tag_get(tx, &pid)? {
                                tag.dirty = has_more;
                                tag_upsert(tx, &tag)?;
                            }
                        }
                        "todo_update" | "todo_toggle" | "todo_delete" => {
                            if let Some(mut todo) = todo_get(tx, &pid)? {
                                todo.dirty = has_more;
                                todo_upsert(tx, &todo)?;
                            }
                        }
                        "todo_folder_update" | "todo_folder_move" | "todo_folder_delete" => {
                            if let Some(mut folder) = todo_folder_get(tx, &pid)? {
                                folder.dirty = has_more;
                                todo_folder_upsert(tx, &folder)?;
                            }
                        }
                        "mindmap_save" | "mindmap_delete" => {
                            if let Some(mut mindmap) = mindmap_get(tx, &pid)? {
                                mindmap.dirty = has_more;
                                if !has_more && mindmap.data_state == "dirty" {
                                    mindmap.data_state = "cached".to_string();
                                }
                                mindmap_upsert(tx, &mindmap)?;
                                if !has_more {
                                    tx.execute(
                                        "UPDATE mindmaps SET data_state = 'cached' WHERE pid = ?1",
                                        [&pid],
                                    )
                                    .map_err(storage)?;
                                }
                            }
                        }
                        "mindmap_folder_update" | "mindmap_folder_move" | "mindmap_folder_delete" => {
                            if let Some(mut folder) = mindmap_folder_get(tx, &pid)? {
                                folder.dirty = has_more;
                                mindmap_folder_upsert(tx, &folder)?;
                            }
                        }
                        _ => {}
                    }
                }
                Ok(())
            })
        })
    }

    fn commit_created(&self, binding: &CreatedBinding, response: &Value) -> Result<(), ClientError> {
        self.with_connection(|conn| {
            let uploaded_cache = if binding.object_type == ObjectType::File {
                Some(cache_uploaded_file(conn, binding, response)?)
            } else {
                None
            };
            pid_rebind_and_complete(
                conn,
                binding.object_type.as_str(),
                &binding.temp_pid,
                &binding.real_pid,
                &binding.created_at,
                binding.op_id,
            )?;
            let has_more = outbound_list(conn)?
                .iter()
                .any(|op| op.temp_pid.as_deref() == Some(binding.real_pid.as_str()));
            match binding.object_type {
                ObjectType::Note => {
                    if let Some(mut note) = note_get(conn, &binding.real_pid)? {
                        note.version = response.get("version").and_then(Value::as_i64).unwrap_or(note.version);
                        note.content_state = if outbound_latest_open_for(conn, "note_save_content", &binding.real_pid)?
                            .is_some()
                        {
                            "dirty"
                        } else {
                            "cached"
                        }
                        .to_string();
                        note_upsert(conn, &note)?;
                    }
                }
                ObjectType::Notebook => {
                    if let Some(mut notebook) = notebook_get(conn, &binding.real_pid)? {
                        notebook.dirty = has_more;
                        notebook_upsert(conn, &notebook)?;
                    }
                }
                ObjectType::Tag => {
                    if let Some(mut tag) = tag_get(conn, &binding.real_pid)? {
                        tag.dirty = has_more;
                        tag_upsert(conn, &tag)?;
                    }
                }
                ObjectType::Todo => {
                    if let Some(mut todo) = todo_get(conn, &binding.real_pid)? {
                        todo.dirty = has_more;
                        todo_upsert(conn, &todo)?;
                    }
                }
                ObjectType::TodoFolder => {
                    if let Some(mut folder) = todo_folder_get(conn, &binding.real_pid)? {
                        folder.dirty = has_more;
                        todo_folder_upsert(conn, &folder)?;
                    }
                }
                ObjectType::Mindmap => {
                    if let Some(mut mindmap) = mindmap_get(conn, &binding.real_pid)? {
                        mindmap.dirty = has_more;
                        mindmap_upsert(conn, &mindmap)?;
                    }
                }
                ObjectType::MindmapFolder => {
                    if let Some(mut folder) = mindmap_folder_get(conn, &binding.real_pid)? {
                        folder.dirty = has_more;
                        mindmap_folder_upsert(conn, &folder)?;
                    }
                }
                ObjectType::File => {
                    if let Some(cache) = uploaded_cache {
                        apply_uploaded_file(conn, binding, response, &cache)?;
                    }
                }
                _ => {}
            }
            Ok(())
        })
    }

    fn schedule_outbound_retry(&self, update: &RetryUpdate) -> Result<(), ClientError> {
        self.with_connection(|conn| {
            outbound_mark_failed(
                conn,
                update.op_id,
                &update.last_error,
                &now(),
                Some(&update.next_attempt_at),
            )
        })
    }

    fn fail_outbound_permanent(
        &self,
        op_id: i64,
        _retries: u32,
        last_error: &str,
    ) -> Result<(), ClientError> {
        self.with_connection(|conn| outbound_mark_failed(conn, op_id, last_error, &now(), None))
    }
}

fn cache_uploaded_file(
    conn: &Connection,
    binding: &CreatedBinding,
    response: &Value,
) -> Result<PathBuf, ClientError> {
    let file = file_get(conn, &binding.temp_pid)?
        .ok_or_else(|| ClientError::Storage("待上传文件元数据不存在".to_string()))?;
    let source = file
        .local_path
        .map(PathBuf::from)
        .filter(|path| path.is_file())
        .ok_or_else(|| ClientError::Storage("待上传文件本体不存在".to_string()))?;
    let pending_dir = source
        .parent()
        .ok_or_else(|| ClientError::Storage("待上传文件路径无效".to_string()))?;
    let app_dir = pending_dir
        .parent()
        .ok_or_else(|| ClientError::Storage("应用数据目录无效".to_string()))?;
    let cache_dir = app_dir.join("cache/files");
    std::fs::create_dir_all(&cache_dir).map_err(|error| ClientError::Storage(error.to_string()))?;
    let destination = cache_dir.join(format!("{}.bin", binding.real_pid));
    std::fs::copy(&source, &destination).map_err(|error| ClientError::Storage(error.to_string()))?;
    let metadata = serde_json::json!({
        "pid": binding.real_pid,
        "kind": response.get("kind").and_then(Value::as_str).unwrap_or(&file.kind),
        "original_name": file.original_name,
        "url": format!("/api/v1/files/{}", binding.real_pid),
        "mime": file.mime,
        "size_bytes": file.size_bytes,
        "note_pid": file.note_pid,
    });
    let bytes = serde_json::to_vec(&metadata)
        .map_err(|error| ClientError::Storage(error.to_string()))?;
    std::fs::write(cache_dir.join(format!("{}.json", binding.real_pid)), bytes)
        .map_err(|error| ClientError::Storage(error.to_string()))?;
    Ok(destination)
}

fn apply_uploaded_file(
    conn: &Connection,
    binding: &CreatedBinding,
    response: &Value,
    cache_path: &Path,
) -> Result<(), ClientError> {
    db::with_transaction(conn, |tx| {
        let previous = file_get(tx, &binding.real_pid)?
            .ok_or_else(|| ClientError::Storage("上传换绑后的文件元数据不存在".to_string()))?;
        file_upsert(
            tx,
            &FileRecord {
                pid: binding.real_pid.clone(),
                kind: response
                    .get("kind")
                    .and_then(Value::as_str)
                    .unwrap_or(&previous.kind)
                    .to_string(),
                note_pid: previous.note_pid,
                original_name: response
                    .get("original_name")
                    .and_then(Value::as_str)
                    .unwrap_or(&previous.original_name)
                    .to_string(),
                mime: response
                    .get("mime")
                    .and_then(Value::as_str)
                    .unwrap_or(&previous.mime)
                    .to_string(),
                size_bytes: response
                    .get("size_bytes")
                    .and_then(Value::as_i64)
                    .unwrap_or(previous.size_bytes),
                local_path: Some(cache_path.to_string_lossy().to_string()),
                cached_at: Some(now()),
            },
        )?;

        let old_local = format!("leonote-file:///{}", binding.temp_pid);
        let old_server = format!("/api/v1/files/{}", binding.temp_pid);
        let new_local = format!("leonote-file:///{}", binding.real_pid);
        let new_server = format!("/api/v1/files/{}", binding.real_pid);
        let mut statement = tx
            .prepare(
                "SELECT DISTINCT note_pid FROM note_contents
                 WHERE instr(content, ?1) > 0 OR instr(content, ?2) > 0",
            )
            .map_err(storage)?;
        let affected = statement
            .query_map(params![old_local, old_server], |row| row.get::<_, String>(0))
            .map_err(storage)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(storage)?;
        drop(statement);

        tx.execute(
            "UPDATE note_contents
             SET content = replace(replace(content, ?1, ?3), ?2, ?3)
             WHERE instr(content, ?1) > 0 OR instr(content, ?2) > 0",
            params![old_local, old_server, new_local],
        )
        .map_err(storage)?;
        tx.execute(
            "UPDATE outbound_ops
             SET payload = replace(replace(payload, ?1, ?3), ?2, ?3)
             WHERE instr(payload, ?1) > 0 OR instr(payload, ?2) > 0",
            params![old_local, old_server, new_server],
        )
        .map_err(storage)?;

        for note_pid in affected {
            let mut note = note_get(tx, &note_pid)?
                .ok_or_else(|| ClientError::Storage("附件所属笔记不存在".to_string()))?;
            let content = note_content_get(tx, &note_pid)?
                .ok_or_else(|| ClientError::Storage("附件所属笔记正文不存在".to_string()))?;
            note.content_state = "dirty".to_string();
            note.updated_at = now();
            let has_pending_save = outbound_latest_open_for(tx, "note_save_content", &note_pid)?
                .is_some()
                || outbound_latest_open_for(tx, "note_create", &note_pid)?.is_some();
            if has_pending_save {
                note_upsert(tx, &note)?;
                note_fts_replace(tx, &note_pid, &note.title, &content.content)?;
            } else {
                let op = NewOutboundOp {
                    op_type: "note_save_content".to_string(),
                    object_type: "note".to_string(),
                    temp_pid: Some(note_pid.clone()),
                    ref_pid: None,
                    base_version: Some(note.version),
                    payload: serde_json::json!({
                        "title": note.title.clone(),
                        "content": crate::files::files_to_server(&content.content),
                        "content_type": note.content_type.clone(),
                    })
                    .to_string(),
                    created_at: now(),
                };
                note_save_with_outbound_in_transaction(tx, &note, &content, &content.content, &op)?;
            }
        }
        if let Some(pending_id) = tx
            .query_row(
                "SELECT id FROM pending_uploads WHERE file_pid = ?1 ORDER BY id LIMIT 1",
                [&binding.real_pid],
                |row| row.get::<_, i64>(0),
            )
            .optional()
            .map_err(storage)?
        {
            pending_upload_mark_uploaded(tx, pending_id, &binding.real_pid, &now())?;
        }
        Ok(())
    })
}

fn delete_note_in_transaction(conn: &Connection, pid: &str) -> Result<(), ClientError> {
    for sql in [
        "DELETE FROM notes_fts WHERE note_pid = ?1",
        "DELETE FROM note_contents WHERE note_pid = ?1",
        "DELETE FROM note_tags WHERE note_pid = ?1",
        "DELETE FROM pending_uploads WHERE note_temp_pid = ?1",
        "DELETE FROM files WHERE note_pid = ?1",
        "DELETE FROM notes WHERE pid = ?1",
    ] {
        conn.execute(sql, [pid]).map_err(storage)?;
    }
    Ok(())
}

impl ConflictStore for LocalStore {
    fn apply_note_conflict(&self, draft: &ConflictDraft) -> Result<super::store::ConflictRecord, ClientError> {
        self.with_connection(|conn| {
            db::with_transaction(conn, |tx| {
                let local_note = note_get(tx, &draft.note_pid)?
                    .ok_or_else(|| ClientError::Storage("冲突笔记不存在".to_string()))?;
                let local_content = note_content_get(tx, &draft.note_pid)?
                    .map(|content| content.content)
                    .unwrap_or_default();
                conflict_create(
                    tx,
                    &NewConflict {
                        note_pid: draft.note_pid.clone(),
                        server_version: draft.server.meta.version,
                        server_content: draft
                            .server
                            .content
                            .as_ref()
                            .map(|content| content.content.clone()),
                        local_content: local_content.clone(),
                        created_at: draft.created_at.clone(),
                    },
                )?;

                // 原笔记恢复服务端事实，本地最新内容完整迁入临时副本
                apply_note_snapshot(tx, &draft.server)?;
                if let Some(mut restored) = note_get(tx, &draft.note_pid)? {
                    restored.content_state = "cached".to_string();
                    note_upsert(tx, &restored)?;
                }
                tx.execute(
                    "DELETE FROM outbound_ops WHERE temp_pid = ?1 AND id != ?2",
                    params![draft.note_pid, draft.op_id],
                )
                .map_err(storage)?;

                let copy_note = NoteRecord {
                    pid: draft.copy_temp_pid.clone(),
                    server_pid: None,
                    notebook_pid: local_note.notebook_pid.clone(),
                    owner_pid: local_note.owner_pid.clone(),
                    title: super::conflict::conflict_copy_title(
                        &local_note.title,
                        chrono::DateTime::parse_from_rfc3339(&draft.created_at)
                            .map(|value| value.with_timezone(&Utc))
                            .unwrap_or_else(|_| Utc::now()),
                    ),
                    summary: local_content.chars().take(200).collect(),
                    content_type: local_note.content_type.clone(),
                    version: 0,
                    is_pinned: false,
                    is_deleted: false,
                    deleted_at: None,
                    content_state: "dirty".to_string(),
                    is_conflict_copy: true,
                    created_at: draft.created_at.clone(),
                    updated_at: draft.created_at.clone(),
                };
                let copy_content = NoteContentRecord {
                    note_pid: draft.copy_temp_pid.clone(),
                    content: local_content.clone(),
                    rendered_html: None,
                    fetched_version: None,
                    updated_at: draft.created_at.clone(),
                };
                let create = NewOutboundOp {
                    op_type: "note_create".to_string(),
                    object_type: "note".to_string(),
                    temp_pid: Some(draft.copy_temp_pid.clone()),
                    ref_pid: Some(local_note.notebook_pid.clone()),
                    base_version: None,
                    payload: serde_json::json!({
                        "notebook_pid": local_note.notebook_pid,
                        "title": copy_note.title,
                        "content": local_content,
                        "content_type": local_note.content_type,
                        "tag_pids": note_tags_get(tx, &draft.note_pid)?,
                    })
                    .to_string(),
                    created_at: draft.created_at.clone(),
                };
                note_save_with_outbound_in_transaction(
                    tx,
                    &copy_note,
                    &copy_content,
                    &copy_content.content,
                    &create,
                )?;
                outbound_mark_conflict(tx, draft.op_id, "版本冲突，已保留本地副本", &draft.created_at)?;
                Ok(super::store::ConflictRecord {
                    note_pid: draft.note_pid.clone(),
                    copy_temp_pid: draft.copy_temp_pid.clone(),
                    server_version: draft.server.meta.version,
                })
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::api::{ChangeType, SyncEvent};

    fn test_store() -> LocalStore {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrate(&conn).unwrap();
        LocalStore::new(conn)
    }

    fn local_note(pid: &str, state: &str) -> NoteRecord {
        NoteRecord {
            pid: pid.to_string(),
            server_pid: Some(pid.to_string()),
            notebook_pid: "01N".to_string(),
            owner_pid: "01U".to_string(),
            title: "本地标题".to_string(),
            summary: "本地摘要".to_string(),
            content_type: "markdown".to_string(),
            version: 1,
            is_pinned: false,
            is_deleted: false,
            deleted_at: None,
            content_state: state.to_string(),
            is_conflict_copy: false,
            created_at: "2026-01-01T00:00:00Z".to_string(),
            updated_at: "2026-01-01T00:00:00Z".to_string(),
        }
    }

    fn server_note(pid: &str, version: i64) -> NoteSnapshot {
        NoteSnapshot {
            meta: NoteMetaSnapshot {
                pid: pid.to_string(),
                notebook_pid: "01N".to_string(),
                owner_pid: "01U".to_string(),
                title: "服务端标题".to_string(),
                summary: "服务端摘要".to_string(),
                content_type: "markdown".to_string(),
                version,
                is_pinned: false,
                is_deleted: false,
                deleted_at: None,
                tag_pids: vec![],
                created_at: "2026-01-01T00:00:00Z".to_string(),
                updated_at: "2026-01-02T00:00:00Z".to_string(),
            },
            content: Some(NoteContentSnapshot {
                pid: pid.to_string(),
                title: "服务端标题".to_string(),
                content_type: "markdown".to_string(),
                version,
                content: "server content".to_string(),
                rendered_html: None,
                is_pinned: false,
                updated_at: "2026-01-02T00:00:00Z".to_string(),
            }),
        }
    }

    #[test]
    fn production_inbound_preserves_dirty_note_and_advances_seq() {
        let store = test_store();
        store
            .with_connection(|conn| {
                let note = local_note("01J", "dirty");
                let content = NoteContentRecord {
                    note_pid: "01J".to_string(),
                    content: "local draft".to_string(),
                    rendered_html: None,
                    fetched_version: None,
                    updated_at: now(),
                };
                note_snapshot_upsert(conn, &note, Some(&content), None, None)
            })
            .unwrap();
        let outcome = store
            .apply_inbound(&InboundApply {
                event: SyncEvent {
                    seq: 7,
                    object_type: ObjectType::Note,
                    object_pid: "01J".to_string(),
                    change_type: ChangeType::Upsert,
                    created_at: now(),
                },
                snapshot: InboundSnapshot::Note(Box::new(server_note("01J", 2))),
            })
            .unwrap();
        assert_eq!(outcome, InboundMerge::SkippedDirty);
        store
            .with_connection(|conn| {
                assert_eq!(note_get(conn, "01J")?.unwrap().title, "本地标题");
                assert_eq!(
                    note_content_get(conn, "01J")?.unwrap().content,
                    "local draft"
                );
                assert_eq!(sync_meta_get(conn)?.last_pull_seq, 7);
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn production_conflict_archives_both_versions_and_creates_copy() {
        let store = test_store();
        let op_id = store
            .with_connection(|conn| {
                let note = local_note("01J", "dirty");
                let content = NoteContentRecord {
                    note_pid: "01J".to_string(),
                    content: "local conflict draft".to_string(),
                    rendered_html: None,
                    fetched_version: None,
                    updated_at: now(),
                };
                note_snapshot_upsert(conn, &note, Some(&content), None, None)?;
                let id = outbound_enqueue(
                    conn,
                    &NewOutboundOp {
                        op_type: "note_save_content".to_string(),
                        object_type: "note".to_string(),
                        temp_pid: Some("01J".to_string()),
                        ref_pid: None,
                        base_version: Some(1),
                        payload: "{}".to_string(),
                        created_at: now(),
                    },
                )?;
                outbound_claim_next(conn, &now())?;
                Ok(id)
            })
            .unwrap();
        let record = store
            .apply_note_conflict(&ConflictDraft {
                op_id,
                note_pid: "01J".to_string(),
                server: server_note("01J", 2),
                copy_temp_pid: "t_copy".to_string(),
                created_at: "2026-01-02T03:04:05Z".to_string(),
            })
            .unwrap();
        assert_eq!(record.server_version, 2);
        store
            .with_connection(|conn| {
                assert_eq!(
                    note_content_get(conn, "01J")?.unwrap().content,
                    "server content"
                );
                assert_eq!(
                    note_content_get(conn, "t_copy")?.unwrap().content,
                    "local conflict draft"
                );
                assert!(note_get(conn, "t_copy")?.unwrap().is_conflict_copy);
                assert_eq!(conflicts_list_open(conn)?.len(), 1);
                assert_eq!(outbound_get(conn, op_id)?.unwrap().status, "conflict");
                assert!(outbound_list(conn)?
                    .iter()
                    .any(|op| op.temp_pid.as_deref() == Some("t_copy")
                        && op.op_type == "note_create"));
                Ok(())
            })
            .unwrap();
    }
}
