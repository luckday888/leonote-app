// 本地 SQLite 数据库模块
// 依赖方向：db 是最底层，不依赖 api/sync/commands

mod local_history;
mod local_trash;
mod models;
mod received_shares;
mod repo;

use rusqlite::Connection;
use tauri::Manager;

pub use local_history::*;
pub use local_trash::*;
pub use models::*;
pub use received_shares::*;
pub use repo::*;

/// 数据库文件相对 app_data_dir 的文件名
pub const DB_FILE: &str = "leonote.db";

/// 打开（必要时创建）本地数据库连接，并执行版本化迁移
pub fn open(app: &tauri::AppHandle) -> Result<Connection, crate::error::ClientError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| crate::error::ClientError::Storage(format!("获取数据目录失败：{e}")))?;
    std::fs::create_dir_all(&dir).map_err(|e| crate::error::ClientError::Storage(e.to_string()))?;

    let path = dir.join(DB_FILE);
    let conn =
        Connection::open(&path).map_err(|e| crate::error::ClientError::Storage(e.to_string()))?;

    // 基础 PRAGMA：开启外键、WAL 提升并发读写性能
    conn.pragma_update(None, "journal_mode", "WAL")
        .map_err(|e| crate::error::ClientError::Storage(e.to_string()))?;
    conn.pragma_update(None, "foreign_keys", "ON")
        .map_err(|e| crate::error::ClientError::Storage(e.to_string()))?;

    migrate(&conn)?;
    Ok(conn)
}

/// 执行版本化迁移：按序应用 migrations/ 下未执行的 SQL
pub(crate) fn migrate(conn: &Connection) -> Result<(), crate::error::ClientError> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version    TEXT PRIMARY KEY,
            applied_at TEXT NOT NULL
        );",
    )
    .map_err(|e| crate::error::ClientError::Storage(e.to_string()))?;

    // 迁移清单：版本号 → 内嵌 SQL 文件内容
    let migrations: &[(&str, &str)] = &[
        ("0001_init", include_str!("../../migrations/0001_init.sql")),
        (
            "0002_sync_modules",
            include_str!("../../migrations/0002_sync_modules.sql"),
        ),
        (
            "0003_local_history",
            include_str!("../../migrations/0003_local_history.sql"),
        ),
        (
            "0004_received_shares",
            include_str!("../../migrations/0004_received_shares.sql"),
        ),
        // 后续版本在此追加，一经发布只增不改
    ];

    for (version, sql) in migrations {
        let applied: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM schema_migrations WHERE version = ?1",
                [version],
                |row| row.get(0),
            )
            .map_err(|e| crate::error::ClientError::Storage(e.to_string()))?;

        if applied == 0 {
            let tx = conn
                .unchecked_transaction()
                .map_err(|e| crate::error::ClientError::Storage(e.to_string()))?;
            let now = chrono::Utc::now().to_rfc3339();
            tx.execute_batch(sql)
                .map_err(|e| crate::error::ClientError::Storage(e.to_string()))?;
            tx.execute(
                "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                rusqlite::params![version, now],
            )
            .map_err(|e| crate::error::ClientError::Storage(e.to_string()))?;
            tx.commit()
                .map_err(|e| crate::error::ClientError::Storage(e.to_string()))?;
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 空库迁移幂等：连续执行两次迁移，第二次应无副作用
    #[test]
    fn migration_is_idempotent() {
        let conn = Connection::open_in_memory().unwrap();
        migrate(&conn).unwrap();
        migrate(&conn).unwrap();

        // meta 表应当已创建
        let has_meta: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='meta'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(has_meta, 1);
    }

    /// 迁移版本只记录一次
    #[test]
    fn migration_version_recorded_once() {
        let conn = Connection::open_in_memory().unwrap();
        migrate(&conn).unwrap();
        migrate(&conn).unwrap();

        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM schema_migrations WHERE version='0001_init'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
    }
}
