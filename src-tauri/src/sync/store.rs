// 同步存储抽象：主控在 repo 适配器中实现，本模块不出现 SQL 或数据库连接

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::ClientError;

use super::api::{
    BootstrapPage, MindmapSnapshot, NoteSnapshot, NotebookSnapshot, ObjectType, ReconciliationData,
    SyncEvent,
};

/// bootstrap 落库能力。
///
/// `apply_bootstrap_page` 必须在一个事务内写入本页；所有页一律幂等 upsert，永不删除本地行。
/// 任何情况下都不得覆盖 dirty 笔记正文或其本地元数据。
pub trait BootstrapStore {
    /// 是否已完成核心四区及 Todo/导图独立初始化。
    fn bootstrap_done(&self) -> Result<bool, ClientError>;

    /// 应用一页核心元数据；所有页幂等 upsert，不删除任何本地行。
    fn apply_bootstrap_page(&self, page: &BootstrapPage) -> Result<(), ClientError>;

    /// 所有核心分页与独立 REST 初始化成功后，最后写入完成标记。
    fn finish_bootstrap(&self) -> Result<(), ClientError>;
}

/// 条件入站合并结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InboundMerge {
    Applied,
    SkippedDirty,
    Ignored,
}

/// 一次瘦事件要合并的远端事实。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "data", rename_all = "snake_case")]
pub enum InboundSnapshot {
    Notebook(Box<NotebookSnapshot>),
    Note(Box<NoteSnapshot>),
    Preferences(Value),
    Mindmap(Box<MindmapSnapshot>),
    Reconciliation(ReconciliationData),
    Deleted {
        object_type: ObjectType,
        object_pid: String,
    },
    /// file/share/未知对象只推进 seq，具体缓存由对应领域模块刷新。
    Notification,
}

/// 一次事件的原子合并输入。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct InboundApply {
    pub event: SyncEvent,
    pub snapshot: InboundSnapshot,
}

/// pull 入站落库能力。
pub trait InboundStore {
    /// 最近一次已原子提交的 seq，初始为 0。
    fn last_pull_seq(&self) -> Result<i64, ClientError>;

    /// 在单个事务内完成对象快照 upsert/delete/全量对账与 seq 推进。
    ///
    /// 实现必须在事务内重新检查 `content_state == dirty` 或该笔记仍有待回放写操作；
    /// dirty 笔记（包括远端 delete）返回 `SkippedDirty`，只推进 seq，不覆盖任何本地字段。
    /// 对重复/旧 seq 应幂等返回 `Ignored`，不能倒退水位。
    fn apply_inbound(&self, apply: &InboundApply) -> Result<InboundMerge, ClientError>;

    /// 无对应 seq 的周期性全量对账，整个集合替换须事务化并保留所有 dirty 本地对象。
    fn apply_reconciliation(&self, data: &ReconciliationData) -> Result<(), ClientError>;
}

/// 出站操作类型。字符串与 outbound_ops.op_type 对齐。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OutboundOperation {
    NotebookCreate,
    NotebookRename,
    NotebookMove,
    NotebookDelete,
    NoteCreate,
    NoteSaveContent,
    NoteUpdateMeta,
    NoteMove,
    NotePin,
    NoteTrash,
    NoteRestore,
    NoteSetTags,
    TagCreate,
    TagRename,
    TagDelete,
    PreferenceSave,
    TodoCreate,
    TodoUpdate,
    TodoToggle,
    TodoDelete,
    TodoFolderCreate,
    TodoFolderUpdate,
    TodoFolderMove,
    TodoFolderDelete,
    MindmapCreate,
    MindmapSave,
    MindmapDelete,
    MindmapFolderCreate,
    MindmapFolderUpdate,
    MindmapFolderMove,
    MindmapFolderDelete,
    FileUploadImage,
    FileUploadAttachment,
    FileUploadAvatar,
    TrashRestore,
    TrashPurge,
    TrashEmpty,
    HistoryRollback,
    #[serde(other)]
    Unknown,
}

