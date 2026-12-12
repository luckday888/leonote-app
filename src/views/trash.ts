// 回收站视图：全局公用组件，笔记 / 笔记本 / Todo / 导图等删除对象统一在此查看与还原
// 布局严格按客户端重设计原型：页头 + 搜索/类型筛选 + 保留策略提示 + data-list 列表

import { clear, el } from '../core/dom';
import { createSelection, type Selection } from '../core/selection';
import { errorText } from '../core/messages';
import type { ClientError } from '../ipc/client';
import { notebookTree } from '../ipc/notebooks';
import {
  trashEmpty,
  trashList,
  trashPurge,
  trashRestore,
  type TrashItem,
  type TrashKind,
} from '../ipc/trash';
import { createAppShell, sharedUserMenuItems } from '../components/app-shell';
import { openConfirm, openModal } from '../components/modal';
import { toast } from '../components/toast';
import { icon } from '../components/icons';
import { navigate } from '../router';

export interface TrashViewOptions {
  onError?(error: ClientError): void;
}

/** 回收站对象类型筛选（全部类型 + 各业务类型）；文件夹归入所属业务类型 */
const TRASH_KIND_OPTIONS: Array<[string, string]> = [
  ['', '全部类型'],
  ['note', '笔记'],
  ['mindmap', '思维导图'],
  ['todo', 'Todo 事项'],
];

/** 筛选值到服务端 type 参数的映射：文件夹与所属业务类型合并查询 */
const TRASH_KIND_QUERY: Record<string, TrashKind[]> = {
  note: ['note', 'notebook'],
  mindmap: ['mindmap', 'mindmap_folder'],
  todo: ['todo', 'folder'],
};

/** 服务端回收站支持的全部对象类型；「全部类型」按多值 type 一次查询 */
const ALL_TRASH_KINDS: TrashKind[] = [
  'note',
  'notebook',
  'todo',
  'folder',
  'mindmap',
  'mindmap_folder',
];

/** 每页条数档位，与服务端 Web 端回收站一致 */
const TRASH_PAGE_SIZES = [10, 20, 50, 100];
const TRASH_PAGE_SIZE_KEY = 'leonote.trash.page-size';

function readPageSize(): number {
  try {
    const saved = Number(localStorage.getItem(TRASH_PAGE_SIZE_KEY));
    if (TRASH_PAGE_SIZES.includes(saved)) return saved;
  } catch {
    // localStorage 不可用时用默认值
  }
  return 20;
}

/** 选区键：同一 pid 在不同对象类型下可能重复 */
function itemKey(item: TrashItem): string {
  return `${item.type}:${item.pid}`;
}

