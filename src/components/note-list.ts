// 笔记列表：摘要/紧凑视图、置顶分组、行内操作、游标增量渲染与滚动加载

import { el, clear } from '../core/dom';
import { toRelativeTime } from '../core/time';
import { createSelection, handleSelectClick, type Selection } from '../core/selection';
import type { Note } from '../ipc/notes';
import { attachDropdown, type Dropdown, type MenuItem } from './dropdown';
import { openContextMenu } from './context-menu';
import { icon } from './icons';

export interface NoteListActions {
  onSelect(note: Note): void;
  onCreate(): void;
  onLoadMore(): Promise<void>;
  onMove?(note: Note): void;
  onDuplicate?(note: Note): void;
  onExport?(note: Note): void;
  onShare?(note: Note): void;
  onDelete?(note: Note): void;
  /** 置顶/取消置顶当前笔记 */
  onPin?(note: Note): void;
  canManage?(note: Note): boolean;
  /** 笔记行菜单项；缺省时使用内置的基础菜单 */
  menuItems?(note: Note): MenuItem[];
  /** 多选模式下右键命中多篇笔记时的批量操作菜单 */
  onBatchMenu?(notes: Note[]): MenuItem[];
  /** 多选选区变化回调 */
  onSelectionChange?(count: number): void;
  /** 返回笔记标签名，用于列表卡片元信息展示 */
  tagNames?(note: Note): string[];
}

export type NoteListViewMode = 'summary' | 'list';

/** 笔记列表组件，数据请求由工作台视图完成 */
export class NoteListView {
  private notes: Note[] = [];

  /** 当前已加载笔记数，供宿主视图展示列表计数 */
  get count(): number {
    return this.notes.length;
  }

  /** 当前已加载的笔记，供宿主视图统计未分类等快捷入口 */
  get items(): readonly Note[] {
    return this.notes;
  }
  private selectedPid: string | null = null;
  private hasMore = false;
  private loading = false;
  private observer: IntersectionObserver;
  private sentinel: HTMLElement | null = null;
  private dropdowns: Dropdown[] = [];
  private viewMode: NoteListViewMode = 'summary';
  private readonly selection: Selection = createSelection();
  /** 当前渲染出来的行序，用于 Shift 区间选择 */
  private visiblePids: string[] = [];
  private multiSelect = false;

