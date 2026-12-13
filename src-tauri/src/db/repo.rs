// 本地 SQLite 仓储层：所有 SQL 只允许出现在本模块
// 业务层（sync/api/commands）通过本模块的函数访问数据，不自行拼 SQL
//
// 本层只做「本地表」的读写，不碰网络；服务端对象同步由 sync 模块通过本层落库。
// 简单 CRUD 不自行开启事务，可嵌入 with_transaction；跨表写操作由本层保证原子提交。

use std::collections::HashMap;

use rusqlite::{params, Connection, OptionalExtension};

use crate::db::models::*;
use crate::error::ClientError;

fn db_err(error: rusqlite::Error) -> ClientError {
    ClientError::Storage(error.to_string())
}

/// 在一个本地事务中执行多个仓储调用；回调返回错误时自动回滚
///
/// 回调内不得再次调用会开启事务的组合函数，简单 CRUD 与 sync_meta 函数均可使用。
pub fn with_transaction<T>(
    conn: &Connection,
    operation: impl FnOnce(&Connection) -> Result<T, ClientError>,
) -> Result<T, ClientError> {
    let tx = conn.unchecked_transaction().map_err(db_err)?;
    let value = operation(&tx)?;
    tx.commit().map_err(db_err)?;
    Ok(value)
}

// ---------------------------------------------------------------------------
// 通用 meta 与同步元数据 sync_meta
// ---------------------------------------------------------------------------

/// 读取 meta 表中的字符串值
pub fn meta_get(conn: &Connection, key: &str) -> Result<Option<String>, ClientError> {
    let mut stmt = conn
        .prepare("SELECT value FROM meta WHERE key = ?1")
        .map_err(db_err)?;
    let mut rows = stmt
        .query_map([key], |row| row.get::<_, String>(0))
        .map_err(db_err)?;
    match rows.next() {
        Some(Ok(value)) => Ok(Some(value)),
        Some(Err(error)) => Err(db_err(error)),
        None => Ok(None),
    }
}

