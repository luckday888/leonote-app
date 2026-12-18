// 出站 FIFO：temp pid 解析、REST 回放、原子创建换绑与失败指数退避

use std::future::Future;
use std::pin::Pin;
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde_json::Value;
use ulid::Ulid;

use crate::api::tags::same_tag_name;
use crate::api::ApiClient;
use crate::error::ClientError;

use super::api::{self, NoteSnapshot};
use super::conflict;
use super::store::{
    ConflictStore, CreatedBinding, OutboundCompletion, OutboundOp, OutboundOperation,
    OutboundStore, RetryUpdate,
};
use super::SyncError;

/// 出站执行器返回的 boxed future，避免引入 async_trait 依赖。
pub type ExecutorFuture<'a, T> = Pin<Box<dyn Future<Output = Result<T, SyncError>> + Send + 'a>>;

/// 可替换的出站传输接口；生产使用 RestExecutor，测试可注入纯内存执行器。
pub trait OutboundExecutor {
    /// 执行一条已完成 temp→real 引用解析的操作。
    fn execute<'a>(&'a self, op: &'a OutboundOp) -> ExecutorFuture<'a, Value>;

    /// 409 后读取当前服务端笔记完整快照。
    fn note_snapshot<'a>(&'a self, pid: &'a str) -> ExecutorFuture<'a, NoteSnapshot>;
}

/// 使用现有 ApiClient 公开 get/post/put/delete/upload_multipart 的生产执行器。
pub struct RestExecutor<'a> {
    client: &'a ApiClient,
}

impl<'a> RestExecutor<'a> {
    /// 构造 REST 执行器，不持有或修改 ApiClient 内部状态。
    pub fn new(client: &'a ApiClient) -> Self {
        Self { client }
    }
}

impl OutboundExecutor for RestExecutor<'_> {
    fn execute<'a>(&'a self, op: &'a OutboundOp) -> ExecutorFuture<'a, Value> {
        Box::pin(async move { execute_rest(self.client, op).await })
    }

    fn note_snapshot<'a>(&'a self, pid: &'a str) -> ExecutorFuture<'a, NoteSnapshot> {
        Box::pin(async move { api::note_snapshot(self.client, pid).await })
    }
}

/// 网络与服务端限速退避策略。
#[derive(Debug, Clone)]
pub struct BackoffPolicy {
    pub initial: Duration,
    pub maximum: Duration,
}

impl Default for BackoffPolicy {
    fn default() -> Self {
        Self {
            initial: Duration::from_secs(5),
            maximum: Duration::from_secs(10 * 60),
        }
    }
}

impl BackoffPolicy {
    /// retries 是失败前已记录的次数：0→5s、1→10s，指数封顶 10 分钟。
    pub fn delay(&self, retries: u32) -> Duration {
        let shift = retries.min(31);
        let factor = 1u32 << shift;
        self.initial
            .checked_mul(factor)
            .unwrap_or(self.maximum)
            .min(self.maximum)
    }

    /// 429 优先尊重 Retry-After，且不小于本地指数退避。
    pub fn delay_for_error(&self, retries: u32, error: &SyncError) -> Duration {
        let exponential = self.delay(retries);
        retry_after_seconds(error)
            .map(|seconds| exponential.max(Duration::from_secs(seconds)))
            .unwrap_or(exponential)
            .min(self.maximum)
    }
}

/// 出站循环配置。
#[derive(Debug, Clone)]
pub struct OutboundConfig {
    pub max_ops_per_run: u32,
    pub backoff: BackoffPolicy,
}

impl Default for OutboundConfig {
    fn default() -> Self {
        Self {
            max_ops_per_run: 500,
            backoff: BackoffPolicy::default(),
        }
    }
}
/// 单次出站执行结果。任何失败都保留队首，后续对象不会被跳过。
#[derive(Debug, Clone, Default)]
pub struct OutboundReport {
    pub attempted: u32,
    pub completed: u32,
    pub created: u32,
    pub conflicts: u32,
    pub failed_op: Option<i64>,
    pub last_error: Option<String>,
    pub retry_after: Option<Duration>,
}

/// 生成 `t_` 前缀的 26 位 ULID 本地主键。
pub fn new_temp_pid() -> String {
    format!("t_{}", Ulid::new())
}

