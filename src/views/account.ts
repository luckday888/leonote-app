// 账号设置：资料、邮箱换绑（两步）、密码、双重验证、设备与物理注销
// UI 与 docs/设计文档/客户端重设计原型/redesign-account.html 一致：
// 个人资料（资料卡/基本信息/邮箱两步/注销） + 安全（密码/双重验证/设备）

import { clear, el } from '../core/dom';
import { openConfirm } from '../components/modal';
import { toast } from '../components/toast';
import { drawQRCode } from '../components/qr';
import { createAppShell, sharedUserMenuItems } from '../components/app-shell';
import { createSettingsNav } from '../components/settings-nav';
import { icon } from '../components/icons';
import { navigate } from '../router';
import {
  accountProfile,
  accountUpdateUsername,
  accountUploadAvatar,
  accountClearAvatar,
  accountChangePassword,
  accountResendVerification,
  accountChangeEmail,
  accountConfirmEmailChange,
  accountDevices,
  accountRevokeDevice,
  accountLogoutAll,
  accountDelete,
  type AccountProfile,
  type AccountActionResult,
  type DeviceInfo,
} from '../ipc/account';
import { totpStatus, totpEnable, totpConfirm, totpDisable, type TotpStatus } from '../ipc/auth';
import type { ClientError } from '../ipc/client';

export interface AccountViewOptions {
  onBack(): void;
  onSessionInvalid(deleted: boolean): void;
  onProfileUpdated(profile: AccountProfile): void;
  onError(error: unknown): void;
}

/** 账号页分组：个人资料 / 安全，与偏好页一样拆分为独立左栏入口 */
export type AccountSection = 'profile' | 'security';

