// Todo 清单独立视图：文件夹树、状态筛选、排序及本地优先写操作

import type { Dropdown, MenuItem } from '../components/dropdown';
import { openContextMenu } from '../components/context-menu';
import { openConfirm, openModal, openTextPrompt, type ModalOptions } from '../components/modal';
import { createDateTimePicker } from '../components/date-time-picker';
import { TodoListView, type TodoGroup } from '../components/todo-list';
import { openShareForTarget } from '../components/share-dialog';
import { toast } from '../components/toast';
import { clear, el } from '../core/dom';
import { storageGet } from '../core/storage';
import { errorText } from '../core/messages';
import { createSelection, TreeSelection } from '../core/selection';
import { createAppShell, sharedUserMenuItems } from '../components/app-shell';
import { createTopbarCommon } from '../components/topbar-common';
import { icon, iconButton } from '../components/icons';
import { navigate } from '../router';
import type { ClientError } from '../ipc/client';
import {
  todoCreate,
  todoDelete,
  todoFolderCreate,
  todoFolderDelete,
  todoFolderMove,
  todoFolderTree,
  todoFolderUpdate,
  todoJsonExport,
  todoToggle,
  todoUpdate,
  todosList,
  type Todo,
  type TodoFolder,
  type TodoStatus,
} from '../ipc/todos';

type TodoSort = 'due_asc' | 'due_desc' | 'updated_desc';

export interface TodosViewOptions {
  initialStatus?: TodoStatus;
  /** null/undefined 为全部，空串为未分类，其他值为文件夹 PID */
  initialFolderPid?: string | null;
  onFolderChange?(folderPid: string | null): void;
  onError?(error: ClientError): void;
}

const EXPANDED_STORAGE_KEY = 'leonote.todo.folders.expanded';
const TODO_PAGE_SIZE = 50;
const INITIAL_LOAD_COUNT = 30;
const AUTO_LOAD_STEP = 10;

