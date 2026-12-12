// 同步 REST DTO 与自由函数：只使用 ApiClient 公开方法，不修改通用客户端

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::api::ApiClient;
use crate::error::ClientError;

use super::SyncError;

fn null_default<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::Deserialize<'de> + Default,
{
    Ok(Option::<T>::deserialize(deserializer)?.unwrap_or_default())
}

/// 默认同步分页大小，与服务端默认值的常用批次一致。
pub const DEFAULT_PAGE_LIMIT: u32 = 200;

/// 同步对象类型；`Unknown` 用于前向兼容，不能让未知事件阻塞整个事件流。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ObjectType {
    Notebook,
    Note,
    Tag,
    File,
    Share,
    Preference,
    Todo,
    TodoFolder,
    Mindmap,
    MindmapFolder,
    #[serde(other)]
    Unknown,
}

impl ObjectType {
    /// 转换为本地队列和 pid_map 使用的稳定字符串。
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Notebook => "notebook",
            Self::Note => "note",
            Self::Tag => "tag",
            Self::File => "file",
            Self::Share => "share",
            Self::Preference => "preference",
            Self::Todo => "todo",
            Self::TodoFolder => "todo_folder",
            Self::Mindmap => "mindmap",
            Self::MindmapFolder => "mindmap_folder",
            Self::Unknown => "unknown",
        }
    }
}

impl From<&str> for ObjectType {
    fn from(value: &str) -> Self {
        match value {
            "notebook" => Self::Notebook,
            "note" => Self::Note,
            "tag" => Self::Tag,
            "file" => Self::File,
            "share" => Self::Share,
            "preference" => Self::Preference,
            "todo" => Self::Todo,
            "todo_folder" => Self::TodoFolder,
            "mindmap" | "mind_map" => Self::Mindmap,
            "mindmap_folder" => Self::MindmapFolder,
            _ => Self::Unknown,
        }
    }
}

/// 瘦事件变更类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChangeType {
    Upsert,
    Delete,
    #[serde(other)]
    Unknown,
}

/// `/sync/pull` 的瘦事件，不携带任何对象正文。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncEvent {
    pub seq: i64,
    pub object_type: ObjectType,
    pub object_pid: String,
    pub change_type: ChangeType,
    #[serde(default)]
    pub created_at: String,
}

/// 一页 pull 事件。
///
/// 服务端把 `next_cursor/has_more` 放在 `data` 同级，而公开 `ApiClient::get`
/// 只返回 `data`。生产适配器因此用满页法推断 `has_more`，下一页始终同时
/// 携带推进后的 `after_seq`；若将来公开完整包络，可直接保留服务端游标。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PullPage {
    pub events: Vec<SyncEvent>,
    #[serde(default)]
    pub next_cursor: Option<String>,
    #[serde(default)]
    pub has_more: bool,
}

/// bootstrap 笔记本快照。bootstrap 不含 owner/shared_role，由 store 适配器补本地默认值。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotebookSnapshot {
    pub pid: String,
    #[serde(default)]
    pub parent_pid: Option<String>,
    #[serde(default)]
    pub owner_pid: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub sort_order: i64,
    #[serde(default = "default_shared_role")]
    pub shared_role: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub deleted_at: Option<String>,
}

fn default_shared_role() -> String {
    "none".to_string()
}

/// 笔记元数据快照，正文有意不在 bootstrap 中返回。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NoteMetaSnapshot {
    pub pid: String,
    #[serde(default)]
    pub notebook_pid: String,
    #[serde(default)]
    pub owner_pid: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub content_type: String,
    #[serde(default)]
    pub version: i64,
    #[serde(default)]
    pub is_pinned: bool,
    #[serde(default)]
    pub is_deleted: bool,
    #[serde(default)]
    pub deleted_at: Option<String>,
    #[serde(default, deserialize_with = "null_default")]
    pub tag_pids: Vec<String>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

/// 单独 GET 得到的笔记正文。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NoteContentSnapshot {
    pub pid: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub content_type: String,
    #[serde(default)]
    pub version: i64,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub rendered_html: Option<String>,
    #[serde(default)]
    pub is_pinned: bool,
    #[serde(default)]
    pub updated_at: String,
}