/// 严格按 id FIFO 回放。每次只 claim 队首，可重试/永久失败均停止本轮，不越过头项。
pub async fn drain_outbound<S, E>(
    store: &S,
    executor: &E,
    config: &OutboundConfig,
) -> Result<OutboundReport, SyncError>
where
    S: OutboundStore + ConflictStore,
    E: OutboundExecutor,
{
    store.recover_outbound_claims()?;
    let mut report = OutboundReport::default();

    while report.attempted < config.max_ops_per_run {
        let now = Utc::now();
        let Some(op) = store.claim_next_outbound(&now.to_rfc3339())? else {
            break;
        };
        report.attempted += 1;

        let prepared = match prepare_outbound(store, &op) {
            Ok(prepared) => prepared,
            Err(error) => {
                mark_permanent(store, &op, error, &mut report)?;
                break;
            }
        };

        match executor.execute(&prepared).await {
            Ok(response) => {
                if prepared.operation().is_create() {
                    let temp_pid = prepared.object_pid().ok_or_else(|| {
                        SyncError::Protocol("创建 op 缺少本地 temp pid".to_string())
                    })?;
                    let real_pid = response
                        .get("pid")
                        .and_then(Value::as_str)
                        .filter(|pid| valid_real_pid(pid))
                        .ok_or_else(|| {
                            SyncError::Protocol("创建响应缺少合法的服务端 pid".to_string())
                        })?;
                    let binding = CreatedBinding {
                        op_id: prepared.id,
                        object_type: prepared.object_type,
                        temp_pid: temp_pid.to_string(),
                        real_pid: real_pid.to_string(),
                        created_at: Utc::now().to_rfc3339(),
                    };
                    // 若换绑事务失败，op 仍保留；不能继续执行依赖该创建的后续操作。
                    if let Err(error) = store.commit_created(&binding, &response) {
                        let error = SyncError::from(error);
                        schedule_retry(store, &prepared, error, config, now, &mut report)?;
                        break;
                    }
                    report.created += 1;
                } else {
                    store.complete_outbound(&OutboundCompletion {
                        op_id: prepared.id,
                        response,
                        applied_at: Utc::now().to_rfc3339(),
                    })?;
                }
                report.completed += 1;
            }
            Err(error)
                if is_version_conflict(&error)
                    && prepared.operation() == OutboundOperation::NoteSaveContent =>
            {
                let note_pid = prepared
                    .object_pid()
                    .ok_or_else(|| SyncError::Protocol("409 笔记缺少正式 pid".to_string()))?;
                match executor.note_snapshot(note_pid).await {
                    Ok(server) => {
                        match conflict::apply_conflict(store, &prepared, server, Utc::now()) {
                            Ok(_) => {
                                report.conflicts += 1;
                                // 原 op 已标 conflict，副本 create 追加到队尾；继续处理其他对象。
                            }
                            Err(error) => {
                                schedule_retry(store, &prepared, error, config, now, &mut report)?;
                                break;
                            }
                        }
                    }
                    Err(error) => {
                        // 没拿到服务端完整快照前绝不回滚或删除本地内容。
                        schedule_retry(store, &prepared, error, config, now, &mut report)?;
                        break;
                    }
                }
            }
            Err(error) if is_retryable(&error) => {
                schedule_retry(store, &prepared, error, config, now, &mut report)?;
                break;
            }
            Err(error) => {
                mark_permanent(store, &prepared, error, &mut report)?;
                break;
            }
        }
    }
    Ok(report)
}

/// 在 REST 调用前解析对象、关联对象及请求体中的临时 pid。
pub fn prepare_outbound<S>(store: &S, op: &OutboundOp) -> Result<OutboundOp, SyncError>
where
    S: OutboundStore,
{
    let mut prepared = op.clone();
    if !prepared.operation().is_create() {
        if let Some(pid) = prepared.temp_pid.clone() {
            let resolved = store.resolve_pid(&pid)?;
            if resolved.starts_with("t_") {
                return Err(SyncError::Protocol(format!(
                    "对象 {} 尚未完成创建换绑",
                    prepared.id
                )));
            }
            prepared.temp_pid = Some(resolved);
        }
    }
    if let Some(pid) = prepared.ref_pid.clone() {
        let resolved = store.resolve_pid(&pid)?;
        if resolved.starts_with("t_") {
            return Err(SyncError::Protocol(format!(
                "op {} 的关联对象尚未换绑",
                prepared.id
            )));
        }
        prepared.ref_pid = Some(resolved);
    }
    resolve_payload_pids(store, &mut prepared.payload)?;
    Ok(prepared)
}