  constructor(
    private readonly container: HTMLElement,
    private readonly actions: NoteListActions,
  ) {
    this.observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) this.startLoadMore();
    }, { root: container, rootMargin: '160px' });
    this.selection.onChange(() => {
      this.actions.onSelectionChange?.(this.selection.size());
      this.syncSelectionStyles();
    });
    // 右键处理挂在滚动容器上：卡片整行（含标题、摘要、元信息）都能命中，
    // 同时统一阻止 WebView 原生菜单，避免出现与业务无关的空白菜单。
    this.container.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      const target = event.target as HTMLElement;
      const row = target.closest<HTMLElement>('[data-note-pid]');
      if (!row) return;
      const note = this.notes.find((item) => item.pid === row.dataset.notePid);
      if (!note) return;
      const picked = this.multiSelect ? this.selectedNotes() : [];
      if (picked.length > 1) {
        const batchMenu = this.actions.onBatchMenu?.(picked);
        if (batchMenu && batchMenu.length > 0) {
          openContextMenu(event, batchMenu);
          return;
        }
      }
      const menuItems = this.buildMenuItems(note, this.actions.canManage?.(note) ?? true);
      if (menuItems.length > 0) openContextMenu(event, menuItems);
    });
  }

  setLoading(): void {
    this.loading = true;
    this.render();
  }

  reset(notes: Note[], hasMore: boolean): void {
    this.notes = deduplicate(notes);
    this.hasMore = hasMore;
    this.loading = false;
    this.container.scrollTop = 0;
    this.render();
  }

  append(notes: Note[], hasMore: boolean): void {
    this.notes = deduplicate([...this.notes, ...notes]);
    this.hasMore = hasMore;
    this.loading = false;
    this.render();
  }

  setSelected(pid: string | null): void {
    this.selectedPid = pid;
    for (const card of this.container.querySelectorAll<HTMLElement>('[data-note-pid]')) {
      const selected = card.dataset.notePid === pid;
      card.classList.toggle('is-selected', selected);
      card.setAttribute('aria-selected', String(selected));
    }
  }

  setViewMode(mode: NoteListViewMode): void {
    this.viewMode = mode;
    // 样式表使用 .is-compact 控制紧凑视图；保留旧类名避免影响其他调用方
    this.container.classList.toggle('is-compact', mode === 'list');
    this.container.classList.toggle('note-list-compact', mode === 'list');
    this.render();
  }

  /** 进入或退出多选模式 */
  setMultiSelect(on: boolean): void {
    this.multiSelect = on;
    if (!on) this.selection.clear();
    this.render();
  }

  isMultiSelect(): boolean {
    return this.multiSelect;
  }

  /** 清空多选选区 */
  clearSelection(): void {
    this.selection.clear();
  }

  /** 全选当前可见笔记 */
  selectAllVisible(): void {
    if (this.visiblePids.length === 0) return;
    this.selection.selectOnly(this.visiblePids[0]);
    if (this.visiblePids.length > 1) {
      this.selection.selectRange(this.visiblePids, this.visiblePids[this.visiblePids.length - 1]);
    }
  }

  /** 反选当前可见笔记 */
  invertSelection(): void {
    for (const pid of this.visiblePids) this.selection.toggle(pid);
  }

  /**
   * 从选区移除某个 pid。
   * 笔记被删除后必须调用，否则选区操作条会一直显示已经不存在的选中项。
   */
  removeFromSelection(pid: string): void {
    this.selection.remove(pid);
  }

  /** 当前选中的笔记 */
  selectedNotes(): Note[] {
    const pids = this.selection.set;
    return this.notes.filter((item) => pids.has(item.pid));
  }

  /** 只更新卡片的选中样式，避免整列重绘打断键盘菜单锚点 */
  private syncSelectionStyles(): void {
    // 选区多于一项时才用多选高亮；单项时由导航焦点样式 is-selected 表达，避免两种高亮叠加
    const multiple = this.selection.size() > 1;
    for (const card of Array.from(this.container.querySelectorAll<HTMLElement>('[data-note-pid]'))) {
      const pid = card.dataset.notePid ?? '';
      const picked = this.selection.isSelected(pid);
      card.classList.toggle('is-multi-selected', picked && multiple);
      const box = card.querySelector<HTMLInputElement>('.multi-select-checkbox');
      if (box) box.checked = picked;
    }
  }

  getViewMode(): NoteListViewMode {
    return this.viewMode;
  }

  destroy(): void {
    this.observer.disconnect();
    this.destroyDropdowns();
    clear(this.container);
  }

  private startLoadMore(): void {
    if (this.loading || !this.hasMore) return;
    this.loading = true;
    this.render();
    void this.actions.onLoadMore().finally(() => {
      this.loading = false;
      this.render();
    });
  }

  private destroyDropdowns(): void {
    for (const dropdown of this.dropdowns) dropdown.destroy();
    this.dropdowns = [];
  }

  private render(): void {
    if (this.sentinel) this.observer.unobserve(this.sentinel);
    this.destroyDropdowns();
    const scrollTop = this.container.scrollTop;
    clear(this.container);
    this.visiblePids = [];

    if (this.notes.length === 0 && !this.loading) {
      const empty = el('div', { class: 'note-list-empty' });
      empty.append(
        el('p', {}, '当前范围暂无笔记'),
        el('button', { class: 'primary' }, '新建第一篇'),
      );
      empty.querySelector('button')?.addEventListener('click', () => this.actions.onCreate());
      this.container.appendChild(empty);
      return;
    }

    let pinnedRendered = false;
    let regularRendered = false;
    for (const note of this.notes) {
      if (note.is_pinned && !pinnedRendered) {
        const label = el('div', { class: 'note-group-label' });
        label.appendChild(icon('pin', 12));
        label.appendChild(el('span', {}, '已置顶'));
        this.container.appendChild(label);
        pinnedRendered = true;
      }
      if (!note.is_pinned && !regularRendered) {
        this.container.appendChild(el('div', { class: 'note-group-label' }, pinnedRendered ? '其他笔记' : '笔记'));
        regularRendered = true;
      }
      this.container.appendChild(this.renderNote(note));
    }

    if (this.loading) this.container.appendChild(el('div', { class: 'note-list-loading' }, '加载中…'));
    if (this.hasMore) {
      this.sentinel = el('div', { class: 'note-list-sentinel', 'aria-hidden': 'true' });
      this.container.appendChild(this.sentinel);
      this.observer.observe(this.sentinel);
    } else {
      this.sentinel = null;
    }
    this.container.scrollTop = scrollTop;
  }

  /** 笔记行菜单项：优先由调用方提供，否则回退到基础操作集 */
  private buildMenuItems(note: Note, manageable: boolean): MenuItem[] {
    const custom = this.actions.menuItems?.(note);
    if (custom) return custom;
    return [
      { key: 'move', label: '移动到笔记本…', icon: 'arrowRight', disabled: !manageable || !this.actions.onMove, onSelect: () => this.actions.onMove?.(note) },
      { key: 'copy', label: '复制到笔记本…', icon: 'copy', disabled: !manageable || !this.actions.onDuplicate, onSelect: () => this.actions.onDuplicate?.(note) },
      { key: 'export', label: '导出…', icon: 'download', disabled: !manageable || !this.actions.onExport, onSelect: () => this.actions.onExport?.(note) },
      { key: 'share', label: '分享…', icon: 'share', disabled: !manageable || !this.actions.onShare, onSelect: () => this.actions.onShare?.(note) },
      { key: 'divider', label: '', divider: true },
      { key: 'delete', label: '移入回收站', icon: 'trash', danger: true, disabled: !manageable || !this.actions.onDelete, onSelect: () => this.actions.onDelete?.(note) },
    ];
  }

  private renderNote(note: Note): HTMLElement {
    const active = note.pid === this.selectedPid;
    const multiSelected = this.selection.isSelected(note.pid) && this.selection.size() > 1;
    const wrap = el('div', { class: `note-card-wrap${active ? ' active' : ''}` });
    const card = el('button', {
      class: `note-card${active ? ' active' : ''}${multiSelected ? ' is-multi-selected' : ''}${this.viewMode === 'list' ? ' is-compact' : ''}`,
      type: 'button',
      'aria-pressed': String(active),
      'aria-haspopup': 'menu',
    });
    card.dataset.notePid = note.pid;
    // 行序用于 Shift 区间选择：按渲染顺序追加
    this.visiblePids.push(note.pid);
    const head = el('div', { class: 'note-card-head' });
    // 多选模式：卡片左上角显示复选框，勾选只改选区不打开笔记
    if (this.multiSelect) {
      const box = el('input', {
        class: 'multi-select-checkbox',
        type: 'checkbox',
        'aria-label': `选择笔记 ${note.title || '无标题'}`,
        title: '勾选以多选',
      });
      box.checked = this.selection.isSelected(note.pid);
      box.addEventListener('click', (event) => event.stopPropagation());
      box.addEventListener('keydown', (event) => event.stopPropagation());
      box.addEventListener('change', () => {
        this.selection.toggle(note.pid);
      });
      head.appendChild(box);
    }
    head.appendChild(el('span', { class: 'note-card-title' }, note.title.trim() || '无标题'));
    if (this.actions.onPin) {
      const pin = el('button', {
        class: `note-card-pin${note.is_pinned ? ' is-pinned' : ''}`,
        type: 'button',
        title: note.is_pinned ? '取消置顶' : '置顶',
        'aria-label': note.is_pinned ? '取消置顶' : '置顶',
        'aria-pressed': String(note.is_pinned),
      });
      pin.appendChild(icon('pin', 13));
      pin.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.actions.onPin?.(note);
      });
      pin.addEventListener('keydown', (event) => event.stopPropagation());
      head.appendChild(pin);
    }
    const more = el('button', {
      class: 'icon-button small note-card-more',
      type: 'button',
      'aria-label': `${note.title.trim() || '无标题'}更多操作`,
      'aria-expanded': 'false',
    });
    more.appendChild(icon('more', 14));
    const manageable = this.actions.canManage?.(note) ?? true;
    const menuItems = this.buildMenuItems(note, manageable);
    this.dropdowns.push(attachDropdown(more, () => menuItems));
    const summary = el('span', { class: 'note-card-summary' });
    if (note.search_snippet !== undefined) appendSafeSnippet(summary, note.search_snippet);
    else summary.textContent = note.summary || '暂无内容';
    const meta = el('span', { class: 'note-card-meta' });
    const dot = el('span', { class: `note-type-dot${note.content_type === 'markdown' ? ' markdown' : ''}`, 'aria-hidden': 'true' });
    const time = el('time', { datetime: note.updated_at }, toRelativeTime(note.updated_at));
    const tagName = this.actions.tagNames?.(note)[0];
    meta.append(
      dot,
      el('span', {}, note.content_type === 'markdown' ? 'Markdown' : '富文本'),
      el('span', {}, tagName ? `# ${tagName}` : '# 未标记'),
      time,
    );
    card.append(head, summary, meta);
    wrap.append(card, more);
    const select = (): void => this.actions.onSelect(note);
    // 用 click 而非 mousedown：WebKit 在 mousedown 阶段同步修饰键状态不可靠，
    // Ctrl/Shift 点击会丢失 ctrlKey/shiftKey，导致多选选区不生效。
    card.addEventListener('click', (event) => {
      if (event.button !== 0 || (event.target as HTMLElement).closest('.note-card-more')) return;
      if ((event.target as HTMLElement).closest('.multi-select-checkbox')) return;
      event.preventDefault();
      // 多选模式或带修饰键时只改选区，不打开笔记
      if (this.multiSelect || event.ctrlKey || event.metaKey || event.shiftKey) {
        const plain = handleSelectClick(this.selection, note.pid, this.visiblePids, {
          ctrl: event.ctrlKey,
          meta: event.metaKey,
          shift: event.shiftKey,
        });
        if (plain && !this.multiSelect) select();
        return;
      }
      select();
    });
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (this.multiSelect || event.ctrlKey || event.metaKey || event.shiftKey) {
          handleSelectClick(this.selection, note.pid, this.visiblePids, {
            ctrl: event.ctrlKey,
            meta: event.metaKey,
            shift: event.shiftKey,
          });
          return;
        }
        select();
      }
      if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') {
        event.preventDefault();
        more.click();
      }
    });
    return wrap;
  }
}

/** 仅保留服务端搜索片段中的文本和 mark 元素，其他标签与属性全部丢弃 */
/** 安全渲染搜索片段：仅保留文本与 <mark> 高亮，丢弃其余 HTML 标签 */
export function appendSafeSnippet(container: HTMLElement, snippet: string): void {
  const document = new DOMParser().parseFromString(snippet, 'text/html');
  const appendNodes = (source: Node, target: HTMLElement): void => {
    for (const child of source.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        target.appendChild(window.document.createTextNode(child.textContent ?? ''));
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const element = child as HTMLElement;
        if (element.tagName === 'MARK') {
          const mark = window.document.createElement('mark');
          appendNodes(element, mark);
          target.appendChild(mark);
        } else {
          appendNodes(element, target);
        }
      }
    }
  };
  appendNodes(document.body, container);
}

function deduplicate(notes: Note[]): Note[] {
  const seenPids = new Set<string>();
  return notes.filter((note) => {
    // 标题允许重复，只能按外部 PID 去重，避免误删同名笔记。
    if (seenPids.has(note.pid)) return false;
    seenPids.add(note.pid);
    return true;
  });
}