/// pull 或冲突处理使用的完整笔记快照。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NoteSnapshot {
    pub meta: NoteMetaSnapshot,
    pub content: Option<NoteContentSnapshot>,
}

/// 标签快照。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TagSnapshot {
    pub pid: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub sort_order: i64,
    #[serde(default)]
    pub usage_count: i64,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

/// bootstrap 一页数据；笔记本/标签/偏好会随每页重复，store 只在首页做集合替换。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct BootstrapPage {
    #[serde(default)]
    pub notebooks: Vec<NotebookSnapshot>,
    #[serde(default)]
    pub notes: Vec<NoteMetaSnapshot>,
    #[serde(default)]
    pub tags: Vec<TagSnapshot>,
    #[serde(default)]
    pub preferences: Value,
    #[serde(default)]
    pub next_cursor: Option<String>,
    #[serde(default)]
    pub has_more: bool,
}

/// Todo 文件夹全量快照。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TodoFolderSnapshot {
    pub pid: String,
    #[serde(default)]
    pub parent_pid: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub sort_order: i64,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub deleted_at: Option<String>,
}

/// Todo 全量列表项。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TodoSnapshot {
    pub pid: String,
    #[serde(default)]
    pub folder_pid: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub done: bool,
    #[serde(default)]
    pub priority: i64,
    #[serde(default)]
    pub due_at: Option<String>,
    #[serde(default)]
    pub sort_order: i64,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub deleted_at: Option<String>,
}

/// 导图文件夹全量快照。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MindmapFolderSnapshot {
    pub pid: String,
    #[serde(default)]
    pub parent_pid: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub sort_order: i64,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub deleted_at: Option<String>,
}

/// 导图详情；列表字段 `data` 缺省，初始化时必须逐对象再 GET 详情补齐。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MindmapSnapshot {
    pub pid: String,
    #[serde(default)]
    pub folder_pid: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub data: Option<Value>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    #[serde(default)]
    pub deleted_at: Option<String>,
}

/// 回收站条目，用于软删、还原和彻底删除的全量对账。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrashSnapshot {
    #[serde(rename = "type")]
    pub object_type: String,
    pub pid: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub deleted_at: String,
    #[serde(default)]
    pub expires_at: String,
    #[serde(default)]
    pub notebook_pid: Option<String>,
}

/// 没有单对象 GET 或事件覆盖不全时采用的全量对账范围。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReconcileScope {
    Tags,
    TodoFolders,
    Todos,
    MindmapFolders,
    Trash,
}

/// 一次全量对账的数据。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "scope", content = "data", rename_all = "snake_case")]
pub enum ReconciliationData {
    Tags(Vec<TagSnapshot>),
    TodoFolders(Vec<TodoFolderSnapshot>),
    Todos(Vec<TodoSnapshot>),
    MindmapFolders(Vec<MindmapFolderSnapshot>),
    Mindmaps(Vec<MindmapSnapshot>),
    Trash(Vec<TrashSnapshot>),
}

impl ReconciliationData {
    /// 对账范围，用于去重和报告。
    pub fn scope(&self) -> Option<ReconcileScope> {
        match self {
            Self::Tags(_) => Some(ReconcileScope::Tags),
            Self::TodoFolders(_) => Some(ReconcileScope::TodoFolders),
            Self::Todos(_) => Some(ReconcileScope::Todos),
            Self::MindmapFolders(_) => Some(ReconcileScope::MindmapFolders),
            Self::Trash(_) => Some(ReconcileScope::Trash),
            Self::Mindmaps(_) => None,
        }
    }
}

/// 瘦事件对应的快照计划。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SnapshotPlan {
    /// 按对象 GET 元数据；笔记和导图同时/按需取详情。
    Fetch(ObjectType),
    /// 删除事件不取快照，直接由 store 条件合并。
    Delete(ObjectType),
    /// 该域没有单对象 GET，或文件夹事件语义要求全量对齐。
    Reconcile(ReconcileScope),
    /// 文件/分享事件只作变更通知，本地缓存由各自模块管理。
    Notify,
}