/// 仅解析 REST 根对象已知引用字段，不递归改写正文或导图 data 中的用户 JSON。
fn resolve_payload_pids<S>(store: &S, payload: &mut Value) -> Result<(), SyncError>
where
    S: OutboundStore,
{
    let Some(object) = payload.as_object_mut() else {
        return Ok(());
    };
    for key in [
        "notebook_pid",
        "parent_pid",
        "folder_pid",
        "note_pid",
        "tag_pid",
        "default_notebook_pid",
        "target_notebook_pid",
    ] {
        if let Some(value) = object.get_mut(key) {
            if let Some(pid) = value.as_str().map(str::to_string) {
                if pid.is_empty() {
                    continue;
                }
                let resolved = store.resolve_pid(&pid)?;
                if resolved.starts_with("t_") {
                    return Err(SyncError::Protocol(format!(
                        "请求字段 {key} 尚未完成创建换绑"
                    )));
                }
                *value = Value::String(resolved);
            }
        }
    }
    if let Some(Value::Array(values)) = object.get_mut("tag_pids") {
        for value in values {
            if let Some(pid) = value.as_str().map(str::to_string) {
                let resolved = store.resolve_pid(&pid)?;
                if resolved.starts_with("t_") {
                    return Err(SyncError::Protocol("tag_pids 尚未完成创建换绑".to_string()));
                }
                *value = Value::String(resolved);
            }
        }
    }
    Ok(())
}