/** 渲染回收站页面；返回清理函数 */
export function renderTrash(root: HTMLElement, options: TrashViewOptions = {}): () => void {
  clear(root);
  let destroyed = false;
  let kind = '';
  let keyword = '';
  let currentPage = 1;
  let pageSize = readPageSize();
  const selection: Selection = createSelection();
  let multiSelect = false;
  let currentItems: TrashItem[] = [];
  let visibleKeys: string[] = [];

  const page = el('section', { class: 'trash-view' });
  const shell = createAppShell({
    active: 'trash',
    title: '回收站',
    subtitle: '还原内容或永久清除',
    mainClass: 'app-main-subtle',
    onNavigate: (path) => navigate(path),
    userMenuItems: sharedUserMenuItems(),
  });
  const container = el('div', { class: 'page-container' });
  shell.main.appendChild(container);
  page.appendChild(shell.element);
  root.appendChild(page);

  const showError = (err: unknown): void => {
    if (err && typeof err === 'object' && 'code' in err) {
      options.onError?.(err as ClientError);
      return;
    }
    options.onError?.({ code: 'INTERNAL', message: errorText(err as ClientError) });
  };

  // 页头：标题 + 说明 + 多选 / 全部恢复 / 清空回收站（与 Web 端顺序一致）
  const heading = el('div', { class: 'page-heading' });
  const headingText = el('div', { class: 'page-heading-text' });
  headingText.append(
    el('h2', {}, '回收站'),
    el('p', {}, '删除的内容在保留期内可以还原。到期或彻底删除后不可恢复。'),
  );
  const multiButton = el('button', { class: 'button button-secondary', type: 'button', 'aria-pressed': 'false' });
  const multiLabel = document.createTextNode('多选');
  multiButton.append(icon('checks', 16), multiLabel);
  multiButton.addEventListener('click', () => setMultiSelect(!multiSelect));
  const restoreAllButton = el('button', { class: 'button button-secondary', type: 'button' });
  restoreAllButton.append(icon('undo', 16), document.createTextNode('全部恢复'));
  restoreAllButton.addEventListener('click', () => void restoreAll());
  const emptyButton = el('button', { class: 'button button-danger', type: 'button' });
  emptyButton.append(icon('trash', 16), document.createTextNode('清空回收站'));
  emptyButton.addEventListener('click', () => confirmEmpty());
  const headingActions = el('div', { class: 'page-actions' });
  headingActions.append(multiButton, restoreAllButton, emptyButton);
  heading.append(headingText, headingActions);
  container.appendChild(heading);

  // 筛选栏：搜索 + 类型
  const filterBar = el('div', { class: 'filter-bar' });
  const searchField = el('div', { class: 'field' });
  searchField.style.flex = '1';
  searchField.appendChild(el('label', { class: 'field-label', for: 'trash-search' }, '搜索已删除内容'));
  const searchWrap = el('div', { class: 'input-with-icon' });
  searchWrap.append(icon('search', 16));
  const searchInput = el('input', {
    id: 'trash-search',
    class: 'input',
    type: 'search',
    placeholder: '输入标题',
  }) as HTMLInputElement;
  searchWrap.appendChild(searchInput);
  searchField.appendChild(searchWrap);

  const kindField = el('div', { class: 'field' });
  kindField.appendChild(el('label', { class: 'field-label', for: 'trash-kind' }, '内容类型'));
  const filter = el('select', { id: 'trash-kind', class: 'select', 'aria-label': '内容类型' });
  for (const [value, label] of TRASH_KIND_OPTIONS) {
    const option = el('option', { value }, label);
    option.selected = kind === value;
    filter.appendChild(option);
  }
  kindField.appendChild(filter);
  filterBar.append(searchField, kindField);
  container.appendChild(filterBar);

  // 保留策略提示（保留天数由服务端实时返回，空回收站时用默认文案）
  const retention = el('div', { class: 'retention-note' });
  const retentionText = el('span', {}, '原笔记本已删除的笔记，还原时会要求选择新的目标笔记本。');
  retention.append(icon('info', 17), retentionText);
  container.appendChild(retention);

  // 多选选区操作条：批量还原 / 批量彻底删除 / 全选 / 反选
  const selectionBar = el('div', { class: 'selection-bar', hidden: 'true' });
  const selectionCount = el('span', { class: 'selection-count' }, '已选 0 项');
  const batchRestoreButton = el('button', { class: 'button button-secondary button-small', type: 'button' }, '批量还原');
  const batchPurgeButton = el('button', { class: 'button button-danger button-small', type: 'button' }, '批量彻底删除');
  const selectAllButton = el('button', { class: 'button button-secondary button-small', type: 'button' }, '全选');
  const invertButton = el('button', { class: 'button button-secondary button-small', type: 'button' }, '反选');
  batchRestoreButton.addEventListener('click', () => void restoreSelected());
  batchPurgeButton.addEventListener('click', () => confirmPurgeSelected());
  selectAllButton.addEventListener('click', () => {
    if (visibleKeys.length === 0) return;
    selection.selectOnly(visibleKeys[0]);
    if (visibleKeys.length > 1) selection.selectRange(visibleKeys, visibleKeys[visibleKeys.length - 1]);
  });
  invertButton.addEventListener('click', () => {
    for (const key of visibleKeys) selection.toggle(key);
  });
  selectionBar.append(selectionCount, batchRestoreButton, batchPurgeButton, selectAllButton, invertButton);
  selection.onChange(() => syncSelection());
  container.appendChild(selectionBar);

  // 列表与分页
  const list = el('div', { class: 'data-list' });
  const pager = el('div', { class: 'todo-pagination trash-pager' });
  container.append(list, pager);

  // 搜索与筛选变更时回到第 1 页
  let searchTimer: number | undefined;
  searchInput.addEventListener('input', () => {
    keyword = searchInput.value.trim();
    currentPage = 1;
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => void renderList(), 250);
  });
  filter.addEventListener('change', () => {
    kind = filter.value;
    currentPage = 1;
    void renderList();
  });

  async function renderList(): Promise<void> {
    selection.clear();
    currentItems = [];
    visibleKeys = [];
    clear(list);
    clear(pager);
    list.appendChild(el('div', { class: 'note-list-loading' }, '加载中…'));
    try {
      // 从本地库读取回收站（本地优先）；分页与关键字过滤在本地完成
      const result = await trashList({
        kinds: kind ? TRASH_KIND_QUERY[kind] : ALL_TRASH_KINDS,
        q: keyword,
        page: currentPage,
        pageSize,
      });
      if (destroyed) return;
      // 条目被删空导致当前页越界时回退到最后一页
      const totalPages = Math.max(1, Math.ceil(result.total / pageSize));
      if (result.items.length === 0 && result.total > 0 && currentPage > totalPages) {
        currentPage = totalPages;
        void renderList();
        return;
      }
      clear(list);
      emptyButton.disabled = result.total === 0;
      restoreAllButton.disabled = result.total === 0;
      currentItems = result.items;
      visibleKeys = result.items.map(itemKey);
      const retentionDays = result.retention_days;
      retentionText.textContent = retentionDays > 0
        ? `当前站点保留策略为 ${retentionDays} 天。原笔记本已删除的笔记，还原时会要求选择新的目标笔记本。`
        : '原笔记本已删除的笔记，还原时会要求选择新的目标笔记本。';
      if (result.items.length === 0) {
        // 空态直接显示在底色上，不套 data-list 白底
        list.classList.add('trash-empty');
        list.appendChild(el('div', { class: 'note-list-empty' }, keyword || kind ? '没有匹配的已删除内容' : '回收站为空'));
        return;
      }
      list.classList.remove('trash-empty');
      for (const item of result.items) list.appendChild(renderItem(item));
      syncSelection();
      renderPager(result.total);
    } catch (err) {
      if (destroyed) return;
      // 本地读取失败时保留已有列表，不清空用户可见数据
      if (currentItems.length === 0) {
        list.classList.add('trash-empty');
        clear(list);
        list.appendChild(el('div', { class: 'note-list-empty' }, '回收站加载失败'));
      }
      showError(err);
    }
  }

  /** 与服务端 Web 端回收站一致：每页条数下拉 + 上一页 / 页码 / 下一页 */
  function renderPager(total: number): void {
    clear(pager);
    if (total <= 0) return;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));

    const sizeSelect = el('select', { class: 'select', 'aria-label': '每页条数', title: '每页条数' }) as HTMLSelectElement;
    for (const size of TRASH_PAGE_SIZES) {
      const option = el('option', { value: String(size) }, String(size));
      option.selected = size === pageSize;
      sizeSelect.appendChild(option);
    }
    sizeSelect.addEventListener('change', () => {
      pageSize = Number(sizeSelect.value) || 20;
      try {
        localStorage.setItem(TRASH_PAGE_SIZE_KEY, String(pageSize));
      } catch {
        // localStorage 不可用时忽略
      }
      currentPage = 1;
      void renderList();
    });

    const previous = el('button', { class: 'button button-secondary button-small', type: 'button' }, '上一页');
    previous.disabled = currentPage <= 1;
    previous.addEventListener('click', () => {
      if (currentPage <= 1) return;
      currentPage -= 1;
      void renderList();
    });

    const pageInput = el('input', {
      class: 'todo-page-input',
      type: 'number',
      min: '1',
      max: String(totalPages),
      step: '1',
      value: String(currentPage),
      'aria-label': '页码',
    }) as HTMLInputElement;
    const pageTotal = el('span', { class: 'todo-page-total' }, `/ ${totalPages} 页`);
    const pageInfo = el('span', { class: 'todo-page-info' });
    pageInfo.append(document.createTextNode('第 '), pageInput, document.createTextNode(' '), pageTotal);
    pageInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      const target = Number(pageInput.value);
      if (Number.isInteger(target) && target >= 1 && target <= totalPages && target !== currentPage) {
        currentPage = target;
        void renderList();
      } else {
        pageInput.value = String(currentPage);
      }
    });

    const next = el('button', { class: 'button button-secondary button-small', type: 'button' }, '下一页');
    next.disabled = currentPage >= totalPages;
    next.addEventListener('click', () => {
      if (currentPage >= totalPages) return;
      currentPage += 1;
      void renderList();
    });

    pager.append(sizeSelect, previous, pageInfo, next);
  }

  function renderItem(item: TrashItem): HTMLElement {
    const key = itemKey(item);
    const row = el('div', {
      class: `data-list-row${multiSelect ? ' multi-selectable' : ''}`,
      'data-trash-key': key,
    });
    const days = Math.max(0, Math.ceil((Date.parse(item.expires_at) - Date.now()) / 86400000));

    if (multiSelect) {
      const box = el('input', {
        class: 'multi-select-checkbox',
        type: 'checkbox',
        'aria-label': `选择${item.title || '无标题'}`,
        title: '勾选以多选',
      }) as HTMLInputElement;
      box.checked = selection.isSelected(key);
      box.addEventListener('click', (event) => event.stopPropagation());
      box.addEventListener('change', () => selection.toggle(key));
      row.appendChild(box);
      row.addEventListener('click', (event) => {
        const target = event.target as HTMLElement;
        if (target.closest('.data-list-actions')) return;
        if (event.shiftKey) selection.selectRange(visibleKeys, key);
        else selection.toggle(key);
      });
    }

    const iconBox = el('div', { class: 'data-list-icon' });
    iconBox.appendChild(icon(trashTypeIcon(item.type), 19));

    const main = el('div', { class: 'data-list-main' });
    main.append(
      el('strong', {}, item.title || '无标题'),
      el('p', {}, trashItemDesc(item)),
    );

    const badge = el('span', { class: `badge ${days <= 3 ? 'badge-danger' : ''}` }, `剩余 ${days} 天`);

    const actions = el('div', { class: 'data-list-actions' });
    const restore = el('button', { class: 'button button-small button-secondary', type: 'button' });
    restore.append(icon('undo', 14), document.createTextNode('还原'));
    restore.addEventListener('click', () => restoreItem(item));
    const purge = el('button', { class: 'icon-button small', type: 'button', 'aria-label': `彻底删除${item.title || '无标题'}`, title: '彻底删除' });
    purge.appendChild(icon('trash', 15));
    purge.addEventListener('click', () => confirmPurge(item));
    actions.append(restore, purge);

    row.append(iconBox, main, badge, actions);
    return row;
  }

  async function restoreItem(item: TrashItem, targetNotebookPid?: string): Promise<void> {
    try {
      await trashRestore(item.type, item.pid, targetNotebookPid);
      await renderList();
      toast('对象已还原', 'success');
    } catch (err) {
      const clientError = err as ClientError;
      // 笔记原笔记本已不存在时，服务端要求指定还原目标
      if (item.type === 'note' && clientError.fields && 'target_notebook_pid' in clientError.fields) {
        void chooseTargetNotebook().then((pid) => {
          if (pid) void restoreItem(item, pid);
        });
        return;
      }
      showError(err);
    }
  }

  async function availableNotebooks(): Promise<Array<{ pid: string; title: string }>> {
    try {
      const tree = await notebookTree();
      return tree.notebooks
        .filter((notebook) => notebook.shared_role === 'none')
        .map((notebook) => ({ pid: notebook.pid, title: notebook.title || '未命名笔记本' }));
    } catch {
      return [];
    }
  }

  function buildTargetField(targets: Array<{ pid: string; title: string }>): { field: HTMLElement; select: HTMLSelectElement } {
    const field = el('label', { class: 'form-label' }, '目标笔记本');
    const select = el('select', { class: 'select', name: 'target_notebook_pid' }) as HTMLSelectElement;
    if (targets.length === 0) {
      select.appendChild(el('option', { value: '' }, '暂无可用笔记本'));
      select.disabled = true;
    }
    for (const target of targets) {
      select.appendChild(el('option', { value: target.pid }, target.title));
    }
    field.appendChild(select);
    return { field, select };
  }

  async function chooseTargetNotebook(): Promise<string | null> {
    const { field, select } = buildTargetField(await availableNotebooks());
    const form = el('form', { class: 'notebook-form' });
    const actions = el('div', { class: 'modal-actions' });
    const cancel = el('button', { type: 'button' }, '取消');
    const submit = el('button', { class: 'primary', type: 'submit' }, '还原');
    actions.append(cancel, submit);
    form.append(field, actions);

    return new Promise((resolve) => {
      let settled = false;
      const finish = (pid: string | null): void => {
        if (settled) return;
        settled = true;
        close();
        resolve(pid);
      };
      const close = openModal({ title: '选择还原目标', content: form, onClose: () => finish(null) });
      cancel.addEventListener('click', () => finish(null));
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (!select.value) return;
        finish(select.value);
      });
    });
  }

  /** 还原确认：原笔记本已删除的笔记需要统一指定归属笔记本 */
  async function openRestoreDialog(options: {
    title: string;
    confirmText: string;
    count: number;
    missingCount: number;
  }): Promise<string | null> {
    const content = el('div', {});
    content.appendChild(el('p', { class: 'confirm-message' }, `将 ${options.count} 项内容恢复到删除前的位置。`));
    let select: HTMLSelectElement | null = null;
    if (options.missingCount > 0) {
      content.appendChild(el('p', { class: 'confirm-message' }, `其中 ${options.missingCount} 项的原笔记本已被删除，请为它们选择归属笔记本：`));
      const field = buildTargetField(await availableNotebooks());
      select = field.select;
      content.appendChild(field.field);
    }
    const footer = el('div', { class: 'modal-actions' });
    const cancel = el('button', { type: 'button' }, '取消');
    const confirm = el('button', { class: 'primary', type: 'button' }, options.confirmText);
    if (select && select.options.length === 0) confirm.disabled = true;
    footer.append(cancel, confirm);

    return new Promise((resolve) => {
      let settled = false;
      const finish = (pid: string | null): void => {
        if (settled) return;
        settled = true;
        close();
        resolve(pid);
      };
      const close = openModal({ title: options.title, content, footer, onClose: () => finish(null) });
      cancel.addEventListener('click', () => finish(null));
      confirm.addEventListener('click', () => {
        if (select && !select.value) return;
        finish(select?.value ?? '');
      });
    });
  }

  function selectedItems(): TrashItem[] {
    return currentItems.filter((item) => selection.isSelected(itemKey(item)));
  }

  function syncSelection(): void {
    selectionCount.textContent = `已选 ${selection.size()} 项`;
    const noneSelected = selection.size() === 0;
    batchRestoreButton.disabled = noneSelected;
    batchPurgeButton.disabled = noneSelected;
    for (const row of Array.from(list.querySelectorAll<HTMLElement>('[data-trash-key]'))) {
      const picked = selection.isSelected(row.dataset.trashKey ?? '');
      row.classList.toggle('is-multi-selected', picked);
      const box = row.querySelector<HTMLInputElement>('.multi-select-checkbox');
      if (box) box.checked = picked;
    }
  }

  function setMultiSelect(on: boolean): void {
    multiSelect = on;
    selection.clear();
    document.body.classList.toggle('trash-multi-select', on);
    multiButton.setAttribute('aria-pressed', String(on));
    multiButton.classList.toggle('active', on);
    multiLabel.textContent = on ? '退出多选' : '多选';
    restoreAllButton.hidden = on;
    emptyButton.hidden = on;
    selectionBar.hidden = !on;
    void renderList();
  }

  /** 逐项调用现有还原接口；Web 端同样按项执行，避免同笔记本并发还原失败 */
  async function restoreBatch(items: TrashItem[], bulk: boolean): Promise<void> {
    const notebooks = await availableNotebooks();
    const missingCount = items.filter((item) => item.type === 'note'
      && (!item.notebook_pid || !notebooks.some((notebook) => notebook.pid === item.notebook_pid))).length;
    const targetPid = await openRestoreDialog({
      title: bulk ? '批量还原' : '全部恢复',
      confirmText: '全部还原',
      count: items.length,
      missingCount,
    });
    if (targetPid === null) return;

    const okItems: TrashItem[] = [];
    const failed: TrashItem[] = [];
    for (const item of items) {
      try {
        await trashRestore(item.type, item.pid, item.type === 'note' && targetPid ? targetPid : undefined);
        okItems.push(item);
      } catch {
        failed.push(item);
      }
    }
    if (okItems.length) {
      toast(`已还原 ${okItems.length} 项`, 'success');
      if (bulk) okItems.forEach((item) => selection.remove(itemKey(item)));
    }
    if (failed.length) toast(`有 ${failed.length} 项未能还原`, 'error');
    await renderList();
  }

  /** 全部恢复作用于整个回收站，不受当前分页与筛选影响 */
  async function restoreAll(): Promise<void> {
    try {
      const result = await trashList({ kinds: ALL_TRASH_KINDS, page: 1, pageSize: 0 });
      if (result.total === 0 || result.items.length === 0) {
        toast('回收站已经是空的', 'info');
        return;
      }
      await restoreBatch(result.items, false);
    } catch (err) {
      showError(err);
    }
  }

  async function restoreSelected(): Promise<void> {
    const items = selectedItems();
    if (items.length === 0) {
      toast('请先勾选要还原的项目', 'info');
      return;
    }
    await restoreBatch(items, true);
  }

  function confirmPurgeSelected(): void {
    const items = selectedItems();
    if (items.length === 0) {
      toast('请先勾选要彻底删除的项目', 'info');
      return;
    }
    openConfirm({
      title: '批量彻底删除',
      message: `选中的 ${items.length} 项内容将被永久删除，无法恢复。`,
      confirmText: '彻底删除',
      danger: true,
      requireAck: true,
      onConfirm: () => {
        void (async () => {
          const okItems: TrashItem[] = [];
          const failed: TrashItem[] = [];
          for (const item of items) {
            try {
              await trashPurge(item.type, item.pid);
              okItems.push(item);
            } catch {
              failed.push(item);
            }
          }
          if (okItems.length) {
            toast(`已彻底删除 ${okItems.length} 项`, 'success');
            okItems.forEach((item) => selection.remove(itemKey(item)));
          }
          if (failed.length) toast(`有 ${failed.length} 项未能彻底删除`, 'error');
          await renderList();
        })();
      },
    });
  }

  function confirmPurge(item: TrashItem): void {
    openConfirm({
      title: '彻底删除',
      message: `“${item.title || '无标题'}”将被永久删除，无法恢复。`,
      confirmText: '彻底删除',
      danger: true,
      requireAck: true,
      onConfirm: () => {
        void (async () => {
          try {
            await trashPurge(item.type, item.pid);
            await renderList();
            toast('对象已彻底删除', 'success');
          } catch (err) {
            showError(err);
          }
        })();
      },
    });
  }

  function confirmEmpty(): void {
    openConfirm({
      title: '清空回收站',
      message: '回收站内可删除的对象将被永久清除，此操作无法撤销。非空笔记本可能按服务端规则跳过。',
      confirmText: '清空回收站',
      danger: true,
      requireAck: true,
      onConfirm: () => {
        void (async () => {
          try {
            const result = await trashEmpty();
            await renderList();
            const skipped = result.notebooks_skipped > 0 ? `，跳过 ${result.notebooks_skipped} 个非空笔记本` : '';
            toast(`回收站已清空${skipped}`, 'success');
          } catch (err) {
            showError(err);
          }
        })();
      },
    });
  }

  void renderList();

  return () => {
    destroyed = true;
    document.body.classList.remove('trash-multi-select');
    window.clearTimeout(searchTimer);
  };
}

