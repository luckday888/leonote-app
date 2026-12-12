// 入站同步：bootstrap 分页、独立 REST 初始化、瘦事件快照合并与全量对账

use std::collections::BTreeSet;

use crate::api::ApiClient;

use super::api::{
    self, BootstrapPage, ObjectType, ReconcileScope, ReconciliationData, SnapshotPlan,
    DEFAULT_PAGE_LIMIT,
};
use super::store::{
    BootstrapStore, InboundApply, InboundMerge, InboundSnapshot, InboundStore,
};
use super::SyncError;

/// 入站分页与对账配置。
#[derive(Debug, Clone)]
pub struct InboundConfig {
    pub page_limit: u32,
    /// 防止异常服务端游标造成单次调用永久循环；正常账号不应达到该上限。
    pub max_pages_per_run: u32,
    /// 每轮 pull 后对没有完整事件覆盖的域做全量对账。
    pub reconcile_gaps: bool,
}

impl Default for InboundConfig {
    fn default() -> Self {
        Self {
            page_limit: DEFAULT_PAGE_LIMIT,
            max_pages_per_run: 10_000,
            reconcile_gaps: true,
        }
    }
}

/// bootstrap 执行统计。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BootstrapReport {
    pub already_done: bool,
    pub pages: u32,
    pub notes: u64,
    pub independent_mindmaps: u64,
}

/// pull 执行统计。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PullReport {
    pub pages: u32,
    pub events: u64,
    pub applied: u64,
    pub skipped_dirty: u64,
    pub last_seq: i64,
    pub reconciled: Vec<ReconcileScope>,
}

/// 新设备/重置后的完整初始化。核心 bootstrap 不取正文，Todo/导图走独立 REST。
pub async fn bootstrap<S>(
    client: &ApiClient,
    store: &S,
    config: &InboundConfig,
) -> Result<BootstrapReport, SyncError>
where
    S: BootstrapStore + InboundStore,
{
    if store.bootstrap_done()? {
        return Ok(BootstrapReport {
            already_done: true,
            ..BootstrapReport::default()
        });
    }

    let mut report = BootstrapReport::default();
    let mut cursor: Option<String> = None;

    loop {
        if report.pages >= config.max_pages_per_run {
            return Err(SyncError::Protocol(
                "bootstrap 分页超过单次安全上限".to_string(),
            ));
        }
        let page: BootstrapPage =
            api::bootstrap_page(client, cursor.as_deref(), config.page_limit).await?;
        report.pages += 1;
        report.notes += page.notes.len() as u64;
        let has_more = page.has_more;
        let next_cursor = page.next_cursor.clone();
        store
            .apply_bootstrap_page(&page)
            .map_err(SyncError::from)?;

        if !has_more {
            break;
        }
        let next = next_cursor.filter(|value| !value.is_empty()).ok_or_else(|| {
            SyncError::Protocol("bootstrap has_more=true 但 next_cursor 为空".to_string())
        })?;
        if Some(&next) == cursor.as_ref() {
            return Err(SyncError::Protocol(
                "bootstrap 分页游标未推进".to_string(),
            ));
        }
        cursor = Some(next);
    }

    // Todo 文件夹没有可靠独立事件，Todo 也不属于核心 bootstrap，必须独立全量初始化。
    for scope in [
        ReconcileScope::TodoFolders,
        ReconcileScope::Todos,
        ReconcileScope::MindmapFolders,
    ] {
        let data = api::reconciliation(client, scope, config.page_limit).await?;
        store.apply_reconciliation(&data)?;
    }

    // 导图列表不含 data；逐对象 GET 详情后才算完成初始化。
    let mindmaps = api::all_mindmaps_with_data(client).await?;
    report.independent_mindmaps = mindmaps.len() as u64;
    store.apply_reconciliation(&ReconciliationData::Mindmaps(mindmaps))?;

    // 回收站补齐软删/彻底删除事实，避免独立列表只含 active 对象造成误判。
    store.apply_reconciliation(&ReconciliationData::Trash(
        api::all_trash(client).await?,
    ))?;

    // 完成标记最后写入；任一步失败都会在下次启动安全重跑幂等初始化。
    store.finish_bootstrap()?;
    Ok(report)
}

