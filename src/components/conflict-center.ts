// 冲突中心：冲突列表、双版本查看、保留副本/放弃本地/复制本地内容

import { clear, el } from '../core/dom';
import { onSyncConflict, type Unsubscribe } from '../core/events';
import type { Conflict, ConflictResolution } from '../ipc/sync';
import { openConfirm } from './modal';

export interface ConflictCenterOptions {
  onList(): Promise<Conflict[]>;
  onResolve(id: number, resolution: ConflictResolution): Promise<void>;
  onCopyLocal?(content: string): Promise<void>;
  onResolved?(id: number, resolution: ConflictResolution): void;
  onError(error: unknown): void;
}

/** 冲突中心独立组件；数据操作由主控注入，destroy 自动退订并移除节点 */
export class ConflictCenter {
  readonly element: HTMLElement;

  private readonly unlisten: Unsubscribe;
  private conflicts: Conflict[] = [];
  private readonly resolving = new Set<number>();
  private loading = false;
  private destroyed = false;
  private refreshSequence = 0;

  constructor(private readonly options: ConflictCenterOptions) {
    this.element = el('section', {
      class: 'conflict-center',
      'aria-label': '冲突中心',
    });
    this.unlisten = onSyncConflict(() => {
      void this.refresh();
    }, options.onError);
    this.render();
    void this.refresh();
  }