impl OutboundOperation {
    /// 从数据库字符串映射操作，未知值不得猜测执行。
    pub fn from_database_str(value: &str) -> Self {
        use OutboundOperation as O;
        match value {
            "notebook_create" => O::NotebookCreate,
            "notebook_rename" => O::NotebookRename,
            "notebook_move" => O::NotebookMove,
            "notebook_delete" => O::NotebookDelete,
            "note_create" => O::NoteCreate,
            "note_save_content" => O::NoteSaveContent,
            "note_update_meta" => O::NoteUpdateMeta,
            "note_move" => O::NoteMove,
            "note_pin" => O::NotePin,
            "note_trash" => O::NoteTrash,
            "note_restore" => O::NoteRestore,
            "note_set_tags" => O::NoteSetTags,
            "tag_create" => O::TagCreate,
            "tag_rename" => O::TagRename,
            "tag_delete" => O::TagDelete,
            "preference_save" | "preferences_save" => O::PreferenceSave,
            "todo_create" => O::TodoCreate,
            "todo_update" => O::TodoUpdate,
            "todo_toggle" => O::TodoToggle,
            "todo_delete" => O::TodoDelete,
            "todo_folder_create" => O::TodoFolderCreate,
            "todo_folder_update" => O::TodoFolderUpdate,
            "todo_folder_move" => O::TodoFolderMove,
            "todo_folder_delete" => O::TodoFolderDelete,
            "mindmap_create" => O::MindmapCreate,
            "mindmap_save" => O::MindmapSave,
            "mindmap_delete" => O::MindmapDelete,
            "mindmap_folder_create" => O::MindmapFolderCreate,
            "mindmap_folder_update" => O::MindmapFolderUpdate,
            "mindmap_folder_move" => O::MindmapFolderMove,
            "mindmap_folder_delete" => O::MindmapFolderDelete,
            "file_upload_image" | "upload_image" => O::FileUploadImage,
            "file_upload_attachment" | "upload_attachment" => O::FileUploadAttachment,
            "file_upload_avatar" | "upload_avatar" => O::FileUploadAvatar,
            "trash_restore" => O::TrashRestore,
            "trash_purge" => O::TrashPurge,
            "trash_empty" => O::TrashEmpty,
            "history_rollback" => O::HistoryRollback,
            _ => O::Unknown,
        }
    }

    /// 是否为服务端分配正式 pid 的创建操作。
    pub fn is_create(self) -> bool {
        matches!(
            self,
            Self::NotebookCreate
                | Self::NoteCreate
                | Self::TagCreate
                | Self::TodoCreate
                | Self::TodoFolderCreate
                | Self::MindmapCreate
                | Self::MindmapFolderCreate
                | Self::FileUploadImage
                | Self::FileUploadAttachment
                | Self::FileUploadAvatar
        )
    }
}

/// 本地出站队列状态。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OutboundStatus {
    Pending,
    Sending,
    Conflict,
    Failed,
    #[serde(other)]
    Unknown,
}

/// 一条出站操作。`temp_pid` 是本地对象主键，创建换绑后适配器会改为正式 pid。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OutboundOp {
    pub id: i64,
    pub op_type: String,
    pub object_type: ObjectType,
    #[serde(default)]
    pub temp_pid: Option<String>,
    #[serde(default)]
    pub ref_pid: Option<String>,
    #[serde(default)]
    pub base_version: Option<i64>,
    #[serde(default)]
    pub payload: Value,
    pub status: OutboundStatus,
    #[serde(default)]
    pub retries: u32,
    #[serde(default)]
    pub last_error: Option<String>,
    #[serde(default)]
    pub next_attempt_at: Option<String>,
    #[serde(default)]
    pub created_at: String,
}

impl OutboundOp {
    /// 解析后的操作类型。
    pub fn operation(&self) -> OutboundOperation {
        OutboundOperation::from_database_str(&self.op_type)
    }

    /// 本地对象 pid；缺失时由执行器作为协议错误处理。
    pub fn object_pid(&self) -> Option<&str> {
        self.temp_pid.as_deref()
    }
}

/// 非创建操作成功后的确认数据。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OutboundCompletion {
    pub op_id: i64,
    pub response: Value,
    pub applied_at: String,
}

/// 创建成功后的原子换绑输入。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CreatedBinding {
    pub op_id: i64,
    pub object_type: ObjectType,
    pub temp_pid: String,
    pub real_pid: String,
    pub created_at: String,
}