/// 写入或更新 meta 表中的键值
pub fn meta_set(conn: &Connection, key: &str, value: &str) -> Result<(), ClientError> {
    conn.execute(
        "INSERT INTO meta (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 删除 meta 表中的键值
pub fn meta_delete(conn: &Connection, key: &str) -> Result<(), ClientError> {
    conn.execute("DELETE FROM meta WHERE key = ?1", [key])
        .map_err(db_err)?;
    Ok(())
}

/// 读取单行同步元数据；迁移已保证 id=1 行存在
pub fn sync_meta_get(conn: &Connection) -> Result<SyncMetaRecord, ClientError> {
    conn.query_row(
        "SELECT last_pull_seq, bootstrap_done, last_bootstrap_at, last_pull_at,
                last_push_at, last_success_at, last_error,
                todo_folders_reconciled_at, todo_folders_next_reconcile_at
         FROM sync_meta WHERE id = 1",
        [],
        row_to_sync_meta,
    )
    .map_err(db_err)
}

/// 单调推进 pull 序列；同一事务中应先完成本批快照落库，再调用本函数
pub fn sync_meta_advance_pull_seq(
    conn: &Connection,
    seq: i64,
    pulled_at: &str,
) -> Result<(), ClientError> {
    conn.execute(
        "UPDATE sync_meta
         SET last_pull_seq = ?1, last_pull_at = ?2, last_error = NULL
         WHERE id = 1 AND ?1 >= last_pull_seq",
        params![seq, pulled_at],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 标记 bootstrap 是否完成，并记录完成时间
pub fn sync_meta_mark_bootstrap(
    conn: &Connection,
    done: bool,
    completed_at: Option<&str>,
) -> Result<(), ClientError> {
    conn.execute(
        "UPDATE sync_meta SET bootstrap_done = ?1, last_bootstrap_at = ?2 WHERE id = 1",
        params![done as i64, completed_at],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 记录一次出站回放结束时间
pub fn sync_meta_mark_push(conn: &Connection, pushed_at: &str) -> Result<(), ClientError> {
    conn.execute(
        "UPDATE sync_meta SET last_push_at = ?1 WHERE id = 1",
        [pushed_at],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 记录最近一次完整同步成功并清空错误
pub fn sync_meta_mark_success(conn: &Connection, synced_at: &str) -> Result<(), ClientError> {
    conn.execute(
        "UPDATE sync_meta SET last_success_at = ?1, last_error = NULL WHERE id = 1",
        [synced_at],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 保留最近一次同步错误；成功路径负责清空
pub fn sync_meta_set_error(conn: &Connection, error: Option<&str>) -> Result<(), ClientError> {
    conn.execute(
        "UPDATE sync_meta SET last_error = ?1 WHERE id = 1",
        [error],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 记录 Todo 文件夹全量对账结果及下一次最早对账时间
pub fn sync_meta_mark_todo_folders_reconciled(
    conn: &Connection,
    reconciled_at: &str,
    next_reconcile_at: &str,
) -> Result<(), ClientError> {
    conn.execute(
        "UPDATE sync_meta
         SET todo_folders_reconciled_at = ?1,
             todo_folders_next_reconcile_at = ?2
         WHERE id = 1",
        params![reconciled_at, next_reconcile_at],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 重置同步游标与周期对账状态；换账号或换服务器清库流程使用
pub fn sync_meta_reset(conn: &Connection) -> Result<(), ClientError> {
    conn.execute(
        "UPDATE sync_meta
         SET last_pull_seq = 0, bootstrap_done = 0,
             last_bootstrap_at = NULL, last_pull_at = NULL, last_push_at = NULL,
             last_success_at = NULL, last_error = NULL,
             todo_folders_reconciled_at = NULL, todo_folders_next_reconcile_at = NULL
         WHERE id = 1",
        [],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 判断 Todo 文件夹是否已到周期对账时间；从未对账时返回 true
pub fn sync_meta_todo_folder_reconcile_due(
    conn: &Connection,
    now: &str,
) -> Result<bool, ClientError> {
    conn.query_row(
        "SELECT todo_folders_next_reconcile_at IS NULL
                OR todo_folders_next_reconcile_at <= ?1
         FROM sync_meta WHERE id = 1",
        [now],
        |row| row.get(0),
    )
    .map_err(db_err)
}

// ---------------------------------------------------------------------------
// 用户 users
// ---------------------------------------------------------------------------

/// 写入或更新用户最小资料
pub fn user_upsert(conn: &Connection, user: &UserRecord) -> Result<(), ClientError> {
    conn.execute(
        "INSERT INTO users (pid, username, email, avatar_url, is_admin, is_self)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(pid) DO UPDATE SET
            username = excluded.username,
            email = excluded.email,
            avatar_url = excluded.avatar_url,
            is_admin = excluded.is_admin,
            is_self = excluded.is_self",
        params![
            user.pid,
            user.username,
            user.email,
            user.avatar_url,
            user.is_admin as i64,
            user.is_self as i64,
        ],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 按 pid 读取用户资料
pub fn user_get(conn: &Connection, pid: &str) -> Result<Option<UserRecord>, ClientError> {
    conn.query_row(
        "SELECT pid, username, email, avatar_url, is_admin, is_self FROM users WHERE pid = ?1",
        [pid],
        |row| {
            Ok(UserRecord {
                pid: row.get(0)?,
                username: row.get(1)?,
                email: row.get(2)?,
                avatar_url: row.get(3)?,
                is_admin: row.get::<_, i64>(4)? != 0,
                is_self: row.get::<_, i64>(5)? != 0,
            })
        },
    )
    .optional()
    .map_err(db_err)
}

/// 清除其他用户的 is_self 标记并设置当前用户，保证切换账号不残留身份
pub fn user_set_current(conn: &Connection, pid: &str) -> Result<(), ClientError> {
    with_transaction(conn, |tx| {
        tx.execute("UPDATE users SET is_self = 0 WHERE is_self != 0", [])
            .map_err(db_err)?;
        let changed = tx
            .execute("UPDATE users SET is_self = 1 WHERE pid = ?1", [pid])
            .map_err(db_err)?;
        if changed != 1 {
            return Err(ClientError::Storage(
                "设置当前用户失败：用户缓存不存在".to_string(),
            ));
        }
        Ok(())
    })
}

// ---------------------------------------------------------------------------
// 笔记本 notebooks
// ---------------------------------------------------------------------------

/// 写入或更新笔记本（本地 upsert）
pub fn notebook_upsert(conn: &Connection, nb: &NotebookRecord) -> Result<(), ClientError> {
    conn.execute(
        "INSERT INTO notebooks
            (pid, parent_pid, owner_pid, title, sort_order, shared_role, deleted_at, updated_at, dirty)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(pid) DO UPDATE SET
            parent_pid = excluded.parent_pid,
            owner_pid  = excluded.owner_pid,
            title      = excluded.title,
            sort_order = excluded.sort_order,
            shared_role = excluded.shared_role,
            deleted_at = excluded.deleted_at,
            updated_at = excluded.updated_at,
            dirty      = excluded.dirty",
        params![
            nb.pid,
            nb.parent_pid,
            nb.owner_pid,
            nb.title,
            nb.sort_order,
            nb.shared_role,
            nb.deleted_at,
            nb.updated_at,
            nb.dirty as i64,
        ],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 按 pid 读取单个笔记本（不存在返回 None）
pub fn notebook_get(conn: &Connection, pid: &str) -> Result<Option<NotebookRecord>, ClientError> {
    conn.query_row(
        "SELECT pid, parent_pid, owner_pid, title, sort_order, shared_role, deleted_at, updated_at, dirty
         FROM notebooks WHERE pid = ?1",
        [pid],
        row_to_notebook,
    )
    .optional()
    .map_err(db_err)
}

/// 列出全部笔记本（含软删除的由上层过滤），供内存建树
pub fn notebooks_list(conn: &Connection) -> Result<Vec<NotebookRecord>, ClientError> {
    let mut stmt = conn
        .prepare(
            "SELECT pid, parent_pid, owner_pid, title, sort_order, shared_role, deleted_at, updated_at, dirty
             FROM notebooks ORDER BY sort_order ASC, title ASC",
        )
        .map_err(db_err)?;
    let rows = stmt.query_map([], row_to_notebook).map_err(db_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_err)
}

/// 从本地表删除笔记本（彻底删除，回收站语义由服务端软删，本地仅移除缓存行）
pub fn notebook_delete(conn: &Connection, pid: &str) -> Result<(), ClientError> {
    conn.execute("DELETE FROM notebooks WHERE pid = ?1", [pid])
        .map_err(db_err)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// 笔记 notes、正文 note_contents 与 notes_fts
// ---------------------------------------------------------------------------

/// 写入或更新笔记元数据（本地 upsert）
pub fn note_upsert(conn: &Connection, note: &NoteRecord) -> Result<(), ClientError> {
    conn.execute(
        "INSERT INTO notes
            (pid, server_pid, notebook_pid, owner_pid, title, summary, content_type, version,
             is_pinned, is_deleted, deleted_at, content_state, is_conflict_copy, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
         ON CONFLICT(pid) DO UPDATE SET
            server_pid       = excluded.server_pid,
            notebook_pid     = excluded.notebook_pid,
            owner_pid        = excluded.owner_pid,
            title            = excluded.title,
            summary          = excluded.summary,
            content_type     = excluded.content_type,
            version          = excluded.version,
            is_pinned        = excluded.is_pinned,
            is_deleted       = excluded.is_deleted,
            deleted_at       = excluded.deleted_at,
            content_state    = excluded.content_state,
            is_conflict_copy = excluded.is_conflict_copy,
            updated_at       = excluded.updated_at",
        params![
            note.pid,
            note.server_pid,
            note.notebook_pid,
            note.owner_pid,
            note.title,
            note.summary,
            note.content_type,
            note.version,
            note.is_pinned as i64,
            note.is_deleted as i64,
            note.deleted_at,
            note.content_state,
            note.is_conflict_copy as i64,
            note.created_at,
            note.updated_at,
        ],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 按 pid 读取单个笔记（不存在返回 None）
pub fn note_get(conn: &Connection, pid: &str) -> Result<Option<NoteRecord>, ClientError> {
    conn.query_row(
        "SELECT pid, server_pid, notebook_pid, owner_pid, title, summary, content_type, version,
                is_pinned, is_deleted, deleted_at, content_state, is_conflict_copy, created_at, updated_at
         FROM notes WHERE pid = ?1",
        [pid],
        row_to_note,
    )
    .optional()
    .map_err(db_err)
}

/// 列出指定笔记本下的笔记（未删除），按更新时间倒序
pub fn notes_list_by_notebook(
    conn: &Connection,
    notebook_pid: &str,
) -> Result<Vec<NoteRecord>, ClientError> {
    let mut stmt = conn
        .prepare(
            "SELECT pid, server_pid, notebook_pid, owner_pid, title, summary, content_type, version,
                    is_pinned, is_deleted, deleted_at, content_state, is_conflict_copy, created_at, updated_at
             FROM notes WHERE notebook_pid = ?1 AND is_deleted = 0
             ORDER BY is_pinned DESC, updated_at DESC",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map([notebook_pid], row_to_note)
        .map_err(db_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_err)
}

/// 列出全部未删除笔记，分页、标签与子笔记本过滤由本地命令统一处理
pub fn notes_list_active(conn: &Connection) -> Result<Vec<NoteRecord>, ClientError> {
    let mut stmt = conn
        .prepare(
            "SELECT pid, server_pid, notebook_pid, owner_pid, title, summary, content_type, version,
                    is_pinned, is_deleted, deleted_at, content_state, is_conflict_copy, created_at, updated_at
             FROM notes WHERE is_deleted = 0",
        )
        .map_err(db_err)?;
    let rows = stmt.query_map([], row_to_note).map_err(db_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_err)
}

/// 单条写入笔记正文；同时更新元数据与 FTS 时请使用 note_snapshot_upsert
pub fn note_content_upsert(conn: &Connection, content: &NoteContentRecord) -> Result<(), ClientError> {
    conn.execute(
        "INSERT INTO note_contents (note_pid, content, rendered_html, fetched_version, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(note_pid) DO UPDATE SET
            content         = excluded.content,
            rendered_html   = excluded.rendered_html,
            fetched_version = excluded.fetched_version,
            updated_at      = excluded.updated_at",
        params![
            content.note_pid,
            content.content,
            content.rendered_html,
            content.fetched_version,
            content.updated_at,
        ],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 读取笔记正文（不存在返回 None）
pub fn note_content_get(
    conn: &Connection,
    note_pid: &str,
) -> Result<Option<NoteContentRecord>, ClientError> {
    conn.query_row(
        "SELECT note_pid, content, rendered_html, fetched_version, updated_at
         FROM note_contents WHERE note_pid = ?1",
        [note_pid],
        |row| {
            Ok(NoteContentRecord {
                note_pid: row.get(0)?,
                content: row.get(1)?,
                rendered_html: row.get(2)?,
                fetched_version: row.get(3)?,
                updated_at: row.get(4)?,
            })
        },
    )
    .optional()
    .map_err(db_err)
}

/// 用标题与纯文本重建一篇笔记的 FTS 行；调用方负责与正文写入放在同一事务
pub fn note_fts_replace(
    conn: &Connection,
    note_pid: &str,
    title: &str,
    text: &str,
) -> Result<(), ClientError> {
    conn.execute("DELETE FROM notes_fts WHERE note_pid = ?1", [note_pid])
        .map_err(db_err)?;
    conn.execute(
        "INSERT INTO notes_fts (note_pid, title, text) VALUES (?1, ?2, ?3)",
        params![note_pid, title, text],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 删除一篇笔记的 FTS 行
pub fn note_fts_delete(conn: &Connection, note_pid: &str) -> Result<(), ClientError> {
    conn.execute("DELETE FROM notes_fts WHERE note_pid = ?1", [note_pid])
        .map_err(db_err)?;
    Ok(())
}

/// 使用 FTS5 MATCH 查询本地缓存，返回不带高亮标记的摘要片段
pub fn notes_fts_search(
    conn: &Connection,
    query: &str,
    limit: i64,
) -> Result<Vec<NoteSearchRecord>, ClientError> {
    let mut stmt = conn
        .prepare(
            "SELECT notes_fts.note_pid, notes_fts.title,
                    snippet(notes_fts, 2, '', '', '…', 24), bm25(notes_fts)
             FROM notes_fts
             JOIN notes ON notes.pid = notes_fts.note_pid AND notes.is_deleted = 0
             WHERE notes_fts MATCH ?1
             ORDER BY bm25(notes_fts) ASC LIMIT ?2",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map(params![query, limit], |row| {
            Ok(NoteSearchRecord {
                note_pid: row.get(0)?,
                title: row.get(1)?,
                snippet: row.get(2)?,
                rank: row.get(3)?,
            })
        })
        .map_err(db_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_err)
}

/// 离线搜索：英文优先 FTS5，中文及无 FTS 命中时回退到大小写不敏感的子串匹配
pub fn notes_search_local(
    conn: &Connection,
    query: &str,
    notebook_pid: Option<&str>,
    tag_pid: Option<&str>,
) -> Result<Vec<LocalNoteSearchRecord>, ClientError> {
    struct Candidate {
        pid: String,
        title: String,
        summary: String,
        notebook_pid: String,
        updated_at: String,
        content: String,
    }

    let fts_query = query
        .split_whitespace()
        .map(|term| format!("\"{}\"", term.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" AND ");
    let fts_pids = if fts_query.is_empty() {
        Vec::new()
    } else {
        notes_fts_search(conn, &fts_query, 10_000)?
            .into_iter()
            .map(|hit| hit.note_pid)
            .collect::<Vec<_>>()
    };
    let fts_order: HashMap<String, usize> = fts_pids
        .iter()
        .enumerate()
        .map(|(index, pid)| (pid.clone(), index))
        .collect();

    let mut stmt = conn
        .prepare(
            "SELECT n.pid, n.title, n.summary, n.notebook_pid, n.updated_at,
                    COALESCE(c.content, '')
             FROM notes n
             LEFT JOIN note_contents c ON c.note_pid = n.pid
             WHERE n.is_deleted = 0
               AND (?1 IS NULL OR n.notebook_pid IN (
                    WITH RECURSIVE notebook_scope(pid) AS (
                        SELECT ?1
                        UNION
                        SELECT child.pid
                        FROM notebooks child
                        JOIN notebook_scope parent ON child.parent_pid = parent.pid
                    )
                    SELECT pid FROM notebook_scope
               ))
               AND (?2 IS NULL OR EXISTS (
                    SELECT 1 FROM note_tags nt
                    WHERE nt.note_pid = n.pid AND nt.tag_pid = ?2
               ))",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map(params![notebook_pid, tag_pid], |row| {
            Ok(Candidate {
                pid: row.get(0)?,
                title: row.get(1)?,
                summary: row.get(2)?,
                notebook_pid: row.get(3)?,
                updated_at: row.get(4)?,
                content: row.get(5)?,
            })
        })
        .map_err(db_err)?;
    let candidates = rows.collect::<Result<Vec<_>, _>>().map_err(db_err)?;
    let terms = query
        .split_whitespace()
        .map(str::to_lowercase)
        .filter(|term| !term.is_empty())
        .collect::<Vec<_>>();

    let mut results = candidates
        .into_iter()
        .filter(|candidate| {
            if !fts_order.is_empty() {
                return fts_order.contains_key(&candidate.pid);
            }
            let haystack = format!(
                "{} {} {}",
                candidate.title.to_lowercase(),
                candidate.summary.to_lowercase(),
                candidate.content.to_lowercase()
            );
            terms.iter().all(|term| haystack.contains(term))
        })
        .map(|candidate| {
            let text = searchable_text(&candidate.content);
            let snippet_source = if candidate.summary.trim().is_empty() {
                text
            } else {
                candidate.summary.clone()
            };
            LocalNoteSearchRecord {
                pid: candidate.pid,
                title: candidate.title,
                snippet: build_snippet(&snippet_source, query),
                notebook_pid: candidate.notebook_pid,
                updated_at: candidate.updated_at,
            }
        })
        .collect::<Vec<_>>();
    if !fts_order.is_empty() {
        results.sort_by_key(|row| fts_order.get(&row.pid).copied().unwrap_or(usize::MAX));
    }
    Ok(results)
}

/// 用于本地摘要的轻量标签清理；不解析或执行 HTML
fn searchable_text(content: &str) -> String {
    let mut output = String::with_capacity(content.len());
    let mut inside_tag = false;
    for character in content.chars() {
        match character {
            '<' => inside_tag = true,
            '>' if inside_tag => {
                inside_tag = false;
                output.push(' ');
            }
            _ if !inside_tag => output.push(character),
            _ => {}
        }
    }
    output.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// HTML 转义，保证本地搜索片段可安全渲染
fn html_escape(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    for character in text.chars() {
        match character {
            '&' => output.push_str("&amp;"),
            '<' => output.push_str("&lt;"),
            '>' => output.push_str("&gt;"),
            '"' => output.push_str("&quot;"),
            '\'' => output.push_str("&#39;"),
            _ => output.push(character),
        }
    }
    output
}

/// 生成带 <mark> 高亮的搜索片段；与 Web 端 buildSnippet 逻辑一致
/// 命中时取关键词前后各 40 字符，未直接命中时取开头 80 字符
fn build_snippet(text: &str, query: &str) -> String {
    const RADIUS: usize = 40;
    let lower_text = text.to_lowercase();
    let lower_query = query.to_lowercase();
    let byte_idx = lower_text.find(&lower_query);

    let Some(byte_idx) = byte_idx else {
        // 未直接命中（分词/词干命中），回退取开头
        let runes: Vec<char> = text.chars().collect();
        let segment: String = runes.iter().take(RADIUS * 2).collect();
        return format!("{}…", html_escape(&segment));
    };

    // 将字节索引转换为字符索引，避免截断多字节字符
    let rune_start = text[..byte_idx].chars().count();
    let q_runes = query.chars().count();
    let runes: Vec<char> = text.chars().collect();
    let start = rune_start.saturating_sub(RADIUS);
    let end = (rune_start + q_runes + RADIUS).min(runes.len());

    let prefix: String = runes[start..rune_start].iter().collect();
    let matched: String = runes[rune_start..rune_start + q_runes].iter().collect();
    let suffix: String = runes[rune_start + q_runes..end].iter().collect();

    let head = if start > 0 { "…" } else { "" };
    let tail = if end < runes.len() { "…" } else { "" };
    format!(
        "{}{}<mark>{}</mark>{}{}",
        head,
        html_escape(&prefix),
        html_escape(&matched),
        html_escape(&suffix),
        tail
    )
}

/// 从导图 data JSON 递归提取所有节点纯文本，拼接为可检索字符串
fn mindmap_search_text(title: &str, data_json: &str) -> String {
    let mut output = title.to_string();
    if let Ok(value) = serde_json::from_str::<serde_json::Value>(data_json) {
        if let Some(root) = value.get("root") {
            collect_mindmap_node_texts(root, &mut output);
        }
    }
    output
}

/// 递归收集导图节点树中所有节点的 data.text 纯文本
fn collect_mindmap_node_texts(node: &serde_json::Value, output: &mut String) {
    if let Some(text) = node
        .get("data")
        .and_then(|data| data.get("text"))
        .and_then(|text| text.as_str())
    {
        let cleaned = searchable_text(text);
        if !cleaned.is_empty() {
            output.push(' ');
            output.push_str(&cleaned);
        }
    }
    if let Some(children) = node.get("children").and_then(|children| children.as_array()) {
        for child in children {
            collect_mindmap_node_texts(child, output);
        }
    }
}

/// 离线导图搜索：标题 + 节点文本子串匹配（大小写不敏感）
pub fn mindmaps_search_local(
    conn: &Connection,
    query: &str,
) -> Result<Vec<LocalMindmapSearchRecord>, ClientError> {
    let mut stmt = conn
        .prepare(
            "SELECT pid, title, data, updated_at
             FROM mindmaps WHERE deleted_at IS NULL ORDER BY updated_at DESC, pid ASC",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, String>(3)?,
            ))
        })
        .map_err(db_err)?;
    let terms = query
        .split_whitespace()
        .map(str::to_lowercase)
        .filter(|term| !term.is_empty())
        .collect::<Vec<_>>();

    let mut results = Vec::new();
    for row in rows {
        let (pid, title, data, updated_at) = row.map_err(db_err)?;
        let search_text = mindmap_search_text(&title, data.as_deref().unwrap_or(""));
        let haystack = search_text.to_lowercase();
        if !terms.iter().all(|term| haystack.contains(term)) {
            continue;
        }
        results.push(LocalMindmapSearchRecord {
            pid,
            title,
            snippet: build_snippet(&search_text, query),
            updated_at,
        });
    }
    Ok(results)
}

/// 离线 Todo 搜索：标题 + 备注子串匹配（大小写不敏感）
pub fn todos_search_local(
    conn: &Connection,
    query: &str,
) -> Result<Vec<LocalTodoSearchRecord>, ClientError> {
    let mut stmt = conn
        .prepare(
            "SELECT pid, title, note, done, updated_at
             FROM todos WHERE deleted_at IS NULL ORDER BY updated_at DESC, pid ASC",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, String>(4)?,
            ))
        })
        .map_err(db_err)?;
    let terms = query
        .split_whitespace()
        .map(str::to_lowercase)
        .filter(|term| !term.is_empty())
        .collect::<Vec<_>>();

    let mut results = Vec::new();
    for row in rows {
        let (pid, title, note, done, updated_at) = row.map_err(db_err)?;
        let search_text = format!("{} {}", title, note.unwrap_or_default());
        let haystack = search_text.to_lowercase();
        if !terms.iter().all(|term| haystack.contains(term)) {
            continue;
        }
        results.push(LocalTodoSearchRecord {
            pid,
            title,
            snippet: build_snippet(&search_text, query),
            done: done != 0,
            updated_at,
        });
    }
    Ok(results)
}

/// 离线标签搜索：标签名子串匹配（大小写不敏感），返回使用计数
pub fn tags_search_local(
    conn: &Connection,
    query: &str,
) -> Result<Vec<LocalTagSearchRecord>, ClientError> {
    let mut stmt = conn
        .prepare(
            "SELECT t.pid, t.name, COUNT(nt.note_pid) AS usage_count
             FROM tags t
             LEFT JOIN note_tags nt ON nt.tag_pid = t.pid
             LEFT JOIN notes n ON n.pid = nt.note_pid AND n.is_deleted = 0
             GROUP BY t.pid, t.name
             ORDER BY t.name ASC",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })
        .map_err(db_err)?;
    let lower_query = query.to_lowercase();

    let mut results = Vec::new();
    for row in rows {
        let (pid, name, usage_count) = row.map_err(db_err)?;
        if !name.to_lowercase().contains(&lower_query) {
            continue;
        }
        results.push(LocalTagSearchRecord {
            pid,
            name,
            usage_count,
        });
    }
    Ok(results)
}

/// 原子写入笔记元数据、可选正文、可选标签及 FTS
///
/// search_text 应为「摘要 + 正文纯文本」；未传时使用已有正文原文，未缓存正文时使用摘要。
pub fn note_snapshot_upsert(
    conn: &Connection,
    note: &NoteRecord,
    content: Option<&NoteContentRecord>,
    tag_pids: Option<&[String]>,
    search_text: Option<&str>,
) -> Result<(), ClientError> {
    with_transaction(conn, |tx| {
        note_snapshot_upsert_in_transaction(tx, note, content, tag_pids, search_text)
    })
}

/// 在外层事务内写入笔记快照；pull 可在同一事务继续推进 last_pull_seq
///
/// 调用方必须已通过 with_transaction 或等价事务 API 开启事务，本函数不自行提交。
pub fn note_snapshot_upsert_in_transaction(
    conn: &Connection,
    note: &NoteRecord,
    content: Option<&NoteContentRecord>,
    tag_pids: Option<&[String]>,
    search_text: Option<&str>,
) -> Result<(), ClientError> {
    // 入站快照防倒退：远端版本严格小于本地缓存版本时整体跳过，
    // 保证 note / note_contents / note_tags / fts 不被旧版本回滚。
    // dirty 判定由调用方完成（SkippedDirty / bootstrap 提前返回），此处只比较版本。
    if note_get(conn, &note.pid)?
        .map(|local| local.version > note.version)
        .unwrap_or(false)
    {
        return Ok(());
    }
    note_upsert(conn, note)?;
    if let Some(content) = content {
        note_content_upsert(conn, content)?;
    }
    if let Some(tag_pids) = tag_pids {
        note_tags_replace(conn, &note.pid, tag_pids)?;
    }
    note_fts_refresh(conn, &note.pid, search_text)?;
    Ok(())
}

/// 原子保存本地笔记并入队一个出站操作，返回出站 id
pub fn note_save_with_outbound(
    conn: &Connection,
    note: &NoteRecord,
    content: &NoteContentRecord,
    search_text: &str,
    op: &NewOutboundOp,
) -> Result<i64, ClientError> {
    with_transaction(conn, |tx| {
        note_save_with_outbound_in_transaction(tx, note, content, search_text, op)
    })
}

/// 在外层事务内保存正文、FTS 和出站操作，调用方统一提交或回滚
pub fn note_save_with_outbound_in_transaction(
    conn: &Connection,
    note: &NoteRecord,
    content: &NoteContentRecord,
    search_text: &str,
    op: &NewOutboundOp,
) -> Result<i64, ClientError> {
    note_upsert(conn, note)?;
    note_content_upsert(conn, content)?;
    note_fts_replace(conn, &note.pid, &note.title, search_text)?;
    outbound_enqueue(conn, op)
}

/// 从本地表彻底删除笔记及其私有缓存行；文件本体由 files 模块同事务外清理
pub fn note_delete(conn: &Connection, pid: &str) -> Result<(), ClientError> {
    with_transaction(conn, |tx| note_delete_in_transaction(tx, pid))
}

/// 在外层事务内彻底删除本地笔记及私有缓存行
pub fn note_delete_in_transaction(conn: &Connection, pid: &str) -> Result<(), ClientError> {
    for sql in [
        "DELETE FROM notes_fts WHERE note_pid = ?1",
        "DELETE FROM note_contents WHERE note_pid = ?1",
        "DELETE FROM note_tags WHERE note_pid = ?1",
        "DELETE FROM conflicts WHERE note_pid = ?1",
        "DELETE FROM pending_uploads WHERE note_temp_pid = ?1",
        "DELETE FROM files WHERE note_pid = ?1",
        "DELETE FROM notes WHERE pid = ?1",
    ] {
        conn.execute(sql, [pid]).map_err(db_err)?;
    }
    Ok(())
}

/// 按当前元数据与已缓存正文重建 FTS；必须在调用方事务中使用
fn note_fts_refresh(
    conn: &Connection,
    note_pid: &str,
    search_text: Option<&str>,
) -> Result<(), ClientError> {
    let current = conn
        .query_row(
            "SELECT n.title, n.summary, c.content
             FROM notes n
             LEFT JOIN note_contents c ON c.note_pid = n.pid
             WHERE n.pid = ?1",
            [note_pid],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            },
        )
        .optional()
        .map_err(db_err)?;
    if let Some((title, summary, content)) = current {
        let fallback = content.unwrap_or(summary);
        note_fts_replace(conn, note_pid, &title, search_text.unwrap_or(&fallback))?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 标签 tags 与 note_tags
// ---------------------------------------------------------------------------

/// 写入或更新标签
pub fn tag_upsert(conn: &Connection, tag: &TagRecord) -> Result<(), ClientError> {
    conn.execute(
        "INSERT INTO tags (pid, name, dirty) VALUES (?1, ?2, ?3)
         ON CONFLICT(pid) DO UPDATE SET name = excluded.name, dirty = excluded.dirty",
        params![tag.pid, tag.name, tag.dirty as i64],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 按 pid 读取标签
pub fn tag_get(conn: &Connection, pid: &str) -> Result<Option<TagRecord>, ClientError> {
    conn.query_row(
        "SELECT pid, name, dirty FROM tags WHERE pid = ?1",
        [pid],
        |row| {
            Ok(TagRecord {
                pid: row.get(0)?,
                name: row.get(1)?,
                dirty: row.get::<_, i64>(2)? != 0,
            })
        },
    )
    .optional()
    .map_err(db_err)
}

/// 列出全部标签，按名称排序
pub fn tags_list(conn: &Connection) -> Result<Vec<TagRecord>, ClientError> {
    let mut stmt = conn
        .prepare("SELECT pid, name, dirty FROM tags ORDER BY name ASC")
        .map_err(db_err)?;
    let rows = stmt
        .query_map([], |row| {
            Ok(TagRecord {
                pid: row.get(0)?,
                name: row.get(1)?,
                dirty: row.get::<_, i64>(2)? != 0,
            })
        })
        .map_err(db_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_err)
}

/// 删除标签（并解除所有笔记关联）
pub fn tag_delete(conn: &Connection, pid: &str) -> Result<(), ClientError> {
    with_transaction(conn, |tx| tag_delete_in_transaction(tx, pid))
}

/// 在外层事务内删除标签及关联
pub fn tag_delete_in_transaction(conn: &Connection, pid: &str) -> Result<(), ClientError> {
    conn.execute("DELETE FROM note_tags WHERE tag_pid = ?1", [pid])
        .map_err(db_err)?;
    conn.execute("DELETE FROM tags WHERE pid = ?1", [pid])
        .map_err(db_err)?;
    Ok(())
}

/// 取消尚未上传的临时标签时，同步移除后续请求中的引用，避免留下不可解析 pid
pub fn outbound_remove_tag_reference(conn: &Connection, pid: &str) -> Result<(), ClientError> {
    for op in outbound_list(conn)? {
        if op.status == "sending" {
            continue;
        }
        let mut payload: serde_json::Value = serde_json::from_str(&op.payload)
            .map_err(|error| ClientError::Storage(format!("出站请求体损坏：{error}")))?;
        let mut changed = false;
        if let Some(tags) = payload.get_mut("tag_pids").and_then(serde_json::Value::as_array_mut) {
            let before = tags.len();
            tags.retain(|tag| tag.as_str() != Some(pid));
            changed = tags.len() != before;
        }
        if changed {
            conn.execute(
                "UPDATE outbound_ops SET payload = ?2 WHERE id = ?1",
                params![op.id, payload.to_string()],
            )
            .map_err(db_err)?;
        }
    }
    Ok(())
}

/// 全量覆盖某笔记的标签关联
pub fn note_tags_set(
    conn: &Connection,
    note_pid: &str,
    tag_pids: &[String],
) -> Result<(), ClientError> {
    with_transaction(conn, |tx| note_tags_replace(tx, note_pid, tag_pids))
}

/// 在既有事务内全量覆盖标签关联
pub fn note_tags_replace(
    conn: &Connection,
    note_pid: &str,
    tag_pids: &[String],
) -> Result<(), ClientError> {
    conn.execute("DELETE FROM note_tags WHERE note_pid = ?1", [note_pid])
        .map_err(db_err)?;
    for tag_pid in tag_pids {
        conn.execute(
            "INSERT OR IGNORE INTO note_tags (note_pid, tag_pid) VALUES (?1, ?2)",
            params![note_pid, tag_pid],
        )
        .map_err(db_err)?;
    }
    Ok(())
}

/// 读取某笔记的标签 pid 列表
pub fn note_tags_get(conn: &Connection, note_pid: &str) -> Result<Vec<String>, ClientError> {
    let mut stmt = conn
        .prepare("SELECT tag_pid FROM note_tags WHERE note_pid = ?1")
        .map_err(db_err)?;
    let rows = stmt
        .query_map([note_pid], |row| row.get::<_, String>(0))
        .map_err(db_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_err)
}

// ---------------------------------------------------------------------------
// 文件元数据 files
// ---------------------------------------------------------------------------

/// 写入或更新文件元数据
pub fn file_upsert(conn: &Connection, file: &FileRecord) -> Result<(), ClientError> {
    conn.execute(
        "INSERT INTO files
            (pid, kind, note_pid, original_name, mime, size_bytes, local_path, cached_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(pid) DO UPDATE SET
            kind = excluded.kind,
            note_pid = excluded.note_pid,
            original_name = excluded.original_name,
            mime = excluded.mime,
            size_bytes = excluded.size_bytes,
            local_path = excluded.local_path,
            cached_at = excluded.cached_at",
        params![
            file.pid,
            file.kind,
            file.note_pid,
            file.original_name,
            file.mime,
            file.size_bytes,
            file.local_path,
            file.cached_at,
        ],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 按 pid 读取文件元数据
pub fn file_get(conn: &Connection, pid: &str) -> Result<Option<FileRecord>, ClientError> {
    conn.query_row(
        "SELECT pid, kind, note_pid, original_name, mime, size_bytes, local_path, cached_at
         FROM files WHERE pid = ?1",
        [pid],
        row_to_file,
    )
    .optional()
    .map_err(db_err)
}

/// 列出某笔记的文件元数据，按文件类型与 pid 稳定排序
pub fn files_list_by_note(
    conn: &Connection,
    note_pid: &str,
) -> Result<Vec<FileRecord>, ClientError> {
    let mut stmt = conn
        .prepare(
            "SELECT pid, kind, note_pid, original_name, mime, size_bytes, local_path, cached_at
             FROM files WHERE note_pid = ?1 ORDER BY kind ASC, pid ASC",
        )
        .map_err(db_err)?;
    let rows = stmt.query_map([note_pid], row_to_file).map_err(db_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_err)
}

/// 仅更新文件缓存位置，不覆盖上传元数据
pub fn file_mark_cached(
    conn: &Connection,
    pid: &str,
    local_path: Option<&str>,
    cached_at: Option<&str>,
) -> Result<(), ClientError> {
    conn.execute(
        "UPDATE files SET local_path = ?2, cached_at = ?3 WHERE pid = ?1",
        params![pid, local_path, cached_at],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 删除文件元数据；文件本体清理由 files 模块负责
pub fn file_delete(conn: &Connection, pid: &str) -> Result<(), ClientError> {
    conn.execute("DELETE FROM files WHERE pid = ?1", [pid])
        .map_err(db_err)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// 出站 FIFO outbound_ops
// ---------------------------------------------------------------------------

/// 在队尾追加出站操作，返回自增 id
pub fn outbound_enqueue(conn: &Connection, op: &NewOutboundOp) -> Result<i64, ClientError> {
    conn.execute(
        "INSERT INTO outbound_ops
            (op_type, object_type, temp_pid, ref_pid, base_version, payload,
             status, retries, created_at, updated_at, next_attempt_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'pending', 0, ?7, ?7, NULL)",
        params![
            op.op_type,
            op.object_type,
            op.temp_pid,
            op.ref_pid,
            op.base_version,
            op.payload,
            op.created_at,
        ],
    )
    .map_err(db_err)?;
    Ok(conn.last_insert_rowid())
}

/// 按 id 读取出站操作
pub fn outbound_get(conn: &Connection, id: i64) -> Result<Option<OutboundOpRecord>, ClientError> {
    conn.query_row(
        "SELECT id, op_type, object_type, temp_pid, ref_pid, base_version, payload,
                status, retries, last_error, created_at, updated_at, next_attempt_at
         FROM outbound_ops WHERE id = ?1",
        [id],
        row_to_outbound,
    )
    .optional()
    .map_err(db_err)
}

/// 按严格 FIFO 列出全部未完成操作
pub fn outbound_list(conn: &Connection) -> Result<Vec<OutboundOpRecord>, ClientError> {
    let mut stmt = conn
        .prepare(
            "SELECT id, op_type, object_type, temp_pid, ref_pid, base_version, payload,
                    status, retries, last_error, created_at, updated_at, next_attempt_at
             FROM outbound_ops ORDER BY id ASC",
        )
        .map_err(db_err)?;
    let rows = stmt.query_map([], row_to_outbound).map_err(db_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_err)
}

/// 原子认领 FIFO 队头；前一项失败或未到期时不会越过它执行后一项。
/// 永久失败项（failed 且无下次尝试时间）保留现场供人工重试，但不再占用队头。
pub fn outbound_claim_next(
    conn: &Connection,
    now: &str,
) -> Result<Option<OutboundOpRecord>, ClientError> {
    with_transaction(conn, |tx| {
        let candidate = tx
            .query_row(
                "SELECT id, op_type, object_type, temp_pid, ref_pid, base_version, payload,
                        status, retries, last_error, created_at, updated_at, next_attempt_at
                 FROM outbound_ops
                 WHERE id = (
                       SELECT id FROM outbound_ops
                       WHERE status != 'conflict'
                         AND NOT (status = 'failed' AND next_attempt_at IS NULL)
                       ORDER BY id ASC LIMIT 1
                 )
                 AND (
                       status = 'pending'
                       OR (status = 'failed' AND next_attempt_at IS NOT NULL AND next_attempt_at <= ?1)
                 )",
                [now],
                row_to_outbound,
            )
            .optional()
            .map_err(db_err)?;
        let Some(op) = candidate else {
            return Ok(None);
        };
        let changed = tx
            .execute(
                "UPDATE outbound_ops SET status = 'sending', updated_at = ?2, last_error = NULL
                 WHERE id = ?1 AND status IN ('pending', 'failed')",
                params![op.id, now],
            )
            .map_err(db_err)?;
        if changed != 1 {
            return Err(ClientError::Storage("认领出站队头失败".to_string()));
        }
        outbound_get(tx, op.id)
    })
}

/// 回放成功后删除队头；仅允许完成 sending 状态，返回是否实际完成
pub fn outbound_complete(conn: &Connection, id: i64) -> Result<bool, ClientError> {
    let changed = conn
        .execute(
            "DELETE FROM outbound_ops WHERE id = ?1 AND status = 'sending'",
            [id],
        )
        .map_err(db_err)?;
    Ok(changed == 1)
}

/// 记录可重试失败并计算好的下一次时间；failed 队头会阻塞后续项以维持 FIFO
pub fn outbound_mark_failed(
    conn: &Connection,
    id: i64,
    error: &str,
    failed_at: &str,
    next_attempt_at: Option<&str>,
) -> Result<(), ClientError> {
    conn.execute(
        "UPDATE outbound_ops
         SET status = 'failed', retries = retries + 1, last_error = ?2,
             updated_at = ?3, next_attempt_at = ?4
         WHERE id = ?1 AND status = 'sending'",
        params![id, error, failed_at, next_attempt_at],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 将 sending 项标记为冲突，保留 payload 与错误现场并阻塞后续项
pub fn outbound_mark_conflict(
    conn: &Connection,
    id: i64,
    error: &str,
    conflict_at: &str,
) -> Result<(), ClientError> {
    conn.execute(
        "UPDATE outbound_ops
         SET status = 'conflict', last_error = ?2, updated_at = ?3, next_attempt_at = NULL
         WHERE id = ?1 AND status = 'sending'",
        params![id, error, conflict_at],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 判断某笔记是否仍有未处理的冲突（state='open'）；
/// 用户在冲突中心处理后状态变化，保存拦截随之解除
pub fn note_has_open_conflict(conn: &Connection, note_pid: &str) -> Result<bool, ClientError> {
    Ok(conflicts_list_by_note(conn, note_pid)?
        .iter()
        .any(|conflict| conflict.state == "open"))
}

/// 人工或冲突处理完成后重试指定项，不改变其 FIFO 位置与累计重试次数
pub fn outbound_retry(conn: &Connection, id: i64, retry_at: &str) -> Result<(), ClientError> {    conn.execute(
        "UPDATE outbound_ops
         SET status = 'pending', last_error = NULL, updated_at = ?2, next_attempt_at = NULL
         WHERE id = ?1 AND status IN ('failed', 'conflict')",
        params![id, retry_at],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 启动时恢复崩溃遗留的 sending 项，防止队列永久卡住
pub fn outbound_recover_sending(conn: &Connection, recovered_at: &str) -> Result<usize, ClientError> {
    conn.execute(
        "UPDATE outbound_ops
         SET status = 'pending', updated_at = ?1, next_attempt_at = NULL
         WHERE status = 'sending'",
        [recovered_at],
    )
    .map_err(db_err)
}

/// 返回待同步徽标使用的未完成出站总数；永久失败项不再阻塞队列，不计入待出站
pub fn outbound_pending_count(conn: &Connection) -> Result<i64, ClientError> {
    conn.query_row(
        "SELECT COUNT(*) FROM outbound_ops
         WHERE status != 'conflict'
           AND NOT (status = 'failed' AND next_attempt_at IS NULL)",
        [],
        |row| row.get(0),
    )
    .map_err(db_err)
}

/// 查找某对象尚未完成的最新同类操作，用于合并连续保存，避免旧版本重复回放
pub fn outbound_latest_open_for(
    conn: &Connection,
    op_type: &str,
    object_pid: &str,
) -> Result<Option<OutboundOpRecord>, ClientError> {
    conn.query_row(
        "SELECT id, op_type, object_type, temp_pid, ref_pid, base_version, payload,
                status, retries, last_error, created_at, updated_at, next_attempt_at
         FROM outbound_ops
         WHERE op_type = ?1 AND temp_pid = ?2 AND status IN ('pending', 'failed')
         ORDER BY id DESC LIMIT 1",
        params![op_type, object_pid],
        row_to_outbound,
    )
    .optional()
    .map_err(db_err)
}

/// 更新尚未 sending 的操作负载；返回 false 时调用方应改为追加新操作
pub fn outbound_update_open(
    conn: &Connection,
    id: i64,
    ref_pid: Option<&str>,
    payload: &str,
    updated_at: &str,
) -> Result<bool, ClientError> {
    let changed = conn
        .execute(
            "UPDATE outbound_ops
             SET ref_pid = ?2, payload = ?3, updated_at = ?4,
                 status = 'pending', last_error = NULL, next_attempt_at = NULL
             WHERE id = ?1 AND status IN ('pending', 'failed')",
            params![id, ref_pid, payload, updated_at],
        )
        .map_err(db_err)?;
    Ok(changed == 1)
}

/// 删除本地临时对象的全部未发送操作；服务端已存在对象不得调用
pub fn outbound_delete_open_for(conn: &Connection, object_pid: &str) -> Result<(), ClientError> {
    conn.execute(
        "DELETE FROM outbound_ops WHERE temp_pid = ?1 AND status != 'sending'",
        [object_pid],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 丢弃指定出站项；仅限上层明确放弃本地变更时使用
pub fn outbound_delete(conn: &Connection, id: i64) -> Result<(), ClientError> {
    conn.execute("DELETE FROM outbound_ops WHERE id = ?1", [id])
        .map_err(db_err)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// 临时 pid 映射与全量事务换绑
// ---------------------------------------------------------------------------

/// 查询临时 pid 映射
pub fn pid_map_get(
    conn: &Connection,
    temp_pid: &str,
) -> Result<Option<PidMapRecord>, ClientError> {
    conn.query_row(
        "SELECT temp_pid, real_pid, object_type, created_at FROM pid_map WHERE temp_pid = ?1",
        [temp_pid],
        |row| {
            Ok(PidMapRecord {
                temp_pid: row.get(0)?,
                real_pid: row.get(1)?,
                object_type: row.get(2)?,
                created_at: row.get(3)?,
            })
        },
    )
    .optional()
    .map_err(db_err)
}

/// 将可能是临时 pid 的输入解析为服务端 pid；无映射时原样返回
pub fn pid_map_resolve(conn: &Connection, pid: &str) -> Result<String, ClientError> {
    let real_pid = conn
        .query_row(
            "SELECT real_pid FROM pid_map WHERE temp_pid = ?1",
            [pid],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(db_err)?;
    Ok(real_pid.unwrap_or_else(|| pid.to_string()))
}

/// 创建回放成功后，在同一事务写 pid_map 并换绑全部本地引用与出站 JSON
///
/// 重复换绑到同一 real_pid 是幂等操作；换绑到不同 real_pid 会回滚并报错。
pub fn pid_rebind(
    conn: &Connection,
    object_type: &str,
    temp_pid: &str,
    real_pid: &str,
    created_at: &str,
) -> Result<(), ClientError> {
    pid_rebind_inner(conn, object_type, temp_pid, real_pid, created_at, None)
}

/// 创建回放成功后，原子完成全量换绑与对应 sending 出站项出队
pub fn pid_rebind_and_complete(
    conn: &Connection,
    object_type: &str,
    temp_pid: &str,
    real_pid: &str,
    created_at: &str,
    outbound_id: i64,
) -> Result<(), ClientError> {
    pid_rebind_inner(
        conn,
        object_type,
        temp_pid,
        real_pid,
        created_at,
        Some(outbound_id),
    )
}

fn pid_rebind_inner(
    conn: &Connection,
    object_type: &str,
    temp_pid: &str,
    real_pid: &str,
    created_at: &str,
    completed_outbound_id: Option<i64>,
) -> Result<(), ClientError> {
    if temp_pid == real_pid {
        return Err(ClientError::Storage(
            "临时 pid 与正式 pid 不能相同".to_string(),
        ));
    }
    with_transaction(conn, |tx| {
        let existing = tx
            .query_row(
                "SELECT real_pid FROM pid_map WHERE temp_pid = ?1",
                [temp_pid],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(db_err)?;
        if let Some(existing) = existing {
            if existing != real_pid {
                return Err(ClientError::Storage(
                    "临时 pid 已映射到其他正式 pid".to_string(),
                ));
            }
        } else {
            tx.execute(
                "INSERT INTO pid_map (temp_pid, real_pid, object_type, created_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![temp_pid, real_pid, object_type, created_at],
            )
            .map_err(db_err)?;
        }

        match object_type {
            "notebook" => pid_rebind_notebook(tx, temp_pid, real_pid)?,
            "note" => pid_rebind_note(tx, temp_pid, real_pid)?,
            "tag" => pid_rebind_tag(tx, temp_pid, real_pid)?,
            "todo_folder" => pid_rebind_todo_folder(tx, temp_pid, real_pid)?,
            "todo" => pid_rebind_todo(tx, temp_pid, real_pid)?,
            "mindmap_folder" => pid_rebind_mindmap_folder(tx, temp_pid, real_pid)?,
            "mindmap" => pid_rebind_mindmap(tx, temp_pid, real_pid)?,
            "file" => pid_rebind_file(tx, temp_pid, real_pid)?,
            "mindmap_attachment" => {
                tx.execute(
                    "UPDATE mindmap_attachments SET pid = ?2 WHERE pid = ?1",
                    params![temp_pid, real_pid],
                )
                .map_err(db_err)?;
            }
            _ => {
                return Err(ClientError::Storage(format!(
                    "不支持换绑的对象类型：{object_type}"
                )))
            }
        }

        // 所有对象的出站直接引用都换绑；payload 仅替换完整 JSON 字符串值。
        tx.execute(
            "UPDATE outbound_ops SET temp_pid = ?2 WHERE temp_pid = ?1",
            params![temp_pid, real_pid],
        )
        .map_err(db_err)?;
        tx.execute(
            "UPDATE outbound_ops SET ref_pid = ?2 WHERE ref_pid = ?1",
            params![temp_pid, real_pid],
        )
        .map_err(db_err)?;
        let temp_json = format!("\"{temp_pid}\"");
        let real_json = format!("\"{real_pid}\"");
        tx.execute(
            "UPDATE outbound_ops SET payload = replace(payload, ?1, ?2)
             WHERE instr(payload, ?1) > 0",
            params![temp_json, real_json],
        )
        .map_err(db_err)?;
        if let Some(outbound_id) = completed_outbound_id {
            let completed = outbound_complete(tx, outbound_id)?;
            if !completed {
                return Err(ClientError::Storage(
                    "创建 op 不在 sending 状态，换绑与出队已回滚".to_string(),
                ));
            }
        }
        Ok(())
    })
}

fn pid_rebind_notebook(conn: &Connection, temp: &str, real: &str) -> Result<(), ClientError> {
    conn.execute(
        "UPDATE notebooks SET parent_pid = ?2 WHERE parent_pid = ?1",
        params![temp, real],
    )
    .map_err(db_err)?;
    conn.execute(
        "UPDATE notes SET notebook_pid = ?2 WHERE notebook_pid = ?1",
        params![temp, real],
    )
    .map_err(db_err)?;
    conn.execute(
        "UPDATE notebooks SET pid = ?2 WHERE pid = ?1",
        params![temp, real],
    )
    .map_err(db_err)?;
    Ok(())
}

fn pid_rebind_note(conn: &Connection, temp: &str, real: &str) -> Result<(), ClientError> {
    conn.execute(
        "INSERT OR IGNORE INTO note_tags (note_pid, tag_pid)
         SELECT ?2, tag_pid FROM note_tags WHERE note_pid = ?1",
        params![temp, real],
    )
    .map_err(db_err)?;
    conn.execute("DELETE FROM note_tags WHERE note_pid = ?1", [temp])
        .map_err(db_err)?;
    for sql in [
        "UPDATE note_contents SET note_pid = ?2 WHERE note_pid = ?1",
        "UPDATE notes_fts SET note_pid = ?2 WHERE note_pid = ?1",
        "UPDATE conflicts SET note_pid = ?2 WHERE note_pid = ?1",
        "UPDATE files SET note_pid = ?2 WHERE note_pid = ?1",
        "UPDATE pending_uploads SET note_temp_pid = ?2 WHERE note_temp_pid = ?1",
    ] {
        conn.execute(sql, params![temp, real]).map_err(db_err)?;
    }
    conn.execute(
        "UPDATE notes SET pid = ?2, server_pid = ?2 WHERE pid = ?1",
        params![temp, real],
    )
    .map_err(db_err)?;
    Ok(())
}

fn pid_rebind_tag(conn: &Connection, temp: &str, real: &str) -> Result<(), ClientError> {
    conn.execute(
        "INSERT OR IGNORE INTO note_tags (note_pid, tag_pid)
         SELECT note_pid, ?2 FROM note_tags WHERE tag_pid = ?1",
        params![temp, real],
    )
    .map_err(db_err)?;
    conn.execute("DELETE FROM note_tags WHERE tag_pid = ?1", [temp])
        .map_err(db_err)?;
    conn.execute(
        "UPDATE tags SET pid = ?2 WHERE pid = ?1",
        params![temp, real],
    )
    .map_err(db_err)?;
    Ok(())
}

fn pid_rebind_todo_folder(conn: &Connection, temp: &str, real: &str) -> Result<(), ClientError> {
    conn.execute(
        "UPDATE todo_folders SET parent_pid = ?2 WHERE parent_pid = ?1",
        params![temp, real],
    )
    .map_err(db_err)?;
    conn.execute(
        "UPDATE todos SET folder_pid = ?2 WHERE folder_pid = ?1",
        params![temp, real],
    )
    .map_err(db_err)?;
    conn.execute(
        "UPDATE todo_folders SET pid = ?2 WHERE pid = ?1",
        params![temp, real],
    )
    .map_err(db_err)?;
    Ok(())
}

fn pid_rebind_todo(conn: &Connection, temp: &str, real: &str) -> Result<(), ClientError> {
    conn.execute(
        "UPDATE todos SET pid = ?2, server_pid = ?2 WHERE pid = ?1",
        params![temp, real],
    )
    .map_err(db_err)?;
    Ok(())
}

fn pid_rebind_mindmap_folder(
    conn: &Connection,
    temp: &str,
    real: &str,
) -> Result<(), ClientError> {
    conn.execute(
        "UPDATE mindmap_folders SET parent_pid = ?2 WHERE parent_pid = ?1",
        params![temp, real],
    )
    .map_err(db_err)?;
    conn.execute(
        "UPDATE mindmaps SET folder_pid = ?2 WHERE folder_pid = ?1",
        params![temp, real],
    )
    .map_err(db_err)?;
    conn.execute(
        "UPDATE mindmap_folders SET pid = ?2 WHERE pid = ?1",
        params![temp, real],
    )
    .map_err(db_err)?;
    Ok(())
}

fn pid_rebind_mindmap(conn: &Connection, temp: &str, real: &str) -> Result<(), ClientError> {
    conn.execute(
        "UPDATE mindmaps SET pid = ?2, server_pid = ?2 WHERE pid = ?1",
        params![temp, real],
    )
    .map_err(db_err)?;
    Ok(())
}

fn pid_rebind_file(conn: &Connection, temp: &str, real: &str) -> Result<(), ClientError> {
    conn.execute(
        "UPDATE files SET pid = ?2 WHERE pid = ?1",
        params![temp, real],
    )
    .map_err(db_err)?;
    conn.execute(
        "UPDATE pending_uploads SET file_pid = ?2 WHERE file_pid = ?1",
        params![temp, real],
    )
    .map_err(db_err)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// 409 冲突 conflicts
// ---------------------------------------------------------------------------

/// 新增冲突留档并返回 id；本地正文与服务端正文均原样保存
pub fn conflict_create(conn: &Connection, conflict: &NewConflict) -> Result<i64, ClientError> {
    conn.execute(
        "INSERT INTO conflicts
            (note_pid, server_version, server_content, local_content, state, created_at)
         VALUES (?1, ?2, ?3, ?4, 'open', ?5)",
        params![
            conflict.note_pid,
            conflict.server_version,
            conflict.server_content,
            conflict.local_content,
            conflict.created_at,
        ],
    )
    .map_err(db_err)?;
    Ok(conn.last_insert_rowid())
}

/// 查询冲突副本笔记标题。
///
/// 冲突副本与冲突留档同批创建，用 created_at 关联；查不到说明副本已被删除。
/// 用于告诉用户「本地内容存到哪里去了」，否则冲突中心只显示版本号看不出所以然。
pub fn conflict_copy_title(conn: &Connection, created_at: &str) -> Result<Option<String>, ClientError> {
    conn.query_row(
        "SELECT title FROM notes
         WHERE is_conflict_copy = 1 AND created_at = ?1
         ORDER BY pid LIMIT 1",
        [created_at],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .map_err(db_err)
}

/// 按 id 读取冲突留档
pub fn conflict_get(conn: &Connection, id: i64) -> Result<Option<ConflictRecord>, ClientError> {
    conn.query_row(
        "SELECT id, note_pid, server_version, server_content, local_content, state, created_at
         FROM conflicts WHERE id = ?1",
        [id],
        row_to_conflict,
    )
    .optional()
    .map_err(db_err)
}

/// 列出全部未解决冲突，最早发生的优先
pub fn conflicts_list_open(conn: &Connection) -> Result<Vec<ConflictRecord>, ClientError> {
    let mut stmt = conn
        .prepare(
            "SELECT id, note_pid, server_version, server_content, local_content, state, created_at
             FROM conflicts WHERE state IN ('open', 'inbound_skipped') ORDER BY id ASC",
        )
        .map_err(db_err)?;
    let rows = stmt.query_map([], row_to_conflict).map_err(db_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_err)
}

/// 列出一篇笔记的全部冲突留档
pub fn conflicts_list_by_note(
    conn: &Connection,
    note_pid: &str,
) -> Result<Vec<ConflictRecord>, ClientError> {
    let mut stmt = conn
        .prepare(
            "SELECT id, note_pid, server_version, server_content, local_content, state, created_at
             FROM conflicts WHERE note_pid = ?1 ORDER BY id ASC",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map([note_pid], row_to_conflict)
        .map_err(db_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_err)
}

/// 更新冲突处理状态（kept_copy/discarded/copied）
pub fn conflict_set_state(conn: &Connection, id: i64, state: &str) -> Result<(), ClientError> {
    conn.execute(
        "UPDATE conflicts SET state = ?2 WHERE id = ?1",
        params![id, state],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 删除冲突留档；只有用户明确放弃时才调用
pub fn conflict_delete(conn: &Connection, id: i64) -> Result<(), ClientError> {
    conn.execute("DELETE FROM conflicts WHERE id = ?1", [id])
        .map_err(db_err)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// 待上传 pending_uploads
// ---------------------------------------------------------------------------

/// 登记待上传文件，返回自增 id
pub fn pending_upload_enqueue(
    conn: &Connection,
    upload: &NewPendingUpload,
) -> Result<i64, ClientError> {
    conn.execute(
        "INSERT INTO pending_uploads
            (kind, note_temp_pid, local_path, original_name, mime, status,
             file_pid, created_at, retries, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 'pending', NULL, ?6, 0, ?6)",
        params![
            upload.kind,
            upload.note_temp_pid,
            upload.local_path,
            upload.original_name,
            upload.mime,
            upload.created_at,
        ],
    )
    .map_err(db_err)?;
    Ok(conn.last_insert_rowid())
}

/// 将待上传记录与本地临时文件 PID 关联，后续换绑为正式 PID
pub fn pending_upload_bind_file(
    conn: &Connection,
    id: i64,
    file_pid: &str,
) -> Result<(), ClientError> {
    conn.execute(
        "UPDATE pending_uploads SET file_pid = ?2 WHERE id = ?1",
        params![id, file_pid],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 按 id 读取待上传记录
pub fn pending_upload_get(
    conn: &Connection,
    id: i64,
) -> Result<Option<PendingUploadRecord>, ClientError> {
    conn.query_row(
        "SELECT id, kind, note_temp_pid, local_path, original_name, mime, status,
                file_pid, created_at, retries, last_error, updated_at
         FROM pending_uploads WHERE id = ?1",
        [id],
        row_to_pending_upload,
    )
    .optional()
    .map_err(db_err)
}

/// 按 FIFO 列出待上传及失败待重试的文件
pub fn pending_uploads_list_retryable(
    conn: &Connection,
) -> Result<Vec<PendingUploadRecord>, ClientError> {
    let mut stmt = conn
        .prepare(
            "SELECT id, kind, note_temp_pid, local_path, original_name, mime, status,
                    file_pid, created_at, retries, last_error, updated_at
             FROM pending_uploads WHERE status IN ('pending', 'failed') ORDER BY id ASC",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map([], row_to_pending_upload)
        .map_err(db_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_err)
}

/// 上传成功后记录正式文件 pid
pub fn pending_upload_mark_uploaded(
    conn: &Connection,
    id: i64,
    file_pid: &str,
    uploaded_at: &str,
) -> Result<(), ClientError> {
    conn.execute(
        "UPDATE pending_uploads
         SET status = 'uploaded', file_pid = ?2, last_error = NULL, updated_at = ?3
         WHERE id = ?1",
        params![id, file_pid, uploaded_at],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 保留上传失败原因并累计重试次数
pub fn pending_upload_mark_failed(
    conn: &Connection,
    id: i64,
    error: &str,
    failed_at: &str,
) -> Result<(), ClientError> {
    conn.execute(
        "UPDATE pending_uploads
         SET status = 'failed', retries = retries + 1, last_error = ?2, updated_at = ?3
         WHERE id = ?1",
        params![id, error, failed_at],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 将失败项恢复为待上传状态
pub fn pending_upload_retry(
    conn: &Connection,
    id: i64,
    retry_at: &str,
) -> Result<(), ClientError> {
    conn.execute(
        "UPDATE pending_uploads
         SET status = 'pending', last_error = NULL, updated_at = ?2
         WHERE id = ?1 AND status = 'failed'",
        params![id, retry_at],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 删除已上传或已放弃的记录；pending 文件本体由 files 模块清理
pub fn pending_upload_delete(conn: &Connection, id: i64) -> Result<(), ClientError> {
    conn.execute("DELETE FROM pending_uploads WHERE id = ?1", [id])
        .map_err(db_err)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// 个人偏好 preferences_cache
// ---------------------------------------------------------------------------

/// 整体写入个人偏好 JSON
pub fn preferences_upsert(
    conn: &Connection,
    preferences: &PreferencesRecord,
) -> Result<(), ClientError> {
    conn.execute(
        "INSERT INTO preferences_cache (id, payload, updated_at) VALUES (1, ?1, ?2)
         ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at",
        params![preferences.payload, preferences.updated_at],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 读取个人偏好 JSON；未缓存时返回 None
pub fn preferences_get(conn: &Connection) -> Result<Option<PreferencesRecord>, ClientError> {
    conn.query_row(
        "SELECT payload, updated_at FROM preferences_cache WHERE id = 1",
        [],
        |row| {
            Ok(PreferencesRecord {
                payload: row.get(0)?,
                updated_at: row.get(1)?,
            })
        },
    )
    .optional()
    .map_err(db_err)
}

/// 清除个人偏好缓存
pub fn preferences_delete(conn: &Connection) -> Result<(), ClientError> {
    conn.execute("DELETE FROM preferences_cache WHERE id = 1", [])
        .map_err(db_err)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Todo 文件夹与事项
// ---------------------------------------------------------------------------

/// 写入或更新 Todo 文件夹
pub fn todo_folder_upsert(conn: &Connection, folder: &TodoFolderRecord) -> Result<(), ClientError> {
    conn.execute(
        "INSERT INTO todo_folders
            (pid, parent_pid, owner_pid, title, sort_order, created_at, updated_at, deleted_at, dirty)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(pid) DO UPDATE SET
            parent_pid = excluded.parent_pid,
            owner_pid = excluded.owner_pid,
            title = excluded.title,
            sort_order = excluded.sort_order,
            updated_at = excluded.updated_at,
            deleted_at = excluded.deleted_at,
            dirty = excluded.dirty",
        params![
            folder.pid,
            folder.parent_pid,
            folder.owner_pid,
            folder.title,
            folder.sort_order,
            folder.created_at,
            folder.updated_at,
            folder.deleted_at,
            folder.dirty as i64,
        ],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 按 pid 读取 Todo 文件夹
pub fn todo_folder_get(
    conn: &Connection,
    pid: &str,
) -> Result<Option<TodoFolderRecord>, ClientError> {
    conn.query_row(
        "SELECT pid, parent_pid, owner_pid, title, sort_order, created_at, updated_at, deleted_at, dirty
         FROM todo_folders WHERE pid = ?1",
        [pid],
        row_to_todo_folder,
    )
    .optional()
    .map_err(db_err)
}

/// 列出未删除 Todo 文件夹，供本地构建文件夹树
pub fn todo_folders_list(conn: &Connection) -> Result<Vec<TodoFolderRecord>, ClientError> {
    let mut stmt = conn
        .prepare(
            "SELECT pid, parent_pid, owner_pid, title, sort_order, created_at, updated_at, deleted_at, dirty
             FROM todo_folders WHERE deleted_at IS NULL
             ORDER BY sort_order ASC, title ASC, pid ASC",
        )
        .map_err(db_err)?;
    let rows = stmt.query_map([], row_to_todo_folder).map_err(db_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_err)
}

/// 物理删除 Todo 文件夹缓存；上层应先保证文件夹为空
pub fn todo_folder_delete(conn: &Connection, pid: &str) -> Result<(), ClientError> {
    conn.execute("DELETE FROM todo_folders WHERE pid = ?1", [pid])
        .map_err(db_err)?;
    Ok(())
}

/// 周期全量对账 Todo 文件夹，并在同一事务推进下一次对账时间
///
/// 未回放的 dirty 行绝不删除或覆盖；干净但已不在服务端列表中的行会被移除。
pub fn todo_folders_reconcile(
    conn: &Connection,
    folders: &[TodoFolderRecord],
    reconciled_at: &str,
    next_reconcile_at: &str,
) -> Result<(), ClientError> {
    with_transaction(conn, |tx| {
        tx.execute("DELETE FROM todo_folders WHERE dirty = 0", [])
            .map_err(db_err)?;
        for folder in folders {
            todo_folder_upsert_snapshot(tx, folder)?;
        }
        sync_meta_mark_todo_folders_reconciled(tx, reconciled_at, next_reconcile_at)?;
        Ok(())
    })
}

/// 全量对账专用 upsert：已有 dirty 行保留本地版本
fn todo_folder_upsert_snapshot(
    conn: &Connection,
    folder: &TodoFolderRecord,
) -> Result<(), ClientError> {
    conn.execute(
        "INSERT INTO todo_folders
            (pid, parent_pid, owner_pid, title, sort_order, created_at, updated_at, deleted_at, dirty)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0)
         ON CONFLICT(pid) DO UPDATE SET
            parent_pid = excluded.parent_pid,
            owner_pid = excluded.owner_pid,
            title = excluded.title,
            sort_order = excluded.sort_order,
            updated_at = excluded.updated_at,
            deleted_at = excluded.deleted_at
         WHERE todo_folders.dirty = 0",
        params![
            folder.pid,
            folder.parent_pid,
            folder.owner_pid,
            folder.title,
            folder.sort_order,
            folder.created_at,
            folder.updated_at,
            folder.deleted_at,
        ],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 写入或更新 Todo 事项
pub fn todo_upsert(conn: &Connection, todo: &TodoRecord) -> Result<(), ClientError> {
    conn.execute(
        "INSERT INTO todos
            (pid, server_pid, folder_pid, owner_pid, title, note, done, priority, due_at,
             sort_order, created_at, updated_at, deleted_at, dirty)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
         ON CONFLICT(pid) DO UPDATE SET
            server_pid = excluded.server_pid,
            folder_pid = excluded.folder_pid,
            owner_pid = excluded.owner_pid,
            title = excluded.title,
            note = excluded.note,
            done = excluded.done,
            priority = excluded.priority,
            due_at = excluded.due_at,
            sort_order = excluded.sort_order,
            updated_at = excluded.updated_at,
            deleted_at = excluded.deleted_at,
            dirty = excluded.dirty",
        params![
            todo.pid,
            todo.server_pid,
            todo.folder_pid,
            todo.owner_pid,
            todo.title,
            todo.note,
            todo.done as i64,
            todo.priority,
            todo.due_at,
            todo.sort_order,
            todo.created_at,
            todo.updated_at,
            todo.deleted_at,
            todo.dirty as i64,
        ],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 按 pid 读取 Todo 事项
pub fn todo_get(conn: &Connection, pid: &str) -> Result<Option<TodoRecord>, ClientError> {
    conn.query_row(
        "SELECT pid, server_pid, folder_pid, owner_pid, title, note, done, priority, due_at,
                sort_order, created_at, updated_at, deleted_at, dirty
         FROM todos WHERE pid = ?1",
        [pid],
        row_to_todo,
    )
    .optional()
    .map_err(db_err)
}

/// 列出全部未删除 Todo，未完成优先，再按排序值与创建时间排序
pub fn todos_list(conn: &Connection) -> Result<Vec<TodoRecord>, ClientError> {
    let mut stmt = conn
        .prepare(
            "SELECT pid, server_pid, folder_pid, owner_pid, title, note, done, priority, due_at,
                    sort_order, created_at, updated_at, deleted_at, dirty
             FROM todos WHERE deleted_at IS NULL
             ORDER BY done ASC, sort_order ASC, created_at ASC, pid ASC",
        )
        .map_err(db_err)?;
    let rows = stmt.query_map([], row_to_todo).map_err(db_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_err)
}

/// 列出指定文件夹的 Todo；folder_pid 为 None 时仅列出未分类事项
pub fn todos_list_by_folder(
    conn: &Connection,
    folder_pid: Option<&str>,
) -> Result<Vec<TodoRecord>, ClientError> {
    let mut stmt = conn
        .prepare(
            "SELECT pid, server_pid, folder_pid, owner_pid, title, note, done, priority, due_at,
                    sort_order, created_at, updated_at, deleted_at, dirty
             FROM todos
             WHERE deleted_at IS NULL AND (
                (?1 IS NULL AND folder_pid IS NULL) OR folder_pid = ?1
             )
             ORDER BY done ASC, sort_order ASC, created_at ASC, pid ASC",
        )
        .map_err(db_err)?;
    let rows = stmt.query_map([folder_pid], row_to_todo).map_err(db_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_err)
}

/// 物理删除 Todo 缓存；软删除请通过 todo_upsert 写 deleted_at
pub fn todo_delete(conn: &Connection, pid: &str) -> Result<(), ClientError> {
    conn.execute("DELETE FROM todos WHERE pid = ?1", [pid])
        .map_err(db_err)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// 思维导图、文件夹与附件元数据
// ---------------------------------------------------------------------------

/// 写入或更新思维导图文件夹
pub fn mindmap_folder_upsert(
    conn: &Connection,
    folder: &MindmapFolderRecord,
) -> Result<(), ClientError> {
    conn.execute(
        "INSERT INTO mindmap_folders
            (pid, parent_pid, owner_pid, title, sort_order, created_at, updated_at, deleted_at, dirty)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(pid) DO UPDATE SET
            parent_pid = excluded.parent_pid,
            owner_pid = excluded.owner_pid,
            title = excluded.title,
            sort_order = excluded.sort_order,
            updated_at = excluded.updated_at,
            deleted_at = excluded.deleted_at,
            dirty = excluded.dirty",
        params![
            folder.pid,
            folder.parent_pid,
            folder.owner_pid,
            folder.title,
            folder.sort_order,
            folder.created_at,
            folder.updated_at,
            folder.deleted_at,
            folder.dirty as i64,
        ],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 按 pid 读取思维导图文件夹
pub fn mindmap_folder_get(
    conn: &Connection,
    pid: &str,
) -> Result<Option<MindmapFolderRecord>, ClientError> {
    conn.query_row(
        "SELECT pid, parent_pid, owner_pid, title, sort_order, created_at, updated_at, deleted_at, dirty
         FROM mindmap_folders WHERE pid = ?1",
        [pid],
        row_to_mindmap_folder,
    )
    .optional()
    .map_err(db_err)
}

/// 列出未删除思维导图文件夹，供本地构建文件夹树
pub fn mindmap_folders_list(conn: &Connection) -> Result<Vec<MindmapFolderRecord>, ClientError> {
    let mut stmt = conn
        .prepare(
            "SELECT pid, parent_pid, owner_pid, title, sort_order, created_at, updated_at, deleted_at, dirty
             FROM mindmap_folders WHERE deleted_at IS NULL
             ORDER BY sort_order ASC, title ASC, pid ASC",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map([], row_to_mindmap_folder)
        .map_err(db_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_err)
}

/// 物理删除思维导图文件夹缓存；上层应先保证文件夹为空
pub fn mindmap_folder_delete(conn: &Connection, pid: &str) -> Result<(), ClientError> {
    conn.execute("DELETE FROM mindmap_folders WHERE pid = ?1", [pid])
        .map_err(db_err)?;
    Ok(())
}

/// 写入或更新思维导图元数据，不覆盖已缓存的 data/thumbnail/data_state
pub fn mindmap_upsert(conn: &Connection, mindmap: &MindmapRecord) -> Result<(), ClientError> {
    conn.execute(
        "INSERT INTO mindmaps
            (pid, server_pid, folder_pid, owner_pid, title, data_state,
             created_at, updated_at, deleted_at, dirty)
         VALUES (?1, ?2, NULLIF(?3, ''), ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT(pid) DO UPDATE SET
            server_pid = excluded.server_pid,
            folder_pid = NULLIF(excluded.folder_pid, ''),
            owner_pid = excluded.owner_pid,
            title = excluded.title,
            updated_at = excluded.updated_at,
            deleted_at = excluded.deleted_at,
            dirty = excluded.dirty",
        params![
            mindmap.pid,
            mindmap.server_pid,
            mindmap.folder_pid,
            mindmap.owner_pid,
            mindmap.title,
            mindmap.data_state,
            mindmap.created_at,
            mindmap.updated_at,
            mindmap.deleted_at,
            mindmap.dirty as i64,
        ],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 按 pid 读取思维导图元数据，不读取 data/thumbnail
pub fn mindmap_get(conn: &Connection, pid: &str) -> Result<Option<MindmapRecord>, ClientError> {
    conn.query_row(
        "SELECT pid, server_pid, folder_pid, owner_pid, title, data_state,
                created_at, updated_at, deleted_at, dirty
         FROM mindmaps WHERE pid = ?1",
        [pid],
        row_to_mindmap,
    )
    .optional()
    .map_err(db_err)
}

/// 列出全部未删除思维导图元数据，不读取 data/thumbnail
pub fn mindmaps_list(conn: &Connection) -> Result<Vec<MindmapRecord>, ClientError> {
    let mut stmt = conn
        .prepare(
            "SELECT pid, server_pid, folder_pid, owner_pid, title, data_state,
                    created_at, updated_at, deleted_at, dirty
             FROM mindmaps WHERE deleted_at IS NULL ORDER BY updated_at DESC, pid ASC",
        )
        .map_err(db_err)?;
    let rows = stmt.query_map([], row_to_mindmap).map_err(db_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_err)
}

/// 按文件夹列出思维导图元数据；None 表示未分类，不读取 data/thumbnail
pub fn mindmaps_list_by_folder(
    conn: &Connection,
    folder_pid: Option<&str>,
) -> Result<Vec<MindmapRecord>, ClientError> {
    let mut stmt = conn
        .prepare(
            "SELECT pid, server_pid, folder_pid, owner_pid, title, data_state,
                    created_at, updated_at, deleted_at, dirty
             FROM mindmaps
             WHERE deleted_at IS NULL AND (
                (?1 IS NULL AND COALESCE(folder_pid, '') = '') OR folder_pid = ?1
             )
             ORDER BY updated_at DESC, pid ASC",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map([folder_pid], row_to_mindmap)
        .map_err(db_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_err)
}

/// 仅按详情写入 data/thumbnail/data_state，列表缓存仍只读元数据
pub fn mindmap_content_upsert(
    conn: &Connection,
    content: &MindmapContentRecord,
) -> Result<(), ClientError> {
    conn.execute(
        "UPDATE mindmaps
         SET data = ?2, thumbnail = ?3, data_state = ?4, updated_at = ?5
         WHERE pid = ?1",
        params![
            content.mindmap_pid,
            content.data,
            content.thumbnail,
            content.data_state,
            content.updated_at,
        ],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 按需读取思维导图详情；data 尚未缓存时返回 None
pub fn mindmap_content_get(
    conn: &Connection,
    mindmap_pid: &str,
) -> Result<Option<MindmapContentRecord>, ClientError> {
    conn.query_row(
        "SELECT pid, data, thumbnail, data_state, updated_at
         FROM mindmaps WHERE pid = ?1 AND data IS NOT NULL",
        [mindmap_pid],
        |row| {
            Ok(MindmapContentRecord {
                mindmap_pid: row.get(0)?,
                data: row.get(1)?,
                thumbnail: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
                data_state: row.get(3)?,
                updated_at: row.get(4)?,
            })
        },
    )
    .optional()
    .map_err(db_err)
}

/// 原子写入思维导图元数据与可选详情，供 pull 快照落库
pub fn mindmap_snapshot_upsert(
    conn: &Connection,
    mindmap: &MindmapRecord,
    content: Option<&MindmapContentRecord>,
) -> Result<(), ClientError> {
    with_transaction(conn, |tx| {
        mindmap_snapshot_upsert_in_transaction(tx, mindmap, content)
    })
}

/// 在外层事务内写入思维导图快照，供 pull 快照与 seq 原子提交
pub fn mindmap_snapshot_upsert_in_transaction(
    conn: &Connection,
    mindmap: &MindmapRecord,
    content: Option<&MindmapContentRecord>,
) -> Result<(), ClientError> {
    mindmap_upsert(conn, mindmap)?;
    if let Some(content) = content {
        mindmap_content_upsert(conn, content)?;
    }
    Ok(())
}

/// 物理删除思维导图缓存；附件元数据属于独立上传链路，不随导图级联删除
pub fn mindmap_delete(conn: &Connection, pid: &str) -> Result<(), ClientError> {
    conn.execute("DELETE FROM mindmaps WHERE pid = ?1", [pid])
        .map_err(db_err)?;
    Ok(())
}

/// 写入或更新思维导图附件元数据，不保存文件本体
pub fn mindmap_attachment_upsert(
    conn: &Connection,
    attachment: &MindmapAttachmentRecord,
) -> Result<(), ClientError> {
    conn.execute(
        "INSERT INTO mindmap_attachments
            (pid, owner_pid, name, mime_type, size_bytes, created_at, updated_at, deleted_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(pid) DO UPDATE SET
            owner_pid = excluded.owner_pid,
            name = excluded.name,
            mime_type = excluded.mime_type,
            size_bytes = excluded.size_bytes,
            updated_at = excluded.updated_at,
            deleted_at = excluded.deleted_at",
        params![
            attachment.pid,
            attachment.owner_pid,
            attachment.name,
            attachment.mime_type,
            attachment.size_bytes,
            attachment.created_at,
            attachment.updated_at,
            attachment.deleted_at,
        ],
    )
    .map_err(db_err)?;
    Ok(())
}

/// 按 pid 读取思维导图附件元数据
pub fn mindmap_attachment_get(
    conn: &Connection,
    pid: &str,
) -> Result<Option<MindmapAttachmentRecord>, ClientError> {
    conn.query_row(
        "SELECT pid, owner_pid, name, mime_type, size_bytes, created_at, updated_at, deleted_at
         FROM mindmap_attachments WHERE pid = ?1",
        [pid],
        |row| {
            Ok(MindmapAttachmentRecord {
                pid: row.get(0)?,
                owner_pid: row.get(1)?,
                name: row.get(2)?,
                mime_type: row.get(3)?,
                size_bytes: row.get(4)?,
                created_at: row.get(5)?,
                updated_at: row.get(6)?,
                deleted_at: row.get(7)?,
            })
        },
    )
    .optional()
    .map_err(db_err)
}

/// 列出指定用户的思维导图附件元数据，不读取附件本体
pub fn mindmap_attachments_list(
    conn: &Connection,
    owner_pid: &str,
) -> Result<Vec<MindmapAttachmentRecord>, ClientError> {
    let mut stmt = conn
        .prepare(
            "SELECT pid, owner_pid, name, mime_type, size_bytes, created_at, updated_at, deleted_at
             FROM mindmap_attachments
             WHERE owner_pid = ?1 AND deleted_at IS NULL
             ORDER BY created_at DESC, pid ASC",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map([owner_pid], |row| {
            Ok(MindmapAttachmentRecord {
                pid: row.get(0)?,
                owner_pid: row.get(1)?,
                name: row.get(2)?,
                mime_type: row.get(3)?,
                size_bytes: row.get(4)?,
                created_at: row.get(5)?,
                updated_at: row.get(6)?,
                deleted_at: row.get(7)?,
            })
        })
        .map_err(db_err)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_err)
}

/// 删除思维导图附件元数据
pub fn mindmap_attachment_delete(conn: &Connection, pid: &str) -> Result<(), ClientError> {
    conn.execute("DELETE FROM mindmap_attachments WHERE pid = ?1", [pid])
        .map_err(db_err)?;
    Ok(())
}

// ---------------------------------------------------------------------------
// 行映射辅助：rusqlite 行 → 结构体（仅本模块内部使用）
// ---------------------------------------------------------------------------

fn row_to_notebook(row: &rusqlite::Row) -> rusqlite::Result<NotebookRecord> {
    Ok(NotebookRecord {
        pid: row.get(0)?,
        parent_pid: row.get(1)?,
        owner_pid: row.get(2)?,
        title: row.get(3)?,
        sort_order: row.get(4)?,
        shared_role: row.get(5)?,
        deleted_at: row.get(6)?,
        updated_at: row.get(7)?,
        dirty: row.get::<_, i64>(8)? != 0,
    })
}

fn row_to_note(row: &rusqlite::Row) -> rusqlite::Result<NoteRecord> {
    Ok(NoteRecord {
        pid: row.get(0)?,
        server_pid: row.get(1)?,
        notebook_pid: row.get(2)?,
        owner_pid: row.get(3)?,
        title: row.get(4)?,
        summary: row.get(5)?,
        content_type: row.get(6)?,
        version: row.get(7)?,
        is_pinned: row.get::<_, i64>(8)? != 0,
        is_deleted: row.get::<_, i64>(9)? != 0,
        deleted_at: row.get(10)?,
        content_state: row.get(11)?,
        is_conflict_copy: row.get::<_, i64>(12)? != 0,
        created_at: row.get(13)?,
        updated_at: row.get(14)?,
    })
}

fn row_to_file(row: &rusqlite::Row) -> rusqlite::Result<FileRecord> {
    Ok(FileRecord {
        pid: row.get(0)?,
        kind: row.get(1)?,
        note_pid: row.get(2)?,
        original_name: row.get(3)?,
        mime: row.get(4)?,
        size_bytes: row.get(5)?,
        local_path: row.get(6)?,
        cached_at: row.get(7)?,
    })
}

fn row_to_outbound(row: &rusqlite::Row) -> rusqlite::Result<OutboundOpRecord> {
    Ok(OutboundOpRecord {
        id: row.get(0)?,
        op_type: row.get(1)?,
        object_type: row.get(2)?,
        temp_pid: row.get(3)?,
        ref_pid: row.get(4)?,
        base_version: row.get(5)?,
        payload: row.get(6)?,
        status: row.get(7)?,
        retries: row.get(8)?,
        last_error: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
        next_attempt_at: row.get(12)?,
    })
}

fn row_to_conflict(row: &rusqlite::Row) -> rusqlite::Result<ConflictRecord> {
    Ok(ConflictRecord {
        id: row.get(0)?,
        note_pid: row.get(1)?,
        server_version: row.get(2)?,
        server_content: row.get(3)?,
        local_content: row.get(4)?,
        state: row.get(5)?,
        created_at: row.get(6)?,
    })
}

fn row_to_pending_upload(row: &rusqlite::Row) -> rusqlite::Result<PendingUploadRecord> {
    Ok(PendingUploadRecord {
        id: row.get(0)?,
        kind: row.get(1)?,
        note_temp_pid: row.get(2)?,
        local_path: row.get(3)?,
        original_name: row.get(4)?,
        mime: row.get(5)?,
        status: row.get(6)?,
        file_pid: row.get(7)?,
        created_at: row.get(8)?,
        retries: row.get(9)?,
        last_error: row.get(10)?,
        updated_at: row.get(11)?,
    })
}

fn row_to_todo_folder(row: &rusqlite::Row) -> rusqlite::Result<TodoFolderRecord> {
    Ok(TodoFolderRecord {
        pid: row.get(0)?,
        parent_pid: row.get(1)?,
        owner_pid: row.get(2)?,
        title: row.get(3)?,
        sort_order: row.get(4)?,
        created_at: row.get(5)?,
        updated_at: row.get(6)?,
        deleted_at: row.get(7)?,
        dirty: row.get::<_, i64>(8)? != 0,
    })
}

fn row_to_todo(row: &rusqlite::Row) -> rusqlite::Result<TodoRecord> {
    Ok(TodoRecord {
        pid: row.get(0)?,
        server_pid: row.get(1)?,
        folder_pid: row.get(2)?,
        owner_pid: row.get(3)?,
        title: row.get(4)?,
        note: row.get(5)?,
        done: row.get::<_, i64>(6)? != 0,
        priority: row.get(7)?,
        due_at: row.get(8)?,
        sort_order: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
        deleted_at: row.get(12)?,
        dirty: row.get::<_, i64>(13)? != 0,
    })
}

fn row_to_mindmap_folder(row: &rusqlite::Row) -> rusqlite::Result<MindmapFolderRecord> {
    Ok(MindmapFolderRecord {
        pid: row.get(0)?,
        parent_pid: row.get(1)?,
        owner_pid: row.get(2)?,
        title: row.get(3)?,
        sort_order: row.get(4)?,
        created_at: row.get(5)?,
        updated_at: row.get(6)?,
        deleted_at: row.get(7)?,
        dirty: row.get::<_, i64>(8)? != 0,
    })
}

fn row_to_mindmap(row: &rusqlite::Row) -> rusqlite::Result<MindmapRecord> {
    Ok(MindmapRecord {
        pid: row.get(0)?,
        server_pid: row.get(1)?,
        folder_pid: row.get(2)?,
        owner_pid: row.get(3)?,
        title: row.get(4)?,
        data_state: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
        deleted_at: row.get(8)?,
        dirty: row.get::<_, i64>(9)? != 0,
    })
}

fn row_to_sync_meta(row: &rusqlite::Row) -> rusqlite::Result<SyncMetaRecord> {
    Ok(SyncMetaRecord {
        last_pull_seq: row.get(0)?,
        bootstrap_done: row.get::<_, i64>(1)? != 0,
        last_bootstrap_at: row.get(2)?,
        last_pull_at: row.get(3)?,
        last_push_at: row.get(4)?,
        last_success_at: row.get(5)?,
        last_error: row.get(6)?,
        todo_folders_reconciled_at: row.get(7)?,
        todo_folders_next_reconcile_at: row.get(8)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::migrate;

    /// 构造一个已迁移的内存库（含全部表），供 repo 测试复用
    fn test_conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        migrate(&conn).unwrap();
        conn
    }

    fn sample_notebook(pid: &str, title: &str) -> NotebookRecord {
        NotebookRecord {
            pid: pid.to_string(),
            parent_pid: None,
            owner_pid: "owner".to_string(),
            title: title.to_string(),
            sort_order: 0,
            shared_role: "none".to_string(),
            deleted_at: None,
            updated_at: "2026-01-01T00:00:00Z".to_string(),
            dirty: false,
        }
    }

    fn sample_note(pid: &str, notebook_pid: &str, title: &str) -> NoteRecord {
        NoteRecord {
            pid: pid.to_string(),
            server_pid: None,
            notebook_pid: notebook_pid.to_string(),
            owner_pid: "owner".to_string(),
            title: title.to_string(),
            summary: String::new(),
            content_type: "markdown".to_string(),
            version: 0,
            is_pinned: false,
            is_deleted: false,
            deleted_at: None,
            content_state: "missing".to_string(),
            is_conflict_copy: false,
            created_at: "2026-01-01T00:00:00Z".to_string(),
            updated_at: "2026-01-01T00:00:00Z".to_string(),
        }
    }

    fn sample_todo_folder(pid: &str, title: &str, dirty: bool) -> TodoFolderRecord {
        TodoFolderRecord {
            pid: pid.to_string(),
            parent_pid: None,
            owner_pid: "owner".to_string(),
            title: title.to_string(),
            sort_order: 0,
            created_at: "2026-01-01T00:00:00Z".to_string(),
            updated_at: "2026-01-01T00:00:00Z".to_string(),
            deleted_at: None,
            dirty,
        }
    }

    fn sample_op(object_type: &str, temp_pid: &str) -> NewOutboundOp {
        NewOutboundOp {
            op_type: format!("{object_type}_create"),
            object_type: object_type.to_string(),
            temp_pid: Some(temp_pid.to_string()),
            ref_pid: None,
            base_version: None,
            payload: format!("{{\"pid\":\"{temp_pid}\"}}"),
            created_at: "2026-01-01T00:00:00Z".to_string(),
        }
    }

    #[test]
    fn meta_set_then_get_roundtrip() {
        let conn = test_conn();
        assert_eq!(meta_get(&conn, "k").unwrap(), None);
        meta_set(&conn, "k", "v1").unwrap();
        assert_eq!(meta_get(&conn, "k").unwrap().as_deref(), Some("v1"));
        meta_set(&conn, "k", "v2").unwrap();
        assert_eq!(meta_get(&conn, "k").unwrap().as_deref(), Some("v2"));
    }

    #[test]
    fn notebook_upsert_get_list_delete_roundtrip() {
        let conn = test_conn();
        let nb = sample_notebook("nb1", "工作");
        notebook_upsert(&conn, &nb).unwrap();
        assert_eq!(notebook_get(&conn, "nb1").unwrap().unwrap().title, "工作");
        assert_eq!(notebooks_list(&conn).unwrap().len(), 1);
        notebook_delete(&conn, "nb1").unwrap();
        assert!(notebook_get(&conn, "nb1").unwrap().is_none());
    }

    #[test]
    fn note_snapshot_updates_fts_and_content_atomically() {
        let conn = test_conn();
        let note = sample_note("n1", "nb1", "alpha 标题");
        let content = NoteContentRecord {
            note_pid: "n1".to_string(),
            content: "# 标题\n正文".to_string(),
            rendered_html: None,
            fetched_version: Some(1),
            updated_at: "2026-01-01T00:00:00Z".to_string(),
        };
        note_snapshot_upsert(&conn, &note, Some(&content), None, Some("alpha 正文"))
            .unwrap();
        assert_eq!(note_content_get(&conn, "n1").unwrap().unwrap().content, content.content);
        assert_eq!(notes_fts_search(&conn, "alpha", 10).unwrap()[0].note_pid, "n1");
    }

    #[test]
    fn local_search_supports_chinese_substring_fallback() {
        let conn = test_conn();
        let note = sample_note("n1", "nb1", "中文会议纪要");
        let content = NoteContentRecord {
            note_pid: "n1".to_string(),
            content: "第一周项目进展与离线同步方案".to_string(),
            rendered_html: None,
            fetched_version: Some(1),
            updated_at: "2026-01-01T00:00:00Z".to_string(),
        };
        note_snapshot_upsert(&conn, &note, Some(&content), None, Some("中文会议纪要 第一周项目进展与离线同步方案"))
            .unwrap();
        let results = notes_search_local(&conn, "步方案", None, None).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].pid, "n1");
    }

    #[test]
    fn local_search_notebook_scope_includes_descendants() {
        let conn = test_conn();
        let parent = sample_notebook("parent", "父笔记本");
        let mut child = sample_notebook("child", "子笔记本");
        child.parent_pid = Some(parent.pid.clone());
        let other = sample_notebook("other", "其他笔记本");
        for notebook in [&parent, &child, &other] {
            notebook_upsert(&conn, notebook).unwrap();
        }
        for note in [
            sample_note("n-parent", "parent", "共同关键字 父笔记"),
            sample_note("n-child", "child", "共同关键字 子笔记"),
            sample_note("n-other", "other", "共同关键字 其他笔记"),
        ] {
            note_upsert(&conn, &note).unwrap();
        }

        let results = notes_search_local(&conn, "共同关键字", Some("parent"), None).unwrap();
        let mut pids = results.into_iter().map(|row| row.pid).collect::<Vec<_>>();
        pids.sort();
        assert_eq!(pids, ["n-child", "n-parent"]);
    }

    #[test]
    fn mindmap_unclassified_normalizes_empty_folder_and_reads_legacy_rows() {
        let conn = test_conn();
        let record = MindmapRecord {
            pid: "m1".to_string(),
            server_pid: None,
            folder_pid: Some(String::new()),
            owner_pid: "owner".to_string(),
            title: "未分类导图".to_string(),
            data_state: "dirty".to_string(),
            created_at: "2026-01-01T00:00:00Z".to_string(),
            updated_at: "2026-01-01T00:00:00Z".to_string(),
            deleted_at: None,
            dirty: true,
        };
        mindmap_upsert(&conn, &record).unwrap();
        assert_eq!(mindmap_get(&conn, "m1").unwrap().unwrap().folder_pid, None);

        // 模拟既有版本或服务端快照遗留的空串，读取时仍归入未分类和全部列表。
        conn.execute("UPDATE mindmaps SET folder_pid = '' WHERE pid = 'm1'", [])
            .unwrap();
        assert_eq!(mindmaps_list_by_folder(&conn, None).unwrap().len(), 1);
        assert_eq!(mindmaps_list(&conn).unwrap().len(), 1);
    }

    #[test]
    fn outbound_failed_head_blocks_later_operations() {
        let conn = test_conn();
        let first = outbound_enqueue(&conn, &sample_op("note", "t_first")).unwrap();
        outbound_enqueue(&conn, &sample_op("note", "t_second")).unwrap();
        assert_eq!(outbound_claim_next(&conn, "2026-01-01T00:00:01Z").unwrap().unwrap().id, first);
        outbound_mark_failed(
            &conn,
            first,
            "offline",
            "2026-01-01T00:00:02Z",
            Some("2026-01-01T01:00:00Z"),
        )
        .unwrap();
        assert!(outbound_claim_next(&conn, "2026-01-01T00:00:03Z").unwrap().is_none());
        outbound_retry(&conn, first, "2026-01-01T00:00:04Z").unwrap();
        assert_eq!(outbound_claim_next(&conn, "2026-01-01T00:00:05Z").unwrap().unwrap().id, first);
    }

    #[test]
    fn outbound_permanent_failure_head_does_not_block_later_operations() {
        let conn = test_conn();
        let first = outbound_enqueue(&conn, &sample_op("note", "t_first")).unwrap();
        let second = outbound_enqueue(&conn, &sample_op("note", "t_second")).unwrap();
        assert_eq!(outbound_claim_next(&conn, "2026-01-01T00:00:01Z").unwrap().unwrap().id, first);
        // 永久失败：没有下次尝试时间。
        outbound_mark_failed(&conn, first, "rejected", "2026-01-01T00:00:02Z", None).unwrap();
        assert_eq!(outbound_claim_next(&conn, "2026-01-01T00:00:03Z").unwrap().unwrap().id, second);
        // 永久失败项保留现场但不再计入待出站。
        assert_eq!(outbound_pending_count(&conn).unwrap(), 1);
        outbound_retry(&conn, first, "2026-01-01T00:00:04Z").unwrap();
        assert_eq!(outbound_pending_count(&conn).unwrap(), 2);
    }

    #[test]
    fn pid_rebind_updates_references_and_outbound_payload() {
        let conn = test_conn();
        notebook_upsert(&conn, &sample_notebook("t_nb", "离线本")).unwrap();
        note_upsert(&conn, &sample_note("t_note", "t_nb", "离线笔记")).unwrap();
        outbound_enqueue(&conn, &sample_op("note", "t_note")).unwrap();
        pid_rebind(
            &conn,
            "notebook",
            "t_nb",
            "real_nb",
            "2026-01-01T00:00:00Z",
        )
        .unwrap();
        pid_rebind(
            &conn,
            "note",
            "t_note",
            "real_note",
            "2026-01-01T00:00:00Z",
        )
        .unwrap();
        let note = note_get(&conn, "real_note").unwrap().unwrap();
        assert_eq!(note.notebook_pid, "real_nb");
        assert_eq!(note.server_pid.as_deref(), Some("real_note"));
        let op = outbound_list(&conn).unwrap().remove(0);
        assert_eq!(op.temp_pid.as_deref(), Some("real_note"));
        assert!(op.payload.contains("real_note"));
    }

    #[test]
    fn create_rebind_and_complete_removes_claimed_op() {
        let conn = test_conn();
        note_upsert(&conn, &sample_note("t_create", "nb1", "待创建")).unwrap();
        let id = outbound_enqueue(&conn, &sample_op("note", "t_create")).unwrap();
        outbound_claim_next(&conn, "2026-01-01T00:00:00Z").unwrap();
        pid_rebind_and_complete(
            &conn,
            "note",
            "t_create",
            "real_created",
            "2026-01-01T00:00:01Z",
            id,
        )
        .unwrap();
        assert!(note_get(&conn, "real_created").unwrap().is_some());
        assert!(outbound_get(&conn, id).unwrap().is_none());
        assert_eq!(
            pid_map_resolve(&conn, "t_create").unwrap(),
            "real_created".to_string()
        );
    }

    #[test]
    fn todo_folder_reconcile_preserves_dirty_and_removes_stale() {
        let conn = test_conn();
        todo_folder_upsert(&conn, &sample_todo_folder("dirty", "本地名", true)).unwrap();
        todo_folder_upsert(&conn, &sample_todo_folder("stale", "待清理", false)).unwrap();
        todo_folders_reconcile(
            &conn,
            &[sample_todo_folder("dirty", "服务端名", false)],
            "2026-01-01T00:00:00Z",
            "2026-01-02T00:00:00Z",
        )
        .unwrap();
        assert_eq!(todo_folder_get(&conn, "dirty").unwrap().unwrap().title, "本地名");
        assert!(todo_folder_get(&conn, "stale").unwrap().is_none());
        assert!(!sync_meta_todo_folder_reconcile_due(&conn, "2026-01-01T12:00:00Z").unwrap());
        assert!(sync_meta_todo_folder_reconcile_due(&conn, "2026-01-02T00:00:00Z").unwrap());
    }

    #[test]
    fn tag_and_note_tags_roundtrip() {
        let conn = test_conn();
        tag_upsert(
            &conn,
            &TagRecord {
                pid: "t1".to_string(),
                name: "读书".to_string(),
                dirty: false,
            },
        )
        .unwrap();
        tag_upsert(
            &conn,
            &TagRecord {
                pid: "t2".to_string(),
                name: "工作".to_string(),
                dirty: false,
            },
        )
        .unwrap();
        note_tags_set(&conn, "n1", &["t1".to_string(), "t2".to_string()]).unwrap();
        assert_eq!(note_tags_get(&conn, "n1").unwrap().len(), 2);
        note_tags_set(&conn, "n1", &["t1".to_string()]).unwrap();
        tag_delete(&conn, "t1").unwrap();
        assert!(note_tags_get(&conn, "n1").unwrap().is_empty());
    }

    /// 出站 op 状态决定 note_save_content 选用哪个 base_version：
    /// pending/failed 会复用已有 op 的 base_version；
    /// conflict 不再被复用，保存将退回前端传入的版本号。
    #[test]
    fn outbound_latest_open_for_skips_conflicted_op() {
        let conn = test_conn();
        let id = outbound_enqueue(
            &conn,
            &NewOutboundOp {
                op_type: "note_save_content".to_string(),
                object_type: "note".to_string(),
                temp_pid: Some("n1".to_string()),
                ref_pid: None,
                base_version: Some(7),
                payload: "{}".to_string(),
                created_at: "2026-01-01T00:00:00Z".to_string(),
            },
        )
        .unwrap();

        // pending 状态可复用，base_version 来自已有 op
        let open = outbound_latest_open_for(&conn, "note_save_content", "n1").unwrap();
        assert_eq!(open.map(|op| op.base_version), Some(Some(7)));

        // 标记冲突后不再复用：后续保存会退回前端传入的版本号
        conn.execute(
            "UPDATE outbound_ops SET status = 'sending' WHERE id = ?1",
            [id],
        )
        .unwrap();
        outbound_mark_conflict(&conn, id, "版本冲突", "2026-01-01T00:00:00Z").unwrap();
        let open = outbound_latest_open_for(&conn, "note_save_content", "n1").unwrap();
        assert!(open.is_none());
    }

    /// 未处理冲突是保存拦截的依据：state='open' 时拦截，处理后解除
    #[test]
    fn note_has_open_conflict_tracks_unresolved_conflicts() {
        let conn = test_conn();
        assert!(!note_has_open_conflict(&conn, "n1").unwrap());

        conflict_create(
            &conn,
            &NewConflict {
                note_pid: "n1".to_string(),
                server_version: 3,
                server_content: Some("服务端内容".to_string()),
                local_content: "本地内容".to_string(),
                created_at: "2026-01-01T00:00:00Z".to_string(),
            },
        )
        .unwrap();
        assert!(note_has_open_conflict(&conn, "n1").unwrap());

        // 处理后解除拦截
        conflict_set_state(&conn, 1, "kept_copy").unwrap();
        assert!(!note_has_open_conflict(&conn, "n1").unwrap());

        // 其他笔记不受影响
        assert!(!note_has_open_conflict(&conn, "n2").unwrap());
    }

    /// 冲突副本标题按「is_conflict_copy + created_at」关联：
    /// 冲突中心要靠它告诉用户「本地内容存到了哪篇笔记」，
    /// 关联错了就会指向普通笔记或查不到，冲突原因就说不清。
    #[test]
    fn conflict_copy_title_matches_only_the_copy_note() {
        let conn = test_conn();
        let created_at = "2026-01-02T03:04:05Z";

        let mut copy = sample_note("copy_pid", "nb1", "原标题 的冲突副本 2026-01-02 03:04:05 UTC");
        copy.is_conflict_copy = true;
        copy.created_at = created_at.to_string();
        note_upsert(&conn, &copy).unwrap();

        // 同一时刻创建的普通笔记不能被误认成冲突副本
        let mut normal = sample_note("normal_pid", "nb1", "普通笔记");
        normal.created_at = created_at.to_string();
        note_upsert(&conn, &normal).unwrap();

        assert_eq!(
            conflict_copy_title(&conn, created_at).unwrap().as_deref(),
            Some("原标题 的冲突副本 2026-01-02 03:04:05 UTC")
        );

        // 没有对应副本时返回空，调用方据此隐藏「冲突副本」一行
        assert_eq!(conflict_copy_title(&conn, "2026-01-01T00:00:00Z").unwrap(), None);
    }
}
