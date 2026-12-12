// 跨属主标签面板：全站标签搜索/筛选、游标分页、重命名与单个/批量删除

import { clear, el } from '../core/dom';
import {
  adminTagCreate,
  adminTagRename,
  adminTagsDelete,
  adminTagsList,
  type AdminTag,
} from '../ipc/admin';
import { openModal, type ModalOptions } from './modal';
import { toast } from './toast';
import {
  AdminCursorPager,
  adminTableMessage,
  confirmAdminAction,
  describeAdminError,
  formatAdminDate,
} from './admin-ui';

export function renderAdminTags(root: HTMLElement): () => void {
  clear(root);
  const panel = el('section', { class: 'admin-panel', 'aria-label': '跨属主标签管理' });
  const toolbar = el('form', { class: 'admin-toolbar' });
  const searchLabel = el('label', {}, '搜索标签名');
  const search = el('input', { class: 'admin-grow', type: 'search', maxlength: '100', placeholder: '标签名模糊搜索' });
  searchLabel.appendChild(search);
  const userLabel = el('label', {}, '所属用户 PID');
  const userPid = el('input', { type: 'text', placeholder: '用户 public_id' });
  userLabel.appendChild(userPid);
  const query = el('button', { type: 'submit', class: 'primary' }, '查询');
  const reset = el('button', { type: 'button' }, '重置');
  // 查询与重置同组并排；右侧放「新增标签」（与 Web 端 tagsPane 工具栏一致）
  const queryGroup = el('div', { class: 'admin-toolbar-btns' });
  queryGroup.append(query, reset);
  const spacer = el('div', { class: 'admin-toolbar-spacer' });
  const addBtn = el('button', { type: 'button', class: 'primary' }, '新增标签');
  addBtn.addEventListener('click', openCreateDialog);
  toolbar.append(searchLabel, userLabel, queryGroup, spacer, addBtn);

  const selectionBar = el('div', { class: 'admin-selection', hidden: 'hidden' });
  selectionBar.hidden = true;
  const selectionText = el('span', { class: 'muted' }, '已选 0 个标签');
  const bulkDelete = el('button', { type: 'button', class: 'danger-outline' }, '批量删除');
  const clearSelection = el('button', { type: 'button' }, '取消选择');
  selectionBar.append(selectionText, bulkDelete, clearSelection);

  const tableWrap = el('div', { class: 'admin-table-wrap' });
  const table = el('table', { class: 'admin-table' });
  const head = el('thead');
  const headRow = el('tr');
  const checkAll = el('input', { type: 'checkbox', 'aria-label': '全选本页标签' });
  headRow.appendChild(el('th', { scope: 'col' }));
  headRow.firstElementChild?.appendChild(checkAll);
  for (const title of ['标签名', '所属用户', '使用次数', '创建时间', '操作']) {
    headRow.appendChild(el('th', { scope: 'col' }, title));
  }
  head.appendChild(headRow);
  const tbody = el('tbody');
  table.append(head, tbody);
  tableWrap.appendChild(table);
  const pager = new AdminCursorPager(
    (page) => void loadPage(page),
    () => {
      cursorStack = [''];
      currentPage = 0;
      void loadPage(0);
    },
    'admin.tags.page-size',
  );
  panel.append(toolbar, selectionBar, tableWrap, pager.element);
  root.appendChild(panel);

  let cursorStack = [''];
  let currentPage = 0;
  let hasMore = false;
  let loading = false;
  let sequence = 0;
  let disposed = false;
  let currentTags: AdminTag[] = [];
  const selected = new Set<string>();
  const rowChecks = new Map<string, HTMLInputElement>();
  const dialogClosers = new Set<() => void>();

  function trackedModal(options: ModalOptions): () => void {
    let close: () => void;
    close = openModal({
      ...options,
      size: 'admin',
      onClose: () => {
        dialogClosers.delete(close);
        options.onClose?.();
      },
    });
    dialogClosers.add(close);
    return close;
  }

  async function loadPage(page: number): Promise<void> {
    if (loading || disposed || page < 0 || (page > 0 && !cursorStack[page])) return;
    loading = true;
    const requestSequence = ++sequence;
    pager.update(page, hasMore, true);
    adminTableMessage(tbody, 6, '正在加载标签…');
    try {
      const result = await adminTagsList({
        search: search.value.trim(),
        user_pid: userPid.value.trim(),
        cursor: cursorStack[page] ?? '',
        limit: pager.pageSize,
      });
      if (disposed || requestSequence !== sequence) return;
      currentPage = page;
      hasMore = result.has_more && result.next_cursor.length > 0;
      cursorStack = cursorStack.slice(0, page + 1);
      if (hasMore) cursorStack[page + 1] = result.next_cursor;
      selected.clear();
      renderTags(result.tags);
      pager.update(currentPage, hasMore);
    } catch (error) {
      if (disposed || requestSequence !== sequence) return;
      adminTableMessage(tbody, 6, describeAdminError(error));
      pager.update(currentPage, hasMore);
      toast(describeAdminError(error), 'error');
    } finally {
      if (requestSequence === sequence) loading = false;
    }
  }

  function restart(): void {
    cursorStack = [''];
    currentPage = 0;
    hasMore = false;
    loading = false;
    sequence += 1;
    void loadPage(0);
  }

  function renderTags(tags: AdminTag[]): void {
    clear(tbody);
    currentTags = tags;
    rowChecks.clear();
    if (tags.length === 0) {
      adminTableMessage(tbody, 6, '没有符合条件的标签');
      syncSelection();
      return;
    }
    for (const tag of tags) {
      const row = el('tr');
      const checkCell = el('td');
      const check = el('input', { type: 'checkbox', 'aria-label': `选择标签 ${tag.name}` });
      check.addEventListener('change', () => {
        if (check.checked) selected.add(tag.pid);
        else selected.delete(tag.pid);
        syncSelection();
      });
      rowChecks.set(tag.pid, check);
      checkCell.appendChild(check);
      const owner = el('td');
      owner.append(
        el('div', {}, tag.user_email || '—'),
        el('div', { class: 'muted' }, `${tag.username || '—'} · ${tag.user_pid}`),
      );
      const actions = el('td');
      const actionBox = el('div', { class: 'admin-actions' });
      const rename = el('button', { type: 'button' }, '重命名');
      rename.addEventListener('click', () => openRenameDialog(tag));
      const remove = el('button', { type: 'button', class: 'danger-outline' }, '删除');
      remove.addEventListener('click', () => void deleteTags([tag.pid], `标签“${tag.name}”`));
      actionBox.append(rename, remove);
      actions.appendChild(actionBox);
      row.append(
        checkCell,
        (() => { const td = el('td'); td.appendChild(el('span', { class: 'admin-chip' }, tag.name)); return td; })(),
        owner,
        el('td', {}, String(tag.usage_count)),
        el('td', {}, formatAdminDate(tag.created_at)),
        actions,
      );
      tbody.appendChild(row);
    }
    syncSelection();
  }

  function syncSelection(): void {
    for (const [pid, check] of rowChecks) check.checked = selected.has(pid);
    const currentPids = currentTags.map((tag) => tag.pid);
    const checkedOnPage = currentPids.filter((pid) => selected.has(pid)).length;
    checkAll.checked = currentPids.length > 0 && checkedOnPage === currentPids.length;
    checkAll.indeterminate = checkedOnPage > 0 && checkedOnPage < currentPids.length;
    checkAll.disabled = currentPids.length === 0;
    selectionText.textContent = `已选 ${selected.size} 个标签`;
    selectionBar.hidden = selected.size === 0;
  }

  function openCreateDialog(): void {
    const content = el('div', { class: 'admin-dialog-form' });
    const userLabel = el('label', {}, '所属用户 PID');
    const userInput = el('input', { type: 'text', placeholder: '用户 public_id', autocomplete: 'off' });
    userLabel.appendChild(userInput);
    const nameLabel = el('label', {}, '标签名');
    const nameInput = el('input', { type: 'text', maxlength: '64', placeholder: '标签名' });
    nameLabel.appendChild(nameInput);
    const errorBox = el('p', { class: 'error', role: 'alert' });
    content.append(userLabel, nameLabel, errorBox);
    const footer = el('div', { class: 'admin-modal-actions' });
    const cancel = el('button', { type: 'button' }, '取消');
    const create = el('button', { type: 'button', class: 'primary' }, '创建');
    footer.append(cancel, create);
    const close = trackedModal({ title: '新增标签', content, footer });
    cancel.addEventListener('click', close);
    create.addEventListener('click', () => {
      void (async () => {
        const userPid = userInput.value.trim();
        const name = nameInput.value.trim();
        if (!userPid) {
          errorBox.textContent = '请输入所属用户 PID';
          return;
        }
        if (Array.from(name).length === 0 || Array.from(name).length > 64) {
          errorBox.textContent = '标签名长度必须在 1 到 64 个字符之间';
          return;
        }
        create.disabled = true;
        try {
          await adminTagCreate(userPid, name);
          close();
          toast('标签已创建', 'success');
          restart();
        } catch (error) {
          errorBox.textContent = describeAdminError(error);
          create.disabled = false;
        }
      })();
    });
    userInput.focus();
  }

  function openRenameDialog(tag: AdminTag): void {
    const content = el('div', { class: 'admin-dialog-form' });
    content.appendChild(el('p', { class: 'muted' }, `所属用户：${tag.user_email}（${tag.user_pid}）`));
    const label = el('label', {}, '新标签名');
    const input = el('input', { type: 'text', maxlength: '64', value: tag.name });
    label.appendChild(input);
    const errorBox = el('p', { class: 'error', role: 'alert' });
    content.append(label, errorBox);
    const footer = el('div', { class: 'admin-modal-actions' });
    const cancel = el('button', { type: 'button' }, '取消');
    const save = el('button', { type: 'button', class: 'primary' }, '保存');
    footer.append(cancel, save);
    const close = trackedModal({ title: '重命名跨属主标签', content, footer });
    cancel.addEventListener('click', close);
    save.addEventListener('click', () => {
      void (async () => {
        const name = input.value.trim();
        if (Array.from(name).length === 0 || Array.from(name).length > 64) {
          errorBox.textContent = '标签名长度必须在 1 到 64 个字符之间';
          return;
        }
        const confirmed = await confirmAdminAction({
          title: '确认重命名标签',
          message: `确定将 ${tag.user_email} 的标签“${tag.name}”改为“${name}”吗？`,
          confirmText: '确认重命名',
          danger: false,
        });
        if (!confirmed || disposed) return;
        save.disabled = true;
        try {
          await adminTagRename(tag.pid, name);
          close();
          toast('标签已重命名', 'success');
          await loadPage(currentPage);
        } catch (error) {
          errorBox.textContent = describeAdminError(error);
          save.disabled = false;
        }
      })();
    });
    input.focus();
    input.select();
  }

  async function deleteTags(pids: string[], target: string): Promise<void> {
    const confirmed = await confirmAdminAction({
      title: pids.length > 1 ? '批量删除标签' : '删除标签',
      message: `确定永久删除${target}吗？标签将从所有关联笔记上移除，操作不可恢复。`,
      confirmText: `确认删除 ${pids.length} 个标签`,
    });
    if (!confirmed || disposed) return;
    bulkDelete.disabled = true;
    try {
      const result = await adminTagsDelete(pids);
      toast(`已删除 ${result.deleted} 个标签`, 'success');
      selected.clear();
      await loadPage(currentPage);
    } catch (error) {
      toast(describeAdminError(error), 'error');
    } finally {
      bulkDelete.disabled = false;
    }
  }

  checkAll.addEventListener('change', () => {
    for (const tag of currentTags) {
      if (checkAll.checked) selected.add(tag.pid);
      else selected.delete(tag.pid);
    }
    syncSelection();
  });
  clearSelection.addEventListener('click', () => {
    selected.clear();
    syncSelection();
  });
  bulkDelete.addEventListener('click', () => {
    if (selected.size > 0) void deleteTags(Array.from(selected), `选中的 ${selected.size} 个标签`);
  });
  toolbar.addEventListener('submit', (event) => {
    event.preventDefault();
    restart();
  });
  reset.addEventListener('click', () => {
    search.value = '';
    userPid.value = '';
    restart();
  });
  void loadPage(0);

  return () => {
    disposed = true;
    sequence += 1;
    for (const close of Array.from(dialogClosers)) close();
    clear(root);
  };
}