  /** 重新读取冲突列表；最新一次请求覆盖旧请求结果 */
  async refresh(): Promise<void> {
    if (this.destroyed) return;
    const sequence = ++this.refreshSequence;
    this.loading = true;
    this.render();
    try {
      const conflicts = await this.options.onList();
      if (!this.destroyed && sequence === this.refreshSequence) {
        this.conflicts = conflicts;
      }
    } catch (error) {
      if (!this.destroyed && sequence === this.refreshSequence) {
        this.options.onError(error);
      }
    } finally {
      if (!this.destroyed && sequence === this.refreshSequence) {
        this.loading = false;
        this.render();
      }
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.refreshSequence += 1;
    this.unlisten();
    clear(this.element);
    this.element.remove();
  }

  private render(): void {
    clear(this.element);
    const header = el('div', { class: 'conflict-center-header' });
    const heading = el('div', { class: 'conflict-center-heading' });
    heading.append(
      el('h2', {}, '冲突中心'),
      el('span', { class: 'conflict-center-count' }, `${this.conflicts.length} 项`),
    );
    const refresh = el('button', { class: 'conflict-center-refresh', type: 'button' }, '刷新');
    refresh.disabled = this.loading;
    refresh.addEventListener('click', () => {
      void this.refresh();
    });
    header.append(heading, refresh);
    this.element.appendChild(header);

    if (this.loading) {
      this.element.appendChild(el('p', { class: 'conflict-center-empty' }, '正在加载冲突…'));
      return;
    }
    if (this.conflicts.length === 0) {
      this.element.appendChild(el('p', { class: 'conflict-center-empty' }, '暂无同步冲突'));
      return;
    }

    const list = el('div', { class: 'conflict-center-list' });
    for (const conflict of this.conflicts) {
      list.appendChild(this.renderConflict(conflict));
    }
    this.element.appendChild(list);
  }

  private renderConflict(conflict: Conflict): HTMLElement {
    const item = el('article', { class: 'conflict-center-item' });
    item.dataset.conflictId = String(conflict.id);
    item.dataset.state = conflict.state;

    const header = el('div', { class: 'conflict-center-item-header' });
    header.appendChild(el('h3', {}, conflict.note_title?.trim() || '无标题'));
    const time = el('time', { datetime: conflict.created_at }, formatDate(conflict.created_at));
    header.append(
      el('span', { class: 'conflict-center-version' }, `服务端版本 ${conflict.server_version}`),
      time,
    );

    const details = el('details', { class: 'conflict-center-details' });
    details.open = true;
    details.appendChild(el('summary', {}, '查看双方内容'));
    const columns = el('div', { class: 'conflict-center-columns' });
    columns.append(
      conflictColumn('本地内容', conflict.local_content),
      conflictColumn('服务端内容', conflict.server_content ?? ''),
    );
    details.appendChild(columns);
    item.append(header);

    const inboundSkipped = conflict.state === 'inbound_skipped';
    if (conflict.state !== 'open' && !inboundSkipped) {
      item.appendChild(el('p', { class: 'conflict-center-resolved' }, stateLabel(conflict.state)));
      return item;
    }

    // 直接写明冲突原因与本地内容的下落，否则用户只看到版本号，无从判断发生了什么
    item.appendChild(el('p', { class: 'conflict-center-reason' }, conflictReason(conflict)));
    if (conflict.copy_title?.trim()) {
      item.appendChild(
        el('p', { class: 'conflict-center-copy' }, `冲突副本：${conflict.copy_title.trim()}`),
      );
    }
    item.appendChild(details);

    const actions = el('div', { class: 'conflict-center-actions' });
    const keep = el('button', { class: 'primary', type: 'button' },
      inboundSkipped ? '保留本地并标记已阅' : '保留副本');
    const copy = el('button', { type: 'button' }, '复制本地内容');
    const disabled = this.resolving.has(conflict.id);
    keep.disabled = disabled;
    copy.disabled = disabled;

    keep.addEventListener('click', () => {
      void this.resolve(conflict, 'keep_copy');
    });
    copy.addEventListener('click', () => {
      void this.resolve(conflict, 'copy_local');
    });
    // 远端变更被本地 dirty 跳过时，本地笔记仍是唯一数据源，
    // "放弃本地"会误导用户（远端变更并未落地），因此不展示该操作。
    if (!inboundSkipped) {
      const discard = el('button', { class: 'danger-outline', type: 'button' }, '放弃本地');
      discard.disabled = disabled;
      discard.addEventListener('click', () => {
        openConfirm({
          title: '放弃本地内容',
          message: '将删除该冲突的本地副本与留档，此操作不可撤销。',
          confirmText: '放弃本地',
          danger: true,
          onConfirm: () => {
            void this.resolve(conflict, 'discard_local');
          },
        });
      });
      actions.append(discard);
    }
    actions.append(keep, copy);
    item.appendChild(actions);
    return item;
  }

  private async resolve(conflict: Conflict, resolution: ConflictResolution): Promise<void> {
    if (this.destroyed || this.resolving.has(conflict.id)) return;
    this.resolving.add(conflict.id);
    this.render();
    try {
      if (resolution === 'copy_local') {
        if (this.options.onCopyLocal) {
          await this.options.onCopyLocal(conflict.local_content);
        } else {
          await navigator.clipboard.writeText(conflict.local_content);
        }
      }
      await this.options.onResolve(conflict.id, resolution);
      if (this.destroyed) return;
      this.conflicts = this.conflicts.filter((item) => item.id !== conflict.id);
      this.options.onResolved?.(conflict.id, resolution);
    } catch (error) {
      if (!this.destroyed) this.options.onError(error);
    } finally {
      if (!this.destroyed) {
        this.resolving.delete(conflict.id);
        this.render();
      }
    }
  }
}

function conflictColumn(label: string, content: string): HTMLElement {
  const column = el('section', { class: 'conflict-center-column' });
  const textarea = el('textarea', {
    class: 'conflict-center-content',
    readonly: 'true',
    'aria-label': label,
  });
  textarea.value = content;
  column.append(el('h4', {}, label), textarea);
  return column;
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '时间未知';
  return date.toLocaleString('zh-CN', { hour12: false });
}

/**
 * 冲突原因文案。
 * 以前这里只显示版本号和时间，用户看不出「为什么冲突、现在哪份内容生效、我的内容去哪了」，
 * 于是只能看到一条「存在 N 条待处理冲突」的红色提示却无从处理。
 */
function conflictReason(conflict: Conflict): string {
  if (conflict.state === 'inbound_skipped') {
    return `服务端已有版本 ${conflict.server_version}，但本地存在未同步的修改，远端变更被跳过；本地内容未被覆盖，服务端内容尚未写入本机。`;
  }
  return `本地保存时服务端已有版本 ${conflict.server_version}，版本不一致产生冲突；服务端内容已生效，本地内容已另存为冲突副本。`;
}

function stateLabel(state: Conflict['state']): string {
  const labels: Record<Conflict['state'], string> = {
    open: '待处理',
    inbound_skipped: '远端变更被跳过（本地未同步）',
    kept_copy: '已保留副本',
    discarded: '已放弃本地内容',
    copied: '已复制本地内容',
  };
  return labels[state];
}
