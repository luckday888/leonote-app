// 分享对话框：链接分享与指定成员授权，结构对齐 Web 端 le-modal-share

import { el, clear } from '../core/dom';
import {
  sharesList,
  shareCreate,
  shareRevoke,
  shareUpdate,
  supportsUserGrant,
  type CreateShareInput,
  type Share,
  type SharePermission,
  type ShareTargetType,
} from '../ipc/shares';
import { openModal, openConfirm } from './modal';
import { icon } from './icons';
import { createDateTimePicker } from './date-time-picker';

export interface ShareDialogOptions {
  targetType: ShareTargetType;
  targetPid: string;
  targetTitle: string;
  shares: Share[];
  onCreate(input: CreateShareInput): Promise<Share>;
  onUpdate(input: { pid: string; permission?: SharePermission; expiresAt?: string; password?: string }): Promise<Share>;
  onRevoke(pid: string): Promise<void>;
  onError(error: unknown): void;
}

const TARGET_LABELS: Record<ShareTargetType, string> = {
  note: '笔记',
  notebook: '笔记本',
  mindmap: '思维导图',
  mindmap_folder: '导图文件夹',
  todo: 'Todo 事项',
  todo_folder: 'Todo 文件夹',
};

/** 打开分享管理对话框 */
export function openShareDialog(options: ShareDialogOptions): () => void {
  let shares = [...options.shares];
  let latestUrl: string | null = null;
  const label = TARGET_LABELS[options.targetType];
  const content = el('div', { class: 'share-dialog' });
  const footer = el('div', { class: 'modal-actions' });
  const done = el('button', { class: 'primary' }, '完成');
  footer.appendChild(done);
  const close = openModal({
    title: `分享${label}`,
    titleIcon: 'share',
    content,
    footer,
    size: 'share',
  });
  done.addEventListener('click', close);

  const create = async (input: CreateShareInput): Promise<void> => {
    try {
      const created = await options.onCreate(input);
      shares = [created, ...shares.filter((item) => item.pid !== created.pid)];
      latestUrl = created.url ?? latestUrl;
      render();
    } catch (err) {
      options.onError(err);
    }
  };

  const render = (): void => {
    clear(content);
    const target = el('div', { class: 'share-target' });
    target.append(icon('fileText', 16), el('span', { class: 'share-target-name' }, options.targetTitle || `未命名${label}`));
    content.appendChild(target);
    const active = shares.filter((item) => item.status === 'active' || item.status === '');
    const link = active.find((item) => item.share_type === 'link');
    content.appendChild(renderLink(link));
    if (supportsUserGrant(options.targetType)) {
      content.appendChild(el('div', { class: 'divider' }));
      content.appendChild(renderGrants(active.filter((item) => item.share_type === 'user')));
    }
  };

  const renderLink = (link: Share | undefined): HTMLElement => {
    const section = el('section', { class: 'share-section-card' });
    const head = el('div', { class: 'share-section-head' });
    const title = el('span', { class: 'share-section-title' });
    title.append(icon('link', 16), el('span', {}, '链接分享'));
    head.appendChild(title);
    section.appendChild(head);
    section.appendChild(el('p', { class: 'share-hint' }, `任何拥有链接的人可只读访问该${label}；重新生成将立即吊销旧链接。`));

    const pwdCheck = el('input', { type: 'checkbox' });
    pwdCheck.checked = !!link?.password_protected;
    const password = el('input', {
      class: 'input',
      type: 'password',
      placeholder: link?.password_protected ? '留空保持原密码不变' : '访问密码',
      'aria-label': '访问密码',
    });
    const syncPwd = (): void => { password.disabled = !pwdCheck.checked; };
    pwdCheck.addEventListener('change', syncPwd);
    syncPwd();
    const expiryPicker = createDateTimePicker({
      value: link?.expires_at ?? null,
      label: '过期时间',
      onChange: () => undefined,
    });
    const settings = el('div', { class: 'share-settings' });
    const pwdRow = el('label', { class: 'share-switch-row' });
    pwdRow.append(pwdCheck, el('span', {}, '启用访问密码'), password);
    const expiryRow = el('label', { class: 'share-expiry-row' });
    expiryRow.append(el('span', { class: 'share-field-label' }, '过期时间'), expiryPicker.element);
    settings.append(pwdRow, expiryRow);
    section.appendChild(settings);

    const expiresAt = (): string | undefined => fromLocalInput(expiryPicker.value());
    const passwordValue = (): string | undefined => (pwdCheck.checked ? password.value : undefined);

    if (link) {
      const status = el('div', { class: 'share-status' });
      status.append(
        el('span', { class: 'badge badge-accent' }, '链接已开启'),
        el('span', { class: `badge${link.password_protected ? ' badge-warning' : ''}` }, link.password_protected ? '需要访问密码' : '无密码'),
        el('span', { class: 'badge' }, formatExpiry(link.expires_at)),
      );
      section.appendChild(status);

      const urlRow = el('div', { class: 'share-url-row' });
      const urlInput = el('input', { class: 'input share-url', type: 'text', readonly: 'true' });
      urlInput.value = latestUrl ?? '';
      const copy = el('button', { class: 'button-secondary' }, '复制链接');
      copy.disabled = !latestUrl;
      copy.addEventListener('click', () => {
        if (latestUrl) void navigator.clipboard.writeText(latestUrl);
      });
      urlRow.append(urlInput, copy);
      section.appendChild(urlRow);

      const actions = el('div', { class: 'share-actions' });
      const regenerate = el('button', { class: 'button-secondary' }, '重新生成链接');
      regenerate.addEventListener('click', () => {
        void create({
          targetType: options.targetType,
          targetPid: options.targetPid,
          shareType: 'link',
          password: passwordValue(),
          expiresAt: expiresAt(),
        });
      });
      const save = el('button', { class: 'button-secondary' }, '保存设置');
      save.addEventListener('click', () => {
        void options.onUpdate({
          pid: link.pid,
          expiresAt: expiresAt() ?? '',
          password: pwdCheck.checked ? password.value : '',
        }).then(render).catch(options.onError);
      });
      const revoke = el('button', { class: 'danger-outline' }, '吊销链接');
      revoke.addEventListener('click', () => confirmRevoke(link.pid));
      actions.append(regenerate, save, revoke);
      section.appendChild(actions);
      return section;
    }

    const actions = el('div', { class: 'share-actions' });
    const createButton = el('button', { class: 'primary' }, '开启链接分享');
    createButton.addEventListener('click', () => {
      createButton.disabled = true;
      createButton.textContent = '创建中…';
      void create({
        targetType: options.targetType,
        targetPid: options.targetPid,
        shareType: 'link',
        password: passwordValue(),
        expiresAt: expiresAt(),
      }).finally(() => {
        if (!createButton.isConnected) return;
        createButton.disabled = false;
        createButton.textContent = '开启链接分享';
      });
    });
    actions.appendChild(createButton);
    section.appendChild(actions);
    return section;
  };

  const renderGrants = (members: Share[]): HTMLElement => {
    const section = el('section', { class: 'share-section-card' });
    const head = el('div', { class: 'share-section-head' });
    const title = el('span', { class: 'share-section-title' });
    title.append(icon('users', 16), el('span', {}, '指定成员'));
    head.appendChild(title);
    section.appendChild(head);
    section.appendChild(el(
      'p',
      { class: 'share-hint' },
      options.targetType === 'notebook'
        ? '按邮箱授权给已注册用户；笔记本授权对其内全部笔记实时继承。'
        : '按邮箱授权给已注册用户（仅笔记与笔记本支持成员授权）。',
    ));

    const email = el('input', {
      class: 'input',
      type: 'email',
      placeholder: '被授权人邮箱，如 bob@example.com',
      'aria-label': '被授权人邮箱',
    });
    const permission = el('select', { class: 'select', 'aria-label': '权限' });
    permission.append(
      el('option', { value: 'read' }, '只读'),
      el('option', { value: 'write' }, '可编辑'),
    );
    const grantFields = el('div', { class: 'share-grant-fields' });
    grantFields.append(email, permission);
    const add = el('button', { class: 'primary' }, '添加');
    add.addEventListener('click', () => {
      add.disabled = true;
      add.textContent = '添加中…';
      void create({
        targetType: options.targetType,
        targetPid: options.targetPid,
        shareType: 'user',
        toEmail: email.value.trim(),
        permission: permission.value as SharePermission,
      }).finally(() => {
        email.value = '';
        if (!add.isConnected) return;
        add.disabled = false;
        add.textContent = '添加';
      });
    });
    const grantForm = el('div', { class: 'share-grant-form' });
    grantForm.append(grantFields, add);
    section.appendChild(grantForm);

    const list = el('div', { class: 'share-members' });
    if (!members.length) {
      list.appendChild(el('p', { class: 'share-empty' }, '暂未授权给任何成员'));
    }
    for (const member of members) {
      const row = el('div', { class: 'share-member' });
      const main = el('div', { class: 'share-member-main' });
      main.append(
        el('span', { class: 'share-avatar' }, (member.to_email ?? '?').trim().charAt(0).toUpperCase() || '?'),
        el('span', { class: 'share-member-email' }, member.to_email ?? ''),
      );
      const side = el('div', { class: 'share-member-side' });
      side.append(
        el('span', { class: `badge${member.permission === 'write' ? ' badge-accent' : ''}` }, member.permission === 'write' ? '可编辑' : '只读'),
      );
      const remove = el('button', { class: 'button-ghost' }, '移除');
      remove.addEventListener('click', () => confirmRevoke(member.pid));
      side.appendChild(remove);
      row.append(main, side);
      list.appendChild(row);
    }
    section.appendChild(list);
    return section;
  };

  const confirmRevoke = (pid: string): void => {
    openConfirm({
      title: '吊销分享',
      message: '吊销后，对应链接或成员授权将立即失效。',
      confirmText: '吊销',
      danger: true,
      onConfirm: () => {
        void options.onRevoke(pid).then(() => {
          shares = shares.filter((item) => item.pid !== pid);
          latestUrl = null;
          render();
        }).catch(options.onError);
      },
    });
  };

  render();
  return close;
}