/// 真实 REST 操作映射。创建全部走各领域 POST，绝不调用 /sync/push 创建。
async fn execute_rest(client: &ApiClient, op: &OutboundOp) -> Result<Value, SyncError> {
    use OutboundOperation as O;
    let operation = op.operation();
    let payload = &op.payload;
    let pid = || -> Result<&str, SyncError> {
        op.object_pid()
            .filter(|pid| !pid.is_empty())
            .ok_or_else(|| SyncError::Protocol("出站操作缺少对象 pid".to_string()))
    };

    match operation {
        O::NotebookCreate => Ok(client.post("/notebooks", payload).await?),
        O::NotebookRename => Ok(client
            .put(&api::object_path("/notebooks", pid()?)?, payload)
            .await?),
        O::NotebookMove => Ok(client
            .post(
                &format!("{}/move", api::object_path("/notebooks", pid()?)?),
                payload,
            )
            .await?),
        O::NotebookDelete => {
            let base = api::object_path("/notebooks", pid()?)?;
            let path = match payload
                .get("move_to")
                .and_then(Value::as_str)
                .filter(|pid| !pid.is_empty())
            {
                Some(target) => format!("{base}?move_to={target}"),
                None => base,
            };
            Ok(client.delete(&path).await?)
        }
        O::NoteCreate => Ok(client.post("/notes", payload).await?),
        O::NoteSaveContent => {
            let mut body = payload.clone();
            if let Some(base_version) = op.base_version {
                body.as_object_mut()
                    .ok_or_else(|| SyncError::Protocol("正文保存 payload 必须是对象".to_string()))?
                    .insert("base_version".to_string(), Value::from(base_version));
            }
            // manual 标记决定服务端是否写入版本历史；旧队列项缺该字段按自动保存处理。
            if let Some(object) = body.as_object_mut() {
                object
                    .entry("manual".to_string())
                    .or_insert(Value::Bool(false));
            }
            Ok(client
                .put(
                    &format!("{}/content", api::object_path("/notes", pid()?)?),
                    &body,
                )
                .await?)
        }
        O::NoteUpdateMeta | O::NoteSetTags => Ok(client
            .put(&api::object_path("/notes", pid()?)?, payload)
            .await?),
        O::NoteMove => Ok(client
            .post(
                &format!("{}/move", api::object_path("/notes", pid()?)?),
                payload,
            )
            .await?),
        O::NotePin => Ok(client
            .post(
                &format!("{}/pin", api::object_path("/notes", pid()?)?),
                payload,
            )
            .await?),
        O::NoteTrash => Ok(client.delete(&api::object_path("/notes", pid()?)?).await?),
        O::NoteRestore => Ok(client
            .post(&format!("/trash/note/{}/restore", pid()?), payload)
            .await?),
        O::TagCreate => create_tag(client, payload).await,
        O::TagRename => Ok(client
            .put(&api::object_path("/tags", pid()?)?, payload)
            .await?),
        O::TagDelete => Ok(client.delete(&api::object_path("/tags", pid()?)?).await?),
        O::PreferenceSave => Ok(client.put("/me/preferences", payload).await?),
        O::TodoCreate => Ok(client.post("/todos/", payload).await?),
        O::TodoToggle => Ok(client
            .post(
                &format!("{}/toggle", api::object_path("/todos", pid()?)?),
                payload,
            )
            .await?),
        O::TodoDelete => Ok(client.delete(&api::object_path("/todos", pid()?)?).await?),
        O::TodoFolderCreate => Ok(client.post("/todo-folders/", payload).await?),
        O::TodoFolderMove => Ok(client
            .post(
                &format!("{}/move", api::object_path("/todo-folders", pid()?)?),
                payload,
            )
            .await?),
        O::TodoFolderDelete => Ok(client
            .delete(&api::object_path("/todo-folders", pid()?)?)
            .await?),
        O::MindmapCreate => Ok(client.post("/mindmaps/", payload).await?),
        O::MindmapSave => Ok(client
            .put(&api::object_path("/mindmaps", pid()?)?, payload)
            .await?),
        O::MindmapDelete => Ok(client
            .delete(&api::object_path("/mindmaps", pid()?)?)
            .await?),
        O::MindmapFolderCreate => Ok(client.post("/mindmap-folders/", payload).await?),
        O::MindmapFolderMove => Ok(client
            .post(
                &format!("{}/move", api::object_path("/mindmap-folders", pid()?)?),
                payload,
            )
            .await?),
        O::MindmapFolderDelete => Ok(client
            .delete(&api::object_path("/mindmap-folders", pid()?)?)
            .await?),
        O::FileUploadImage | O::FileUploadAttachment | O::FileUploadAvatar => {
            upload_pending(client, op).await
        }
        O::TodoUpdate => Ok(client
            .patch(&api::object_path("/todos", pid()?)?, payload)
            .await?),
        O::TodoFolderUpdate => Ok(client
            .patch(&api::object_path("/todo-folders", pid()?)?, payload)
            .await?),
        O::MindmapFolderUpdate => Ok(client
            .patch(&api::object_path("/mindmap-folders", pid()?)?, payload)
            .await?),
        O::TrashRestore => {
            let kind = payload
                .get("kind")
                .and_then(Value::as_str)
                .filter(|kind| !kind.is_empty())
                .unwrap_or("note");
            let segment = match kind {
                "mindmap_folder" => "mindmap-folder",
                other => other,
            };
            let target = payload
                .get("target_notebook_pid")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty());
            let body = serde_json::json!({ "target_notebook_pid": target });
            Ok(client
                .post(&format!("/trash/{segment}/{}/restore", pid()?), &body)
                .await?)
        }
        O::TrashPurge => {
            let kind = payload
                .get("kind")
                .and_then(Value::as_str)
                .filter(|kind| !kind.is_empty())
                .unwrap_or("note");
            // 与 api/trash.rs 的 route_segment 保持一致（该私有函数不可跨模块访问）
            let segment = match kind {
                "mindmap_folder" => "mindmap-folder",
                other => other,
            };
            Ok(client
                .delete(&format!("/trash/{segment}/{}", pid()?))
                .await?)
        }
        O::TrashEmpty => Ok(client.post("/trash/empty", payload).await?),
        O::HistoryRollback => Ok(client
            .post(&format!("/notes/{}/rollback", pid()?), payload)
            .await?),
        O::Unknown => Err(SyncError::UnsupportedOperation(format!(
            "未知出站操作 {}",
            op.op_type
        ))),
    }
}

