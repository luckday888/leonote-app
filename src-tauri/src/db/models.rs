// 本地数据库行结构定义（纯结构体，无 SQL）
// 对应设计方案第 4 章本地数据模型；字段命名与服务端对象对齐

/// 本地缓存的用户最简资料
#[derive(Debug, Clone)]
pub struct UserRecord {
    pub pid: String,
    pub username: String,
    pub email: String,
    pub avatar_url: Option<String>,
    pub is_admin: bool,
    pub is_self: bool,
}

/// 本地缓存的笔记本
#[derive(Debug, Clone)]
pub struct NotebookRecord {
    pub pid: String,
    pub parent_pid: Option<String>,
    pub owner_pid: String,
    pub title: String,
    pub sort_order: i64,
    pub shared_role: String,
    pub deleted_at: Option<String>,
    pub updated_at: String,
    pub dirty: bool,
}

/// 本地缓存的笔记元数据（正文单独存 note_contents，配对使用）
#[derive(Debug, Clone)]
pub struct NoteRecord {
    pub pid: String,
    pub server_pid: Option<String>,
    pub notebook_pid: String,
    pub owner_pid: String,
    pub title: String,
    pub summary: String,
    pub content_type: String,
    pub version: i64,
    pub is_pinned: bool,
    pub is_deleted: bool,
    pub deleted_at: Option<String>,
    pub content_state: String,
    pub is_conflict_copy: bool,
    pub created_at: String,
    pub updated_at: String,
}

/// 笔记正文（净化 HTML 或 markdown 原文，及 markdown 的渲染结果）
#[derive(Debug, Clone)]
pub struct NoteContentRecord {
    pub note_pid: String,
    pub content: String,
    pub rendered_html: Option<String>,
    pub fetched_version: Option<i64>,
    pub updated_at: String,
}

/// 标签（每用户独立集合，同名按用户唯一）
#[derive(Debug, Clone)]
pub struct TagRecord {
    pub pid: String,
    pub name: String,
    pub dirty: bool,
}

/// 文件元数据缓存
#[derive(Debug, Clone)]
pub struct FileRecord {
    pub pid: String,
    pub kind: String,
    pub note_pid: Option<String>,
    pub original_name: String,
    pub mime: String,
    pub size_bytes: i64,
    pub local_path: Option<String>,
    pub cached_at: Option<String>,
}

/// 新建出站操作；id、状态与重试字段由本地仓储维护
#[derive(Debug, Clone)]
pub struct NewOutboundOp {
    pub op_type: String,
    pub object_type: String,
    pub temp_pid: Option<String>,
    pub ref_pid: Option<String>,
    pub base_version: Option<i64>,
    pub payload: String,
    pub created_at: String,
}

/// 出站操作；id 同时是严格 FIFO 顺序
#[derive(Debug, Clone)]
pub struct OutboundOpRecord {
    pub id: i64,
    pub op_type: String,
    pub object_type: String,
    pub temp_pid: Option<String>,
    pub ref_pid: Option<String>,
    pub base_version: Option<i64>,
    pub payload: String,
    pub status: String,
    pub retries: i64,
    pub last_error: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub next_attempt_at: Option<String>,
}

/// 临时 pid 与服务端 pid 的持久映射
#[derive(Debug, Clone)]
pub struct PidMapRecord {
    pub temp_pid: String,
    pub real_pid: String,
    pub object_type: String,
    pub created_at: String,
}

/// 新建 409 冲突留档
#[derive(Debug, Clone)]
pub struct NewConflict {
    pub note_pid: String,
    pub server_version: i64,
    pub server_content: Option<String>,
    pub local_content: String,
    pub created_at: String,
}

/// 409 冲突留档；state 为 open/kept_copy/discarded/copied
#[derive(Debug, Clone)]
pub struct ConflictRecord {
    pub id: i64,
    pub note_pid: String,
    pub server_version: i64,
    pub server_content: Option<String>,
    pub local_content: String,
    pub state: String,
    pub created_at: String,
}

/// 新建待上传文件记录；本地路径由 files 模块预先生成
#[derive(Debug, Clone)]
pub struct NewPendingUpload {
    pub kind: String,
    pub note_temp_pid: Option<String>,
    pub local_path: String,
    pub original_name: String,
    pub mime: String,
    pub created_at: String,
}