function fromLocalInput(value: string): string | undefined {
  return value ? new Date(value).toISOString() : undefined;
}

function formatExpiry(value?: string | null): string {
  if (!value) return '长期有效';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '长期有效';
  return `到期 ${date.toLocaleString('zh-CN', { hour12: false })}`;
}

/** 拉取目标的既有分享并打开分享对话框；各视图共用此入口。 */
export function openShareForTarget(
  targetType: ShareTargetType,
  targetPid: string,
  targetTitle: string,
  onError: (error: unknown) => void,
): void {
  // 分享属于服务端权威功能，但列表失败不应阻断弹窗打开。
  // 先尝试拉取既有分享；失败时以空列表打开，创建/更新操作仍可用并由自身反馈错误。
  void (async () => {
    let shares: Awaited<ReturnType<typeof sharesList>> = [];
    try {
      shares = await sharesList();
    } catch {
      // 列表暂时不可用，不阻断弹窗
    }
    openShareDialog({
      targetType,
      targetPid,
      targetTitle,
      shares: shares.filter(
        (share) => share.target_type === targetType && share.target_pid === targetPid,
      ),
      onCreate: (input) => shareCreate(input),
      onUpdate: (input) => shareUpdate(input),
      onRevoke: async (pid) => {
        await shareRevoke(pid);
      },
      onError,
    });
  })();
}