/// 创建标签：服务端同名返回 409「标签已存在」。
///
/// 这不是错误，而是可收敛的正常结果：本地可能还不知道服务端已有同名标签（另一端刚建），
/// 此时认领服务端那个标签，让本地临时标签按正常创建流程换绑过去。
async fn create_tag(client: &ApiClient, payload: &Value) -> Result<Value, SyncError> {
    let name = payload
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    match client.post("/tags", payload).await {
        Ok(response) => Ok(response),
        Err(error) => {
            if !is_tag_name_conflict(&error) {
                return Err(error.into());
            }
            let conflict = error;
            let tags = api::all_tags(client).await?;
            let existing = tags
                .iter()
                .find(|tag| same_tag_name(&tag.name, &name))
                .ok_or_else(|| SyncError::Client(conflict))?;
            Ok(serde_json::json!({ "pid": existing.pid }))
        }
    }
}

/// 服务端是否以同名冲突拒绝了请求。
fn is_tag_name_conflict(error: &ClientError) -> bool {
    matches!(error, ClientError::Server { code, .. } if code == "CONFLICT")
}

/// 上传 pending 文件；本地路径只来自 Rust 已落库的 outbound payload。
async fn upload_pending(client: &ApiClient, op: &OutboundOp) -> Result<Value, SyncError> {
    let local_path = required_string(&op.payload, "local_path")?;
    let file_name = required_string(&op.payload, "original_name")?;
    let mime = required_string(&op.payload, "mime")?;
    let bytes = tokio::fs::read(&local_path)
        .await
        .map_err(|error| ClientError::Storage(format!("读取待上传文件失败：{error}")))?;
    let mut fields = Vec::new();
    if op.operation() != OutboundOperation::FileUploadAvatar {
        if let Some(note_pid) = op.payload.get("note_pid").and_then(Value::as_str) {
            if !note_pid.is_empty() {
                fields.push(("note_pid".to_string(), note_pid.to_string()));
            }
        }
    }
    let path = match op.operation() {
        OutboundOperation::FileUploadImage => "/files/images",
        OutboundOperation::FileUploadAttachment => "/files/attachments",
        OutboundOperation::FileUploadAvatar => "/me/avatar",
        _ => return Err(SyncError::Protocol("非上传操作进入上传执行器".to_string())),
    };
    Ok(client
        .upload_multipart(path, "file", &file_name, bytes, &mime, &fields)
        .await?)
}

fn required_string(payload: &Value, key: &str) -> Result<String, SyncError> {
    payload
        .get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .ok_or_else(|| SyncError::Protocol(format!("上传 payload 缺少 {key}")))
}

