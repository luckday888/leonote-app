// 本地历史版本仓储：note_histories 只存本地 SQLite，离线可读写，不访问网络。
// 简单 CRUD 不自行开启事务，可嵌入调用方的 with_transaction（与 repo.rs 一致）。

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use crate::error::ClientError;

fn db_err(error: rusqlite::Error) -> ClientError {
    ClientError::Storage(error.to_string())
}

/// 历史版本行：摘要与完整正文合一，供 commands/history.rs 直接转换为 API DTO
#[derive(Debug, Clone, Serialize)]
pub struct HistoryRow {
    pub version: i64,
    pub title: String,
    pub created_by: Option<String>,
    pub created_at: String,
    pub content: Option<String>,
    pub rendered_html: Option<String>,
}

/// 按 (note_pid, version) 写入或覆盖历史版本；重复回放同一版本保持幂等。
/// 摘要刷新时 content/rendered_html 为 None，此时保留已缓存的正文不被清空。
pub fn history_upsert(
    conn: &Connection,
    note_pid: &str,
    row: &HistoryRow,
) -> Result<(), ClientError> {
    conn.execute(
        "INSERT INTO note_histories
             (note_pid, version, title, created_by, created_at, content, rendered_html)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(note_pid, version) DO UPDATE SET
             title = excluded.title,
             created_by = excluded.created_by,
             created_at = excluded.created_at,
             content = COALESCE(excluded.content, note_histories.content),
             rendered_html = COALESCE(excluded.rendered_html, note_histories.rendered_html)",
        params![
            note_pid,
            row.version,
            row.title,
            row.created_by,
            row.created_at,
            row.content,
            row.rendered_html,
        ],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 删除一篇笔记中不在给定版本集合内的历史记录；
/// 用于服务端历史被裁剪后同步清理本地缓存。
pub fn history_delete_missing(
    conn: &Connection,
    note_pid: &str,
    keep_versions: &[i64],
) -> Result<(), ClientError> {
    let mut stmt = conn
        .prepare("SELECT version FROM note_histories WHERE note_pid = ?1")
        .map_err(db_err)?;
    let versions = stmt
        .query_map([note_pid], |row| row.get::<_, i64>(0))
        .map_err(db_err)?
        .collect::<Result<Vec<i64>, _>>()
        .map_err(db_err)?;
    for version in versions {
        if keep_versions.contains(&version) {
            continue;
        }
        conn.execute(
            "DELETE FROM note_histories WHERE note_pid = ?1 AND version = ?2",
            params![note_pid, version],
        )
        .map_err(db_err)?;
    }
    Ok(())
}

/// 列出一篇笔记的全部历史版本，按 version DESC
pub fn history_list(conn: &Connection, note_pid: &str) -> Result<Vec<HistoryRow>, ClientError> {
    let mut stmt = conn
        .prepare(
            "SELECT version, title, created_by, created_at, content, rendered_html
             FROM note_histories WHERE note_pid = ?1 ORDER BY version DESC",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map([note_pid], |row| {
            Ok(HistoryRow {
                version: row.get(0)?,
                title: row.get(1)?,
                created_by: row.get(2)?,
                created_at: row.get(3)?,
                content: row.get(4)?,
                rendered_html: row.get(5)?,
            })
        })
        .map_err(db_err)?;
    let mut result = Vec::new();
    for row in rows {
        result.push(row.map_err(db_err)?);
    }
    Ok(result)
}

/// 读取指定版本；不存在时返回 Ok(None)
pub fn history_get(
    conn: &Connection,
    note_pid: &str,
    version: i64,
) -> Result<Option<HistoryRow>, ClientError> {
    conn.query_row(
        "SELECT version, title, created_by, created_at, content, rendered_html
         FROM note_histories WHERE note_pid = ?1 AND version = ?2",
        params![note_pid, version],
        |row| {
            Ok(HistoryRow {
                version: row.get(0)?,
                title: row.get(1)?,
                created_by: row.get(2)?,
                created_at: row.get(3)?,
                content: row.get(4)?,
                rendered_html: row.get(5)?,
            })
        },
    )
    .optional()
    .map_err(db_err)
}

/// 清空一篇笔记的全部历史（回滚后服务端生成新版本时使用）
pub fn history_clear(conn: &Connection, note_pid: &str) -> Result<(), ClientError> {
    conn.execute("DELETE FROM note_histories WHERE note_pid = ?1", [note_pid])
        .map_err(db_err)?;
    Ok(())
}