/// 拉取并合并瘦事件，直到服务端没有更多页。
pub async fn pull<S>(
    client: &ApiClient,
    store: &S,
    config: &InboundConfig,
) -> Result<PullReport, SyncError>
where
    S: InboundStore,
{
    let mut report = PullReport {
        last_seq: store.last_pull_seq()?,
        ..PullReport::default()
    };
    let mut after_seq = report.last_seq;
    let mut cursor: Option<String> = None;
    let mut reconciled = BTreeSet::new();

    loop {
        if report.pages >= config.max_pages_per_run {
            return Err(SyncError::Protocol(
                "pull 分页超过单次安全上限".to_string(),
            ));
        }
        let requested_after = after_seq;
        let page = api::pull_page(
            client,
            requested_after,
            cursor.as_deref(),
            config.page_limit,
        )
        .await?;
        report.pages += 1;
        let page_has_more = page.has_more;
        let page_next_cursor = page.next_cursor.clone();
        let page_event_count = page.events.len();

        for event in page.events {
            if event.seq < 0 {
                return Err(SyncError::Protocol("pull 返回负数 seq".to_string()));
            }
            if event.seq <= after_seq {
                continue;
            }
            report.events += 1;

            let snapshot = match api::snapshot_plan(&event) {
                SnapshotPlan::Fetch(ObjectType::Note) => {
                    match api::note_snapshot(client, &event.object_pid).await {
                        Ok(snapshot) => InboundSnapshot::Note(Box::new(snapshot)),
                        Err(error) if is_not_found(&error) => InboundSnapshot::Deleted {
                            object_type: ObjectType::Note,
                            object_pid: event.object_pid.clone(),
                        },
                        Err(error) => return Err(error),
                    }
                }
                SnapshotPlan::Fetch(ObjectType::Notebook) => {
                    match api::notebook_snapshot(client, &event.object_pid).await {
                        Ok(snapshot) => InboundSnapshot::Notebook(Box::new(snapshot)),
                        Err(error) if is_not_found(&error) => InboundSnapshot::Deleted {
                            object_type: ObjectType::Notebook,
                            object_pid: event.object_pid.clone(),
                        },
                        Err(error) => return Err(error),
                    }
                }
                SnapshotPlan::Fetch(ObjectType::Mindmap) => {
                    match api::mindmap_snapshot(client, &event.object_pid).await {
                        Ok(snapshot) => InboundSnapshot::Mindmap(Box::new(snapshot)),
                        Err(error) if is_not_found(&error) => InboundSnapshot::Deleted {
                            object_type: ObjectType::Mindmap,
                            object_pid: event.object_pid.clone(),
                        },
                        Err(error) => return Err(error),
                    }
                }
                SnapshotPlan::Fetch(ObjectType::Preference) => {
                    InboundSnapshot::Preferences(api::preferences(client).await?)
                }
                SnapshotPlan::Delete(object_type) => InboundSnapshot::Deleted {
                    object_type,
                    object_pid: event.object_pid.clone(),
                },
                SnapshotPlan::Reconcile(scope) => {
                    if reconciled.insert(scope) {
                        report.reconciled.push(scope);
                        InboundSnapshot::Reconciliation(
                            api::reconciliation(client, scope, config.page_limit).await?,
                        )
                    } else {
                        InboundSnapshot::Notification
                    }
                }
                SnapshotPlan::Fetch(_) | SnapshotPlan::Notify => InboundSnapshot::Notification,
            };

            let merge = store.apply_inbound(&InboundApply {
                event: event.clone(),
                snapshot,
            })?;
            match merge {
                InboundMerge::Applied => report.applied += 1,
                InboundMerge::SkippedDirty => report.skipped_dirty += 1,
                InboundMerge::Ignored => {}
            }
            // 只允许水位单调前进；apply_inbound 已在同一事务提交快照与 seq。
            after_seq = event.seq;
        }

        let committed_seq = store.last_pull_seq()?;
        if committed_seq < requested_after {
            return Err(SyncError::Protocol("本地 pull 水位发生倒退".to_string()));
        }
        after_seq = committed_seq;
        report.last_seq = committed_seq;

        if !page_has_more {
            break;
        }
        if page_event_count == 0 || committed_seq <= requested_after {
            return Err(SyncError::Protocol(
                "pull has_more=true 但 after_seq 未推进".to_string(),
            ));
        }
        if let Some(next) = page_next_cursor.filter(|value| !value.is_empty()) {
            if Some(&next) == cursor.as_ref() {
                return Err(SyncError::Protocol("pull 游标未推进".to_string()));
            }
            cursor = Some(next);
        } else {
            // 公开 get 不保留顶层 next_cursor；after_seq 已推进，继续用它即可。
            cursor = None;
        }
    }

    if config.reconcile_gaps {
        reconcile_event_gaps(client, store, config, &mut reconciled, &mut report).await?;
    }
    Ok(report)
}

