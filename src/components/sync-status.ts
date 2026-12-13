// 同步状态徽标：状态、最后同步时间、待出站数与手动同步

import { el } from '../core/dom';
import { onSyncStatus, type Unsubscribe } from '../core/events';
import { icon } from './icons';
import type { SyncState, SyncStatus } from '../ipc/sync';

export interface SyncStatusBadgeOptions {
  initialStatus?: SyncStatus;
  onSyncNow(): Promise<SyncStatus>;
  /** 冲突留档条数变化时回调，供冲突入口显示角标 */
  onConflictCountChange?(count: number): void;
  onError(error: unknown): void;
}

const DEFAULT_STATUS: SyncStatus = {
  state: 'idle',
  last_sync_at: null,
  pending_outbound: 0,
  last_error: null,
  conflict_count: 0,
};

const STATE_LABELS: Record<SyncState, string> = {
  idle: '同步空闲',
  pulling: '正在拉取',
  pushing: '正在推送',
  offline: '当前离线',
  error: '同步错误',
};

/** 顶栏同步状态组件；destroy 会退订 Tauri 事件并移除节点 */
export class SyncStatusBadge {
  /** 容器：同步徽标按钮 + 错误提示芯片 */
  readonly host: HTMLElement;
  readonly element: HTMLButtonElement;

  private readonly badge: HTMLElement;
  private readonly stateLabel: HTMLElement;
  private readonly lastSync: HTMLTimeElement;
  private readonly pending: HTMLElement;
  private readonly error: HTMLButtonElement;
  private readonly cloudIcon: SVGElement;
  private readonly unlisten: Unsubscribe;
  private status: SyncStatus;
  private syncing = false;
  private destroyed = false;
  private conflictCount = 0;

  constructor(private readonly options: SyncStatusBadgeOptions) {
    this.status = options.initialStatus ?? DEFAULT_STATUS;
    this.host = el('div', { class: 'sync-status-host' });
    this.element = el('button', {
      class: 'sync-status',
      'data-state': this.status.state,
      type: 'button',
      'aria-label': '立即同步',
    });

    this.badge = el('span', {
      class: 'sync-status-badge',
      role: 'status',
      'aria-live': 'polite',
    });
    this.stateLabel = el('span', { class: 'sync-status-state sync-label' });
    this.lastSync = el('time', { class: 'sync-status-last' });
    this.badge.append(
      el('span', { class: 'sync-status-dot', 'aria-hidden': 'true' }),
      this.stateLabel,
      this.lastSync,
    );

    this.pending = el('span', { class: 'sync-status-pending' });
    this.cloudIcon = icon('cloud', 16, 'sync-status-icon');
    this.element.append(this.badge, this.pending, this.cloudIcon);

    // 错误提示独立于同步徽标按钮：
    // 原来它是徽标的子元素且绝对定位浮层，既盖住顶栏下方的工具栏按钮，
    // 点它又只会冒泡触发一次同步，用户点了像没反应。
    this.error = el('button', { class: 'sync-status-error', type: 'button' });
    this.error.hidden = true;
    this.error.addEventListener('click', () => {
      void this.runSync();
    });
    this.host.append(this.element, this.error);

    this.element.addEventListener('click', () => {
      void this.runSync();
    });
    this.unlisten = onSyncStatus((status) => this.update(status), options.onError);
    this.render();
  }

  /** 接收 sync_status 查询结果或 Rust 推送的最新状态 */
  update(status: SyncStatus): void {
    if (this.destroyed) return;
    this.status = status;
    this.render();
  }

  /** 浏览器网络事件立即反馈离线，保留最后同步时间和待出站数 */
  markOffline(): void {
    if (this.destroyed) return;
    this.status = {
      ...this.status,
      state: 'offline',
      last_error: '网络已断开，本地修改会在联网后继续同步',
    };
    this.render();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.unlisten();
    this.host.remove();
  }

  private async runSync(): Promise<void> {
    if (this.destroyed || this.syncing) return;
    this.syncing = true;
    this.render();
    try {
      const status = await this.options.onSyncNow();
      if (!this.destroyed) {
        this.status = status;
      }
    } catch (error) {
      if (!this.destroyed) this.options.onError(error);
    } finally {
      if (!this.destroyed) {
        this.syncing = false;
        this.render();
      }
    }
  }

  /** 冲突条数变化时通知外部（冲突入口角标）；只通知变化，避免每次重绘都回调 */
  private reportConflictCount(count: number): void {
    if (this.destroyed || count === this.conflictCount) return;
    this.conflictCount = count;
    this.options.onConflictCountChange?.(count);
  }

  private render(): void {
    const state = this.status.state;
    const errorMessage = state === 'error' ? this.status.last_error?.trim() : '';
    const lastSyncText = formatLastSync(this.status.last_sync_at);
    this.element.dataset.state = state;
    this.badge.dataset.state = state;
    this.reportConflictCount(this.status.conflict_count);

    const label = this.syncing
      ? '同步中…'
      : this.status.last_sync_at
        ? '已同步'
        : STATE_LABELS[state];
    this.stateLabel.textContent = label;
    this.lastSync.textContent = this.status.last_sync_at ? `·${lastSyncText}` : '';
    this.lastSync.hidden = !this.status.last_sync_at;
    if (this.status.last_sync_at) {
      this.lastSync.dateTime = this.status.last_sync_at;
    } else {
      this.lastSync.removeAttribute('datetime');
    }

    const pendingCount = this.syncing ? 0 : this.status.pending_outbound;
    this.pending.textContent = `待出站 ${pendingCount} 条`;
    this.pending.hidden = pendingCount === 0;

    this.error.textContent = errorMessage ?? '';
    this.error.hidden = !errorMessage;
    this.error.title = errorMessage ?? '';
    this.error.disabled = this.syncing;
    this.error.setAttribute(
      'aria-label',
      errorMessage ? `同步失败：${errorMessage}，点击重试同步` : '',
    );

    const statusText = `${label}${this.status.last_sync_at ? `，最后同步 ${lastSyncText}` : ''}`;
    this.badge.setAttribute(
      'aria-label',
      errorMessage ? `${statusText}，${errorMessage}` : statusText,
    );

    this.element.disabled = this.syncing || state === 'pulling' || state === 'pushing';
    this.element.classList.toggle('syncing', this.syncing);
    this.element.classList.toggle('has-error', Boolean(errorMessage));
  }
}

function formatLastSync(iso?: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('zh-CN', { hour12: false });
}