/** 挂载完整 Todo 页面，返回销毁函数供主线程切换视图时清理 */
export function renderTodos(root: HTMLElement, options: TodosViewOptions = {}): () => void {
  clear(root);

  const page = el('section', { class: 'todo-page', 'aria-label': 'Todo 清单' });
  const sidebar = el('aside', { class: 'app-secondary-nav todo-sidebar', 'aria-label': 'Todo 文件夹导航' });

  const quickSection = el('section', { class: 'nav-section' });
  const allShortcut = navShortcut('全部事项', 'inbox', () => applyQuickFilter(null, 'all', 'none'));
  const uncategorizedShortcut = navShortcut('未分类', 'folder', () => applyQuickFilter('', 'all', 'none'));
  const todayShortcut = navShortcut('今天', 'calendar', () => applyQuickFilter(null, 'open', 'today'));
  const doneShortcut = navShortcut('已完成', 'check', () => applyQuickFilter(null, 'done', 'none'));
  quickSection.append(allShortcut, uncategorizedShortcut, todayShortcut, doneShortcut);

  const folderSection = el('section', { class: 'nav-section' });
  const sidebarHead = el('div', { class: 'nav-section-head' });
  const folderMultiSelectButton = iconButton('checks', '多选文件夹', { className: 'icon-button small', size: 15 });
  folderMultiSelectButton.setAttribute('aria-pressed', 'false');
  const newFolderButton = iconButton('plus', '新建文件夹', { className: 'icon-button small', size: 15 });
  sidebarHead.append(el('span', { class: 'nav-section-title' }, '文件夹'), folderMultiSelectButton, newFolderButton);
  // 左栏选区操作条：与笔记 / 导图一致，放在标题行与树之间
  const folderSelectionBar = el('div', { class: 'selection-bar', hidden: 'true' });
  const folderSelectionText = el('span', { class: 'selection-count', role: 'status', 'aria-atomic': 'true' }, '已选 0 项');
  const folderSelectAllButton = el('button', { class: 'button button-secondary button-small', type: 'button' }, '全选');
  const folderInvertButton = el('button', { class: 'button button-secondary button-small', type: 'button' }, '反选');
  folderSelectionBar.append(folderSelectionText, folderSelectAllButton, folderInvertButton);
  const folderTreeNode = el('div', { class: 'todo-folder-tree', role: 'tree' });
  folderSection.append(sidebarHead, folderSelectionBar, folderTreeNode);
  sidebar.append(quickSection, folderSection);

  // 左栏空白区右键：收起原型未展示、但现有功能必须保留的全局入口
  sidebar.addEventListener('contextmenu', (event) => {
    const target = event.target as Element | null;
    if (target?.closest('button, .nav-tree-row')) return;
    event.preventDefault();
    event.stopPropagation();
    openContextMenu(event, [
      { key: 'new-todo', label: '新建事项…', icon: 'plus', onSelect: () => openTodoEditor(null) },
      { key: 'import', label: '导入 JSON（全部）', icon: 'upload', onSelect: () => importInput.click() },
      { key: 'export', label: '导出 JSON（全部）', icon: 'download', onSelect: () => exportTodos() },
      { key: 'divider', label: '', divider: true },
      { key: 'multi', label: '多选文件夹', icon: 'checks', onSelect: () => setFolderMultiSelect(true) },
    ]);
  });

  const content = el('section', { class: 'todo-content' });
  const heading = el('div', { class: 'todo-heading' });
  const headingText = el('div');
  const listTitle = el('h2', {}, '全部事项');
  const headingSubtitle = el('p', {}, '0 项待完成 · 0 项今天到期');
  headingText.append(listTitle, headingSubtitle);
  const statusSelect = el('select', { class: 'select', 'aria-label': '按完成状态筛选', style: 'width:126px' });
  appendOptions(statusSelect, [
    ['open', '待完成'],
    ['done', '已完成'],
    ['all', '全部事项'],
  ]);
  const sortSelect = el('select', { class: 'select', 'aria-label': '事项排序方式', style: 'width:142px' });
  appendOptions(sortSelect, [
    ['due_asc', '截止时间升序'],
    ['due_desc', '截止时间降序'],
    ['updated_desc', '最近更新'],
  ]);
  const headingNewTodoButton = el('button', { class: 'button button-primary button-small', type: 'button' }, '新建事项');
  headingNewTodoButton.prepend(icon('plus', 16));
  const filters = el('div', { class: 'row' });
  filters.append(statusSelect, sortSelect, headingNewTodoButton);
  heading.append(headingText, filters);

  const quickForm = el('form', { class: 'todo-quick-add', 'data-form': 'quick-todo' });
  const quickInput = el('input', {
    type: 'text',
    'aria-label': '快速新建事项',
    placeholder: '记录要做的事，按 Enter 快速创建',
  });
  const quickSubmit = el('button', { class: 'button button-primary button-small', type: 'submit' }, '添加');
  quickForm.append(icon('plus', 19), quickInput, quickSubmit);

  const itemToolbar = el('div', { class: 'todo-item-toolbar' });
  const itemToolbarLeft = el('div', { class: 'row' });
  const itemSelectionBar = el('div', { class: 'todo-item-selection-bar', hidden: 'true' });
  const itemSelectionText = el('span', { class: 'selection-count', role: 'status', 'aria-atomic': 'true' }, '已选 0 项');
  const itemSelectAllButton = el('button', { class: 'button button-secondary button-small', type: 'button' }, '全选');
  const itemInvertButton = el('button', { class: 'button button-secondary button-small', type: 'button' }, '反选');
  itemSelectionBar.append(itemSelectionText, itemSelectAllButton, itemInvertButton);
  itemToolbarLeft.appendChild(itemSelectionBar);
  const itemToolbarRight = el('div', { class: 'row' });
  const itemMultiSelectButton = iconButton('checks', '多选事项', { className: 'icon-button small', size: 15 });
  itemMultiSelectButton.setAttribute('aria-pressed', 'false');
  const viewToggle = el('div', { class: 'todo-view-toggle' });
  const listViewButton = iconButton('list', '列表视图', { className: 'icon-button small active', size: 15 });
  listViewButton.setAttribute('aria-pressed', 'true');
  const gridViewButton = iconButton('grid', '网格视图', { className: 'icon-button small', size: 15 });
  gridViewButton.setAttribute('aria-pressed', 'false');
  viewToggle.append(listViewButton, gridViewButton);
  itemToolbarRight.append(itemMultiSelectButton, viewToggle);
  itemToolbar.append(itemToolbarLeft, itemToolbarRight);

  const importInput = el('input', { type: 'file', accept: '.json,application/json', hidden: 'true' });
  const loading = el('div', { class: 'todo-loading', role: 'status' }, '加载中…');
  loading.hidden = true;
  const empty = el('div', { class: 'todo-empty' });
  empty.hidden = true;
  const listBody = el('div', { class: 'todo-list-host', 'aria-live': 'polite' });
  const loadMoreWrap = el('div', { class: 'todo-load-more' });
  const loadMoreHint = el('span', { class: 'todo-load-hint' }, '向下滚动加载更多');
  const pagination = el('div', { class: 'todo-pagination', hidden: 'true' });
  const prevPageBtn = el('button', { class: 'button button-secondary button-small', type: 'button' }, '上一页');
  const nextPageBtn = el('button', { class: 'button button-secondary button-small', type: 'button' }, '下一页');
  const pageInput = el('input', {
    type: 'number',
    min: '1',
    step: '1',
    value: '1',
    class: 'todo-page-input',
    'aria-label': '页码',
  }) as HTMLInputElement;
  const pageTotalLabel = el('span', { class: 'todo-page-total' }, '/ 1 页');
  const pageInfo = el('span', { class: 'todo-page-info' });
  pageInfo.append(document.createTextNode('第 '), pageInput, document.createTextNode(' '), pageTotalLabel);
  pagination.append(prevPageBtn, pageInfo, nextPageBtn);
  loadMoreWrap.append(loadMoreHint, pagination);

  // 滚动容器只包事项区域，滚动条不会出现在标题、快速新建和工具行右侧
  const listScroll = el('div', { class: 'todo-list-scroll' });
  listScroll.append(loading, empty, listBody, loadMoreWrap, importInput);

  // Todo 只有两栏：左栏文件夹导航 + 右栏事项列表，无右侧详情区
  const listPane = el('section', { class: 'todo-list-pane' });
  listPane.append(heading, quickForm, itemToolbar, listScroll);

  // 写作模式看板（与 Web 端一致）：宽屏两组各 2 列，隐藏左栏后看板替换事项列表
  const boardNode = el('div', { class: 'todo-board-view', 'aria-label': 'Todo 看板', hidden: 'true' });
  const boardGrid = el('div', { class: 'todo-board' });
  const boardGroups = (['open', 'done'] as const).map((key) => {
    const groupEl = el('div', { class: 'todo-board-group', 'data-key': key });
    const header = el('div', { class: 'todo-board-header' });
    header.append(
      el('span', { class: 'todo-board-title' }, key === 'open' ? '待完成' : '已完成'),
      el('span', { class: 'todo-board-count' }, '0'),
    );
    const columns = el('div', { class: 'todo-board-columns' });
    const lists = [0, 1].map((index) => el('div', {
      class: 'todo-board-list',
      'data-status': key,
      'data-index': String(index),
    }));
    for (const list of lists) columns.appendChild(list);
    groupEl.append(header, columns);
    return {
      key,
      groupEl,
      count: header.querySelector('.todo-board-count') as HTMLElement,
      lists,
    };
  });
  for (const group of boardGroups) boardGrid.appendChild(group.groupEl);
  boardNode.appendChild(boardGrid);
  listPane.appendChild(boardNode);
  content.append(listPane);

  // 顶栏通用内容：搜索框、同步冲突、写作模式、同步状态、主题切换
  // Todo 页搜索跳转到笔记页展示全局搜索结果；写作模式隐藏左栏专注清单
  const topbar = createTopbarCommon({
    writingScope: 'todos',
    searchPlaceholder: '搜索笔记、导图、Todo、标签…',
    // 写作模式隐藏左栏并切换为看板视图（与 Web 端一致：看板整体替换中栏内容）
    onToggleWriting: (enabled) => {
      page.classList.toggle('is-writing-mode', enabled);
      boardNode.hidden = !enabled;
      heading.hidden = enabled;
      quickForm.hidden = enabled;
      itemToolbar.hidden = enabled;
      listScroll.hidden = enabled;
      if (enabled) renderBoard();
      return true;
    },
    onSyncDone: () => reload(),
    onError: showError,
  });
  // 搜索框输入后跳转到笔记页展示全局搜索结果
  const jumpToSearch = (): void => {
    const query = topbar.search.value.trim();
    if (!query) return;
    const type = topbar.searchType !== 'all' ? `&type=${topbar.searchType}` : '';
    navigate(`/?q=${encodeURIComponent(query)}${type}`);
  };
  topbar.search.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      jumpToSearch();
    }
  });

  const shell = createAppShell({
    active: 'todos',
    title: 'Todo',
    subtitle: '今日待办与进度一目了然',
    search: topbar.searchHost,
    nav: sidebar,
    mainClass: 'app-main-subtle full-bleed',
    actions: topbar.actions,
    onNavigate: (path) => navigate(path),
    userMenuItems: sharedUserMenuItems(),
  });
  shell.main.appendChild(content);
  page.appendChild(shell.element);
  root.appendChild(page);

  let folders: TodoFolder[] = [];
  let todos: Todo[] = [];
  let selectedFolder = options.initialFolderPid === undefined ? '' : options.initialFolderPid;
  let status: TodoStatus = options.initialStatus ?? 'all';
  let quickFilter: 'none' | 'today' = 'none';
  // 写作模式只在首次加载完成后恢复一次，避免重复 reload 时反复重置
  let writingModeRestored = false;
  let visibleCount = INITIAL_LOAD_COUNT;
  let visibleTotal = 0;
  let currentPage = 1;
  let autoLoading = false;
  let visibleTodos: Todo[] = [];
  let itemMultiSelect = false;
  let gridView = false;
  const itemSelection = createSelection();
  itemSelection.onChange(() => updateItemSelectionBar());
  let sort: TodoSort = 'due_asc';
  let refreshSequence = 0;
  let destroyed = false;
  let dropdowns: Dropdown[] = [];
  const modalClosers = new Set<() => void>();
  const expanded = readExpanded();
  /** 左栏文件夹树选区控制器：与笔记 / 导图左栏共用同一套多选行为 */
  const folderSelection = new TreeSelection(folderTreeNode, {
    pidAttribute: 'data-todo-folder-pid',
    onChange: (count) => {
      folderSelectionText.textContent = `已选 ${count} 项`;
      folderSelectionBar.hidden = !folderSelection.isMultiSelect();
    },
  });

  /** 切换左栏多选模式：入口移到文件夹菜单，视觉上不再占用原型标题栏 */
  const setFolderMultiSelect = (on: boolean): void => {
    folderSelection.setMultiSelect(on);
    document.body.classList.toggle('left-multi-select', on);
    folderMultiSelectButton.setAttribute('aria-pressed', String(on));
    folderMultiSelectButton.setAttribute('aria-label', on ? '退出多选' : '多选文件夹');
    folderMultiSelectButton.classList.toggle('active', on);
    folderSelectionBar.hidden = !on;
    folderSelectionText.textContent = `已选 ${folderSelection.selection.size()} 项`;
    renderFolderTree();
  };
  folderMultiSelectButton.addEventListener('click', () => setFolderMultiSelect(!folderSelection.isMultiSelect()));

  function visibleFolderPids(): string[] {
    return Array.from(folderTreeNode.querySelectorAll<HTMLElement>('[data-todo-folder-pid]'))
      .map((row) => row.getAttribute('data-todo-folder-pid') ?? '')
      .filter((pid) => pid.length > 0);
  }

  folderSelectAllButton.addEventListener('click', () => {
    const pids = visibleFolderPids();
    if (pids.length === 0) return;
    folderSelection.selection.selectOnly(pids[0]);
    if (pids.length > 1) folderSelection.selection.selectRange(pids, pids[pids.length - 1]);
  });
  folderInvertButton.addEventListener('click', () => {
    for (const pid of visibleFolderPids()) folderSelection.selection.toggle(pid);
  });

  statusSelect.value = status;
  sortSelect.value = sort;

  function navShortcut(label: string, iconName: string, onSelect: () => void): HTMLButtonElement {
    const button = el('button', { class: 'nav-item', type: 'button' });
    button.append(icon(iconName, 17), el('span', { class: 'nav-item-label' }, label), el('span', { class: 'nav-item-count' }, '0'));
    button.addEventListener('click', onSelect);
    return button;
  }

  function resetPaging(): void {
    currentPage = 1;
    visibleCount = INITIAL_LOAD_COUNT;
    listScroll.scrollTop = 0;
  }

  function pageStart(): number {
    return (currentPage - 1) * TODO_PAGE_SIZE;
  }

  function pageCount(): number {
    return Math.max(1, Math.ceil(visibleTotal / TODO_PAGE_SIZE));
  }

  function jumpToPage(raw: string): void {
    const max = pageCount();
    const next = Number(raw);
    if (!Number.isInteger(next) || next < 1 || next > max) {
      toast(`请输入 1-${max} 之间的页码`, 'error');
      pageInput.value = String(currentPage);
      return;
    }
    currentPage = next;
    visibleCount = TODO_PAGE_SIZE;
    renderList();
    listScroll.scrollTop = 0;
  }

  function applyQuickFilter(folderPid: string | null, nextStatus: TodoStatus, filter: 'none' | 'today'): void {
    selectedFolder = folderPid;
    status = nextStatus;
    quickFilter = filter;
    statusSelect.value = nextStatus;
    resetPaging();
    options.onFolderChange?.(folderPid);
    renderAll();
  }

  function updateItemSelectionBar(): void {
    const count = itemSelection.size();
    itemSelectionText.textContent = `已选 ${count} 项`;
    itemSelectionBar.hidden = !itemMultiSelect;
  }

  function applyGridView(on: boolean): void {
    gridView = on;
    listBody.classList.toggle('is-grid', on);
    listViewButton.classList.toggle('active', !on);
    gridViewButton.classList.toggle('active', on);
    listViewButton.setAttribute('aria-pressed', String(!on));
    gridViewButton.setAttribute('aria-pressed', String(on));
  }

  function setItemMultiSelect(on: boolean): void {
    itemMultiSelect = on;
    if (!on) itemSelection.clear();
    itemMultiSelectButton.setAttribute('aria-pressed', String(on));
    itemMultiSelectButton.setAttribute('aria-label', on ? '退出多选' : '多选事项');
    itemMultiSelectButton.classList.toggle('active', on);
    updateItemSelectionBar();
    syncItemSelectionUi();
  }

  function toggleItemSelection(
    pid: string,
    modifiers: { ctrl?: boolean; meta?: boolean; shift?: boolean },
  ): void {
    const ordered = visibleTodos.map((todo) => todo.pid);
    if (modifiers.shift) itemSelection.selectRange(ordered, pid);
    else if (modifiers.ctrl || modifiers.meta) itemSelection.toggle(pid);
    else itemSelection.selectOnly(pid);
    updateItemSelectionBar();
    syncItemSelectionUi();
  }

  function syncItemSelectionUi(): void {
    for (const row of Array.from(listBody.querySelectorAll<HTMLElement>('.todo-item'))) {
      const pid = row.dataset.todoPid ?? '';
      let box = row.querySelector<HTMLInputElement>('.item-select-checkbox');
      if (itemMultiSelect && !box) {
        const title = visibleTodos.find((todo) => todo.pid === pid)?.title ?? '事项';
        box = el('input', {
          class: 'item-select-checkbox',
          type: 'checkbox',
          'aria-label': `选择事项“${title}”`,
        });
        box.addEventListener('change', () => toggleItemSelection(pid, { ctrl: true }));
        row.insertBefore(box, row.firstChild);
        row.addEventListener('click', onItemRowClick, true);
      }
      if (!itemMultiSelect && box) box.remove();
      if (box) box.checked = itemSelection.isSelected(pid);
      row.classList.toggle(
        'is-multi-selected',
        itemMultiSelect && itemSelection.isSelected(pid) && itemSelection.size() > 1,
      );
    }
  }

  function onItemRowClick(event: MouseEvent): void {
    if (!itemMultiSelect) return;
    const target = event.target as Element | null;
    if (target?.closest('input, button:not(.todo-title), a')) return;
    const row = target?.closest<HTMLElement>('.todo-item');
    const pid = row?.dataset.todoPid;
    if (!pid) return;
    event.preventDefault();
    event.stopPropagation();
    toggleItemSelection(pid, { ctrl: event.ctrlKey, meta: event.metaKey, shift: event.shiftKey });
  }

  function selectedTodoItems(): Todo[] {
    const pids = new Set(itemSelection.pids());
    return visibleTodos.filter((todo) => pids.has(todo.pid));
  }

  const listView = new TodoListView(listBody, {
    onToggle: toggleTodo,
    onEdit: (todo) => openTodoEditor(todo),
    onShare: (todo) => {
      openShareForTarget('todo', todo.pid, todo.title, showError);
    },
    onDelete: confirmDeleteTodo,
    menuItems: (todo) => (itemMultiSelect && itemSelection.size() > 1
      ? itemBatchMenu()
      : todoMenuItems(todo)),
  });

  function todoMenuItems(todo: Todo): MenuItem[] {
    return [
      { key: 'rename', label: '重命名', icon: 'edit', onSelect: () => openTodoEditor(todo) },
      {
        key: 'move',
        label: '移动到…',
        icon: 'arrowRight',
        children: todoTargetSubmenu((targetPid) => {
          void (async () => {
            try {
              const saved = await todoUpdate(todo.pid, {
                folderPid: targetPid,
                title: todo.title,
                note: todo.note,
                priority: todo.priority,
                dueAt: todo.due_at,
                sortOrder: todo.sort_order,
              });
              upsertTodo(saved, todo.pid);
              await reload();
              toast('事项已移动', 'success');
            } catch (error) {
              showError(error);
            }
          })();
        }),
      },
      {
        key: 'copy',
        label: '复制到…',
        icon: 'copy',
        children: todoTargetSubmenu((targetPid) => {
          void (async () => {
            try {
              const created = await todoCreate({
                folderPid: targetPid,
                title: todo.title,
                note: todo.note,
                done: todo.done,
                priority: todo.priority,
                dueAt: todo.due_at,
                sortOrder: todo.sort_order,
              });
              await reload();
              toast('事项已复制', 'success');
              void created;
            } catch (error) {
              showError(error);
            }
          })();
        }),
      },
      {
        key: 'share',
        label: '分享…',
        icon: 'share',
        onSelect: () => openShareForTarget('todo', todo.pid, todo.title, showError),
      },
      { key: 'export', label: '导出（JSON）', icon: 'download', onSelect: () => exportTodo(todo) },
      { key: 'divider', label: '', divider: true },
      { key: 'delete', label: '移入回收站', icon: 'trash', danger: true, onSelect: () => confirmDeleteTodo(todo) },
    ];
  }

  function itemBatchMenu(): MenuItem[] {
    const items = selectedTodoItems();
    return [
      { key: 'count', label: `已选 ${items.length} 项事项`, disabled: true },
      { key: 'rename', label: '重命名', icon: 'edit', onSelect: () => void batchRenameTodos(items) },
      {
        key: 'move',
        label: '移动到…',
        icon: 'arrowRight',
        children: todoTargetSubmenu((targetPid) => void batchMoveTodos(items, targetPid)),
      },
      {
        key: 'copy',
        label: '复制到…',
        icon: 'copy',
        children: todoTargetSubmenu((targetPid) => void batchCopyTodos(items, targetPid)),
      },
      {
        key: 'share',
        label: '分享…',
        icon: 'share',
        onSelect: () => {
          openShareForTarget('todo', items[0].pid, items[0].title, showError);
          toast(`已打开第 1 项事项的分享设置（共 ${items.length} 项）`, 'info');
        },
      },
      { key: 'export', label: '导出（JSON）', icon: 'download', onSelect: () => void batchExportTodos(items) },
      { key: 'divider', label: '', divider: true },
      {
        key: 'delete',
        label: '移到回收站',
        icon: 'trash',
        danger: true,
        onSelect: () => batchDeleteTodos(items),
      },
    ];
  }

  async function batchRenameTodos(items: Todo[]): Promise<void> {
    let renamed = 0;
    for (const todo of items) {
      const title = await openTextPrompt({
        title: '重命名事项',
        label: '事项标题',
        value: todo.title,
        confirmText: '保存',
      });
      if (title === null) continue;
      const next = title.trim();
      if (!next || next === todo.title) continue;
      try {
        await todoUpdate(todo.pid, {
          folderPid: todo.folder_pid,
          title: next,
          note: todo.note,
          priority: todo.priority,
          dueAt: todo.due_at,
          sortOrder: todo.sort_order,
        });
        renamed += 1;
      } catch (error) {
        showError(error);
      }
    }
    itemSelection.clear();
    await reload();
    if (renamed > 0) toast(`已重命名 ${renamed} 项事项`, 'success');
  }

  async function batchMoveTodos(items: Todo[], targetPid: string | null): Promise<void> {
    try {
      for (const todo of items) {
        await todoUpdate(todo.pid, {
          folderPid: targetPid,
          title: todo.title,
          note: todo.note,
          priority: todo.priority,
          dueAt: todo.due_at,
          sortOrder: todo.sort_order,
        });
      }
      itemSelection.clear();
      await reload();
      toast(`已移动 ${items.length} 项事项`, 'success');
    } catch (error) {
      showError(error);
    }
  }

  async function batchCopyTodos(items: Todo[], targetPid: string | null): Promise<void> {
    try {
      for (const todo of items) {
        await todoCreate({
          folderPid: targetPid,
          title: todo.title,
          note: todo.note,
          done: todo.done,
          priority: todo.priority,
          dueAt: todo.due_at,
          sortOrder: todo.sort_order,
        });
      }
      itemSelection.clear();
      await reload();
      toast(`已复制 ${items.length} 项事项`, 'success');
    } catch (error) {
      showError(error);
    }
  }

  async function batchExportTodos(items: Todo[]): Promise<void> {
    try {
      const bytes = await todoJsonExport({
        version: 1,
        exported_at: new Date().toISOString(),
        folders,
        todos: items,
      });
      if (bytes !== null) toast(`Todo JSON 已导出（${bytes} 字节）`, 'success');
    } catch (error) {
      showError(error);
    }
  }

  function batchDeleteTodos(items: Todo[]): void {
    openViewConfirm({
      title: '删除 Todo 事项',
      message: `确定将选中的 ${items.length} 项事项移入回收站吗？`,
      confirmText: '删除',
      danger: true,
      onConfirm: () => {
        void (async () => {
          try {
            for (const todo of items) await todoDelete(todo.pid);
            itemSelection.clear();
            await reload();
            toast(`已将 ${items.length} 项事项移入回收站`, 'success');
          } catch (error) {
            showError(error);
          }
        })();
      },
    });
  }

  /** 事项「移动到/复制到」级联子菜单：含「未分类」目标，按文件夹层级展开 */
  function todoTargetSubmenu(onPick: (targetPid: string | null) => void): MenuItem[] {
    const items: MenuItem[] = [
      { key: 'uncategorized', label: '未分类', icon: 'inbox', onSelect: () => onPick(null) },
    ];
    const walk = (parentPid: string | null, depth: number): void => {
      for (const item of folders) {
        if ((item.parent_pid ?? null) !== parentPid) continue;
        items.push({
          key: item.pid,
          label: `${'　'.repeat(depth)}${item.title}`,
          icon: 'folder',
          onSelect: () => onPick(item.pid),
        });
        walk(item.pid, depth + 1);
      }
    };
    walk(null, 0);
    return items;
  }

  /** 导出单条事项为 JSON */
  function exportTodo(todo: Todo): void {
    void (async () => {
      try {
        const bytes = await todoJsonExport({
          version: 1,
          exported_at: new Date().toISOString(),
          folders: [],
          todos: [todo],
        });
        if (bytes !== null) toast(`Todo JSON 已导出（${bytes} 字节）`, 'success');
      } catch (error) {
        showError(error);
      }
    })();
  }

  function openViewModal(modalOptions: ModalOptions): () => void {
    let tracked = (): void => {};
    const close = openModal({
      ...modalOptions,
      onClose: () => {
        modalClosers.delete(tracked);
        modalOptions.onClose?.();
      },
    });
    tracked = () => {
      modalClosers.delete(tracked);
      close();
    };
    modalClosers.add(tracked);
    return tracked;
  }

  function openViewConfirm(confirmOptions: Parameters<typeof openConfirm>[0]): void {
    let tracked = (): void => {};
    const close = openConfirm({
      ...confirmOptions,
      onConfirm: () => {
        modalClosers.delete(tracked);
        confirmOptions.onConfirm();
      },
      onCancel: () => {
        modalClosers.delete(tracked);
        confirmOptions.onCancel?.();
      },
    });
    tracked = () => {
      modalClosers.delete(tracked);
      close();
    };
    modalClosers.add(tracked);
  }

  function showError(error: unknown): void {
    if (destroyed) return;
    const clientError = error as ClientError;
    options.onError?.(clientError);
    toast(errorText(clientError), 'error');
  }

  function setSelectedFolder(pid: string | null): void {
    if (selectedFolder === pid) return;
    selectedFolder = pid;
    options.onFolderChange?.(pid);
    resetPaging();
    renderAll();
  }

  async function reload(): Promise<void> {
    const sequence = ++refreshSequence;
    loading.hidden = false;
    try {
      const [folderResult, todoResult] = await Promise.all([
        todoFolderTree(),
        todosList({ status: 'all' }),
      ]);
      if (destroyed || sequence !== refreshSequence) return;
      folders = folderResult.folders;
      todos = todoResult.todos;
      // 首次使用默认展开全部，和原型一致；用户手动折叠后按本地记忆恢复
      if (storageGet(EXPANDED_STORAGE_KEY) === null) {
        for (const folder of folders) expanded.add(folder.pid);
      }
      if (selectedFolder && !folders.some((folder) => folder.pid === selectedFolder)) {
        selectedFolder = null;
        options.onFolderChange?.(null);
      }
      renderAll();
      // 首次加载完成后恢复本模块记住的写作模式，看板才有数据可渲染
      if (!writingModeRestored) {
        writingModeRestored = true;
        topbar.restoreWritingMode();
      }
    } catch (error) {
      if (!destroyed && sequence === refreshSequence) showError(error);
    } finally {
      if (!destroyed && sequence === refreshSequence) loading.hidden = true;
    }
  }

  function renderAll(): void {
    renderQuickNav();
    renderFolderTree();
    renderList();
  }

  /** 左栏快捷区：全部事项 / 未分类 / 今天 / 已完成，计数随事项变化 */
  function renderQuickNav(): void {
    const todayStart = startOfToday();
    const todayEnd = todayStart + 24 * 60 * 60 * 1000;
    const total = todos.length;
    const open = todos.filter((todo) => !todo.done).length;
    const uncategorized = todos.filter((todo) => todo.folder_pid === null);
    const uncategorizedOpen = uncategorized.filter((todo) => !todo.done).length;
    const today = todos.filter((todo) => {
      if (!todo.due_at || todo.done) return false;
      const value = dateValue(todo.due_at);
      return value >= todayStart && value < todayEnd;
    }).length;
    const counts: Record<string, number> = {
      '全部事项': open,
      '未分类': uncategorizedOpen,
      '今天': today,
      '已完成': todos.length - open,
    };
    const totalText: Record<string, string> = {
      '全部事项': `${open}/${total}`,
      '未分类': `${uncategorizedOpen}/${uncategorized.length}`,
      '今天': String(today),
      '已完成': String(todos.length - open),
    };
    for (const row of [allShortcut, uncategorizedShortcut, todayShortcut, doneShortcut]) {
      const label = row.querySelector('.nav-item-label')?.textContent ?? '';
      const count = row.querySelector('.nav-item-count');
      if (count) count.textContent = totalText[label] ?? String(counts[label] ?? 0);
      const active = label === '全部事项'
        ? selectedFolder === null && quickFilter === 'none' && status === 'all'
        : label === '未分类'
          ? selectedFolder === '' && quickFilter === 'none' && status === 'all'
          : label === '今天'
            ? quickFilter === 'today'
            : status === 'done' && quickFilter === 'none' && selectedFolder === null;
      row.classList.toggle('active', active);
      if (active) row.setAttribute('aria-current', 'page');
      else row.removeAttribute('aria-current');
    }
  }

  function renderFolderTree(): void {
    for (const dropdown of dropdowns) dropdown.destroy();
    dropdowns = [];
    clear(folderTreeNode);
    folderSelection.reset();
    // 自定义文件夹按层级展示；未分类已移至顶部快捷区
    const byPid = new Map(folders.map((folder) => [folder.pid, folder]));
    const children = folderChildren(folders);
    const roots = folders.filter((folder) => !folder.parent_pid || !byPid.has(folder.parent_pid));
    const reachable = new Set<string>();
    const markReachable = (folder: TodoFolder, ancestors: Set<string>): void => {
      if (reachable.has(folder.pid) || ancestors.has(folder.pid)) return;
      reachable.add(folder.pid);
      const nextAncestors = new Set(ancestors);
      nextAncestors.add(folder.pid);
      for (const child of children.get(folder.pid) ?? []) markReachable(child, nextAncestors);
    };
    for (const rootFolder of roots) markReachable(rootFolder, new Set());
    const rendered = new Set<string>();

    const renderNode = (folder: TodoFolder, depth: number, ancestors: Set<string>): HTMLElement | null => {
      if (rendered.has(folder.pid) || ancestors.has(folder.pid)) return null;
      rendered.add(folder.pid);
      const nextAncestors = new Set(ancestors);
      nextAncestors.add(folder.pid);
      const node = el('div', { class: 'todo-folder-node' });
      const childFolders = children.get(folder.pid) ?? [];
      const isExpanded = expanded.has(folder.pid);
      const multiSelected = folderSelection.selection.isSelected(folder.pid)
        && folderSelection.selection.size() > 1;
      const row = el('div', {
        class: `nav-tree-row${selectedFolder === folder.pid ? ' active' : ''}${multiSelected ? ' is-multi-selected' : ''}`,
        role: 'treeitem',
        'aria-selected': String(selectedFolder === folder.pid),
        'aria-level': String(depth + 1),
      });
      if (childFolders.length > 0) row.setAttribute('aria-expanded', String(isExpanded));
      row.style.setProperty('--tree-depth', String(depth));
      // 行序用于 Shift 区间选择：按渲染顺序登记
      folderSelection.registerRow(row, folder.pid);

      if (folderSelection.isMultiSelect()) {
        row.appendChild(folderSelection.createCheckbox(folder.pid, `文件夹 ${folder.title}`));
      }
      const select = el('button', { class: 'nav-item', type: 'button' });
      const counts = folderCounts(folder.pid);
      select.append(
        icon('folder', 16),
        el('span', { class: 'nav-item-label' }, folder.title),
        el('span', {
          class: 'nav-item-count',
          title: `待完成 ${counts.open} 项，共 ${counts.total} 项（含子文件夹）`,
        }, `${counts.open}/${counts.total}`),
      );
      select.addEventListener('click', (event) => {
        const plain = folderSelection.handleClick(folder.pid, {
          ctrl: event.ctrlKey,
          meta: event.metaKey,
          shift: event.shiftKey,
        });
        if (!plain) return;
        quickFilter = 'none';
        setSelectedFolder(folder.pid);
      });
      row.appendChild(select);

      // 右键菜单：与 Web 端一致；多选命中多项时改用批量菜单
      row.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const picked = selectedFolders();
        if (picked.length > 1) {
          openContextMenu(event, folderBatchMenu(picked));
          return;
        }
        openContextMenu(event, folderMenuItems(folder));
      });
      node.appendChild(row);

      if (isExpanded && childFolders.length > 0) {
        const group = el('div', { class: 'nav-tree-children', role: 'group' });
        for (const child of childFolders) {
          const childNode = renderNode(child, depth + 1, nextAncestors);
          if (childNode) group.appendChild(childNode);
        }
        node.appendChild(group);
      }
      return node;
    };

    for (const rootFolder of roots) {
      const node = renderNode(rootFolder, 0, new Set());
      if (node) folderTreeNode.appendChild(node);
    }
    // 只兜底真正无法从根到达的异常节点；正常折叠后代仍保持隐藏
    for (const folder of folders) {
      if (reachable.has(folder.pid)) continue;
      const node = renderNode(folder, 0, new Set());
      if (node) folderTreeNode.appendChild(node);
    }
  }

  /**
   * Todo 文件夹行菜单：与 Web 端一致（新建、重命名、移动、复制、分享、导出、回收站）。
   * 移动/复制为按文件夹层级展开的级联子菜单。
   */
  function folderMenuItems(folder: TodoFolder): MenuItem[] {
    const moveSubmenu = folderTargetSubmenu(folder, (targetPid) => {
      void (async () => {
        try {
          await todoFolderMove(folder.pid, targetPid);
          await reload();
          toast('文件夹已移动', 'success');
        } catch (error) {
          showError(error);
        }
      })();
    });
    const copySubmenu = folderTargetSubmenu(folder, (targetPid) => {
      void (async () => {
        try {
          const counts = await copyFolderTree(folder, folders, todos, targetPid);
          await reload();
          toast(`已复制 ${counts.folders} 个文件夹、${counts.todos} 项事项`, 'success');
        } catch (error) {
          showError(error);
        }
      })();
    });
    return [
      { key: 'create', label: '新建子文件夹', icon: 'folderPlus', onSelect: () => openFolderNameDialog(null, folder) },
      { key: 'rename', label: '重命名', icon: 'edit', onSelect: () => openFolderNameDialog(folder, null) },
      { key: 'move', label: '移动到…', icon: 'arrowRight', children: moveSubmenu },
      { key: 'copy', label: '复制到…', icon: 'copy', children: copySubmenu },
      {
        key: 'share',
        label: '分享…',
        icon: 'share',
        onSelect: () => openShareForTarget('todo_folder', folder.pid, folder.title, showError),
      },
      { key: 'divider', label: '', divider: true },
      { key: 'import', label: '导入事项', icon: 'upload', onSelect: () => importTodosToFolder(folder) },
      { key: 'export', label: '导出事项（JSON）', icon: 'download', onSelect: () => exportFolderTodos(folder) },
      { key: 'divider', label: '', divider: true },
      { key: 'delete', label: '移入回收站', icon: 'trash', danger: true, onSelect: () => confirmDeleteFolder(folder) },
    ];
  }

  /** 当前选中的文件夹 */
  function selectedFolders(): TodoFolder[] {
    const pids = new Set(folderSelection.pids());
    return folders.filter((item) => pids.has(item.pid));
  }

  /** 多选文件夹的批量操作菜单：与 Web 端批量右键菜单一致 */
  function folderBatchMenu(items: TodoFolder[]): MenuItem[] {
    const moveSubmenu = folderBatchTargetSubmenu(items, (targetPid) => void batchMoveFolders(items, targetPid));
    const copySubmenu = folderBatchTargetSubmenu(items, (targetPid) => void batchCopyFolders(items, targetPid));
    return [
      { key: 'count', label: `已选 ${items.length} 个文件夹`, disabled: true },
      { key: 'rename', label: '重命名', icon: 'edit', onSelect: () => void batchRenameFolders(items) },
      { key: 'move', label: '移动到…', icon: 'arrowRight', children: moveSubmenu },
      { key: 'copy', label: '复制到…', icon: 'copy', children: copySubmenu },
      {
        key: 'share',
        label: '分享…',
        icon: 'share',
        onSelect: () => {
          openShareForTarget('todo_folder', items[0].pid, items[0].title, showError);
          toast(`已打开第 1 个文件夹的分享设置（共 ${items.length} 个）`, 'info');
        },
      },
      { key: 'export', label: '批量导出', icon: 'download', onSelect: () => void batchExportFolders(items) },
      { key: 'divider', label: '', divider: true },
      { key: 'delete', label: '移到回收站', icon: 'trash', danger: true, onSelect: () => void batchDeleteFolders(items) },
    ];
  }

  /**
   * 批量移动/复制的目标子菜单：排除全部选中文件夹及其所有子孙，
   * 避免把文件夹移动到自己的子树里。
   */
  function folderBatchTargetSubmenu(
    items: TodoFolder[],
    onPick: (targetPid: string | null) => void,
  ): MenuItem[] {
    const excluded = new Set<string>(items.map((item) => item.pid));
    let changed = true;
    while (changed) {
      changed = false;
      for (const item of folders) {
        if (item.parent_pid && excluded.has(item.parent_pid) && !excluded.has(item.pid)) {
          excluded.add(item.pid);
          changed = true;
        }
      }
    }
    const menu: MenuItem[] = [
      { key: 'uncategorized', label: '未分类', icon: 'inbox', onSelect: () => onPick(null) },
    ];
    const walk = (parentPid: string | null, depth: number): void => {
      for (const item of folders) {
        if ((item.parent_pid ?? null) !== parentPid) continue;
        if (excluded.has(item.pid)) continue;
        menu.push({
          key: item.pid,
          label: `${'　'.repeat(depth)}${item.title}`,
          icon: 'folder',
          onSelect: () => onPick(item.pid),
        });
        walk(item.pid, depth + 1);
      }
    };
    walk(null, 0);
    return menu;
  }

  /** 批量重命名文件夹：逐条打开重命名对话框 */
  async function batchRenameFolders(items: TodoFolder[]): Promise<void> {
    let renamed = 0;
    for (const folder of items) {
      const title = await openTextPrompt({
        title: '重命名文件夹',
        label: '文件夹名称',
        value: folder.title,
        confirmText: '保存',
      });
      if (title === null) continue;
      const next = title.trim();
      if (!next || next === folder.title) continue;
      try {
        await todoFolderUpdate(folder.pid, next);
        renamed += 1;
      } catch (error) {
        showError(error);
      }
    }
    folderSelection.clear();
    await reload();
    if (renamed > 0) toast(`已重命名 ${renamed} 个文件夹`, 'success');
  }

  /** 批量移动文件夹到目标位置 */
  async function batchMoveFolders(items: TodoFolder[], targetPid: string | null): Promise<void> {
    try {
      for (const folder of items) await todoFolderMove(folder.pid, targetPid);
      folderSelection.clear();
      await reload();
      toast(`已移动 ${items.length} 个文件夹`, 'success');
    } catch (error) {
      showError(error);
    }
  }

  /** 批量复制文件夹到目标位置 */
  async function batchCopyFolders(items: TodoFolder[], targetPid: string | null): Promise<void> {
    try {
      for (const folder of items) {
        await copyFolderTree(folder, folders, todos, targetPid);
      }
      folderSelection.clear();
      await reload();
      toast(`已复制 ${items.length} 个文件夹`, 'success');
    } catch (error) {
      showError(error);
    }
  }

  /** 批量导出文件夹内的事项为 JSON */
  async function batchExportFolders(items: TodoFolder[]): Promise<void> {
    try {
      const pids = new Set<string>();
      for (const folder of items) {
        for (const pid of collectSubtreePids(folder.pid)) pids.add(pid);
      }
      const scopedFolders = folders.filter((item) => pids.has(item.pid));
      const scopedTodos = todos.filter((todo) => todo.folder_pid !== null && pids.has(todo.folder_pid));
      const bytes = await todoJsonExport({
        version: 1,
        exported_at: new Date().toISOString(),
        folders: scopedFolders,
        todos: scopedTodos,
      });
      if (bytes !== null) toast(`Todo JSON 已导出（${bytes} 字节）`, 'success');
    } catch (error) {
      showError(error);
    }
  }

  /** 批量删除文件夹 */
  function batchDeleteFolders(items: TodoFolder[]): void {
    openViewConfirm({
      title: '移到回收站',
      message: `确定将选中的 ${items.length} 个文件夹移入回收站吗？文件夹必须为空。`,
      confirmText: '移到回收站',
      danger: true,
      onConfirm: () => {
        void (async () => {
          try {
            for (const folder of items) await todoFolderDelete(folder.pid);
            folderSelection.clear();
            await reload();
            toast(`已将 ${items.length} 个文件夹移入回收站`, 'success');
          } catch (error) {
            showError(error);
          }
        })();
      },
    });
  }

  /**
   * 文件夹「移动到/复制到」级联子菜单：含「未分类」目标，
   * 排除源文件夹自身及其全部子孙。
   */
  function folderTargetSubmenu(
    folder: TodoFolder,
    onPick: (targetPid: string | null) => void,
  ): MenuItem[] {
    const excluded = new Set<string>([folder.pid]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const item of folders) {
        if (item.parent_pid && excluded.has(item.parent_pid) && !excluded.has(item.pid)) {
          excluded.add(item.pid);
          changed = true;
        }
      }
    }
    const items: MenuItem[] = [
      { key: 'uncategorized', label: '未分类', icon: 'inbox', onSelect: () => onPick(null) },
    ];
    const walk = (parentPid: string | null, depth: number): void => {
      for (const item of folders) {
        if ((item.parent_pid ?? null) !== parentPid) continue;
        if (excluded.has(item.pid)) continue;
        items.push({
          key: item.pid,
          label: `${'　'.repeat(depth)}${item.title}`,
          icon: 'folder',
          onSelect: () => onPick(item.pid),
        });
        walk(item.pid, depth + 1);
      }
    };
    walk(null, 0);
    return items;
  }

  function folderCounts(pid: string): { open: number; total: number } {
    const subtree = collectSubtreePids(pid);
    const own = todos.filter((todo) => todo.folder_pid !== null && subtree.has(todo.folder_pid));
    return { open: own.filter((todo) => !todo.done).length, total: own.length };
  }

  function collectSubtreePids(pid: string): Set<string> {
    const result = new Set<string>([pid]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const folder of folders) {
        if (folder.parent_pid && result.has(folder.parent_pid) && !result.has(folder.pid)) {
          result.add(folder.pid);
          changed = true;
        }
      }
    }
    return result;
  }

  function renderList(): void {
    const selected = selectedFolder ? folders.find((folder) => folder.pid === selectedFolder) : null;
    listTitle.textContent = quickFilter === 'today'
      ? '今天'
      : status === 'done' && selectedFolder === null
        ? '已完成'
        : selectedFolder === null
          ? '全部事项'
          : selectedFolder === ''
            ? '未分类'
            : (selected?.title ?? '全部事项');
    const todayStart = startOfToday();
    const todayEnd = todayStart + 24 * 60 * 60 * 1000;
    const allowed = selectedFolder ? collectSubtreePids(selectedFolder) : null;
    const isToday = (todo: Todo): boolean => {
      if (!todo.due_at) return false;
      const value = dateValue(todo.due_at);
      return value >= todayStart && value < todayEnd;
    };
    const visible = todos
      .filter((todo) => status === 'all' || (status === 'done' ? todo.done : !todo.done))
      .filter((todo) => {
        if (selectedFolder === null) return true;
        if (selectedFolder === '') return todo.folder_pid === null;
        return todo.folder_pid !== null && allowed?.has(todo.folder_pid) === true;
      })
      .filter((todo) => quickFilter !== 'today' || (!todo.done && isToday(todo)))
      .sort(compareTodos);

    const open = visible.filter((todo) => !todo.done).length;
    const dueToday = visible.filter((todo) => !todo.done && isToday(todo)).length;
    headingSubtitle.textContent = `${open} 项待完成 · ${dueToday} 项今天到期`;
    visibleTotal = visible.length;
    const totalPages = pageCount();
    if (currentPage > totalPages) currentPage = totalPages;
    const start = pageStart();
    const pageTotal = Math.min(TODO_PAGE_SIZE, Math.max(0, visible.length - start));
    const shown = Math.min(visibleCount, pageTotal);
    const hasMoreInPage = shown < pageTotal;

    empty.hidden = visible.length > 0;
    empty.textContent = quickFilter === 'today'
      ? '今天没有到期事项'
      : status === 'done'
        ? '还没有已完成的事项'
        : '当前范围暂无事项，按 Enter 快速创建';
    listBody.hidden = visible.length === 0;
    loadMoreWrap.hidden = visible.length === 0 || (!hasMoreInPage && totalPages <= 1);
    loadMoreHint.hidden = !hasMoreInPage;
    loadMoreHint.textContent = `向下滚动加载更多 · 已显示 ${shown}/${pageTotal}`;
    pagination.hidden = hasMoreInPage || totalPages <= 1;
    if (!pagination.hidden) {
      if (document.activeElement !== pageInput) pageInput.value = String(currentPage);
      pageInput.max = String(totalPages);
      pageTotalLabel.textContent = `/ ${totalPages} 页`;
      prevPageBtn.disabled = currentPage <= 1;
      nextPageBtn.disabled = currentPage >= totalPages;
    }

    const groups: TodoGroup[] = [
      { key: 'overdue', title: '已逾期', todos: [] },
      { key: 'today', title: '今天', todos: [] },
      { key: 'later', title: '稍后', todos: [] },
    ];
    const groupIndex = (todo: Todo): number => {
      if (!todo.due_at) return 2;
      const value = dateValue(todo.due_at);
      if (value < todayStart) return 0;
      if (value < todayEnd) return 1;
      return 2;
    };
    for (const todo of visible) groups[groupIndex(todo)].todos.push(todo);

    let cursor = 0;
    let remaining = shown;
    const paged: TodoGroup[] = [];
    for (const group of groups) {
      const skip = Math.max(0, start - cursor);
      const from = cursor + skip;
      const take = Math.max(0, Math.min(remaining, group.todos.length - skip));
      const slice = group.todos.slice(from, from + take);
      remaining -= slice.length;
      cursor += group.todos.length;
      if (slice.length > 0) paged.push({ ...group, total: group.todos.length, todos: slice });
    }
    visibleTodos = visible;
    for (const pid of itemSelection.pids()) {
      if (!visible.some((todo) => todo.pid === pid)) itemSelection.remove(pid);
    }
    listView.setGroups(paged, folders);
    listBody.classList.toggle('is-grid', gridView);
    syncItemSelectionUi();
    // 写作模式下的看板跟随同一份筛选数据
    if (!boardNode.hidden) renderBoard();
  }

  /** 写作模式看板：与 Web 端一致，待完成/已完成分组，组内奇偶交错分列；窄屏每组单列 */
  function renderBoard(): void {
    // 与列表共用同一套文件夹/快捷筛选，写作模式下状态筛选不分列（两组都展示）
    const allowed = selectedFolder ? collectSubtreePids(selectedFolder) : null;
    const todayStart = startOfToday();
    const todayEnd = todayStart + 24 * 60 * 60 * 1000;
    const isToday = (todo: Todo): boolean => {
      if (!todo.due_at) return false;
      const value = dateValue(todo.due_at);
      return value >= todayStart && value < todayEnd;
    };
    const boardVisible = todos
      .filter((todo) => {
        if (selectedFolder === null) return true;
        if (selectedFolder === '') return todo.folder_pid === null;
        return todo.folder_pid !== null && allowed?.has(todo.folder_pid) === true;
      })
      .filter((todo) => quickFilter !== 'today' || (!todo.done && isToday(todo)))
      .sort(compareTodos);

    const openItems = boardVisible.filter((todo) => !todo.done);
    const doneItems = boardVisible.filter((todo) => todo.done);
    // 宽屏每组 2 列，窄屏每组 1 列
    const colsPerGroup = window.innerWidth >= 768 ? 2 : 1;

    for (const group of boardGroups) {
      const items = group.key === 'open' ? openItems : doneItems;
      group.count.textContent = String(items.length);
      // 奇偶交错分列，保持阅读顺序左右平衡（与 Web 端一致）
      const columns: Todo[][] = Array.from({ length: colsPerGroup }, () => []);
      items.forEach((item, index) => columns[index % colsPerGroup].push(item));

      group.lists.forEach((listNode, index) => {
        clear(listNode);
        // 窄屏隐藏第 2 列
        if (index >= colsPerGroup) {
          listNode.hidden = true;
          return;
        }
        listNode.hidden = false;
        for (const todo of columns[index]) listNode.appendChild(buildBoardCard(todo));
        if (columns[0].length === 0 && index === 0) {
          listNode.appendChild(el('div', { class: 'todo-board-empty' },
            group.key === 'open' ? '暂无待完成事项' : '暂无已完成事项'));
        }
      });
    }
  }

  /** 看板卡片：与 Web 端卡片结构一致（勾选、标题、备注、文件夹/优先级/截止/更新于、编辑与删除） */
  function buildBoardCard(todo: Todo): HTMLElement {
    const check = el('label', { class: 'todo-check' });
    const checkbox = el('input', {
      type: 'checkbox',
      'aria-label': (todo.done ? '标记为待完成：' : '标记为已完成：') + todo.title,
    }) as HTMLInputElement;
    checkbox.checked = todo.done;
    checkbox.addEventListener('click', (event) => event.stopPropagation());
    checkbox.addEventListener('change', () => {
      checkbox.disabled = true;
      void toggleTodo(todo).finally(() => {
        if (checkbox.isConnected) checkbox.disabled = false;
      });
    });
    const visual = el('span', { class: 'todo-check-visual' });
    visual.appendChild(icon('check', 13));
    check.append(checkbox, visual);

    const titleButton = el('button', { class: 'todo-title', type: 'button', title: '编辑事项' }, todo.title);
    titleButton.addEventListener('click', (event) => {
      event.stopPropagation();
      openTodoEditor(todo);
    });

    const main = el('div', { class: 'todo-main' });
    main.appendChild(titleButton);
    if (todo.note) main.appendChild(el('p', { class: 'todo-note' }, todo.note));

    const meta = el('div', { class: 'todo-meta' });
    if (todo.folder_pid) {
      const folder = folders.find((entry) => entry.pid === todo.folder_pid);
      if (folder) {
        const badge = el('span', { class: 'todo-folder-badge' });
        badge.append(icon('folder', 13), document.createTextNode(folder.title));
        meta.appendChild(badge);
      }
    }
    if (todo.priority > 0) {
      meta.appendChild(el('span', { class: `todo-priority todo-priority-${todo.priority}` },
        ['无优先级', '低优先级', '中优先级', '高优先级'][todo.priority] ?? `优先级 ${todo.priority}`));
    }
    if (todo.due_at) {
      const overdue = !todo.done && dateValue(todo.due_at) < Date.now();
      const due = el('span', { class: 'todo-due' + (overdue ? ' is-overdue' : '') });
      due.append(icon('calendar', 13), document.createTextNode(formatDueAt(todo.due_at)));
      meta.appendChild(due);
    }
    meta.appendChild(el('span', { class: 'todo-updated' }, '更新于 ' + formatDueAt(todo.updated_at)));
    main.appendChild(meta);

    const editButton = iconButton('edit', '编辑事项', { className: 'icon-button small', size: 15 });
    editButton.addEventListener('click', (event) => {
      event.stopPropagation();
      openTodoEditor(todo);
    });
    const deleteButton = iconButton('trash', '删除事项', { className: 'icon-button small', size: 15 });
    deleteButton.addEventListener('click', (event) => {
      event.stopPropagation();
      confirmDeleteTodo(todo);
    });
    const actions = el('div', { class: 'todo-actions' });
    actions.append(editButton, deleteButton);

    const card = el('article', {
      class: 'todo-item todo-board-item' + (todo.done ? ' is-done' : ''),
      'data-pid': todo.pid,
      draggable: 'true',
    });
    card.append(check, main, actions);

    // 拖拽：仅同状态内可拖，落点更新排序值（本地优先：走现有 todoUpdate 通路）
    card.addEventListener('dragstart', (event) => {
      event.dataTransfer?.setData('text/plain', todo.pid);
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
      card.classList.add('is-dragging');
    });
    card.addEventListener('dragend', () => card.classList.remove('is-dragging'));

    // 右键菜单与 Web 端一致：编辑 / 删除
    card.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      openContextMenu(event, [
        { key: 'edit', label: '编辑', icon: 'edit', onSelect: () => openTodoEditor(todo) },
        { key: 'delete', label: '删除', icon: 'trash', danger: true, onSelect: () => confirmDeleteTodo(todo) },
      ]);
    });

    return card;
  }

  /** 看板列拖拽落点：只允许同状态内排序，移到目标组末尾 */
  function bindBoardDropTargets(): void {
    for (const group of boardGroups) {
      const targetStatus = group.key === 'done';
      for (const listNode of group.lists) {
        listNode.addEventListener('dragover', (event) => {
          event.preventDefault();
          if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
          listNode.classList.add('is-drag-over');
        });
        listNode.addEventListener('dragleave', () => listNode.classList.remove('is-drag-over'));
        listNode.addEventListener('drop', (event) => {
          event.preventDefault();
          listNode.classList.remove('is-drag-over');
          const pid = event.dataTransfer?.getData('text/plain');
          if (!pid) return;
          const todo = todos.find((item) => item.pid === pid);
          if (!todo) return;
          if (todo.done !== targetStatus) {
            toast('待完成和已完成之间不能互相拖拽', 'error');
            return;
          }
          const maxSort = Math.max(0, ...todos
            .filter((item) => item.done === targetStatus)
            .map((item) => item.sort_order || 0));
          void todoUpdate(todo.pid, {
            folderPid: todo.folder_pid,
            title: todo.title,
            note: todo.note,
            priority: todo.priority,
            dueAt: todo.due_at,
            sortOrder: maxSort + 1,
          }).then((saved) => {
            if (destroyed) return;
            upsertTodo(saved, todo.pid);
            toast('已更新顺序', 'success');
          }).catch(showError);
        });
      }
    }
  }
  bindBoardDropTargets();

  // 窗口尺寸跨过宽/窄屏断点时重排看板
  const handleBoardResize = (): void => {
    if (!boardNode.hidden) renderBoard();
  };
  window.addEventListener('resize', handleBoardResize);

  function formatDueAt(iso: string): string {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '—';
    const pad = (value: number): string => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
      + `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function compareTodos(left: Todo, right: Todo): number {
    if (sort === 'updated_desc') {
      return dateValue(right.updated_at) - dateValue(left.updated_at)
        || left.sort_order - right.sort_order
        || left.pid.localeCompare(right.pid);
    }
    if (left.due_at === null && right.due_at !== null) return 1;
    if (left.due_at !== null && right.due_at === null) return -1;
    if (left.due_at !== null && right.due_at !== null) {
      const difference = dateValue(left.due_at) - dateValue(right.due_at);
      if (difference !== 0) return sort === 'due_desc' ? -difference : difference;
    }
    return left.sort_order - right.sort_order
      || dateValue(right.updated_at) - dateValue(left.updated_at)
      || left.pid.localeCompare(right.pid);
  }

  function upsertTodo(saved: Todo, previousPid?: string): void {
    todos = [
      ...todos.filter((todo) => todo.pid !== saved.pid && todo.pid !== previousPid),
      saved,
    ];
    renderAll();
  }

  async function toggleTodo(todo: Todo): Promise<void> {
    try {
      const saved = await todoToggle(todo.pid);
      if (destroyed) return;
      upsertTodo(saved, todo.pid);
      toast(saved.done ? '已完成事项' : '已恢复为待完成', 'success');
    } catch (error) {
      showError(error);
      throw error;
    }
  }

  function confirmDeleteTodo(todo: Todo): void {
    openViewConfirm({
      title: '删除 Todo 事项',
      message: `确定删除“${todo.title}”吗？删除后将移入回收站。`,
      confirmText: '删除',
      danger: true,
      onConfirm: () => {
        void (async () => {
          try {
            await todoDelete(todo.pid);
            if (destroyed) return;
            todos = todos.filter((item) => item.pid !== todo.pid);
            renderAll();
            toast('事项已移入回收站', 'success');
          } catch (error) {
            showError(error);
          }
        })();
      },
    });
  }

  function openTodoEditor(todo: Todo | null): void {
    const form = el('form', { class: 'todo-form' });
    const titleInput = el('input', {
      class: 'input',
      type: 'text',
      maxlength: '500',
      required: 'true',
      autocomplete: 'off',
      placeholder: '输入事项标题',
    });
    titleInput.value = todo?.title ?? '';
    const noteInput = el('textarea', {
      class: 'input todo-note-input',
      rows: '4',
      placeholder: '补充说明（可选）',
    });
    noteInput.value = todo?.note ?? '';
    const folderSelect = el('select', { class: 'select', 'aria-label': '所属文件夹' });
    folderSelect.appendChild(el('option', { value: '' }, '未分类'));
    for (const entry of flattenFolders(folders)) {
      folderSelect.appendChild(el('option', { value: entry.folder.pid },
        `${'　'.repeat(entry.depth)}${entry.folder.title}`));
    }
    // 编辑时保留事项的原始归属；只有新建时才继承当前文件夹筛选。
    folderSelect.value = todo
      ? (todo.folder_pid ?? '')
      : (selectedFolder ?? '');
    if (!folderSelect.value) folderSelect.value = '';

    const duePicker = createDateTimePicker({
      value: toDateTimeInput(todo?.due_at ?? null),
      label: '截止时间',
      onChange: () => undefined,
    });
    const dueInput = duePicker.element;
    const prioritySelect = el('select', { class: 'select', 'aria-label': '优先级' });
    appendOptions(prioritySelect, [
      ['0', '无优先级'],
      ['1', '低优先级'],
      ['2', '中优先级'],
      ['3', '高优先级'],
    ]);
    prioritySelect.value = String(todo?.priority ?? 0);
    if (!['0', '1', '2', '3'].includes(prioritySelect.value)) {
      prioritySelect.appendChild(el('option', { value: String(todo?.priority ?? 0) },
        `优先级 ${todo?.priority ?? 0}`));
      prioritySelect.value = String(todo?.priority ?? 0);
    }
    const sortInput = el('input', {
      class: 'input',
      type: 'number',
      step: '1',
      'aria-label': '排序值',
    });
    sortInput.value = String(todo?.sort_order ?? 0);
    const errorNode = el('p', { class: 'todo-form-error', role: 'alert' });
    errorNode.hidden = true;

    form.append(
      formField('标题', titleInput),
      formField('备注', noteInput),
      formField('所属文件夹', folderSelect),
    );
    const grid = el('div', { class: 'todo-form-grid' });
    grid.append(
      formField('截止时间', dueInput),
      formField('优先级', prioritySelect),
    );
    form.append(grid, formField('排序值（越小越靠前）', sortInput), errorNode);

    const actions = el('div', { class: 'modal-actions' });
    const cancel = el('button', { type: 'button' }, '取消');
    const submit = el('button', { class: 'primary', type: 'submit' }, todo ? '保存' : '创建');
    actions.append(cancel, submit);
    form.appendChild(actions);
    const close = openViewModal({
      title: todo ? '编辑 Todo 事项' : '新建 Todo 事项',
      content: form,
      onClose: () => duePicker.destroy(),
    });
    cancel.addEventListener('click', close);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void (async () => {
        errorNode.hidden = true;
        const title = titleInput.value.trim();
        const sortOrder = Number(sortInput.value);
        if (!title) {
          showFormError(errorNode, '标题不能为空');
          return;
        }
        if (!Number.isInteger(sortOrder)) {
          showFormError(errorNode, '排序值必须是整数');
          return;
        }
        submit.disabled = true;
        try {
          const input = {
            folderPid: folderSelect.value || null,
            title,
            note: noteInput.value.length > 0 ? noteInput.value : null,
            priority: Number(prioritySelect.value),
            dueAt: fromDateTimeInput(duePicker.value()),
            sortOrder,
          };
          const saved = todo
            ? await todoUpdate(todo.pid, input)
            : await todoCreate({ ...input, done: false });
          if (!destroyed) upsertTodo(saved, todo?.pid);
          close();
          toast(todo ? '事项已保存' : '事项已创建', 'success');
        } catch (error) {
          showFormError(errorNode, errorText(error as ClientError));
        } finally {
          submit.disabled = false;
        }
      })();
    });
    titleInput.focus();
    titleInput.select();
  }

  function openFolderNameDialog(folder: TodoFolder | null, parent: TodoFolder | null): void {
    const form = el('form', { class: 'todo-form' });
    const input = el('input', {
      class: 'input',
      type: 'text',
      maxlength: '200',
      required: 'true',
      autocomplete: 'off',
    });
    input.value = folder?.title ?? '';
    const errorNode = el('p', { class: 'todo-form-error', role: 'alert' });
    errorNode.hidden = true;
    form.append(formField('文件夹名称', input), errorNode);
    const actions = el('div', { class: 'modal-actions' });
    const cancel = el('button', { type: 'button' }, '取消');
    const submit = el('button', { class: 'primary', type: 'submit' }, folder ? '保存' : '创建');
    actions.append(cancel, submit);
    form.appendChild(actions);
    const close = openViewModal({
      title: folder ? '重命名文件夹' : parent ? '新建子文件夹' : '新建文件夹',
      content: form,
    });
    cancel.addEventListener('click', close);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void (async () => {
        const title = input.value.trim();
        if (!title) {
          showFormError(errorNode, '文件夹名称不能为空');
          return;
        }
        submit.disabled = true;
        errorNode.hidden = true;
        try {
          if (folder) {
            await todoFolderUpdate(folder.pid, title);
          } else {
            const created = await todoFolderCreate(title, parent?.pid ?? null);
            selectedFolder = created.pid;
            options.onFolderChange?.(created.pid);
          }
          if (!destroyed) await reload();
          close();
          toast(folder ? '文件夹已重命名' : '文件夹已创建', 'success');
        } catch (error) {
          showFormError(errorNode, errorText(error as ClientError));
        } finally {
          submit.disabled = false;
        }
      })();
    });
    input.focus();
    input.select();
  }

  async function copyFolderTree(
    source: TodoFolder,
    sourceFolders: TodoFolder[],
    sourceTodos: Todo[],
    parentPid: string | null,
    titleOverride?: string,
    ancestors = new Set<string>(),
  ): Promise<{ folders: number; todos: number }> {
    if (ancestors.has(source.pid)) throw new Error('文件夹层级存在循环，已停止导入');
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(source.pid);
    const created = await todoFolderCreate(titleOverride ?? source.title, parentPid, source.sort_order);
    const counts = { folders: 1, todos: 0 };
    for (const todo of sourceTodos.filter((item) => item.folder_pid === source.pid)) {
      await todoCreate({
        folderPid: created.pid,
        title: todo.title,
        note: todo.note,
        done: todo.done,
        priority: todo.priority,
        dueAt: todo.due_at,
        sortOrder: todo.sort_order,
      });
      counts.todos += 1;
    }
    for (const child of sourceFolders.filter((item) => item.parent_pid === source.pid)) {
      const nested = await copyFolderTree(child, sourceFolders, sourceTodos, created.pid, undefined, nextAncestors);
      counts.folders += nested.folders;
      counts.todos += nested.todos;
    }
    return counts;
  }

  function exportTodos(): void {
    void (async () => {
      try {
        const bytes = await todoJsonExport({
          version: 1,
          exported_at: new Date().toISOString(),
          folders,
          todos,
        });
        if (bytes !== null) toast(`Todo JSON 已导出（${bytes} 字节）`, 'success');
      } catch (error) {
        showError(error);
      }
    })();
  }

  /** 导出单个文件夹（含子孙）的事项为 JSON */
  function exportFolderTodos(folder: TodoFolder): void {
    void (async () => {
      try {
        const subtree = collectSubtreePids(folder.pid);
        const scopedFolders = folders.filter((item) => subtree.has(item.pid));
        const scopedTodos = todos.filter((todo) => todo.folder_pid !== null && subtree.has(todo.folder_pid));
        const bytes = await todoJsonExport({
          version: 1,
          exported_at: new Date().toISOString(),
          folders: scopedFolders,
          todos: scopedTodos,
        });
        if (bytes !== null) toast(`Todo JSON 已导出（${bytes} 字节）`, 'success');
      } catch (error) {
        showError(error);
      }
    })();
  }

  /** 导入 Todo JSON 到根级（左栏右键菜单入口） */
  function importTodos(file: File): void {
    void (async () => {
      try {
        if (file.size > 64 * 1024 * 1024) throw new Error('Todo JSON 不能超过 64MB');
        const data = parseTodoJson(await file.text());
        const roots = data.folders.filter((folder) => folder.parent_pid === null);
        const counts = { folders: 0, todos: 0 };
        for (const rootFolder of roots) {
          const nested = await copyFolderTree(rootFolder, data.folders, data.todos, null);
          counts.folders += nested.folders;
          counts.todos += nested.todos;
        }
        const uncategorized = data.todos.filter((todo) => todo.folder_pid === null);
        for (const todo of uncategorized) {
          await todoCreate({
            folderPid: null,
            title: todo.title,
            note: todo.note,
            done: todo.done,
            priority: todo.priority,
            dueAt: todo.due_at,
            sortOrder: todo.sort_order,
          });
          counts.todos += 1;
        }
        if (!destroyed) await reload();
        toast(`已导入 ${counts.folders} 个文件夹、${counts.todos} 项事项`, 'success');
      } catch (error) {
        showError(error);
      } finally {
        importInput.value = '';
      }
    })();
  }

  /** 「导入事项」：选择 JSON 文件，把其中的事项导入到指定文件夹 */
  function importTodosToFolder(folder: TodoFolder): void {
    const picker = el('input', { type: 'file', accept: '.json,application/json', hidden: 'true' });
    picker.addEventListener('change', () => {
      const file = picker.files?.[0];
      if (file) void importTodosIntoFolder(file, folder);
    });
    document.body.appendChild(picker);
    picker.click();
    picker.remove();
  }

  /** 把 Todo JSON 中的事项逐条导入到指定文件夹（与 Web 端「导入事项」一致） */
  async function importTodosIntoFolder(file: File, folder: TodoFolder): Promise<void> {
    try {
      if (file.size > 64 * 1024 * 1024) throw new Error('Todo JSON 不能超过 64MB');
      const data = parseTodoJson(await file.text());
      if (data.todos.length === 0) {
        toast('文件中没有可导入的事项', 'error');
        return;
      }
      let imported = 0;
      for (const todo of data.todos) {
        await todoCreate({
          folderPid: folder.pid,
          title: todo.title,
          note: todo.note,
          done: todo.done,
          priority: todo.priority,
          dueAt: todo.due_at,
          sortOrder: todo.sort_order,
        });
        imported += 1;
      }
      if (!destroyed) await reload();
      toast(`已导入 ${imported} 项事项`, 'success');
    } catch (error) {
      showError(error);
    }
  }

  function confirmDeleteFolder(folder: TodoFolder): void {
    openViewConfirm({
      title: '删除文件夹',
      message: `确定删除“${folder.title}”吗？文件夹必须为空，删除后将移入回收站。`,
      confirmText: '删除',
      danger: true,
      onConfirm: () => {
        void (async () => {
          try {
            await todoFolderDelete(folder.pid);
            if (destroyed) return;
            // 文件夹已不存在，从选区移除，避免选区操作条一直显示旧数量
            folderSelection.remove(folder.pid);
            if (selectedFolder === folder.pid) {
              selectedFolder = null;
              options.onFolderChange?.(null);
            }
            await reload();
            toast('文件夹已移入回收站', 'success');
          } catch (error) {
            showError(error);
          }
        })();
      },
    });
  }

  statusSelect.addEventListener('change', () => {
    status = statusSelect.value as TodoStatus;
    quickFilter = 'none';
    resetPaging();
    renderList();
  });
  sortSelect.addEventListener('change', () => {
    sort = sortSelect.value as TodoSort;
    resetPaging();
    renderList();
  });
  headingNewTodoButton.addEventListener('click', () => openTodoEditor(null));
  itemMultiSelectButton.addEventListener('click', () => setItemMultiSelect(!itemMultiSelect));
  itemSelectAllButton.addEventListener('click', () => {
    const pids = visibleTodos.map((todo) => todo.pid);
    if (pids.length > 0) {
      itemSelection.selectOnly(pids[0]);
      if (pids.length > 1) itemSelection.selectRange(pids, pids[pids.length - 1]);
    }
    syncItemSelectionUi();
  });
  itemInvertButton.addEventListener('click', () => {
    for (const todo of visibleTodos) itemSelection.toggle(todo.pid);
    syncItemSelectionUi();
  });
  listViewButton.addEventListener('click', () => applyGridView(false));
  gridViewButton.addEventListener('click', () => applyGridView(true));
  quickForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void createQuickTodo();
  });
  listScroll.addEventListener('scroll', () => {
    if (destroyed || autoLoading) return;
    const distance = listScroll.scrollHeight - listScroll.scrollTop - listScroll.clientHeight;
    if (distance > 24) return;
    const pageTotal = Math.min(TODO_PAGE_SIZE, Math.max(0, visibleTotal - pageStart()));
    if (visibleCount >= pageTotal) return;
    autoLoading = true;
    visibleCount = Math.min(visibleCount + AUTO_LOAD_STEP, pageTotal);
    renderList();
    autoLoading = false;
  });
  pageInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    jumpToPage(pageInput.value);
  });
  prevPageBtn.addEventListener('click', () => jumpToPage(String(currentPage - 1)));
  nextPageBtn.addEventListener('click', () => jumpToPage(String(currentPage + 1)));
  newFolderButton.addEventListener('click', () => openFolderNameDialog(null, null));
  importInput.addEventListener('change', () => {
    const file = importInput.files?.[0];
    if (file) importTodos(file);
  });

  /** 原型快速新建框：按 Enter 或点击“添加”创建当前范围内的事项 */
  async function createQuickTodo(): Promise<void> {
    const title = quickInput.value.trim();
    if (!title) return;
    quickSubmit.disabled = true;
    try {
      await todoCreate({
        folderPid: selectedFolder === '' ? null : selectedFolder,
        title,
        note: null,
        done: false,
        priority: 0,
        dueAt: null,
        sortOrder: 0,
      });
      quickInput.value = '';
      if (!destroyed) await reload();
      toast('事项已创建', 'success');
    } catch (error) {
      showError(error);
    } finally {
      if (quickSubmit.isConnected) quickSubmit.disabled = false;
    }
  }

  renderAll();
  void reload();

  return () => {
    destroyed = true;
    refreshSequence += 1;
    window.removeEventListener('resize', handleBoardResize);
    for (const dropdown of dropdowns) dropdown.destroy();
    dropdowns = [];
    for (const close of [...modalClosers]) close();
    modalClosers.clear();
    shell.navResizer?.destroy();
    topbar.destroy();
    listView.destroy();
    document.body.classList.remove('left-multi-select');
    clear(root);
  };
}

function parseTodoJson(text: string): { folders: TodoFolder[]; todos: Todo[] } {
  const raw = asRecord(JSON.parse(text) as unknown, 'Todo JSON 根节点必须是对象');
  if (raw.version !== 1) throw new Error('仅支持 version=1 的 Todo JSON');
  if (!Array.isArray(raw.folders) || !Array.isArray(raw.todos)) {
    throw new Error('Todo JSON 必须包含 folders 和 todos 数组');
  }
  if (raw.folders.length > 5000 || raw.todos.length > 20000) {
    throw new Error('Todo JSON 超出 5000 个文件夹或 20000 项事项的限制');
  }
  if (raw.folders.length === 0 && raw.todos.length === 0) throw new Error('Todo JSON 没有可导入内容');
  const folders = raw.folders.map((value, index): TodoFolder => {
    const item = asRecord(value, `folders[${index}] 必须是对象`);
    return {
      pid: requiredText(item.pid, `folders[${index}].pid`, 200),
      parent_pid: nullableText(item.parent_pid, `folders[${index}].parent_pid`, 200),
      title: requiredText(item.title, `folders[${index}].title`, 200),
      sort_order: integerValue(item.sort_order, `folders[${index}].sort_order`),
      created_at: optionalText(item.created_at, `folders[${index}].created_at`),
      updated_at: optionalText(item.updated_at, `folders[${index}].updated_at`),
      deleted_at: null,
    };
  });
  const folderPids = new Set<string>();
  for (const folder of folders) {
    if (folderPids.has(folder.pid)) throw new Error(`文件夹 PID 重复：${folder.pid}`);
    folderPids.add(folder.pid);
  }
  const byPid = new Map(folders.map((folder) => [folder.pid, folder]));
  for (const folder of folders) {
    if (folder.parent_pid !== null && !folderPids.has(folder.parent_pid)) {
      throw new Error(`文件夹 ${folder.title} 的父级不存在`);
    }
    const visited = new Set<string>();
    let current: TodoFolder | undefined = folder;
    while (current?.parent_pid) {
      if (visited.has(current.pid)) throw new Error(`文件夹 ${folder.title} 的层级存在循环`);
      visited.add(current.pid);
      current = byPid.get(current.parent_pid);
    }
  }
  const todos = raw.todos.map((value, index): Todo => {
    const item = asRecord(value, `todos[${index}] 必须是对象`);
    const folderPid = nullableText(item.folder_pid, `todos[${index}].folder_pid`, 200);
    if (folderPid !== null && !folderPids.has(folderPid)) {
      throw new Error(`todos[${index}] 引用了不存在的文件夹`);
    }
    if (typeof item.done !== 'boolean') throw new Error(`todos[${index}].done 必须是布尔值`);
    const priority = integerValue(item.priority, `todos[${index}].priority`);
    if (priority < 0 || priority > 3) throw new Error(`todos[${index}].priority 必须在 0 到 3 之间`);
    const dueAt = nullableText(item.due_at, `todos[${index}].due_at`, 100);
    if (dueAt !== null && Number.isNaN(Date.parse(dueAt))) throw new Error(`todos[${index}].due_at 无效`);
    return {
      pid: requiredText(item.pid, `todos[${index}].pid`, 200),
      folder_pid: folderPid,
      title: requiredText(item.title, `todos[${index}].title`, 500),
      note: nullableText(item.note, `todos[${index}].note`, 100_000),
      done: item.done,
      priority,
      due_at: dueAt,
      sort_order: integerValue(item.sort_order, `todos[${index}].sort_order`),
      created_at: optionalText(item.created_at, `todos[${index}].created_at`),
      updated_at: optionalText(item.updated_at, `todos[${index}].updated_at`),
      deleted_at: null,
    };
  });
  const todoPids = new Set<string>();
  for (const todo of todos) {
    if (todoPids.has(todo.pid)) throw new Error(`事项 PID 重复：${todo.pid}`);
    todoPids.add(todo.pid);
  }
  return { folders, todos };
}

function asRecord(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(message);
  return value as Record<string, unknown>;
}

function requiredText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${field} 不能为空`);
  if (value.length > maxLength) throw new Error(`${field} 超过长度限制`);
  return value;
}

