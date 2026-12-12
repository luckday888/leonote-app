// 笔记本树：平铺邻接表建树、无限层级、展开记忆、共享权限与操作菜单

import { el, clear } from '../core/dom';
import { storageGet, storageSet } from '../core/storage';
import { WORKSPACE_TEXT } from '../core/messages';
import { TreeSelection } from '../core/selection';
import type { Notebook } from '../ipc/notebooks';
import { attachDropdown, type Dropdown, type MenuItem } from './dropdown';
import { openContextMenu } from './context-menu';
import { icon } from './icons';

const EXPANDED_STORAGE_KEY = 'leonote.notebook.expanded';

export interface NotebookTreeActions {
  onSelect(pid: string | null): void;
  onCreate(parent: Notebook | null): void;
  onRename(notebook: Notebook): void;
  onMove(notebook: Notebook): void;
  onCopy(notebook: Notebook): void;
  onDelete(notebook: Notebook): void;
  onShare(notebook: Notebook): void;
  /** 「导入到此笔记本」；缺省时该项不展示 */
  onImport?(notebook: Notebook): void;
  /** 「移动到…」的级联子菜单；缺省时该项不展示 */
  onMoveSubmenu?(notebook: Notebook): MenuItem[];
  /** 「复制到…」的级联子菜单；缺省时该项不展示 */
  onCopySubmenu?(notebook: Notebook): MenuItem[];
  /** 「批量导出」的级联子菜单；缺省时该项不展示 */
  onExportSubmenu?(notebook: Notebook): MenuItem[];
  /** 多选模式下右键命中多个笔记本时的批量操作菜单 */
  onBatchMenu?(notebooks: Notebook[]): MenuItem[];
  /** 多选选区变化回调 */
  onSelectionChange?(count: number): void;
  /** 追加到「我的笔记本」标题行右侧的操作按钮 */
  headerActions?: HTMLElement[];
  /** 多选选区条：放在「我的笔记本」标题下方 */
  selectionBar?: HTMLElement;
  /** 是否显示下方的共享笔记本分组；共享入口已由二级导航提供时可关闭 */
  showShared?: boolean;
}

/** 笔记本树组件，数据加载与写操作由工作台视图注入 */
export class NotebookTreeView {
  private notebooks: Notebook[] = [];
  private selectedPid: string | null = null;
  private expanded: Set<string>;
  private dropdowns: Dropdown[] = [];
  /** 左栏选区控制器：与 Todo / 导图左栏共用同一套多选行为 */
  private readonly treeSelection: TreeSelection;

  constructor(
    private readonly container: HTMLElement,
    private readonly actions: NotebookTreeActions,
  ) {
    this.expanded = readExpanded();
    this.treeSelection = new TreeSelection(container, {
      pidAttribute: 'data-notebook-pid',
      onChange: (count) => this.actions.onSelectionChange?.(count),
    });
  }

  setNotebooks(notebooks: Notebook[]): void {
    this.notebooks = notebooks;
    this.render();
  }

  setSelected(pid: string | null): void {
    this.selectedPid = pid;
    this.render();
  }

  /** 进入或退出多选模式 */
  setMultiSelect(on: boolean): void {
    this.treeSelection.setMultiSelect(on);
    this.render();
  }

  isMultiSelect(): boolean {
    return this.treeSelection.isMultiSelect();
  }

  /** 清空多选选区 */
  clearSelection(): void {
    this.treeSelection.clear();
  }

  /** 全选当前可见笔记本行 */
  selectAllVisible(): void {
    const pids = this.visiblePids();
    if (pids.length === 0) return;
    this.treeSelection.selection.selectOnly(pids[0]);
    if (pids.length > 1) this.treeSelection.selection.selectRange(pids, pids[pids.length - 1]);
  }

  /** 反选当前可见笔记本行 */
  invertSelection(): void {
    for (const pid of this.visiblePids()) this.treeSelection.selection.toggle(pid);
  }

