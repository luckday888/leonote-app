// 正文版本冲突对话框：双版本对照、放弃本地、另存副本与复制内容

import { el } from '../core/dom';
import { openModal } from './modal';

export interface ConflictDialogOptions {
  localTitle: string;
  serverTitle: string;
  localContent: string;
  serverContent: string;
  onDiscard(): void;
  onSaveCopy(): Promise<void>;
  onCopyText(): Promise<void>;
  onError(error: unknown): void;
}

/** 打开冲突对话框，所有正文均使用 textarea 展示，不注入 HTML */
export function openConflictDialog(options: ConflictDialogOptions): () => void {
  const content = el('div', { class: 'conflict-dialog' });
  const intro = el(
    'p',
    { class: 'conflict-intro' },
    '服务器上已有其他设备保存的新版本，您的本地修改尚未保存。请选择处理方式，系统不会静默覆盖任何一方。',
  );
  const grid = el('div', { class: 'conflict-grid' });
  grid.append(
    conflictColumn('服务器版本', options.serverTitle, options.serverContent),
    conflictColumn('我的版本（未保存）', options.localTitle, options.localContent),
  );
  content.append(intro, grid);

  const footer = el('div', { class: 'modal-actions' });
  const copyText = el('button', {}, '复制本地内容');
  const saveCopy = el('button', {}, '另存冲突副本');
  const discard = el('button', { class: 'danger-outline' }, '放弃本地修改');
  footer.append(copyText, saveCopy, discard);

  const close = openModal({ title: '内容冲突', content, footer, size: 'conflict', dismissible: false });
  discard.addEventListener('click', () => {
    options.onDiscard();
    close();
  });
  copyText.addEventListener('click', () => {
    void options.onCopyText().then(close).catch(options.onError);
  });
  saveCopy.addEventListener('click', () => {
    void options.onSaveCopy().then(close).catch(options.onError);
  });
  return close;
}

function conflictColumn(label: string, title: string, body: string): HTMLElement {
  const pane = el('section', { class: 'conflict-version' });
  const heading = el('h4', { class: 'conflict-pane-head' }, `${label}：${title || '无标题'}`);
  const textarea = el('textarea', {
    class: 'conflict-content',
    readonly: 'true',
    'aria-label': label,
  });
  textarea.value = body;
  pane.append(heading, textarea);
  return pane;
}