/** 回收站对象类型的中文标签 */
export function trashTypeLabel(kind: TrashKind): string {
  const labels: Record<TrashKind, string> = {
    note: '笔记',
    notebook: '笔记本',
    todo: 'Todo',
    folder: 'Todo 文件夹',
    mindmap: '思维导图',
    mindmap_folder: '导图文件夹',
  };
  return labels[kind];
}

/** 回收站对象类型的图标名 */
function trashTypeIcon(kind: TrashKind): string {
  const icons: Record<TrashKind, string> = {
    note: 'fileText',
    notebook: 'folder',
    todo: 'todo',
    folder: 'folder',
    mindmap: 'mindmap',
    mindmap_folder: 'folder',
  };
  return icons[kind];
}

/** 列表行描述：类型 + 位置/状态 */
function trashItemDesc(item: TrashItem): string {
  const label = trashTypeLabel(item.type);
  if (item.type === 'note') {
    return item.notebook_pid ? `笔记 · 原笔记本已删除` : `笔记`;
  }
  if (item.type === 'notebook') return `笔记本 · 空笔记本`;
  if (item.type === 'folder') return `Todo 文件夹 · 空文件夹`;
  if (item.type === 'mindmap_folder') return `思维导图文件夹 · 空文件夹`;
  return label;
}