fn valid_real_pid(pid: &str) -> bool {
    !pid.is_empty()
        && !pid.starts_with("t_")
        && pid
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

/// 当前错误是否为笔记乐观锁冲突。
pub fn is_version_conflict(error: &SyncError) -> bool {
    matches!(
        error,
        SyncError::Client(ClientError::Server { code, .. }) if code == "CONFLICT_VERSION"
    )
}

/// 网络、认证暂时失效、429 和 5xx 归一后的 INTERNAL 均可重试；校验/权限错误保留失败现场。
pub fn is_retryable(error: &SyncError) -> bool {
    match error {
        SyncError::Client(ClientError::Network(_))
        | SyncError::Client(ClientError::ServerNotConfigured)
        | SyncError::Client(ClientError::Auth(_)) => true,
        SyncError::Client(ClientError::Server { code, .. }) => {
            matches!(code.as_str(), "RATE_LIMITED" | "INTERNAL" | "UNAUTHORIZED")
        }
        _ => false,
    }
}

/// 从 ApiClient 在 429 fields 中保留的 retry_after 提取秒数。
pub fn retry_after_seconds(error: &SyncError) -> Option<u64> {
    let SyncError::Client(ClientError::Server {
        code,
        fields: Some(fields),
        ..
    }) = error
    else {
        return None;
    };
    if code != "RATE_LIMITED" {
        return None;
    }
    let value = fields.get("retry_after")?;
    value.as_u64().or_else(|| value.as_str()?.parse().ok())
}

fn schedule_retry<S>(
    store: &S,
    op: &OutboundOp,
    error: SyncError,
    config: &OutboundConfig,
    now: DateTime<Utc>,
    report: &mut OutboundReport,
) -> Result<(), SyncError>
where
    S: OutboundStore,
{
    let delay = config.backoff.delay_for_error(op.retries, &error);
    let next = now + chrono::Duration::milliseconds(delay.as_millis().min(i64::MAX as u128) as i64);
    store.schedule_outbound_retry(&RetryUpdate {
        op_id: op.id,
        retries: op.retries.saturating_add(1),
        last_error: error.to_string(),
        next_attempt_at: next.to_rfc3339(),
    })?;
    report.failed_op = Some(op.id);
    report.last_error = Some(error.to_string());
    report.retry_after = Some(delay);
    Ok(())
}

fn mark_permanent<S>(
    store: &S,
    op: &OutboundOp,
    error: SyncError,
    report: &mut OutboundReport,
) -> Result<(), SyncError>
where
    S: OutboundStore,
{
    store.fail_outbound_permanent(op.id, op.retries.saturating_add(1), &error.to_string())?;
    report.failed_op = Some(op.id);
    report.last_error = Some(error.to_string());
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::collections::{HashMap, VecDeque};
    use std::sync::Mutex;

    use serde_json::json;

    use super::*;
    use crate::sync::store::{ConflictDraft, ConflictRecord, OutboundStatus};

    #[test]
    fn temp_pid_has_prefix_and_ulid_payload() {
        let pid = new_temp_pid();
        assert!(pid.starts_with("t_"));
        assert_eq!(pid.len(), 28);
        assert!(Ulid::from_string(&pid[2..]).is_ok());
    }

    /// 护栏：标签同名冲突只认 CONFLICT。
    ///
    /// 一旦把 CONFLICT_VERSION 也当成同名冲突吞掉，笔记的版本冲突会被误判成
    /// 「服务端已有同名标签」，冲突现场被静默丢弃，笔记内容就此对不上。
    #[test]
    fn tag_name_conflict_only_matches_conflict_code() {
        let name_conflict = ClientError::Server {
            code: "CONFLICT".to_string(),
            message: "标签已存在".to_string(),
            fields: None,
            request_id: None,
        };
        let version_conflict = ClientError::Server {
            code: "CONFLICT_VERSION".to_string(),
            message: "内容已被其他设备修改".to_string(),
            fields: None,
            request_id: None,
        };
        assert!(is_tag_name_conflict(&name_conflict));
        assert!(!is_tag_name_conflict(&version_conflict));
        // 版本冲突必须继续走原有的版本冲突分支，不能被同名冲突分支截胡
        assert!(!is_version_conflict(&SyncError::Client(name_conflict)));
        assert!(is_version_conflict(&SyncError::Client(version_conflict)));
    }

    #[test]
    fn exponential_backoff_caps_and_honors_retry_after() {
        let policy = BackoffPolicy::default();
        assert_eq!(policy.delay(0), Duration::from_secs(5));
        assert_eq!(policy.delay(1), Duration::from_secs(10));
        assert_eq!(policy.delay(20), Duration::from_secs(600));
        let error = SyncError::Client(ClientError::Server {
            code: "RATE_LIMITED".to_string(),
            message: "slow down".to_string(),
            fields: Some(json!({"retry_after": 30})),
            request_id: None,
        });
        assert_eq!(policy.delay_for_error(0, &error), Duration::from_secs(30));
        assert!(is_retryable(&error));
    }

    #[derive(Default)]
    struct QueueStore {
        ops: RefCell<Vec<OutboundOp>>,
        mappings: RefCell<HashMap<String, String>>,
        completed: RefCell<Vec<i64>>,
        retries: RefCell<Vec<RetryUpdate>>,
    }

    impl OutboundStore for QueueStore {
        fn recover_outbound_claims(&self) -> Result<(), ClientError> {
            for op in self.ops.borrow_mut().iter_mut() {
                if op.status == OutboundStatus::Sending {
                    op.status = OutboundStatus::Pending;
                }
            }
            Ok(())
        }

        fn claim_next_outbound(&self, _now: &str) -> Result<Option<OutboundOp>, ClientError> {
            let mut ops = self.ops.borrow_mut();
            let Some(index) = ops
                .iter()
                .position(|op| op.status != OutboundStatus::Conflict)
            else {
                return Ok(None);
            };
            let op = &mut ops[index];
            if op.status == OutboundStatus::Unknown
                || (op.status == OutboundStatus::Failed && op.next_attempt_at.is_none())
            {
                return Ok(None);
            }
            op.status = OutboundStatus::Sending;
            Ok(Some(op.clone()))
        }

        fn resolve_pid(&self, pid: &str) -> Result<String, ClientError> {
            Ok(self
                .mappings
                .borrow()
                .get(pid)
                .cloned()
                .unwrap_or_else(|| pid.to_string()))
        }

        fn complete_outbound(&self, completion: &OutboundCompletion) -> Result<(), ClientError> {
            self.completed.borrow_mut().push(completion.op_id);
            self.ops.borrow_mut().retain(|op| op.id != completion.op_id);
            Ok(())
        }

        fn commit_created(
            &self,
            binding: &CreatedBinding,
            _response: &Value,
        ) -> Result<(), ClientError> {
            self.mappings
                .borrow_mut()
                .insert(binding.temp_pid.clone(), binding.real_pid.clone());
            self.completed.borrow_mut().push(binding.op_id);
            self.ops.borrow_mut().retain(|op| op.id != binding.op_id);
            Ok(())
        }

        fn schedule_outbound_retry(&self, update: &RetryUpdate) -> Result<(), ClientError> {
            self.retries.borrow_mut().push(update.clone());
            if let Some(op) = self
                .ops
                .borrow_mut()
                .iter_mut()
                .find(|op| op.id == update.op_id)
            {
                op.status = OutboundStatus::Failed;
                op.retries = update.retries;
                op.next_attempt_at = Some(update.next_attempt_at.clone());
            }
            Ok(())
        }

        fn fail_outbound_permanent(
            &self,
            op_id: i64,
            retries: u32,
            last_error: &str,
        ) -> Result<(), ClientError> {
            if let Some(op) = self.ops.borrow_mut().iter_mut().find(|op| op.id == op_id) {
                op.status = OutboundStatus::Failed;
                op.retries = retries;
                op.last_error = Some(last_error.to_string());
                op.next_attempt_at = None;
            }
            Ok(())
        }
    }

    impl ConflictStore for QueueStore {
        fn apply_note_conflict(
            &self,
            draft: &ConflictDraft,
        ) -> Result<ConflictRecord, ClientError> {
            self.ops.borrow_mut().retain(|op| op.id != draft.op_id);
            Ok(ConflictRecord {
                note_pid: draft.note_pid.clone(),
                copy_temp_pid: draft.copy_temp_pid.clone(),
                server_version: draft.server.meta.version,
            })
        }
    }

    enum MockOutcome {
        Ok(Value),
        RateLimited,
    }

    #[derive(Default)]
    struct MockExecutor {
        outcomes: Mutex<VecDeque<MockOutcome>>,
        calls: Mutex<Vec<i64>>,
    }

    impl OutboundExecutor for MockExecutor {
        fn execute<'a>(&'a self, op: &'a OutboundOp) -> ExecutorFuture<'a, Value> {
            self.calls.lock().unwrap().push(op.id);
            let outcome = self.outcomes.lock().unwrap().pop_front();
            Box::pin(async move {
                match outcome {
                    Some(MockOutcome::Ok(value)) => Ok(value),
                    Some(MockOutcome::RateLimited) => Err(SyncError::Client(ClientError::Server {
                        code: "RATE_LIMITED".to_string(),
                        message: "limited".to_string(),
                        fields: Some(json!({"retry_after": 1})),
                        request_id: None,
                    })),
                    None => Err(SyncError::Protocol("missing mock outcome".to_string())),
                }
            })
        }

        fn note_snapshot<'a>(&'a self, _pid: &'a str) -> ExecutorFuture<'a, NoteSnapshot> {
            Box::pin(async { Err(SyncError::Protocol("not used in FIFO test".to_string())) })
        }
    }

    fn op(id: i64) -> OutboundOp {
        OutboundOp {
            id,
            op_type: "note_pin".to_string(),
            object_type: api::ObjectType::Note,
            temp_pid: Some(format!("01J{id}")),
            ref_pid: None,
            base_version: None,
            payload: json!({"pinned": true}),
            status: OutboundStatus::Pending,
            retries: 0,
            last_error: None,
            next_attempt_at: None,
            created_at: String::new(),
        }
    }

    #[tokio::test]
    async fn retry_keeps_fifo_and_does_not_run_second_op() {
        let store = QueueStore::default();
        store.ops.borrow_mut().extend([op(1), op(2)]);
        let executor = MockExecutor::default();
        executor.outcomes.lock().unwrap().extend([
            MockOutcome::RateLimited,
            MockOutcome::Ok(json!({"pinned": true})),
            MockOutcome::Ok(json!({"pinned": true})),
        ]);

        let first = drain_outbound(&store, &executor, &OutboundConfig::default())
            .await
            .unwrap();
        assert_eq!(first.attempted, 1);
        assert_eq!(first.failed_op, Some(1));
        assert_eq!(*executor.calls.lock().unwrap(), vec![1]);
        assert_eq!(store.ops.borrow()[0].id, 1);

        let second = drain_outbound(&store, &executor, &OutboundConfig::default())
            .await
            .unwrap();
        assert_eq!(second.completed, 2);
        assert_eq!(*executor.calls.lock().unwrap(), vec![1, 1, 2]);
        assert_eq!(*store.completed.borrow(), vec![1, 2]);
    }

    #[tokio::test]
    async fn handled_conflict_terminal_does_not_block_fifo() {
        let store = QueueStore::default();
        let mut conflicted = op(1);
        conflicted.status = OutboundStatus::Conflict;
        store.ops.borrow_mut().extend([conflicted, op(2)]);
        let executor = MockExecutor::default();
        executor
            .outcomes
            .lock()
            .unwrap()
            .push_back(MockOutcome::Ok(json!({"pinned": true})));

        let report = drain_outbound(&store, &executor, &OutboundConfig::default())
            .await
            .unwrap();
        assert_eq!(report.completed, 1);
        assert_eq!(*executor.calls.lock().unwrap(), vec![2]);
        assert_eq!(*store.completed.borrow(), vec![2]);
    }

    #[tokio::test]
    async fn create_rebinds_before_dependent_fifo_operation() {
        let store = QueueStore::default();
        let mut create = op(1);
        create.op_type = "note_create".to_string();
        create.temp_pid = Some("t_note".to_string());
        create.payload = json!({"notebook_pid": "01NB", "content": "local"});
        let mut dependent = op(2);
        dependent.temp_pid = Some("t_note".to_string());
        store.ops.borrow_mut().extend([create, dependent]);
        let executor = MockExecutor::default();
        executor.outcomes.lock().unwrap().extend([
            MockOutcome::Ok(json!({"pid": "01REAL", "version": 1})),
            MockOutcome::Ok(json!({"pinned": true})),
        ]);

        let report = drain_outbound(&store, &executor, &OutboundConfig::default())
            .await
            .unwrap();
        assert_eq!(report.created, 1);
        assert_eq!(report.completed, 2);
        assert_eq!(*executor.calls.lock().unwrap(), vec![1, 2]);
        assert_eq!(
            store.mappings.borrow().get("t_note").map(String::as_str),
            Some("01REAL")
        );
    }

    #[test]
    fn create_payload_resolves_known_temp_references_only() {
        let store = QueueStore::default();
        store
            .mappings
            .borrow_mut()
            .insert("t_nb".to_string(), "01NB".to_string());
        store
            .mappings
            .borrow_mut()
            .insert("t_tag".to_string(), "01TAG".to_string());
        let mut create = op(3);
        create.op_type = "note_create".to_string();
        create.temp_pid = Some("t_note".to_string());
        create.ref_pid = Some("t_nb".to_string());
        create.payload = json!({
            "notebook_pid": "t_nb", "tag_pids": ["t_tag"],
            "content": "do not rewrite t_nb inside content"
        });
        let prepared = prepare_outbound(&store, &create).unwrap();
        assert_eq!(prepared.temp_pid.as_deref(), Some("t_note"));
        assert_eq!(prepared.ref_pid.as_deref(), Some("01NB"));
        assert_eq!(prepared.payload["notebook_pid"], "01NB");
        assert_eq!(prepared.payload["tag_pids"][0], "01TAG");
        assert_eq!(
            prepared.payload["content"],
            "do not rewrite t_nb inside content"
        );
    }
}
