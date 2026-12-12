// 409 冲突：重新读取服务端事实，并交由 store 原子留档、回滚和创建本地副本

use chrono::{DateTime, Utc};

use crate::api::ApiClient;

use super::api::{self, NoteSnapshot};
use super::outbound::new_temp_pid;
use super::store::{ConflictDraft, ConflictRecord, ConflictStore, OutboundOperation, OutboundOp};
use super::SyncError;

/// 冲突副本标题，保留原标题并追加可辨识的 UTC 时间。
pub fn conflict_copy_title(original_title: &str, at: DateTime<Utc>) -> String {
    format!(
        "{} 的冲突副本 {}",
        original_title,
        at.format("%Y-%m-%d %H:%M:%S UTC")
    )
}

/// 409 后先 GET 当前元数据与正文，再执行本地原子冲突处理。
///
/// 服务端 409 不保证回传 current_version/server_content，因此绝不使用过期队列内容
/// 充当服务端版本。GET 或 store 任一步失败，原 op 与本地正文均保持现场。
pub async fn fetch_and_apply_conflict<S>(
    client: &ApiClient,
    store: &S,
    op: &OutboundOp,
) -> Result<ConflictRecord, SyncError>
where
    S: ConflictStore,
{
    let note_pid = op
        .object_pid()
        .filter(|pid| !pid.starts_with("t_"))
        .ok_or_else(|| SyncError::Protocol("409 笔记缺少正式 pid".to_string()))?;
    let server = api::note_snapshot(client, note_pid).await?;
    apply_conflict(store, op, server, Utc::now())
}

/// 用已获取的服务端快照应用冲突，独立出来便于无网络单元测试。
pub fn apply_conflict<S>(
    store: &S,
    op: &OutboundOp,
    server: NoteSnapshot,
    now: DateTime<Utc>,
) -> Result<ConflictRecord, SyncError>
where
    S: ConflictStore,
{
    if op.operation() != OutboundOperation::NoteSaveContent {
        return Err(SyncError::Protocol(
            "只有正文乐观锁保存可以走笔记 409 冲突流程".to_string(),
        ));
    }
    let note_pid = op
        .object_pid()
        .filter(|pid| !pid.starts_with("t_"))
        .ok_or_else(|| SyncError::Protocol("409 笔记缺少正式 pid".to_string()))?;
    if server.meta.pid != note_pid {
        return Err(SyncError::Protocol(
            "冲突 GET 返回的笔记 pid 与出站对象不一致".to_string(),
        ));
    }
    let content = server.content.as_ref().ok_or_else(|| {
        SyncError::Protocol("冲突处理必须包含服务端当前正文".to_string())
    })?;
    if content.pid != note_pid || content.version != server.meta.version {
        return Err(SyncError::Protocol(
            "冲突元数据与正文的 pid/version 不一致".to_string(),
        ));
    }
    let draft = ConflictDraft {
        op_id: op.id,
        note_pid: note_pid.to_string(),
        server,
        copy_temp_pid: new_temp_pid(),
        created_at: now.to_rfc3339(),
    };
    Ok(store.apply_note_conflict(&draft)?)
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use crate::error::ClientError;
    use crate::sync::api::{NoteContentSnapshot, NoteMetaSnapshot, ObjectType};
    use crate::sync::store::OutboundStatus;

    use super::*;

    #[derive(Default)]
    struct ConflictMemory {
        drafts: RefCell<Vec<ConflictDraft>>,
    }

    impl ConflictStore for ConflictMemory {
        fn apply_note_conflict(&self, draft: &ConflictDraft) -> Result<ConflictRecord, ClientError> {
            self.drafts.borrow_mut().push(draft.clone());
            Ok(ConflictRecord {
                note_pid: draft.note_pid.clone(),
                copy_temp_pid: draft.copy_temp_pid.clone(),
                server_version: draft.server.meta.version,
            })
        }
    }

    fn op() -> OutboundOp {
        OutboundOp {
            id: 7,
            op_type: "note_save_content".to_string(),
            object_type: ObjectType::Note,
            temp_pid: Some("01J".to_string()),
            ref_pid: None,
            base_version: Some(3),
            payload: serde_json::json!({"content": "local must stay in repo until archive"}),
            status: OutboundStatus::Sending,
            retries: 0,
            last_error: None,
            next_attempt_at: None,
            created_at: String::new(),
        }
    }

    fn server() -> NoteSnapshot {
        NoteSnapshot {
            meta: NoteMetaSnapshot {
                pid: "01J".to_string(),
                notebook_pid: "01N".to_string(),
                owner_pid: String::new(),
                title: "server title".to_string(),
                summary: String::new(),
                content_type: "markdown".to_string(),
                version: 4,
                is_pinned: false,
                is_deleted: false,
                deleted_at: None,
                tag_pids: vec![],
                created_at: String::new(),
                updated_at: String::new(),
            },
            content: Some(NoteContentSnapshot {
                pid: "01J".to_string(),
                title: "server title".to_string(),
                content_type: "markdown".to_string(),
                version: 4,
                content: "server content".to_string(),
                rendered_html: None,
                is_pinned: false,
                updated_at: String::new(),
            }),
        }
    }

    #[test]
    fn conflict_creates_temp_copy_and_uses_current_server_version() {
        let store = ConflictMemory::default();
        let record = apply_conflict(
            &store,
            &op(),
            server(),
            DateTime::parse_from_rfc3339("2026-01-02T03:04:05Z")
                .unwrap()
                .with_timezone(&Utc),
        )
        .unwrap();
        assert_eq!(record.server_version, 4);
        assert!(record.copy_temp_pid.starts_with("t_"));
        assert_eq!(store.drafts.borrow()[0].op_id, 7);
        assert_eq!(
            store.drafts.borrow()[0].server.content.as_ref().unwrap().content,
            "server content"
        );
    }

    #[test]
    fn conflict_title_keeps_original_and_utc_time() {
        let at = DateTime::parse_from_rfc3339("2026-01-02T03:04:05Z")
            .unwrap()
            .with_timezone(&Utc);
        assert_eq!(
            conflict_copy_title("会议", at),
            "会议 的冲突副本 2026-01-02 03:04:05 UTC"
        );
    }
}
