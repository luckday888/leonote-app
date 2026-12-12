// 本地回收站聚合：从各业务表的软删除标记读取，完全不访问网络。
// 本地优先原则下，回收站列表的唯一数据源是本地 SQLite，服务端只作同步目标。

use rusqlite::{params, Connection};
use serde::Serialize;

use crate::error::ClientError;

fn db_err(error: rusqlite::Error) -> ClientError {
    ClientError::Storage(error.to_string())
}

/// 回收站条目（与 api::trash::TrashItem 字段一一对应，由 command 层转换）
#[derive(Debug, Clone, Serialize)]
pub struct LocalTrashItem {
    pub object_type: String,
    pub pid: String,
    pub title: String,
    pub deleted_at: String,
    pub expires_at: String,
    pub notebook_pid: Option<String>,
}

/// 保留天数换算到期时间；解析失败时原样返回，避免异常时间导致列表崩溃
fn expires_at(deleted_at: &str, retention_days: u32) -> String {
    match chrono::DateTime::parse_from_rfc3339(deleted_at) {
        Ok(time) => time
            .checked_add_signed(chrono::Duration::days(retention_days as i64))
            .map(|value| value.to_rfc3339())
            .unwrap_or_else(|| deleted_at.to_string()),
        Err(_) => deleted_at.to_string(),
    }
}

/// 本地回收站列表：kinds 为空表示全部；q 为标题小写包含匹配。
/// 按 deleted_at DESC 排序，page 从 1 起，page_size<=0 不分页。
pub fn trash_list_local(
    conn: &Connection,
    kinds: &[String],
    q: &str,
    page: i64,
    page_size: i64,
    retention_days: u32,
) -> Result<(Vec<LocalTrashItem>, u32), ClientError> {
    let keyword = q.trim().to_lowercase();
    let wants = |kind: &str| kinds.is_empty() || kinds.iter().any(|k| k == kind || k == "all");
    let mut items: Vec<LocalTrashItem> = Vec::new();

    if wants("note") {
        let mut stmt = conn
            .prepare(
                "SELECT pid, title, deleted_at, notebook_pid FROM notes
                 WHERE is_deleted = 1 AND deleted_at IS NOT NULL ORDER BY deleted_at DESC",
            )
            .map_err(db_err)?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            })
            .map_err(db_err)?;
        for row in rows {
            let (pid, title, deleted_at, notebook_pid) = row.map_err(db_err)?;
            if !keyword.is_empty() && !title.to_lowercase().contains(&keyword) {
                continue;
            }
            items.push(LocalTrashItem {
                object_type: "note".to_string(),
                pid,
                title,
                expires_at: expires_at(&deleted_at, retention_days),
                deleted_at,
                notebook_pid,
            });
        }
    }

    let simple_kinds: [(&str, &str); 5] = [
        ("notebook", "notebooks"),
        ("todo", "todos"),
        ("folder", "todo_folders"),
        ("mindmap", "mindmaps"),
        ("mindmap_folder", "mindmap_folders"),
    ];
    for (kind, table) in simple_kinds {
        if !wants(kind) {
            continue;
        }
        let sql = format!(
            "SELECT pid, title, deleted_at FROM {table}
             WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC"
        );
        let mut stmt = conn.prepare(&sql).map_err(db_err)?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(db_err)?;
        for row in rows {
            let (pid, title, deleted_at) = row.map_err(db_err)?;
            if !keyword.is_empty() && !title.to_lowercase().contains(&keyword) {
                continue;
            }
            items.push(LocalTrashItem {
                object_type: kind.to_string(),
                pid,
                title,
                expires_at: expires_at(&deleted_at, retention_days),
                deleted_at,
                notebook_pid: None,
            });
        }
    }

    items.sort_by(|left, right| right.deleted_at.cmp(&left.deleted_at));
    let total = items.len() as u32;
    if page_size > 0 {
        let start = ((page - 1) * page_size).max(0) as usize;
        items = items
            .into_iter()
            .skip(start)
            .take(page_size as usize)
            .collect();
    }
    Ok((items, total))
}

fn table_for(object_type: &str) -> Option<&'static str> {
    match object_type {
        "note" => Some("notes"),
        "notebook" => Some("notebooks"),
        "todo" => Some("todos"),
        "folder" => Some("todo_folders"),
        "mindmap" => Some("mindmaps"),
        "mindmap_folder" => Some("mindmap_folders"),
        _ => None,
    }
}

/// 本地还原：清软删除标记。note 还原到指定笔记本时同步更新 notebook_pid。
pub fn trash_restore_local(
    conn: &Connection,
    object_type: &str,
    pid: &str,
    target_notebook_pid: Option<&str>,
) -> Result<(), ClientError> {
    let table = table_for(object_type).ok_or_else(|| {
        ClientError::Storage(format!("不支持的回收站对象类型：{object_type}"))
    })?;
    if object_type == "note" {
        if let Some(target) = target_notebook_pid.filter(|value| !value.is_empty()) {
            conn.execute(
                "UPDATE notes SET is_deleted = 0, deleted_at = NULL, notebook_pid = ?2
                 WHERE pid = ?1",
                params![pid, target],
            )
            .map_err(db_err)?;
        } else {
            conn.execute(
                "UPDATE notes SET is_deleted = 0, deleted_at = NULL WHERE pid = ?1",
                [pid],
            )
            .map_err(db_err)?;
        }
    } else {
        conn.execute(
            &format!("UPDATE {table} SET deleted_at = NULL WHERE pid = ?1"),
            [pid],
        )
        .map_err(db_err)?;
    }
    Ok(())
}

/// 本地彻底删除：物理删除对应行及关联数据。
pub fn trash_purge_local(
    conn: &Connection,
    object_type: &str,
    pid: &str,
) -> Result<(), ClientError> {
    let table = table_for(object_type).ok_or_else(|| {
        ClientError::Storage(format!("不支持的回收站对象类型：{object_type}"))
    })?;
    if object_type == "note" {
        conn.execute("DELETE FROM notes_fts WHERE note_pid = ?1", [pid])
            .map_err(db_err)?;
        conn.execute("DELETE FROM note_contents WHERE note_pid = ?1", [pid])
            .map_err(db_err)?;
        conn.execute("DELETE FROM note_tags WHERE note_pid = ?1", [pid])
            .map_err(db_err)?;
    }
    conn.execute(&format!("DELETE FROM {table} WHERE pid = ?1"), [pid])
        .map_err(db_err)?;
    Ok(())
}

/// 本地清空回收站：物理删除全部软删除对象，返回清除条数。
pub fn trash_empty_local(conn: &Connection) -> Result<u64, ClientError> {
    let mut cleared = 0u64;
    let note_pids: Vec<String> = conn
        .prepare("SELECT pid FROM notes WHERE is_deleted = 1")
        .map_err(db_err)?
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(db_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)?;
    for pid in &note_pids {
        trash_purge_local(conn, "note", pid)?;
        cleared += 1;
    }
    for (kind, table) in [
        ("notebook", "notebooks"),
        ("todo", "todos"),
        ("folder", "todo_folders"),
        ("mindmap", "mindmaps"),
        ("mindmap_folder", "mindmap_folders"),
    ] {
        let pids: Vec<String> = conn
            .prepare(&format!("SELECT pid FROM {table} WHERE deleted_at IS NOT NULL"))
            .map_err(db_err)?
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(db_err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_err)?;
        for pid in &pids {
            trash_purge_local(conn, kind, pid)?;
            cleared += 1;
        }
    }
    Ok(cleared)
}
