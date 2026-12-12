// 同步引擎：单锁编排 bootstrap、pull、FIFO 出站和冲突处理；数据库访问全部经 store trait

pub mod api;
pub mod conflict;
pub mod inbound;
pub mod local_store;
pub mod outbound;
pub mod store;

use std::time::Duration;

use thiserror::Error;
use tokio::sync::Mutex;

use crate::api::ApiClient;
use crate::error::ClientError;

use inbound::{BootstrapReport, InboundConfig, PullReport};
use outbound::{BackoffPolicy, OutboundConfig, OutboundReport, RestExecutor};
use store::{InboundApply, InboundSnapshot, SyncStore};

/// 同步状态枚举（供 UI 顶栏徽标展示）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncState {
    /// 空闲
    Idle,
    /// 拉取中
    Pulling,
    /// 推送中
    Pushing,
    /// 离线或等待可重试失败退避
    Offline,
    /// 冲突发生
    Conflict,
}

/// 同步核心错误；ClientError 保留原网络/服务端/存储分类。
#[derive(Debug, Error)]
pub enum SyncError {
    /// 现有客户端错误。
    #[error(transparent)]
    Client(#[from] ClientError),
    /// 服务端响应、游标或本地队列不满足同步协议。
    #[error("同步协议错误：{0}")]
    Protocol(String),
    /// 当前公开传输能力无法安全执行的操作。
    #[error("暂不支持的出站操作：{0}")]
    UnsupportedOperation(String),
}

/// 单次同步配置。
#[derive(Debug, Clone, Default)]
pub struct SyncConfig {
    pub inbound: InboundConfig,
    pub outbound: OutboundConfig,
}

/// 一次同步的分阶段结果。
#[derive(Debug, Clone, Default)]
pub struct SyncReport {
    pub bootstrap: Option<BootstrapReport>,
    pub initial_pull: PullReport,
    pub outbound: OutboundReport,
    /// 本轮无条件执行一次收尾拉取；拉取自身失败时为 None，不影响已积累的 outbound 报告与退避状态。
    pub final_pull: Option<PullReport>,
}

#[derive(Debug, Clone)]
struct RuntimeState {
    state: SyncState,
    consecutive_retryable_failures: u32,
    next_retry: Option<Duration>,
}

impl Default for RuntimeState {
    fn default() -> Self {
        Self {
            state: SyncState::Idle,
            consecutive_retryable_failures: 0,
            next_retry: None,
        }
    }
}

/// 主控持有的同步引擎。所有 pull/push 经同一把 tokio Mutex 串行。
///
/// 引擎不创建后台任务、不 sleep；主控定时器应根据 `next_retry()` 调度，网络恢复时
/// 可直接调用 `sync_once` 唤醒。这样不会发生离线重试风暴，也便于确定性单元测试。
pub struct SyncEngine<S> {
    client: ApiClient,
    store: S,
    config: SyncConfig,
    gate: Mutex<()>,
    runtime: Mutex<RuntimeState>,
}

impl<S> SyncEngine<S>
where
    S: SyncStore,
{
    /// 以主控 repo 适配器构造引擎。
    pub fn new(client: ApiClient, store: S, config: SyncConfig) -> Self {
        Self {
            client,
            store,
            config,
            gate: Mutex::new(()),
            runtime: Mutex::new(RuntimeState::default()),
        }
    }

    /// 当前 UI 可展示状态。
    pub async fn state(&self) -> SyncState {
        self.runtime.lock().await.state
    }

    /// 下一次可重试同步前的建议等待时间；网络恢复事件可忽略该值立即唤醒。
    pub async fn next_retry(&self) -> Option<Duration> {
        self.runtime.lock().await.next_retry
    }

    /// 主控访问 repo 适配器（例如本地命令复用同一连接锁）。
    pub fn store(&self) -> &S {
        &self.store
    }

    /// 清库等排他操作使用同一把锁，防止旧同步轮次在清空后重新写入账号数据
    pub async fn pause(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.gate.lock().await
    }

    /// 执行一轮：必要时 bootstrap（含 watermark）→ FIFO 出站 → pull → 无条件再次 pull。
    pub async fn sync_once(&self) -> Result<SyncReport, SyncError> {
        let _guard = self.gate.lock().await;
        let result = self.sync_locked().await;

        let mut runtime = self.runtime.lock().await;
        match &result {
            Ok(report) => {
                runtime.consecutive_retryable_failures = 0;
                runtime.next_retry = report.outbound.retry_after;
                runtime.state = if report.outbound.conflicts > 0 {
                    SyncState::Conflict
                } else if report.outbound.retry_after.is_some() {
                    SyncState::Offline
                } else {
                    SyncState::Idle
                };
            }
            Err(error) if outbound::is_retryable(error) => {
                let failures = runtime.consecutive_retryable_failures.saturating_add(1);
                runtime.consecutive_retryable_failures = failures;
                let delay = BackoffPolicy::default().delay_for_error(failures.saturating_sub(1), error);
                runtime.next_retry = Some(delay);
                runtime.state = SyncState::Offline;
            }
            Err(_) => {
                runtime.next_retry = None;
                runtime.state = SyncState::Idle;
            }
        }
        drop(runtime);
        result
    }

    async fn sync_locked(&self) -> Result<SyncReport, SyncError> {
        self.set_state(SyncState::Pulling).await;
        let needs_bootstrap = !self.store.bootstrap_done()?;
        let bootstrap_watermark = if needs_bootstrap {
            Some(api::sync_state(&self.client).await?.seq)
        } else {
            None
        };
        let bootstrap = if needs_bootstrap {
            Some(inbound::bootstrap(&self.client, &self.store, &self.config.inbound).await?)
        } else {
            None
        };
        if let Some(seq) = bootstrap_watermark.filter(|seq| *seq > 0) {
            self.store.apply_inbound(&InboundApply {
                event: api::SyncEvent {
                    seq,
                    object_type: api::ObjectType::Unknown,
                    object_pid: String::new(),
                    change_type: api::ChangeType::Unknown,
                    created_at: chrono::Utc::now().to_rfc3339(),
                },
                snapshot: InboundSnapshot::Notification,
            })?;
        }
        // 本地优先：先推送积压的出站变更，再拉取远端；bootstrap 与 watermark 必须留在最前。
        self.set_state(SyncState::Pushing).await;
        let executor = RestExecutor::new(&self.client);
        let outbound =
            outbound::drain_outbound(&self.store, &executor, &self.config.outbound).await?;

        self.set_state(SyncState::Pulling).await;
        let initial_pull =
            inbound::pull(&self.client, &self.store, &self.config.inbound).await?;

        // 无条件收尾拉取：outbound 失败仅体现为退避，不应让本地数据停留在旧水位。
        // 本次 pull 自身失败只记为 None，不丢弃已积累的 outbound 报告与 retry_after。
        let final_pull = inbound::pull(&self.client, &self.store, &self.config.inbound)
            .await
            .ok();
        Ok(SyncReport {
            bootstrap,
            initial_pull,
            outbound,
            final_pull,
        })
    }

    async fn set_state(&self, state: SyncState) {
        self.runtime.lock().await.state = state;
    }
}