  private visiblePids(): string[] {
    return Array.from(this.container.querySelectorAll<HTMLElement>('[data-notebook-pid]'))
      .map((row) => row.getAttribute('data-notebook-pid') ?? '')
      .filter((pid) => pid.length > 0);
  }

  /**
   * 从选区移除某个 pid。
   * 笔记本被删除后必须调用，否则选区操作条会一直显示已经不存在的选中项。
   */
  removeFromSelection(pid: string): void {
    this.treeSelection.remove(pid);
  }

  /** 当前选中的笔记本 */
  selectedNotebooks(): Notebook[] {
    const pids = new Set(this.treeSelection.pids());
    return this.notebooks.filter((item) => pids.has(item.pid));
  }

  destroy(): void {
    this.destroyDropdowns();
    clear(this.container);
  }

  private render(): void {
    this.destroyDropdowns();
    clear(this.container);
    this.treeSelection.reset();

    const tree = el('div', { class: 'notebook-tree', role: 'tree' });
    const own = this.notebooks.filter((item) => item.shared_role === 'none');
    const shared = this.notebooks.filter((item) => item.shared_role !== 'none');
    tree.appendChild(this.renderGroup(WORKSPACE_TEXT.myNotebooks, own, false));
    if (this.actions.showShared !== false) {
      tree.appendChild(this.renderGroup(WORKSPACE_TEXT.sharedWithMe, shared, true));
    }
    this.container.appendChild(tree);
  }

  private renderGroup(title: string, notebooks: Notebook[], shared: boolean): HTMLElement {
    const section = el('section', { class: 'notebook-group' });
    const head = el('div', { class: 'nav-section-head' });
    head.appendChild(el('span', { class: 'nav-section-title' }, title));
    if (!shared && this.actions.headerActions?.length) {
      head.append(...this.actions.headerActions);
    }
    section.appendChild(head);
    if (!shared && this.actions.selectionBar) section.appendChild(this.actions.selectionBar);
    if (notebooks.length === 0) {
      section.appendChild(
        el(
          'p',
          { class: 'notebook-empty' },
          shared ? WORKSPACE_TEXT.emptyShared : WORKSPACE_TEXT.emptyNotebooks,
        ),
      );
      return section;
    }

    if (shared) {
      for (const notebook of notebooks) {
        section.appendChild(this.renderFlatShared(notebook));
      }
      return section;
    }

    const byPid = new Map(notebooks.map((item) => [item.pid, item]));
    const children = new Map<string, Notebook[]>();
    const roots: Notebook[] = [];
    for (const notebook of notebooks) {
      const parentPid = notebook.parent_pid;
      if (parentPid && byPid.has(parentPid)) {
        const siblings = children.get(parentPid) ?? [];
        siblings.push(notebook);
        children.set(parentPid, siblings);
      } else {
        roots.push(notebook);
      }
    }

    const rendered = new Set<string>();
    const renderNode = (notebook: Notebook, depth: number, ancestors: Set<string>): HTMLElement => {
      rendered.add(notebook.pid);
      const nextAncestors = new Set(ancestors);
      nextAncestors.add(notebook.pid);
      const fragment = el('div', { class: 'notebook-node' });
      fragment.appendChild(this.renderRow(notebook, depth, children.has(notebook.pid)));
      const childItems = children.get(notebook.pid) ?? [];
      if (this.expanded.has(notebook.pid) && childItems.length > 0) {
        const group = el('div', { class: 'nav-tree-children', role: 'group' });
        // 竖线对齐父级行的起始位置（父级深度 + 1 格缩进）
        group.style.setProperty('--tree-depth', String(depth + 1));
        for (const child of childItems) {
          if (!nextAncestors.has(child.pid) && !rendered.has(child.pid)) {
            group.appendChild(renderNode(child, depth + 1, nextAncestors));
          }
        }
        fragment.appendChild(group);
      }
      return fragment;
    };

    for (const root of roots) {
      section.appendChild(renderNode(root, 0, new Set()));
    }
    return section;
  }