export function renderAccount(
  root: HTMLElement,
  options: AccountViewOptions,
  section: AccountSection = 'profile',
): () => void {
  clear(root);
  let destroyed = false;
  let resendTimer: number | undefined;
  let profile: AccountProfile | null = null;
  const isSecurity = section === 'security';

  const page = el('div', { class: 'settings-page account-page' });
  const errorBox = el('p', { class: 'error settings-error', role: 'alert' });

  const shell = createAppShell({
    active: 'account',
    title: isSecurity ? '安全' : '个人资料',
    subtitle: isSecurity ? '密码 · 双重验证 · 设备' : '资料 · 邮箱 · 注销',
    nav: createSettingsNav(isSecurity ? 'account-security' : 'account-profile'),
    mainClass: 'app-main-subtle',
    onNavigate: (path) => navigate(path),
    userMenuItems: sharedUserMenuItems(),
  });
  const container = el('div', { class: 'page-container' });
  container.append(errorBox);
  shell.main.appendChild(container);
  page.appendChild(shell.element);
  root.appendChild(page);

  const showError = (error: unknown): void => {
    const client = error as ClientError;
    errorBox.textContent = client?.message || '操作失败，请稍后重试';
    options.onError(error);
  };
  const clearError = (): void => {
    errorBox.textContent = '';
  };
  const sessionInvalid = (result: AccountActionResult): void => {
    if (!destroyed && result.relogin_required) options.onSessionInvalid(result.deleted);
  };

  // 页头
  const heading = el('div', { class: 'page-heading' });
  const headingText = el('div', { class: 'page-heading-text' });
  headingText.append(
    el('h2', {}, isSecurity ? '安全' : '个人资料'),
    el('p', {}, isSecurity
      ? '管理登录密码、双重验证与登录设备'
      : '管理你的个人资料、邮箱与账号数据'),
  );
  heading.appendChild(headingText);
  heading.appendChild(el('span', { class: 'badge badge-green' }, '账号正常'));
  container.appendChild(heading);

  // ===== 个人资料分组 =====
  const profileCard = el('div', { class: 'profile-card' });
  const basicGroup = settingGroup('基本信息', 'user');
  const emailGroup = settingGroup('邮箱管理', 'mail');
  const dangerGroup = settingGroup('永久注销账号', 'alert', true);

  // ===== 安全分组 =====
  const passwordGroup = settingGroup('登录密码', 'lock');
  const totpGroup = settingGroup('双重验证', 'shield');
  const deviceGroup = settingGroup('登录设备', 'monitor');

  if (isSecurity) {
    container.append(passwordGroup.element, totpGroup.element, deviceGroup.element);
  } else {
    container.append(profileCard, basicGroup.element, emailGroup.element, dangerGroup.element);
  }

  async function loadProfile(): Promise<void> {
    try {
      profile = await accountProfile();
      if (destroyed) return;
      renderProfile();
      renderEmail();
      options.onProfileUpdated(profile);
    } catch (error) {
      if (!destroyed) showError(error);
    }
  }

  function renderProfile(): void {
    if (!profile) return;
    clear(profileCard);
    clear(basicGroup.body);

    // 资料卡：头像 + 信息 + 存储用量
    const avatarWrap = el('div', { class: 'profile-avatar-wrap' });
    const avatar = el('div', { class: 'profile-avatar' });
    if (profile.avatar_url) {
      avatar.appendChild(el('img', { src: profile.avatar_url, alt: '当前头像' }));
    } else {
      avatar.textContent = profile.username.trim().charAt(0).toUpperCase() || 'L';
    }
    avatarWrap.appendChild(avatar);
    const avatarEdit = el('button', { class: 'profile-avatar-edit', title: '更换头像', type: 'button' });
    avatarEdit.appendChild(icon('edit', 14));
    avatarWrap.appendChild(avatarEdit);

    const info = el('div', { class: 'profile-info' });
    const nameRow = el('div', { class: 'profile-name' });
    nameRow.appendChild(document.createTextNode(profile.username));
    if (profile.is_admin) nameRow.appendChild(el('span', { class: 'badge badge-blue' }, '管理员'));
    info.appendChild(nameRow);
    info.appendChild(el('div', { class: 'profile-email' }, profile.email));
    info.appendChild(el('div', { class: 'profile-meta' }, `邮箱${profile.email_verified ? '已验证' : '未验证'}`));

    const quota = el('div', { class: 'profile-quota' });
    const pct = profile.storage_quota > 0
      ? Math.min(100, Math.round((profile.storage_used / profile.storage_quota) * 100)) : 0;
    quota.append(
      el('div', { class: 'profile-quota-label' }, '存储用量'),
      el('div', { class: 'profile-quota-value' },
        `${formatBytes(profile.storage_used)} / ${profile.storage_quota > 0 ? formatBytes(profile.storage_quota) : '不限'}`),
      (() => { const bar = el('div', { class: 'profile-quota-bar' }); bar.appendChild(el('span', { style: `width:${pct}%` })); return bar; })(),
      el('div', { class: 'profile-quota-pct' }, `已使用 ${pct}%`),
    );
    profileCard.append(avatarWrap, info, quota);

    // 基本信息：昵称 + 头像
    const nameInput = input('text', '输入昵称', profile.username);
    const saveName = el('button', { class: 'btn btn-p', type: 'button' }, '保存');
    saveName.addEventListener('click', () => void run(saveName, async () => {
      profile = await accountUpdateUsername(nameInput.value);
      renderProfile();
      options.onProfileUpdated(profile);
      toast('昵称已更新', 'success');
    }));

    const fileInput = el('input', { type: 'file', accept: 'image/jpeg,image/png,image/gif,image/webp' });
    fileInput.style.display = 'none';
    // 原生 file input 按钮是英文，改用中文「选择文件」按钮 + 文件名显示
    const chooseBtn = el('button', { class: 'btn btn-sm', type: 'button' }, '选择文件');
    const fileName = el('span', { class: 'file-name' }, '未选择文件');
    chooseBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
      fileName.textContent = fileInput.files?.[0]?.name || '未选择文件';
    });
    // 保留文件选择的输入框外框，仅把内部文字中文化
    const fileField = el('div', { class: 'file-field' });
    fileField.append(chooseBtn, fileName, fileInput);
    const uploadBtn = el('button', { class: 'btn', type: 'button' }, '上传');
    uploadBtn.addEventListener('click', () => {
      const selected = fileInput.files?.[0];
      if (!selected) {
        toast('请先选择头像图片', 'error');
        return;
      }
      void run(uploadBtn, async () => {
        profile = await accountUploadAvatar(selected);
        renderProfile();
        options.onProfileUpdated(profile);
        toast('头像已更新', 'success');
      });
    });
    const clearAvatarBtn = el('button', { class: 'btn btn-g', type: 'button' }, '移除');
    clearAvatarBtn.disabled = !profile.avatar_url;
    clearAvatarBtn.addEventListener('click', () => void run(clearAvatarBtn, async () => {
      profile = await accountClearAvatar();
      renderProfile();
      options.onProfileUpdated(profile);
    }));
    avatarEdit.addEventListener('click', () => fileInput.click());

    basicGroup.body.append(
      fieldRow('昵称', inline(nameInput, saveName)),
      fieldRow(withTip('头像', '支持 JPG、PNG、GIF、WebP，建议 200×200 以上'), inline(fileField, uploadBtn, clearAvatarBtn)),
    );
  }

  // 邮箱管理：两步换绑流程（步骤条 + 第二步常驻）
  function renderEmail(): void {
    if (!profile) return;
    clear(emailGroup.body);

    // 当前邮箱状态；未验证时在状态条右侧提供「重发验证邮件」
    const banner = el('div', { class: `email-banner ${profile.email_verified ? 'ok' : 'warn'}` });
    banner.appendChild(icon(profile.email_verified ? 'check' : 'alert', 16));
    banner.appendChild(el('span', {},
      profile.email_verified ? `已验证：${profile.email}` : `邮箱尚未验证：${profile.email}`));
    if (!profile.email_verified) {
      const resend = el('button', { class: 'btn btn-sm', type: 'button' }, '重发验证邮件');
      resend.addEventListener('click', () => void run(resend, async () => {
        await accountResendVerification();
        toast('验证邮件已发送', 'success');
        startResendCountdown(resend, 60);
      }));
      banner.appendChild(resend);
    }
    emailGroup.body.appendChild(banner);

    const pending = Boolean(profile.pending_email);

    // 步骤条：步骤1 申请（pending 时已完成），步骤2 邮件确认（pending 时待完成高亮）
    const steps = el('div', { class: 'steps' });
    const step1 = el('div', { class: `step ${pending ? 'done' : 'active'}` });
    step1.append(
      el('span', { class: 'step-num' }, pending ? '✓' : '1'),
      (() => { const t = el('div'); t.append(el('div', { class: 'step-title' }, '提交换绑申请'), el('div', { class: 'step-sub' }, '新邮箱 + 当前密码')); return t; })(),
    );
    const step2 = el('div', { class: `step ${pending ? 'pending' : ''}` });
    step2.append(
      el('span', { class: 'step-num' }, '2'),
      (() => { const t = el('div'); t.append(el('div', { class: 'step-title' }, '邮件确认'), el('div', { class: 'step-sub' }, '输入确认令牌完成换绑')); return t; })(),
    );
    steps.append(step1, el('div', { class: 'step-line' }), step2);
    emailGroup.body.appendChild(steps);

    // 步骤 1：提交换绑申请
    const card1 = el('div', { class: 'step-card', style: 'margin-bottom:4px' });
    card1.appendChild(el('div', { class: 'step-card-head' }, '步骤 1 · 提交换绑申请'));
    const newEmail = input('email', '输入新邮箱地址');
    const password = input('password', '输入当前密码以确认身份');
    const submit = el('button', { class: 'btn btn-p', type: 'button' }, '发送换绑确认邮件');
    submit.addEventListener('click', () => void run(submit, async () => {
      if (!newEmail.value.trim() || !password.value) {
        errorBox.textContent = '请输入新邮箱和当前密码';
        return;
      }
      await accountChangeEmail(newEmail.value.trim(), password.value);
      password.value = '';
      toast('确认邮件已发送，请完成步骤 2 的邮件确认', 'success');
      await loadProfile();
    }));
    card1.append(
      fieldRow('新邮箱', newEmail),
      fieldRow('当前密码', password),
      (() => { const box = el('div', { style: 'margin-top:14px' }); box.appendChild(submit); return box; })(),
      el('p', { class: 'hint', style: 'margin-top:8px' }, '发送后新邮箱尚未生效，还需完成下方步骤 2 的邮件确认。'),
    );
    emailGroup.body.appendChild(card1);

    // 步骤 2：邮件确认（常驻可见；pending 时高亮待完成）
    const card2 = el('div', { class: `step-card${pending ? ' todo' : ''}` });
    const head2 = el('div', { class: 'step-card-head' }, '步骤 2 · 输入邮件确认令牌');
    if (pending) head2.appendChild(el('span', { class: 'step-tag' }, '待完成'));
    card2.appendChild(head2);
    card2.appendChild(el('p', { class: 'hint' },
      pending
        ? `确认邮件已发送至 ${profile.pending_email}。请查收邮件，输入其中的确认令牌完成换绑。`
        : '提交步骤 1 后，确认邮件会发送到新邮箱。请在此输入邮件中的确认令牌完成换绑。'));
    const token = input('text', '输入邮件中的确认令牌');
    const confirm = el('button', { class: 'btn btn-p', type: 'button' }, '确认换绑');
    confirm.addEventListener('click', () => void run(confirm, async () => {
      if (!token.value.trim()) {
        errorBox.textContent = '请输入邮件中的确认令牌';
        return;
      }
      const result = await accountConfirmEmailChange(token.value.trim());
      sessionInvalid(result);
      toast('邮箱换绑已确认', 'success');
      await loadProfile();
    }));
    card2.appendChild(inline(token, confirm));
    emailGroup.body.appendChild(card2);
  }

  function startResendCountdown(button: HTMLButtonElement, seconds: number): void {
    window.clearInterval(resendTimer);
    let remaining = seconds;
    button.disabled = true;
    button.textContent = `重新发送（${remaining}s）`;
    resendTimer = window.setInterval(() => {
      remaining -= 1;
      if (destroyed || remaining <= 0) {
        window.clearInterval(resendTimer);
        if (!destroyed) {
          button.disabled = false;
          button.textContent = '重发验证邮件';
        }
        return;
      }
      button.textContent = `重新发送（${remaining}s）`;
    }, 1000);
  }

  // 登录密码
  const oldPassword = input('password', '输入当前密码');
  const newPassword = input('password', '至少 8 位');
  const repeatPassword = input('password', '再次输入新密码');
  const changePassword = el('button', { class: 'btn btn-p', type: 'button' }, '修改密码');
  changePassword.addEventListener('click', () => {
    if (!oldPassword.value || !newPassword.value) {
      errorBox.textContent = '请输入当前密码和新密码';
      return;
    }
    if (newPassword.value !== repeatPassword.value) {
      errorBox.textContent = '两次输入的新密码不一致';
      return;
    }
    void run(changePassword, async () => {
      const result = await accountChangePassword(oldPassword.value, newPassword.value);
      sessionInvalid(result);
    });
  });
  passwordGroup.body.append(
    el('p', { class: 'hint' }, '修改密码后，所有设备都需要重新登录'),
    fieldRow('当前密码', oldPassword),
    fieldRow('新密码', newPassword),
    fieldRow('确认新密码', repeatPassword),
    fieldRow('', changePassword),
  );

  async function loadTotp(): Promise<void> {
    try {
      const status = await totpStatus();
      if (!destroyed) renderTotp(status);
    } catch (error) {
      if (!destroyed) showError(error);
    }
  }

  function renderTotp(status: TotpStatus): void {
    clear(totpGroup.body);
    totpGroup.badge.hidden = false;
    totpGroup.badge.textContent = status.enabled ? '已启用' : '未启用';
    if (status.enabled) {
      totpGroup.body.appendChild(el('p', { class: 'hint' },
        `双重验证已启用，剩余 ${status.recovery_remaining} 个恢复码。`));
      const password = input('password', '当前密码（二选一）');
      const code = input('text', '或 6 位动态码');
      const disable = el('button', { class: 'btn btn-d', type: 'button' }, '关闭双重验证');
      disable.addEventListener('click', () => void run(disable, async () => {
        await totpDisable({ password: password.value || undefined, totp_code: code.value.trim() || undefined });
        toast('双重验证已关闭', 'success');
        await loadTotp();
      }));
      totpGroup.body.append(
        fieldRow('当前密码', password),
        fieldRow('动态码', code),
        fieldRow('', disable),
      );
      return;
    }
    if (status.configured) {
      totpGroup.body.appendChild(el('p', { class: 'hint' }, '上次绑定尚未确认，可重新生成二维码。'));
    }
    totpGroup.body.appendChild(el('p', { class: 'hint' },
      '启用后，登录时除密码外还需输入验证器生成的 6 位动态码，大幅提升账号安全性。'));
    const begin = el('button', { class: 'btn btn-p', type: 'button' }, '设置双重验证');
    begin.addEventListener('click', () => void run(begin, async () => {
      const setup = await totpEnable();
      renderTotpSetup(setup.secret, setup.otpauth_uri);
    }));
    totpGroup.body.appendChild(begin);
  }

  function renderTotpSetup(secret: string, otpauthUri: string): void {
    clear(totpGroup.body);
    const canvas = el('canvas', { class: 'totp-qr' });
    const code = input('text', '输入验证器中的 6 位动态码');
    code.inputMode = 'numeric';
    code.maxLength = 6;
    const confirm = el('button', { class: 'btn btn-p', type: 'button' }, '确认启用');
    const copy = el('button', { class: 'btn', type: 'button' }, '复制密钥');
    copy.addEventListener('click', () => void navigator.clipboard.writeText(secret)
      .then(() => toast('密钥已复制', 'success'))
      .catch(showError));
    // 取消：退出二维码绑定流程，回到双重验证初始状态
    const cancel = el('button', { class: 'btn', type: 'button' }, '取消');
    cancel.addEventListener('click', () => { void loadTotp(); });
    confirm.addEventListener('click', () => {
      if (!/^\d{6}$/.test(code.value.trim())) {
        errorBox.textContent = '请输入 6 位数字动态码';
        return;
      }
      void run(confirm, async () => {
        const result = await totpConfirm(code.value.trim());
        renderRecoveryCodes(result.recovery_codes, result.relogin_required);
      });
    });
    totpGroup.body.append(
      el('p', { class: 'hint' }, '1. 使用验证器扫描二维码，或手动输入密钥'),
      canvas,
      (() => { const row = el('div', { class: 'totp-secret' }); row.append(el('code', {}, secret), copy); return row; })(),
      el('p', { class: 'hint' }, '2. 输入动态码完成绑定'),
      fieldRow('动态码', inline(code, confirm, cancel)),
    );
    try {
      drawQRCode(canvas, otpauthUri);
    } catch (error) {
      showError(error);
    }
  }

  function renderRecoveryCodes(codes: string[], reloginRequired: boolean): void {
    clear(totpGroup.body);
    const warning = el('p', { class: 'danger-notice' },
      '恢复码只显示这一次。每个恢复码只能使用一次，请立即保存。');
    const grid = el('div', { class: 'totp-recovery-grid' });
    for (const code of codes) grid.appendChild(el('code', {}, code));
    const copy = el('button', { class: 'btn', type: 'button' }, '复制全部恢复码');
    copy.addEventListener('click', () => void navigator.clipboard.writeText(codes.join('\n'))
      .then(() => toast('恢复码已复制', 'success'))
      .catch(showError));
    const done = el('button', { class: 'btn btn-p', type: 'button' },
      reloginRequired ? '保存完成，重新登录' : '保存完成');
    done.addEventListener('click', () => {
      if (reloginRequired) options.onSessionInvalid(false);
      else void loadTotp();
    });
    totpGroup.body.append(warning, grid, copy, done);
  }

  async function loadDevices(): Promise<void> {
    try {
      const devices = await accountDevices();
      if (!destroyed) renderDevices(devices);
    } catch (error) {
      if (!destroyed) showError(error);
    }
  }

  function renderDevices(devices: DeviceInfo[]): void {
    clear(deviceGroup.body);
    deviceGroup.badge.hidden = false;
    const list = el('div', { class: 'dev-list' });
    // 后端返回含已吊销设备（active=false），列表应只展示仍有效的设备
    const activeDevices = devices.filter((device) => device.active);
    deviceGroup.badge.textContent = `${activeDevices.length} 台设备`;
    for (const device of activeDevices) {
      const row = el('article', { class: `dev-row${device.current ? ' cur' : ''}` });
      const iconBox = el('span', { class: 'dev-icon' });
      iconBox.appendChild(icon('monitor', 20));
      const info = el('div', { class: 'dev-info' });
      const nameRow = el('div', { class: 'dev-name' });
      nameRow.appendChild(document.createTextNode(device.device_name || '未知设备'));
      if (device.current) nameRow.appendChild(el('span', { class: 'badge badge-green' }, '当前设备'));
      info.appendChild(nameRow);
      info.appendChild(el('div', { class: 'dev-meta' },
        `${device.ip || '未知 IP'} · ${formatTime(device.last_used_at)}`));
      info.appendChild(el('div', { class: 'dev-ua' }, device.user_agent || '未知客户端'));
      row.append(iconBox, info);
      if (!device.current) {
        const revoke = el('button', { class: 'btn btn-d btn-sm', type: 'button' }, '吊销');
        revoke.addEventListener('click', () => openConfirm({
          title: '吊销设备',
          message: `确定吊销"${device.device_name || device.device_id}"的登录令牌吗？`,
          confirmText: '吊销设备',
          danger: true,
          onConfirm: () => void (async () => {
            try {
              const result = await accountRevokeDevice(device.device_id, device.current);
              if (result.relogin_required) sessionInvalid(result);
              else await loadDevices();
            } catch (error) {
              showError(error);
            }
          })(),
        }));
        row.appendChild(revoke);
      }
      list.appendChild(row);
    }
    if (activeDevices.length === 0) list.appendChild(el('p', { class: 'hint' }, '暂无有效设备'));
    deviceGroup.body.appendChild(list);
    const logoutAll = el('button', { class: 'btn btn-d', type: 'button' }, '退出全部设备');
    logoutAll.addEventListener('click', () => openConfirm({
      title: '退出全部设备',
      message: '将吊销当前账号所有设备的登录令牌，离线笔记会保留。',
      confirmText: '全部退出',
      danger: true,
      onConfirm: () => void (async () => {
        try {
          sessionInvalid(await accountLogoutAll());
        } catch (error) {
          showError(error);
        }
      })(),
    }));
    deviceGroup.body.appendChild(logoutAll);
  }

  // 危险操作：注销账号
  const deletePassword = input('password', '输入当前密码');
  const deleteConfirmation = input('text', '输入"注销账号"以确认');
  const deleteButton = el('button', { class: 'btn btn-df', type: 'button' }, '永久注销账号');
  deleteButton.addEventListener('click', () => {
    if (!deletePassword.value || deleteConfirmation.value !== '注销账号') {
      errorBox.textContent = '请输入当前密码和"注销账号"确认文字';
      return;
    }
    openConfirm({
      title: '永久物理删除账号',
      message: '账号、全部笔记、附件和分享将立即物理删除，无法恢复。此操作不是移入回收站。',
      confirmText: '永久删除全部数据',
      danger: true,
      onConfirm: () => void (async () => {
        try {
          const result = await accountDelete(deletePassword.value, deleteConfirmation.value);
          sessionInvalid(result);
        } catch (error) {
          showError(error);
        }
      })(),
    });
  });
  dangerGroup.body.append(
    el('p', { class: 'danger-notice' },
      '注销会立即物理删除账号及全部数据（笔记、附件、标签、Todo、导图、分享），无法恢复。此操作不是移入回收站。'),
    fieldRow('当前密码', deletePassword),
    fieldRow(withTip('确认文字', '请输入「注销账号」四个字以确认此不可逆操作'), deleteConfirmation),
    fieldRow('', deleteButton),
  );

  async function run(button: HTMLButtonElement, action: () => Promise<void>): Promise<void> {
    if (destroyed || button.disabled) return;
    button.disabled = true;
    clearError();
    try {
      await action();
    } catch (error) {
      if (!destroyed) showError(error);
    } finally {
      if (!destroyed) button.disabled = false;
    }
  }

  // 按分组加载对应数据
  if (isSecurity) {
    void loadTotp();
    void loadDevices();
  } else {
    void loadProfile();
  }

  return () => {
    destroyed = true;
    window.clearInterval(resendTimer);
  };
}

