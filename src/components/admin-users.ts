// 用户管理面板：搜索/筛选、游标分页、创建、启停、角色、配额、重置密码与物理删除

import { clear, el } from '../core/dom';
import {
  adminUserCreate,
  adminUserDelete,
  adminUserResetPassword,
  adminUserUpdate,
  adminUsersList,
  type AdminActor,
  type AdminUser,
  type AdminUserRole,
  type AdminUserStatus,
} from '../ipc/admin';
import { openModal, type ModalOptions } from './modal';
import { toast } from './toast';
import {
  AdminCursorPager,
  adminTableMessage,
  confirmAdminAction,
  describeAdminError,
  formatAdminBytes,
  formatAdminDate,
  validAdminEmail,
} from './admin-ui';
import { navigate, setSession } from '../router';
import { appInit } from '../ipc/session';

interface AdminUsersOptions {
  actor: AdminActor;
  onReloginRequired: () => void;
}

export function renderAdminUsers(root: HTMLElement, options: AdminUsersOptions): () => void {
  clear(root);
  const panel = el('section', { class: 'admin-panel', 'aria-label': '用户管理' });
  const toolbar = el('form', { class: 'admin-toolbar' });
  const searchLabel = el('label', {}, '搜索邮箱或用户名');
  const search = el('input', {
    class: 'admin-grow',
    type: 'search',
    maxlength: '100',
    placeholder: '输入邮箱或用户名',
  });
  searchLabel.appendChild(search);
  const statusLabel = el('label', {}, '账号状态');
  const status = el('select');
  status.append(
    el('option', { value: '' }, '全部状态'),
    el('option', { value: 'active' }, '已启用'),
    el('option', { value: 'inactive' }, '已禁用'),
  );
  statusLabel.appendChild(status);
  const roleLabel = el('label', {}, '账号角色');
  const role = el('select');
  role.append(
    el('option', { value: '' }, '全部角色'),
    el('option', { value: 'admin' }, '管理员'),
    el('option', { value: 'user' }, '普通用户'),
  );
  roleLabel.appendChild(role);
  const queryButton = el('button', { class: 'primary', type: 'submit' }, '查询');
  const resetButton = el('button', { type: 'button' }, '重置');
  const createButton = el('button', { type: 'button' }, '创建用户');
  // 查询条件靠左、创建用户靠右（与 Web 端用户管理页一致）
  const createGroup = el('div', { class: 'admin-toolbar-btns' });
  createGroup.appendChild(createButton);
  toolbar.append(
    searchLabel,
    statusLabel,
    roleLabel,
    queryButton,
    resetButton,
    el('div', { class: 'admin-toolbar-spacer' }),
    createGroup,
  );

  const tableWrap = el('div', { class: 'admin-table-wrap' });
  const table = el('table', { class: 'admin-table' });
  const head = el('thead');
  const headRow = el('tr');
  for (const title of ['用户', '角色', '状态', '存储用量 / 配额', '最近登录', '创建时间', '操作']) {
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
    'admin.users.page-size',
  );
  panel.append(toolbar, tableWrap, pager.element);
  root.appendChild(panel);

  let cursorStack = [''];
  let currentPage = 0;
  let hasMore = false;
  let loading = false;
  let actionPending = false;
  let sequence = 0;
  let disposed = false;
  const dialogClosers = new Set<() => void>();

  function trackedModal(modalOptions: ModalOptions): () => void {
    let close: () => void;
    close = openModal({
      ...modalOptions,
      size: 'admin',
      onClose: () => {
        dialogClosers.delete(close);
        modalOptions.onClose?.();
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
    adminTableMessage(tbody, 7, '正在加载用户…');
    try {
      const result = await adminUsersList({
        search: search.value.trim(),
        status: status.value as AdminUserStatus,
        role: role.value as AdminUserRole,
        cursor: cursorStack[page] ?? '',
        limit: pager.pageSize,
      });
      if (disposed || requestSequence !== sequence) return;
      currentPage = page;
      hasMore = result.has_more && result.next_cursor.length > 0;
      cursorStack = cursorStack.slice(0, page + 1);
      if (hasMore) cursorStack[page + 1] = result.next_cursor;
      renderUsers(result.users);
      pager.update(currentPage, hasMore);
    } catch (error) {
      if (disposed || requestSequence !== sequence) return;
      adminTableMessage(tbody, 7, describeAdminError(error));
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

  function renderUsers(users: AdminUser[]): void {
    clear(tbody);
    if (users.length === 0) {
      adminTableMessage(tbody, 7, '没有符合条件的用户');
      return;
    }
    for (const user of users) {
      const row = el('tr');
      const identity = el('td');
      identity.append(
        el('div', {}, user.email),
        el('div', { class: 'muted' }, user.username),
      );
      if (user.pid === options.actor.pid) {
        identity.appendChild(el('div', { class: 'admin-self' }, '当前登录账号'));
      }
      const roleCell = el('td');
      roleCell.appendChild(
        el('span', { class: `admin-role${user.is_admin ? ' is-admin' : ''}` },
          user.is_admin ? '管理员' : '普通用户'),
      );
      const statusCell = el('td');
      statusCell.appendChild(
        el('span', { class: `admin-status${user.is_active ? ' is-active' : ' is-inactive'}` },
          user.is_active ? '启用' : '禁用'),
      );
      const quota = user.storage_quota === 0 ? '不限' : formatAdminBytes(user.storage_quota);
      const over = user.storage_quota > 0 && user.storage_used > user.storage_quota;
      const usage = el('td', { class: `admin-usage${over ? ' admin-over' : ''}` },
        `${formatAdminBytes(user.storage_used)} / ${quota}`);
      const actions = el('td');
      const actionBox = el('div', { class: 'admin-actions' });
      const isSelf = user.pid === options.actor.pid;

      const activeButton = el('button', { type: 'button' }, user.is_active ? '禁用' : '启用');
      activeButton.disabled = isSelf && user.is_active;
      if (activeButton.disabled) activeButton.title = '不能禁用当前登录的自己';
      activeButton.addEventListener('click', () => void changeActive(user));

      const roleButton = el('button', { type: 'button' }, user.is_admin ? '取消管理员' : '设为管理员');
      roleButton.disabled = isSelf && user.is_admin;
      if (roleButton.disabled) roleButton.title = '不能取消自己的管理员角色';
      roleButton.addEventListener('click', () => void changeRole(user));

      const quotaButton = el('button', { type: 'button' }, '配额');
      quotaButton.addEventListener('click', () => openQuotaDialog(user));
      const resetPasswordButton = el('button', { type: 'button' }, '重置密码');
      resetPasswordButton.addEventListener('click', () => openResetPasswordDialog(user));
      const deleteButton = el('button', { type: 'button', class: 'danger-outline' }, '删除');
      deleteButton.disabled = isSelf;
      if (isSelf) deleteButton.title = '不能删除当前登录的自己';
      deleteButton.addEventListener('click', () => openDeleteDialog(user));
      actionBox.append(activeButton, roleButton, quotaButton, resetPasswordButton, deleteButton);
      actions.appendChild(actionBox);
      row.append(
        identity,
        roleCell,
        statusCell,
        usage,
        el('td', {}, formatAdminDate(user.last_login_at)),
        el('td', {}, formatAdminDate(user.created_at)),
        actions,
      );
      tbody.appendChild(row);
    }
  }

  async function changeActive(user: AdminUser): Promise<void> {
    if (actionPending) return;
    const next = !user.is_active;
    const verb = next ? '启用' : '禁用';
    const confirmed = await confirmAdminAction({
      title: `${verb}用户`,
      message: `确定要${verb} ${user.email} 吗？${next ? '' : '禁用后该用户的全部登录会话将立即失效。'}`,
      confirmText: `确认${verb}`,
      danger: !next,
    });
    if (!confirmed || disposed) return;
    await runUpdate(user, { is_active: next }, `已${verb} ${user.email}`);
  }

  async function changeRole(user: AdminUser): Promise<void> {
    if (actionPending) return;
    const next = !user.is_admin;
    const verb = next ? '设为管理员' : '取消管理员';
    const confirmed = await confirmAdminAction({
      title: verb,
      message: `确定要将 ${user.email} ${verb}吗？系统会阻止取消末位启用管理员。`,
      confirmText: `确认${verb}`,
    });
    if (!confirmed || disposed) return;
    await runUpdate(user, { is_admin: next }, `已${verb}`);
  }

  async function runUpdate(
    user: AdminUser,
    patch: { is_active?: boolean; is_admin?: boolean; storage_quota?: number },
    success: string,
  ): Promise<void> {
    actionPending = true;
    try {
      const updated = await adminUserUpdate(user.pid, patch);
      toast(success, 'success');

      // 改到当前登录账号自己：后端权限已变，必须刷新前端会话并重渲染
      if (
        updated.pid === options.actor.pid &&
        (patch.is_admin !== undefined || patch.is_active !== undefined)
      ) {
        const fresh = await appInit();
        // 强制重建：此处原本就要求刷新会话并重渲染管理后台，与"会话是否变化"无关
        setSession(fresh, { force: true });
        if (!fresh.logged_in || !fresh.user?.is_admin) {
          navigate('/');
        }
        return;
      }

      await loadPage(currentPage);
    } catch (error) {
      toast(describeAdminError(error), 'error');
    } finally {
      actionPending = false;
    }
  }

  function dialogFooter(cancel: () => void): {
    footer: HTMLElement;
    confirm: HTMLButtonElement;
  } {
    const footer = el('div', { class: 'admin-modal-actions' });
    const cancelButton = el('button', { type: 'button' }, '取消');
    const confirm = el('button', { type: 'button', class: 'primary' }, '保存');
    cancelButton.addEventListener('click', cancel);
    footer.append(cancelButton, confirm);
    return { footer, confirm };
  }

  function openCreateDialog(): void {
    const content = el('div', { class: 'admin-dialog-form' });
    const emailLabel = el('label', {}, '邮箱');
    const email = el('input', { type: 'email', autocomplete: 'off', required: 'required' });
    emailLabel.appendChild(email);
    const usernameLabel = el('label', {}, '用户名');
    const username = el('input', { type: 'text', autocomplete: 'off', required: 'required' });
    usernameLabel.appendChild(username);
    const passwordLabel = el('label', {}, '初始密码');
    const password = el('input', {
      type: 'password',
      autocomplete: 'new-password',
      placeholder: '创建后即可使用该密码登录',
    });
    passwordLabel.appendChild(password);
    const adminLabel = el('label', { class: 'admin-check' });
    const isAdmin = el('input', { type: 'checkbox' });
    adminLabel.append(isAdmin, document.createTextNode('设为管理员'));
    const errorBox = el('p', { class: 'error', role: 'alert' });
    content.append(emailLabel, usernameLabel, passwordLabel, adminLabel, errorBox);

    let close = (): void => undefined;
    const { footer, confirm } = dialogFooter(() => close());
    confirm.textContent = '创建用户';
    close = trackedModal({ title: '创建用户', content, footer });
    confirm.addEventListener('click', () => {
      void (async () => {
        const normalizedEmail = email.value.trim();
        if (!validAdminEmail(normalizedEmail)) {
          errorBox.textContent = '请输入合法的邮箱地址';
          return;
        }
        if (!username.value.trim()) {
          errorBox.textContent = '用户名不能为空';
          return;
        }
        if (!password.value) {
          errorBox.textContent = '初始密码不能为空';
          return;
        }
        if (isAdmin.checked) {
          const confirmed = await confirmAdminAction({
            title: '创建管理员',
            message: `确定为 ${normalizedEmail} 创建具有全部后台权限的管理员账号吗？`,
            confirmText: '确认创建管理员',
          });
          if (!confirmed || disposed) return;
        }
        confirm.disabled = true;
        errorBox.textContent = '';
        try {
          await adminUserCreate({
            email: normalizedEmail,
            username: username.value.trim(),
            password: password.value,
            is_admin: isAdmin.checked,
          });
          close();
          toast(`用户 ${normalizedEmail} 已创建`, 'success');
          restart();
        } catch (error) {
          errorBox.textContent = describeAdminError(error);
          confirm.disabled = false;
        }
      })();
    });
    email.focus();
  }

  function openQuotaDialog(user: AdminUser): void {
    const content = el('div', { class: 'admin-dialog-form' });
    content.appendChild(el('p', { class: 'muted' },
      `当前已用 ${formatAdminBytes(user.storage_used)}，当前配额 ${user.storage_quota === 0 ? '不限' : formatAdminBytes(user.storage_quota)}`));
    const label = el('label', {}, '新配额（字节）');
    const input = el('input', { type: 'number', min: '0', step: '1', value: String(user.storage_quota) });
    label.appendChild(input);
    const hint = el('p', { class: 'admin-hint' }, '必须是非负安全整数；0 表示不设限。');
    const errorBox = el('p', { class: 'error', role: 'alert' });
    content.append(label, hint, errorBox);
    let close = (): void => undefined;
    const { footer, confirm } = dialogFooter(() => close());
    close = trackedModal({ title: `调整配额 - ${user.email}`, content, footer });
    confirm.addEventListener('click', () => {
      void (async () => {
        const quota = Number(input.value);
        if (!Number.isSafeInteger(quota) || quota < 0) {
          errorBox.textContent = '请输入不小于 0 的安全整数';
          return;
        }
        const confirmed = await confirmAdminAction({
          title: '调整存储配额',
          message: `确定将 ${user.email} 的存储配额改为 ${quota === 0 ? '不限' : formatAdminBytes(quota)} 吗？`,
          confirmText: '确认调整',
        });
        if (!confirmed || disposed) return;
        confirm.disabled = true;
        try {
          await adminUserUpdate(user.pid, { storage_quota: quota });
          close();
          toast('存储配额已更新', 'success');
          await loadPage(currentPage);
        } catch (error) {
          errorBox.textContent = describeAdminError(error);
          confirm.disabled = false;
        }
      })();
    });
  }

  function openResetPasswordDialog(user: AdminUser): void {
    const content = el('div', { class: 'admin-dialog-form' });
    content.appendChild(el('p', { class: 'admin-danger-note' },
      '将直接设置新密码并吊销该用户全部登录会话。若重置本人密码，需要立即重新登录。'));
    const passwordLabel = el('label', {}, '新密码');
    const password = el('input', { type: 'password', autocomplete: 'new-password' });
    passwordLabel.appendChild(password);
    const repeatLabel = el('label', {}, '再次输入新密码');
    const repeat = el('input', { type: 'password', autocomplete: 'new-password' });
    repeatLabel.appendChild(repeat);
    const errorBox = el('p', { class: 'error', role: 'alert' });
    content.append(passwordLabel, repeatLabel, errorBox);
    let close = (): void => undefined;
    const { footer, confirm } = dialogFooter(() => close());
    confirm.textContent = '保存新密码';
    close = trackedModal({ title: `重置密码 - ${user.email}`, content, footer });
    confirm.addEventListener('click', () => {
      void (async () => {
        if (!password.value) {
          errorBox.textContent = '新密码不能为空';
          return;
        }
        if (password.value !== repeat.value) {
          errorBox.textContent = '两次输入的新密码不一致';
          return;
        }
        const confirmed = await confirmAdminAction({
          title: '确认重置密码',
          message: `确定直接重置 ${user.email} 的密码并吊销其全部会话吗？`,
          confirmText: '确认重置',
        });
        if (!confirmed || disposed) return;
        confirm.disabled = true;
        try {
          const result = await adminUserResetPassword(user.pid, password.value);
          close();
          if (result.relogin_required) {
            toast('密码已重置，请使用新密码重新登录', 'success');
            options.onReloginRequired();
            return;
          }
          toast(`${user.email} 的密码已重置`, 'success');
        } catch (error) {
          errorBox.textContent = describeAdminError(error);
          confirm.disabled = false;
        }
      })();
    });
    password.focus();
  }

  function openDeleteDialog(user: AdminUser): void {
    const content = el('div', { class: 'admin-dialog-form' });
    content.appendChild(el('p', { class: 'admin-danger-note' },
      `将立即永久删除 ${user.email} 的笔记、笔记本、标签、附件、分享授权与登录会话。操作不可撤销。`));
    const label = el('label', {}, `请输入完整邮箱 ${user.email} 以确认`);
    const input = el('input', { type: 'text', autocomplete: 'off', placeholder: user.email });
    label.appendChild(input);
    const errorBox = el('p', { class: 'error', role: 'alert' });
    content.append(label, errorBox);
    let close = (): void => undefined;
    const { footer, confirm } = dialogFooter(() => close());
    confirm.textContent = '永久删除';
    confirm.className = 'danger-outline';
    confirm.disabled = true;
    close = trackedModal({ title: `物理删除用户 - ${user.email}`, content, footer, dismissible: false });
    input.addEventListener('input', () => {
      confirm.disabled = input.value.trim() !== user.email;
      errorBox.textContent = '';
    });
    confirm.addEventListener('click', () => {
      void (async () => {
        if (input.value.trim() !== user.email) {
          errorBox.textContent = '输入的邮箱与目标用户不一致';
          return;
        }
        confirm.disabled = true;
        try {
          await adminUserDelete(user.pid);
          close();
          toast(`已永久删除 ${user.email}`, 'success');
          restart();
        } catch (error) {
          errorBox.textContent = describeAdminError(error);
          confirm.disabled = false;
        }
      })();
    });
    input.focus();
  }

  toolbar.addEventListener('submit', (event) => {
    event.preventDefault();
    restart();
  });
  resetButton.addEventListener('click', () => {
    search.value = '';
    status.value = '';
    role.value = '';
    restart();
  });
  createButton.addEventListener('click', openCreateDialog);
  void loadPage(0);

  return () => {
    disposed = true;
    sequence += 1;
    for (const close of Array.from(dialogClosers)) close();
    clear(root);
  };
}