function nullableText(value: unknown, field: string, maxLength: number): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') throw new Error(`${field} 必须是字符串或 null`);
  if (value.length > maxLength) throw new Error(`${field} 超过长度限制`);
  return value;
}

function optionalText(value: unknown, field: string): string {
  return nullableText(value, field, 100) ?? '';
}

function integerValue(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new Error(`${field} 必须是整数`);
  return value;
}

function appendOptions(select: HTMLSelectElement, options: Array<[string, string]>): void {
  for (const [value, label] of options) {
    select.appendChild(el('option', { value }, label));
  }
}

function formField(labelText: string, control: HTMLElement): HTMLElement {
  const label = el('label', { class: 'todo-form-field' });
  label.append(el('span', { class: 'todo-form-label' }, labelText), control);
  return label;
}

function showFormError(node: HTMLElement, message: string): void {
  node.textContent = message;
  node.hidden = false;
}

function folderChildren(folders: TodoFolder[]): Map<string, TodoFolder[]> {
  const children = new Map<string, TodoFolder[]>();
  for (const folder of folders) {
    if (!folder.parent_pid) continue;
    const siblings = children.get(folder.parent_pid) ?? [];
    siblings.push(folder);
    children.set(folder.parent_pid, siblings);
  }
  for (const siblings of children.values()) siblings.sort(compareFolders);
  return children;
}