// 设置分组（与原型 adm-group/adm-fields 一致）
function settingGroup(title: string, iconName: string, danger = false): { element: HTMLElement; body: HTMLElement; badge: HTMLElement } {
  const group = el('section', { class: `adm-group${danger ? ' danger' : ''}` });
  const head = el('div', { class: 'adm-group-head' });
  const iconBox = el('span', { class: 'adm-group-icon' });
  iconBox.appendChild(icon(iconName, 15));
  head.appendChild(iconBox);
  head.appendChild(el('h3', {}, title));
  // 标题右侧状态角标（如「未启用」「N 台设备」），默认隐藏，由各分组按状态填充
  const badge = el('span', { class: 'badge badge-gray' });
  badge.hidden = true;
  head.appendChild(badge);
  group.appendChild(head);
  const body = el('div', { class: 'adm-fields' });
  group.appendChild(body);
  return { element: group, body, badge };
}

// 字段行：标签左 + 控件右；label 支持 HTML（含 ? 提示）
function fieldRow(label: string | HTMLElement, ...controls: HTMLElement[]): HTMLElement {
  const row = el('div', { class: 'adm-field' });
  const labelEl = el('label', { class: 'adm-field-label' });
  if (typeof label === 'string') labelEl.textContent = label;
  else labelEl.appendChild(label);
  row.appendChild(labelEl);
  const ctrl = el('div', { class: 'adm-field-ctrl' });
  for (const c of controls) ctrl.appendChild(c);
  row.appendChild(ctrl);
  return row;
}

// 带 ? 悬浮提示的标签文本
function withTip(text: string, tip: string): HTMLElement {
  const wrap = el('span', {});
  wrap.appendChild(document.createTextNode(text));
  const tipEl = el('span', { class: 'adm-tip', tabindex: '0', role: 'button', 'aria-label': '查看说明' });
  tipEl.appendChild(icon('help', 13));
  tipEl.appendChild(el('span', { class: 'adm-tip-pop' }, tip));
  wrap.appendChild(tipEl);
  return wrap;
}

function inline(...controls: HTMLElement[]): HTMLElement {
  const row = el('div', { class: 'frow-inline' });
  for (const c of controls) row.appendChild(c);
  return row;
}

function input(type: string, placeholder: string, value = ''): HTMLInputElement {
  const field = el('input', { class: 'inp', type, placeholder });
  field.value = value;
  return field;
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)));
  return `${(value / (1024 ** index)).toFixed(index > 1 ? 1 : 0)} ${units[index]}`;
}

function formatTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '时间未知' : date.toLocaleString('zh-CN', { hour12: false });
}
