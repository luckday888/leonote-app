// 本地收到的分享缓存：服务端为准、成功拉取后整表替换，离线时直接读本地渲染。
// 不参与出站同步，也不写 FTS；只缓存"别人共享给我"的条目元信息。

use rusqlite::{params, Connection};
use serde::Serialize;

use crate::error::ClientError;

fn db_err(error: rusqlite::Error) -> ClientError {
    ClientError::Storage(error.to_string())
}

/// 本地缓存的一条收到的分享（与 api::shares::ReceivedShare 字段一一对应）
#[derive(Debug, Clone, Serialize)]
pub struct LocalReceivedShare {
    pub target_type: String,
    pub target_pid: String,
    pub target_title: String,
    pub permission: String,
    pub owner_email: String,
    pub created_at: String,
}

/// 整表替换收到的分享缓存；空列表表示服务端确认无共享内容，清空本地缓存。
pub fn received_shares_replace(
    conn: &Connection,
    shares: &[LocalReceivedShare],
) -> Result<(), ClientError> {
    let tx = conn.unchecked_transaction().map_err(db_err)?;
    tx.execute("DELETE FROM received_shares", []).map_err(db_err)?;
    let mut stmt = tx
        .prepare(
            "INSERT INTO received_shares
                (target_type, target_pid, target_title, permission, owner_email, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(target_type, target_pid) DO UPDATE SET
                target_title = excluded.target_title,
                permission   = excluded.permission,
                owner_email  = excluded.owner_email,
                created_at   = excluded.created_at,
                updated_at   = excluded.updated_at",
        )
        .map_err(db_err)?;
    let now = chrono::Utc::now().to_rfc3339();
    for share in shares {
        stmt.execute(params![
            share.target_type,
            share.target_pid,
            share.target_title,
            share.permission,
            share.owner_email,
            share.created_at,
            now,
        ])
        .map_err(db_err)?;
    }
    drop(stmt);
    tx.commit().map_err(db_err)
}

/// 读取本地缓存的收到的分享，按创建时间倒序
pub fn received_shares_list(conn: &Connection) -> Result<Vec<LocalReceivedShare>, ClientError> {
    let mut stmt = conn
        .prepare(
            "SELECT target_type, target_pid, target_title, permission, owner_email, created_at
             FROM received_shares ORDER BY created_at DESC, target_pid ASC",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map([], |row| {
            Ok(LocalReceivedShare {
                target_type: row.get(0)?,
                target_pid: row.get(1)?,
                target_title: row.get(2)?,
                permission: row.get(3)?,
                owner_email: row.get(4)?,
                created_at: row.get(5)?,
            })
        })
        .map_err(db_err)?;
    let mut items = Vec::new();
    for row in rows {
        items.push(row.map_err(db_err)?);
    }
    Ok(items)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::migrate;

    fn test_conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        migrate(&conn).unwrap();
        conn
    }

    fn share(pid: &str) -> LocalReceivedShare {
        LocalReceivedShare {
            target_type: "note".to_string(),
            target_pid: format!("N{pid}"),
            target_title: format!("标题{pid}"),
            permission: "read".to_string(),
            owner_email: "test@test.com".to_string(),
            created_at: "2026-12-06T12:00:00+08:00".to_string(),
        }
    }

    #[test]
    fn replace_then_list_keeps_latest_snapshot() {
        let conn = test_conn();
        received_shares_replace(&conn, &[share("S1"), share("S2")]).unwrap();
        assert_eq!(received_shares_list(&conn).unwrap().len(), 2);

        // 整表替换：旧条目不残留
        received_shares_replace(&conn, &[share("S3")]).unwrap();
        let items = received_shares_list(&conn).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].target_pid, "NS3");
    }

    #[test]
    fn replace_with_empty_list_clears_cache() {
        let conn = test_conn();
        received_shares_replace(&conn, &[share("S1")]).unwrap();
        received_shares_replace(&conn, &[]).unwrap();
        assert!(received_shares_list(&conn).unwrap().is_empty());
    }

    #[test]
    fn same_target_updates_in_place() {
        let conn = test_conn();
        received_shares_replace(&conn, &[share("S1")]).unwrap();
        let mut updated = share("S1");
        updated.target_title = "新标题".to_string();
        updated.permission = "write".to_string();
        received_shares_replace(&conn, &[updated]).unwrap();
        let items = received_shares_list(&conn).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].target_title, "新标题");
        assert_eq!(items[0].permission, "write");
    }
}