function flattenFolders(
  folders: TodoFolder[],
  excluded: Set<string> = new Set(),
): Array<{ folder: TodoFolder; depth: number }> {
  const byPid = new Map(folders.map((folder) => [folder.pid, folder]));
  const children = folderChildren(folders);
  const result: Array<{ folder: TodoFolder; depth: number }> = [];
  const visited = new Set<string>();

  const walk = (folder: TodoFolder, depth: number, ancestors: Set<string>): void => {
    if (visited.has(folder.pid) || ancestors.has(folder.pid)) return;
    visited.add(folder.pid);
    if (!excluded.has(folder.pid)) result.push({ folder, depth });
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(folder.pid);
    for (const child of children.get(folder.pid) ?? []) walk(child, depth + 1, nextAncestors);
  };

  const roots = folders
    .filter((folder) => !folder.parent_pid || !byPid.has(folder.parent_pid))
    .sort(compareFolders);
  for (const folder of roots) walk(folder, 0, new Set());
  for (const folder of [...folders].sort(compareFolders)) walk(folder, 0, new Set());
  return result;
}

function compareFolders(left: TodoFolder, right: TodoFolder): number {
  return left.sort_order - right.sort_order
    || left.title.localeCompare(right.title, 'zh-CN')
    || left.pid.localeCompare(right.pid);
}

function dateValue(value: string): number {
  const timestamp = new Date(value).getTime();
  return Number.isNaN(timestamp) ? 0 : timestamp;
}

function startOfToday(): number {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

function toDateTimeInput(value: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

function fromDateTimeInput(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error('截止时间无效');
  return date.toISOString();
}

function readExpanded(): Set<string> {
  try {
    const value: unknown = JSON.parse(storageGet(EXPANDED_STORAGE_KEY) ?? '[]');
    if (Array.isArray(value)) {
      return new Set(value.filter((item): item is string => typeof item === 'string'));
    }
  } catch {
    // 展开状态损坏时回退为全部折叠
  }
  return new Set();
}