/// 可重试失败的调度信息。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RetryUpdate {
    pub op_id: i64,
    pub retries: u32,
    pub last_error: String,
    pub next_attempt_at: String,
}

/// 出站队列能力；所有状态迁移和对象确认必须在 repo 事务中完成。
pub trait OutboundStore {
    /// 把上次进程崩溃遗留的 sending 恢复为可重试状态，不清空 retries/last_error。
    fn recover_outbound_claims(&self) -> Result<(), ClientError>;

    /// 原子选取最小 id 的 pending/到期 failed 并标记 sending。
    /// 已原子处理完成的 conflict 是终态，可越过；未处理的永久 failed 队首不得跳过。
    fn claim_next_outbound(&self, now: &str) -> Result<Option<OutboundOp>, ClientError>;

    /// 查询 temp→real 映射；没有映射时原样返回，不能生成新 pid。
    fn resolve_pid(&self, pid: &str) -> Result<String, ClientError>;

    /// 非创建操作成功：删除/完成队首并确认服务端响应中的版本、元数据或文件 pid。
    fn complete_outbound(&self, completion: &OutboundCompletion) -> Result<(), ClientError>;

    /// 创建成功：同一事务写 pid_map、换绑所有本地引用和后续 outbound payload/ref、
    /// 更新对象正式 pid/版本并完成创建 op。覆盖 notebooks/notes/tags/pending_uploads/
    /// todos/mindmaps/两类文件夹及 note_tags；任何一步失败都整体回滚。
    fn commit_created(&self, binding: &CreatedBinding, response: &Value)
        -> Result<(), ClientError>;

    /// 网络、429、5xx 或可重试冲突处理失败：保留队首并设置退避时间。
    fn schedule_outbound_retry(&self, update: &RetryUpdate) -> Result<(), ClientError>;

    /// 不可重试错误：保留 op 和现场，状态 failed、next_attempt_at=NULL，阻塞后续 FIFO。
    fn fail_outbound_permanent(
        &self,
        op_id: i64,
        retries: u32,
        last_error: &str,
    ) -> Result<(), ClientError>;
}

/// 409 冲突原子处理输入。server 是冲突后重新 GET 的当前事实。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConflictDraft {
    pub op_id: i64,
    pub note_pid: String,
    pub server: NoteSnapshot,
    pub copy_temp_pid: String,
    pub created_at: String,
}

/// 冲突处理结果，供 UI 只发送最小通知。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConflictRecord {
    pub note_pid: String,
    pub copy_temp_pid: String,
    pub server_version: i64,
}

/// 409 冲突落库能力。
pub trait ConflictStore {
    /// 单事务完成：读取当前本地正文→ conflicts 同时留档本地/服务端→原笔记回滚到
    /// 服务端完整快照并清 dirty→以 temp pid 新建 `is_conflict_copy` 本地副本→
    /// 为副本追加 note_create→原 op 标 conflict。不得覆盖或丢弃留档前读取的本地正文。
    fn apply_note_conflict(&self, draft: &ConflictDraft) -> Result<ConflictRecord, ClientError>;
}

/// 主控可只为一个 repo 类型实现各子 trait；引擎通过此 blanket trait 组合使用。
pub trait SyncStore: BootstrapStore + InboundStore + OutboundStore + ConflictStore {}

impl<T> SyncStore for T where T: BootstrapStore + InboundStore + OutboundStore + ConflictStore {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_create_operations_require_pid_rebind() {
        assert!(OutboundOperation::from_database_str("note_create").is_create());
        assert!(OutboundOperation::from_database_str("todo_folder_create").is_create());
        assert!(!OutboundOperation::from_database_str("note_save_content").is_create());
        assert_eq!(OutboundOperation::from_database_str("future_op"), OutboundOperation::Unknown);
    }

    #[test]
    fn queue_status_deserializes_existing_schema_values() {
        for value in ["pending", "sending", "conflict", "failed"] {
            let status: OutboundStatus = serde_json::from_value(Value::String(value.to_string())).unwrap();
            assert_ne!(status, OutboundStatus::Unknown);
        }
    }
}
