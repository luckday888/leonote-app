// 编辑器保存状态：未改动、未保存、保存中、已保存、离线与冲突

import { el } from '../core/dom';

export type SaveState = 'clean' | 'dirty' | 'saving' | 'saved' | 'offline' | 'conflict' | 'error' | 'uploading';

/** 保存状态小组件：状态点 + 文案 + 已保存时间 */
export class SaveStatus {
  readonly element: HTMLElement;

  private readonly dot: HTMLElement;
  private readonly label: HTMLElement;
  private readonly time: HTMLElement;

  constructor() {
    this.element = el('span', { class: 'save-status', role: 'status', 'aria-live': 'polite' });
    this.dot = el('span', { class: 'save-status-dot', 'aria-hidden': 'true' });
    this.label = el('span', { class: 'save-status-label' });
    this.time = el('span', { class: 'save-status-time' });
    this.element.append(this.dot, this.label, this.time);
    this.update('saved');
  }

  update(state: SaveState): void {
    const labels: Record<SaveState, string> = {
      clean: '未改动',
      dirty: '有未保存修改',
      saving: '保存中…',
      saved: '已保存到本地',
      offline: '离线，等待同步',
      conflict: '保存冲突',
      error: '保存失败',
      uploading: '图片上传中…',
    };
    this.element.dataset.state = state;
    this.label.textContent = labels[state];
    this.time.textContent =
      state === 'saved' ? `·${new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}` : '';
    this.time.hidden = state !== 'saved';
  }
}