/// 对事件覆盖不全的域做全量对账。
///
/// 标签没有单对象 GET；Todo 文件夹无独立事件；Todo/导图文件夹的结构事件是瘦事件；
/// 回收站同时承担软删、还原与 purge 事实。每轮对齐这些集合，且 store 保留 dirty 行。
pub async fn reconcile_event_gaps<S>(
    client: &ApiClient,
    store: &S,
    config: &InboundConfig,
    reconciled: &mut BTreeSet<ReconcileScope>,
    report: &mut PullReport,
) -> Result<(), SyncError>
where
    S: InboundStore,
{
    for scope in [
        ReconcileScope::Tags,
        ReconcileScope::TodoFolders,
        ReconcileScope::Todos,
        ReconcileScope::MindmapFolders,
        ReconcileScope::Trash,
    ] {
        if reconciled.insert(scope) {
            let data = api::reconciliation(client, scope, config.page_limit).await?;
            store.apply_reconciliation(&data)?;
            report.reconciled.push(scope);
        }
    }
    Ok(())
}

fn is_not_found(error: &SyncError) -> bool {
    matches!(
        error,
        SyncError::Client(crate::error::ClientError::Server { code, .. })
            if code == "NOT_FOUND"
    )
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use serde_json::Value;

    use super::*;
    use crate::error::ClientError;
    use crate::sync::api::{ChangeType, NoteMetaSnapshot, NoteSnapshot, SyncEvent};

    #[derive(Default)]
    struct DirtyGuardStore {
        dirty: bool,
        seq: RefCell<i64>,
        note: RefCell<Option<NoteSnapshot>>,
        applies: RefCell<Vec<InboundApply>>,
    }

    impl InboundStore for DirtyGuardStore {
        fn last_pull_seq(&self) -> Result<i64, ClientError> {
            Ok(*self.seq.borrow())
        }

        fn apply_inbound(&self, apply: &InboundApply) -> Result<InboundMerge, ClientError> {
            self.applies.borrow_mut().push(apply.clone());
            // 测试适配器演示生产 repo 必须在事务内执行的 dirty 条件。
            if self.dirty && apply.event.object_type == ObjectType::Note {
                *self.seq.borrow_mut() = apply.event.seq;
                return Ok(InboundMerge::SkippedDirty);
            }
            if let InboundSnapshot::Note(note) = &apply.snapshot {
                *self.note.borrow_mut() = Some(note.as_ref().clone());
            }
            *self.seq.borrow_mut() = apply.event.seq;
            Ok(InboundMerge::Applied)
        }

        fn apply_reconciliation(&self, _data: &ReconciliationData) -> Result<(), ClientError> {
            Ok(())
        }
    }

    fn remote_note() -> NoteSnapshot {
        NoteSnapshot {
            meta: NoteMetaSnapshot {
                pid: "01J".to_string(),
                notebook_pid: "01N".to_string(),
                owner_pid: String::new(),
                title: "server".to_string(),
                summary: String::new(),
                content_type: "markdown".to_string(),
                version: 8,
                is_pinned: false,
                is_deleted: false,
                deleted_at: None,
                tag_pids: vec![],
                created_at: String::new(),
                updated_at: String::new(),
            },
            content: None,
        }
    }

    #[test]
    fn dirty_note_is_not_overwritten_by_inbound_snapshot() {
        let store = DirtyGuardStore {
            dirty: true,
            ..DirtyGuardStore::default()
        };
        let outcome = store
            .apply_inbound(&InboundApply {
                event: SyncEvent {
                    seq: 9,
                    object_type: ObjectType::Note,
                    object_pid: "01J".to_string(),
                    change_type: ChangeType::Upsert,
                    created_at: String::new(),
                },
                snapshot: InboundSnapshot::Note(Box::new(remote_note())),
            })
            .unwrap();
        assert_eq!(outcome, InboundMerge::SkippedDirty);
        assert!(store.note.borrow().is_none());
        assert_eq!(store.last_pull_seq().unwrap(), 9);
    }

    #[test]
    fn bootstrap_dto_never_serializes_note_content() {
        let page = BootstrapPage {
            notes: vec![remote_note().meta],
            preferences: Value::Null,
            ..BootstrapPage::default()
        };
        let value = serde_json::to_value(page).unwrap();
        assert!(value["notes"][0].get("content").is_none());
    }
}