/// 待上传文件及其失败现场
#[derive(Debug, Clone)]
pub struct PendingUploadRecord {
    pub id: i64,
    pub kind: String,
    pub note_temp_pid: Option<String>,
    pub local_path: String,
    pub original_name: String,
    pub mime: String,
    pub status: String,
    pub file_pid: Option<String>,
    pub created_at: String,
    pub retries: i64,
    pub last_error: Option<String>,
    pub updated_at: String,
}

/// 个人偏好 JSON 整体缓存
#[derive(Debug, Clone)]
pub struct PreferencesRecord {
    pub payload: String,
    pub updated_at: String,
}

/// 本地 FTS 检索结果；snippet 不带高亮标记
#[derive(Debug, Clone)]
pub struct NoteSearchRecord {
    pub note_pid: String,
    pub title: String,
    pub snippet: String,
    pub rank: f64,
}

/// 本地离线搜索完整结果；FTS 命中与中文 LIKE 回退统一为此结构
#[derive(Debug, Clone)]
pub struct LocalNoteSearchRecord {
    pub pid: String,
    pub title: String,
    pub snippet: String,
    pub notebook_pid: String,
    pub updated_at: String,
}

/// 本地离线导图搜索命中项
#[derive(Debug, Clone)]
pub struct LocalMindmapSearchRecord {
    pub pid: String,
    pub title: String,
    pub snippet: String,
    pub updated_at: String,
}

/// 本地离线 Todo 搜索命中项
#[derive(Debug, Clone)]
pub struct LocalTodoSearchRecord {
    pub pid: String,
    pub title: String,
    pub snippet: String,
    pub done: bool,
    pub updated_at: String,
}

/// 本地离线标签搜索命中项
#[derive(Debug, Clone)]
pub struct LocalTagSearchRecord {
    pub pid: String,
    pub name: String,
    pub usage_count: i64,
}

/// Todo 文件夹（服务端无事件，依靠周期全量对账）
#[derive(Debug, Clone)]
pub struct TodoFolderRecord {
    pub pid: String,
    pub parent_pid: Option<String>,
    pub owner_pid: String,
    pub title: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    pub dirty: bool,
}

/// Todo 事项
#[derive(Debug, Clone)]
pub struct TodoRecord {
    pub pid: String,
    pub server_pid: Option<String>,
    pub folder_pid: Option<String>,
    pub owner_pid: String,
    pub title: String,
    pub note: Option<String>,
    pub done: bool,
    pub priority: i64,
    pub due_at: Option<String>,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    pub dirty: bool,
}

/// 思维导图文件夹
#[derive(Debug, Clone)]
pub struct MindmapFolderRecord {
    pub pid: String,
    pub parent_pid: Option<String>,
    pub owner_pid: String,
    pub title: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    pub dirty: bool,
}

/// 思维导图元数据；列表读取不会加载 data/thumbnail
#[derive(Debug, Clone)]
pub struct MindmapRecord {
    pub pid: String,
    pub server_pid: Option<String>,
    pub folder_pid: Option<String>,
    pub owner_pid: String,
    pub title: String,
    pub data_state: String,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    pub dirty: bool,
}

/// 思维导图详情大字段，按 pid 独立读写
#[derive(Debug, Clone)]
pub struct MindmapContentRecord {
    pub mindmap_pid: String,
    pub data: String,
    pub thumbnail: String,
    pub data_state: String,
    pub updated_at: String,
}

/// 思维导图附件元数据；不保存附件本体路径
#[derive(Debug, Clone)]
pub struct MindmapAttachmentRecord {
    pub pid: String,
    pub owner_pid: String,
    pub name: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
}

/// 单行同步元数据；Todo 文件夹下一次对账时间为空表示需要尽快对账
#[derive(Debug, Clone)]
pub struct SyncMetaRecord {
    pub last_pull_seq: i64,
    pub bootstrap_done: bool,
    pub last_bootstrap_at: Option<String>,
    pub last_pull_at: Option<String>,
    pub last_push_at: Option<String>,
    pub last_success_at: Option<String>,
    pub last_error: Option<String>,
    pub todo_folders_reconciled_at: Option<String>,
    pub todo_folders_next_reconcile_at: Option<String>,
}