  private renderFlatShared(notebook: Notebook): HTMLElement {
    const node = el('div', { class: 'notebook-node' });
    node.appendChild(this.renderRow(notebook, 0, false));
    return node;
  }

  private renderRow(notebook: Notebook, depth: number, hasChildren: boolean): HTMLElement {
    const selected = notebook.pid === this.selectedPid;
    const multiSelected = this.treeSelection.selection.isSelected(notebook.pid)
      && this.treeSelection.selection.size() > 1;
    const row = el('div', {
      class: `nav-tree-row notebook-row${selected ? ' is-selected' : ''}${multiSelected ? ' is-multi-selected' : ''}`,
      role: 'treeitem',
      'aria-selected': String(selected),
      'aria-level': String(depth + 1),
    });
    row.style.setProperty('--tree-depth', String(depth));
    // 行序用于 Shift 区间选择：按渲染顺序登记
    this.treeSelection.registerRow(row, notebook.pid);

    const selectButton = el('button', { class: 'nav-item notebook-select' });
    if (hasChildren) {
      const expanded = this.expanded.has(notebook.pid);
      row.setAttribute('aria-expanded', String(expanded));
      const toggle = el('button', {
        class: 'notebook-toggle',
        'aria-label': expanded ? WORKSPACE_TEXT.collapse : WORKSPACE_TEXT.expand,
      });
      toggle.appendChild(icon(expanded ? 'chevronDown' : 'chevronRight', 13));
      toggle.addEventListener('click', (event) => {
        event.stopPropagation();
        if (expanded) this.expanded.delete(notebook.pid);
        else this.expanded.add(notebook.pid);
        writeExpanded(this.expanded);
        this.render();
      });
      selectButton.appendChild(toggle);
    } else {
      selectButton.appendChild(el('span', { class: 'notebook-spacer' }));
    }

    selectButton.appendChild(icon('folder', 16));
    selectButton.appendChild(el('span', { class: 'nav-item-label' }, notebook.title));
    if (notebook.shared_role !== 'none') {
      selectButton.appendChild(
        el(
          'span',
          { class: `notebook-role ${notebook.shared_role}` },
          notebook.shared_role === 'write' ? WORKSPACE_TEXT.writable : WORKSPACE_TEXT.readOnly,
        ),
      );
    } else if (notebook.note_count > 0) {
      selectButton.appendChild(el('span', { class: 'nav-item-count' }, String(notebook.note_count)));
    }
    // 多选模式：行首显示复选框，勾选只改选区不触发切换笔记本。
    // 复选框必须是 row 的独立子元素：嵌在 <button> 内属非法 HTML，
    // WebKit 容错解析会重排结构，导致点击与事件冒泡不可预期。
    if (this.treeSelection.isMultiSelect()) {
      row.appendChild(this.treeSelection.createCheckbox(notebook.pid, `笔记本 ${notebook.title}`));
    }
    selectButton.addEventListener('click', (event) => {
      const modifiers = { ctrl: event.ctrlKey, meta: event.metaKey, shift: event.shiftKey };
      const plain = this.treeSelection.handleClick(notebook.pid, modifiers);
      if (plain) this.actions.onSelect(notebook.pid);
    });
    row.appendChild(selectButton);

    // 右键菜单：自有笔记本与共享笔记本都绑定，避免落到未接管区域时弹出浏览器原生菜单；
    // 多选命中多项时改用批量菜单
    row.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      const picked = this.selectedNotebooks();
      if (picked.length > 1) {
        const batchMenu = this.actions.onBatchMenu?.(picked);
        if (batchMenu) {
          openContextMenu(event, batchMenu);
          return;
        }
      }
      const menuItems = notebook.shared_role === 'none'
        ? this.buildMenuItems(notebook)
        : this.buildSharedMenuItems(notebook);
      openContextMenu(event, menuItems);
    });

    if (notebook.shared_role === 'none') {
      const menuItems = this.buildMenuItems(notebook);
      const more = el('button', {
        class: 'icon-button small nav-item-more notebook-more',
        'aria-label': `${WORKSPACE_TEXT.moreActions}：${notebook.title}`,
      });
      more.appendChild(icon('more', 14));
      this.dropdowns.push(attachDropdown(more, () => menuItems));
      row.appendChild(more);
    }
    return row;
  }

  /** 共享笔记本行菜单：只读，不提供移动/复制/导出等写操作 */
  private buildSharedMenuItems(notebook: Notebook): MenuItem[] {
    return [
      {
        key: 'share',
        label: '分享…',
        icon: 'share',
        onSelect: () => this.actions.onShare(notebook),
      },
    ];
  }

  /** 笔记本行菜单：与 Web 端一致（新建、重命名、移动、复制、分享、导出、回收站） */
  private buildMenuItems(notebook: Notebook): MenuItem[] {
    const moveSubmenu = this.actions.onMoveSubmenu?.(notebook) ?? [];
    const copySubmenu = this.actions.onCopySubmenu?.(notebook) ?? [];
    const exportSubmenu = this.actions.onExportSubmenu?.(notebook) ?? [];
    const items: MenuItem[] = [
      {
        key: 'create-child',
        label: '新建子笔记本',
        icon: 'folderPlus',
        onSelect: () => this.actions.onCreate(notebook),
      },
      {
        key: 'rename',
        label: '重命名',
        icon: 'edit',
        onSelect: () => this.actions.onRename(notebook),
      },
    ];
    if (moveSubmenu.length) {
      items.push({ key: 'move', label: '移动到…', icon: 'arrowRight', children: moveSubmenu });
    } else {
      items.push({
        key: 'move',
        label: '移动到…',
        icon: 'arrowRight',
        onSelect: () => this.actions.onMove(notebook),
      });
    }
    if (copySubmenu.length) {
      items.push({ key: 'copy', label: '复制到…', icon: 'copy', children: copySubmenu });
    } else {
      items.push({
        key: 'copy',
        label: '复制到…',
        icon: 'copy',
        onSelect: () => this.actions.onCopy(notebook),
      });
    }
    items.push({
      key: 'share',
      label: '分享…',
      icon: 'share',
      onSelect: () => this.actions.onShare(notebook),
    });
    if (this.actions.onImport) {
      items.push({ key: 'divider', label: '', divider: true });
      items.push({
        key: 'import',
        label: '导入到此笔记本',
        icon: 'upload',
        onSelect: () => this.actions.onImport?.(notebook),
      });
    }
    if (exportSubmenu.length) {
      items.push({ key: 'export', label: '批量导出', icon: 'download', children: exportSubmenu });
    }
    items.push({ key: 'divider', label: '', divider: true });
    items.push({
      key: 'delete',
      label: '移入回收站',
      icon: 'trash',
      danger: true,
      onSelect: () => this.actions.onDelete(notebook),
    });
    return items;
  }

  private destroyDropdowns(): void {
    for (const dropdown of this.dropdowns) dropdown.destroy();
    this.dropdowns = [];
  }
}

function readExpanded(): Set<string> {
  try {
    const value: unknown = JSON.parse(storageGet(EXPANDED_STORAGE_KEY) ?? '[]');
    if (Array.isArray(value)) {
      return new Set(value.filter((item): item is string => typeof item === 'string'));
    }
  } catch {
    // 本地展开状态损坏时回退为全部折叠，不影响服务端数据。
  }
  return new Set();
}

function writeExpanded(expanded: Set<string>): void {
  storageSet(EXPANDED_STORAGE_KEY, JSON.stringify([...expanded]));
}
