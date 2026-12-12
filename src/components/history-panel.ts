// 历史版本面板：左侧版本列表、右侧版本预览与回滚确认

import { el, clear } from '../core/dom';
import type { HistoryDetail, HistorySummary } from '../ipc/history';
import { openModal, openConfirm } from './modal';

export interface HistoryPanelOptions {
  summaries: HistorySummary[];
  onGet(version: number): Promise<HistoryDetail>;
  onRollback(version: number): Promise<void>;
  onError(error: unknown): void;
}

function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(date);
}

/** 打开历史版本面板 */
export function openHistoryPanel(options: HistoryPanelOptions): () => void {
  const content = el('div', { class: 'history-panel' });
  const layout = el('div', { class: 'history-layout' });
  const side = el('div', { class: 'history-side' });
  const list = el('div', { class: 'history-list' });
  const preview = el('div', { class: 'history-preview' }, '选择版本查看内容');
  side.appendChild(list);
  layout.append(side, preview);
  content.appendChild(layout);

  const footer = el('div', { class: 'modal-actions' });
  const hint = el('span', { class: 'history-hint' }, '回滚会以目标版本内容生成新版本，历史不会被覆盖。');
  const closeFooterButton = el('button', { class: 'button-secondary' }, '关闭');
  footer.append(hint, closeFooterButton);
  const close = openModal({ title: '历史版本', content, footer, size: 'history' });
  closeFooterButton.addEventListener('click', close);
  let activeButton: HTMLButtonElement | null = null;

  const showDetail = (detail: HistoryDetail): void => {
    clear(preview);
    const meta = el('div', { class: 'history-meta' });
    const info = el('div', { class: 'history-meta-info' });
    info.append(
      el('strong', { class: 'history-meta-title' }, `版本 ${detail.version}：${detail.title || '无标题'}`),
      el('span', { class: 'history-meta-sub' }, `${detail.created_by ?? '未知用户'} · ${formatTime(detail.created_at)}`),
    );
    const actions = el('div', { class: 'history-actions' });
    const rollback = el('button', { class: 'button-secondary' }, '回滚到此版本');
    rollback.addEventListener('click', () => {
      openConfirm({
        title: '回滚历史版本',
        message: `将以版本 ${detail.version} 的内容生成一个新版本，现有历史不会删除。`,
        confirmText: '回滚',
        onConfirm: () => {
          void options.onRollback(detail.version).then(close).catch(options.onError);
        },
      });
    });
    actions.appendChild(rollback);
    meta.append(info, actions);
    const scroll = el('div', { class: 'history-scroll' });
    const body = el('div', { class: 'history-body' });
    body.textContent = detail.content ?? detail.rendered_html ?? '';
    scroll.appendChild(body);
    preview.append(meta, scroll);
  };

  if (options.summaries.length === 0) {
    list.appendChild(el('div', { class: 'history-empty' }, '暂无历史版本'));
    preview.appendChild(el('p', { class: 'history-preview-empty' }, '保存笔记后会在这里生成历史版本；首次打开会尝试从服务器同步已有历史。'));
    return close;
  }

  for (const summary of options.summaries) {
    const button = el('button', { class: 'history-item', type: 'button' });
    const top = el('span', { class: 'history-item-top' });
    top.append(
      el('strong', { class: 'history-item-title' }, `版本 ${summary.version}`),
      el('span', {}, formatTime(summary.created_at)),
    );
    button.append(
      top,
      el('small', { class: 'history-item-note' }, summary.title || '无标题'),
      el('span', { class: 'history-item-sub' }, summary.created_by ?? '未知用户'),
    );
    button.addEventListener('click', () => {
      activeButton?.classList.remove('is-active');
      button.classList.add('is-active');
      activeButton = button;
      void options.onGet(summary.version).then(showDetail).catch(options.onError);
    });
    list.appendChild(button);
  }

  return close;
}