/// 将瘦事件转成明确的取快照计划，不在事件 DTO 中猜测或塞入正文。
pub fn snapshot_plan(event: &SyncEvent) -> SnapshotPlan {
    use ObjectType as O;
    match (event.object_type, event.change_type) {
        (O::Note | O::Notebook | O::Mindmap, ChangeType::Delete) => {
            SnapshotPlan::Delete(event.object_type)
        }
        (O::Note | O::Notebook | O::Mindmap | O::Preference, ChangeType::Upsert) => {
            SnapshotPlan::Fetch(event.object_type)
        }
        (O::Tag, _) => SnapshotPlan::Reconcile(ReconcileScope::Tags),
        (O::Todo, _) => SnapshotPlan::Reconcile(ReconcileScope::Todos),
        (O::MindmapFolder, _) => SnapshotPlan::Reconcile(ReconcileScope::MindmapFolders),
        _ => SnapshotPlan::Notify,
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct SyncStateSnapshot {
    pub seq: i64,
    #[serde(default)]
    pub server_time: String,
}

/// 读取 bootstrap 开始前的事件水位，防止初始化后重放全部历史
pub async fn sync_state(client: &ApiClient) -> Result<SyncStateSnapshot, ClientError> {
    client.get("/sync/state").await
}

/// 拉取一页 bootstrap；正文不在该 DTO 内。
pub async fn bootstrap_page(
    client: &ApiClient,
    cursor: Option<&str>,
    limit: u32,
) -> Result<BootstrapPage, ClientError> {
    let mut params = vec![("limit", limit.clamp(1, 500).to_string())];
    if let Some(cursor) = cursor.filter(|value| !value.is_empty()) {
        params.push(("cursor", cursor.to_string()));
    }
    client.get(&query_path("/sync/bootstrap", &params)?).await
}

/// 拉取一页瘦事件，并以 `after_seq` 作为始终可用的推进游标。
pub async fn pull_page(
    client: &ApiClient,
    after_seq: i64,
    cursor: Option<&str>,
    limit: u32,
) -> Result<PullPage, ClientError> {
    let normalized_limit = limit.clamp(1, 500);
    let mut params = vec![
        ("after_seq", after_seq.max(0).to_string()),
        ("limit", normalized_limit.to_string()),
    ];
    if let Some(cursor) = cursor.filter(|value| !value.is_empty()) {
        params.push(("cursor", cursor.to_string()));
    }
    let events: Vec<SyncEvent> = client.get(&query_path("/sync/pull", &params)?).await?;
    let has_more = events.len() >= normalized_limit as usize;
    Ok(PullPage {
        events,
        next_cursor: None,
        has_more,
    })
}

/// GET 笔记本快照。
pub async fn notebook_snapshot(
    client: &ApiClient,
    pid: &str,
) -> Result<NotebookSnapshot, SyncError> {
    Ok(client.get(&object_path("/notebooks", pid)?).await?)
}

/// GET 笔记元数据。
pub async fn note_meta(client: &ApiClient, pid: &str) -> Result<NoteMetaSnapshot, SyncError> {
    Ok(client.get(&object_path("/notes", pid)?).await?)
}

/// GET 笔记正文，与 bootstrap 元数据通道分离。
pub async fn note_content(
    client: &ApiClient,
    pid: &str,
) -> Result<NoteContentSnapshot, SyncError> {
    Ok(client
        .get(&format!("{}/content", object_path("/notes", pid)?))
        .await?)
}

/// GET 笔记元数据和正文，供 pull 合并与冲突回滚使用。
pub async fn note_snapshot(client: &ApiClient, pid: &str) -> Result<NoteSnapshot, SyncError> {
    let meta = note_meta(client, pid).await?;
    let content = note_content(client, pid).await?;
    Ok(NoteSnapshot {
        meta,
        content: Some(content),
    })
}

/// GET 当前偏好完整对象。
pub async fn preferences(client: &ApiClient) -> Result<Value, ClientError> {
    client.get("/me/preferences").await
}

/// GET 导图完整详情，包含列表中省略的 data。
pub async fn mindmap_snapshot(
    client: &ApiClient,
    pid: &str,
) -> Result<MindmapSnapshot, SyncError> {
    Ok(client.get(&object_path("/mindmaps", pid)?).await?)
}

#[derive(Debug, Deserialize)]
struct TagsData {
    #[serde(default)]
    tags: Vec<TagSnapshot>,
}

#[derive(Debug, Deserialize)]
struct TodoFoldersData {
    #[serde(default)]
    folders: Vec<TodoFolderSnapshot>,
}

#[derive(Debug, Deserialize)]
struct TodosData {
    #[serde(default)]
    todos: Vec<TodoSnapshot>,
    #[serde(default)]
    next_cursor: Option<String>,
    #[serde(default)]
    has_more: bool,
}

#[derive(Debug, Deserialize)]
struct MindmapFoldersData {
    #[serde(default)]
    folders: Vec<MindmapFolderSnapshot>,
}

#[derive(Debug, Deserialize)]
struct MindmapsData {
    #[serde(default)]
    mindmaps: Vec<MindmapSnapshot>,
}

#[derive(Debug, Deserialize)]
struct TrashData {
    #[serde(default)]
    items: Vec<TrashSnapshot>,
}

/// 全量标签对账；服务端没有 GET /tags/{pid}。
pub async fn all_tags(client: &ApiClient) -> Result<Vec<TagSnapshot>, ClientError> {
    Ok(client.get::<TagsData>("/tags").await?.tags)
}

/// 全量 Todo 文件夹对账；该域没有独立瘦事件。
pub async fn all_todo_folders(
    client: &ApiClient,
) -> Result<Vec<TodoFolderSnapshot>, ClientError> {
    Ok(client
        .get::<TodoFoldersData>("/todo-folders/")
        .await?
        .folders)
}

/// 全量 Todo 对账，包含 open/done 两态并完整遍历游标。
pub async fn all_todos(client: &ApiClient, limit: u32) -> Result<Vec<TodoSnapshot>, SyncError> {
    let mut cursor: Option<String> = None;
    let mut result = Vec::new();
    loop {
        let mut params = vec![
            ("status", "all".to_string()),
            ("limit", limit.clamp(1, 500).to_string()),
        ];
        if let Some(value) = cursor.as_ref().filter(|value| !value.is_empty()) {
            params.push(("cursor", value.clone()));
        }
        let page: TodosData = client.get(&query_path("/todos/", &params)?).await?;
        let page_len = page.todos.len();
        result.extend(page.todos);
        if !page.has_more {
            break;
        }
        let next = page.next_cursor.filter(|value| !value.is_empty());
        if next.is_none() || next == cursor {
            return Err(SyncError::Protocol(
                "Todo 分页 has_more=true 但游标未推进".to_string(),
            ));
        }
        if page_len == 0 {
            return Err(SyncError::Protocol(
                "Todo 分页 has_more=true 但本页为空".to_string(),
            ));
        }
        cursor = next;
    }
    Ok(result)
}

/// 全量导图文件夹对账。
pub async fn all_mindmap_folders(
    client: &ApiClient,
) -> Result<Vec<MindmapFolderSnapshot>, ClientError> {
    Ok(client
        .get::<MindmapFoldersData>("/mindmap-folders/")
        .await?
        .folders)
}

/// 导图全量初始化：先取列表，再逐对象 GET 详情补 data，绝不把列表项当完整快照。
/// 单个导图详情读取失败只跳过该条并记录警告，避免一个坏对象阻断整体对账。
pub async fn all_mindmaps_with_data(
    client: &ApiClient,
) -> Result<Vec<MindmapSnapshot>, SyncError> {
    let list = client
        .get::<MindmapsData>("/mindmaps/")
        .await?
        .mindmaps;
    let mut result = Vec::with_capacity(list.len());
    for item in list {
        match mindmap_snapshot(client, &item.pid).await {
            Ok(snapshot) => result.push(snapshot),
            Err(error) => log::warn!("跳过读取失败的导图 {}：{}", item.pid, error),
        }
    }
    Ok(result)
}

/// 全量回收站对账，覆盖事件缺口、软删保留期与彻底删除。
pub async fn all_trash(client: &ApiClient) -> Result<Vec<TrashSnapshot>, ClientError> {
    Ok(client.get::<TrashData>("/trash").await?.items)
}

/// 按范围执行独立 REST 全量对账。
pub async fn reconciliation(
    client: &ApiClient,
    scope: ReconcileScope,
    limit: u32,
) -> Result<ReconciliationData, SyncError> {
    match scope {
        ReconcileScope::Tags => Ok(ReconciliationData::Tags(all_tags(client).await?)),
        ReconcileScope::TodoFolders => Ok(ReconciliationData::TodoFolders(
            all_todo_folders(client).await?,
        )),
        ReconcileScope::Todos => Ok(ReconciliationData::Todos(
            all_todos(client, limit).await?,
        )),
        ReconcileScope::MindmapFolders => Ok(ReconciliationData::MindmapFolders(
            all_mindmap_folders(client).await?,
        )),
        ReconcileScope::Trash => Ok(ReconciliationData::Trash(all_trash(client).await?)),
    }
}

/// 使用 URL 编码构造查询，不能手拼不透明游标。
pub(crate) fn query_path(path: &str, params: &[(&str, String)]) -> Result<String, ClientError> {
    let mut url = reqwest::Url::parse("http://sync-query.local")
        .map_err(|error| ClientError::Storage(format!("同步请求地址构造失败：{error}")))?;
    url.set_path(path);
    url.query_pairs_mut()
        .extend_pairs(params.iter().map(|(key, value)| (*key, value.as_str())));
    Ok(match url.query() {
        Some(query) => format!("{}?{query}", url.path()),
        None => url.path().to_string(),
    })
}

/// 仅允许 pid 字符进入 URL 路径，拒绝斜杠、点段和编码分隔符。
pub(crate) fn object_path(prefix: &str, pid: &str) -> Result<String, SyncError> {
    if pid.is_empty()
        || !pid
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    {
        return Err(SyncError::Protocol("对象 pid 含有非法路径字符".to_string()));
    }
    Ok(format!("{prefix}/{pid}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bootstrap_dto_does_not_require_content() {
        let page: BootstrapPage = serde_json::from_value(serde_json::json!({
            "notebooks": [],
            "notes": [{
                "pid": "01J", "notebook_pid": "01N", "title": "meta only",
                "summary": "", "content_type": "markdown", "version": 3,
                "is_pinned": false, "is_deleted": false, "tag_pids": [],
                "created_at": "2026-01-01T00:00:00Z", "updated_at": "2026-01-01T00:00:00Z"
            }],
            "tags": [], "preferences": {"theme": "dark"},
            "next_cursor": null, "has_more": false
        }))
        .unwrap();
        assert_eq!(page.notes[0].version, 3);
        let value = serde_json::to_value(&page.notes[0]).unwrap();
        assert!(value.get("content").is_none());
    }

    #[test]
    fn thin_event_deserializes_without_snapshot() {
        let event: SyncEvent = serde_json::from_value(serde_json::json!({
            "seq": 42, "object_type": "note", "object_pid": "01J",
            "change_type": "upsert", "created_at": "2026-01-01T00:00:00Z"
        }))
        .unwrap();
        assert_eq!(snapshot_plan(&event), SnapshotPlan::Fetch(ObjectType::Note));
    }

    #[test]
    fn gap_domains_use_full_reconciliation() {
        for (kind, scope) in [
            (ObjectType::Tag, ReconcileScope::Tags),
            (ObjectType::Todo, ReconcileScope::Todos),
            (ObjectType::MindmapFolder, ReconcileScope::MindmapFolders),
        ] {
            let event = SyncEvent {
                seq: 1,
                object_type: kind,
                object_pid: "01J".to_string(),
                change_type: ChangeType::Delete,
                created_at: String::new(),
            };
            assert_eq!(snapshot_plan(&event), SnapshotPlan::Reconcile(scope));
        }
    }

    #[test]
    fn query_path_encodes_cursor() {
        let path = query_path(
            "/sync/pull",
            &[("cursor", "a+b/中文=".to_string())],
        )
        .unwrap();
        assert_eq!(path, "/sync/pull?cursor=a%2Bb%2F%E4%B8%AD%E6%96%87%3D");
    }

    #[test]
    fn object_path_rejects_traversal() {
        assert!(object_path("/notes", "../me").is_err());
        assert!(object_path("/notes", "01J_safe-1").is_ok());
    }
}
