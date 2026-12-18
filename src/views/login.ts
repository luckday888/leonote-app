// 登录视图：登录 / 注册 / 找回密码 三 Tab 切换，含图形验证码与 TOTP 双重验证
// 字段级错误内联展示；CAPTCHA_REQUIRED 时加载验证码图片；TOTP 按账号预探测展开动态码输入；不存储令牌

import type { SessionInfo } from '../ipc/session';
import { configureServer } from '../ipc/session';
import { setSession } from '../router';
import {
  login,
  register,
  forgotPassword,
  resetPassword,
  getCaptcha,
  checkServer,
  totpProbe,
  type CaptchaData,
} from '../ipc/auth';
import { errorText } from '../core/messages';
import { deviceId } from '../core/device-id';
import { el, clear } from '../core/dom';
import { setTheme } from '../core/theme';
import { openConfirm } from '../components/modal';
import { icon } from '../components/icons';

/** 表单字段标签 */
function field(label: string, input: HTMLElement): HTMLElement {
  const wrap = el('div', { class: 'field' });
  wrap.append(el('label', { class: 'field-label' }, label), input);
  return wrap;
}

/** 文本/密码输入 */
function inputEl(type: 'text' | 'email' | 'password' | 'url', placeholder: string): HTMLInputElement {
  const input = el('input', { class: 'input', type, placeholder, spellcheck: 'false' });
  input.autocomplete = 'off';
  return input;
}

/** 行内错误文案 */
function fieldError(): HTMLElement {
  return el('div', { class: 'field-error' });
}

/** 带必填标记的字段 */
function requiredField(label: string, input: HTMLElement): HTMLElement {
  const wrap = el('div', { class: 'field' });
  const labelNode = el('label', { class: 'field-label' }, label);
  labelNode.appendChild(el('span', { class: 'required', 'aria-hidden': 'true' }, '*'));
  wrap.append(labelNode, input);
  return wrap;
}

/** 密码字段：显示/隐藏按钮置于输入框内部右侧 */
function passwordField(label: string, input: HTMLInputElement): HTMLElement {
  const wrap = el('div', { class: 'field' });
  const labelNode = el('label', { class: 'field-label' }, label);
  labelNode.appendChild(el('span', { class: 'required', 'aria-hidden': 'true' }, '*'));
  const row = el('div', { class: 'input-with-trailing' });
  const toggle = el('button', {
    class: 'icon-button input-trailing-button',
    type: 'button',
    'aria-label': `显示或隐藏${label}`,
  });
  toggle.appendChild(icon('eye', 17));
  toggle.addEventListener('click', () => {
    const hidden = input.type === 'password';
    input.type = hidden ? 'text' : 'password';
    toggle.setAttribute('aria-label', hidden ? `隐藏${label}` : `显示或隐藏${label}`);
  });
  row.append(input, toggle);
  wrap.append(labelNode, row);
  return wrap;
}

/** 字段下方的辅助说明 */
function fieldHint(text: string): HTMLElement {
  return el('p', { class: 'field-hint' }, text);
}

/** 认证页视图类型：与原型路由一一对应 */
type AuthView = 'login' | 'register' | 'forgot' | 'server';

/** 渲染登录视图到 root；未配置服务器时先渲染服务器配置向导 */
export function renderLogin(root: HTMLElement, session: SessionInfo): void {
  clear(root);

  const card = el('div', { class: 'auth auth-page' });
  const main = el('main', { class: 'auth-form-pane' });
  const box = el('div', { class: 'auth-box' });
  main.append(authThemeControls(), box);
  card.append(authAside(), main);

  // 视图切换：登录 / 注册 / 找回密码 / 服务器配置各自独立成页
  const show = (view: AuthView): void => {
    clear(box);
    switch (view) {
      case 'login':
        box.append(
          authHeader('登录 Leonote', '继续整理你的笔记、Todo 与思维导图。'),
          loginForm(() => show('forgot')),
          authSwitch('还没有账号？', '创建账号', () => show('register')),
          authServerBar(session.server_url, () => show('server')),
        );
        break;
      case 'register':
        box.append(
          authHeader('注册账号', '注册将在当前连接的 Leonote 服务器上创建账号。'),
          registerForm(),
          authSwitch('已有账号？', '返回登录', () => show('login')),
          authServerBar(session.server_url, undefined),
        );
        break;
      case 'forgot':
        box.append(
          authHeader('找回密码', '提交注册邮箱。如果邮箱已注册，服务器会发送重置链接。'),
          forgotForm(() => show('login')),
          authSwitch('', '返回登录', () => show('login'), true),
        );
        break;
      case 'server':
        box.append(
          authHeader('连接你的 Leonote', '输入已部署的 Leonote 服务器地址。客户端只连接你指定的服务。'),
          renderServerSetup(root),
          authSwitch('还没有服务器？', '查看已有账号登录', () => show('login')),
        );
        break;
    }
  };

  // 服务器未配置：先展示配置向导
  show(session.server_url ? 'login' : 'server');

  root.appendChild(card);
}

/** 认证页标题区：标题 + 说明 */
function authHeader(title: string, description: string): HTMLElement {
  const header = el('div', { class: 'auth-box-header' });
  header.append(
    el('h2', {}, title),
    el('p', {}, description),
  );
  return header;
}

/** 页面底部切换链接 */
function authSwitch(
  prefix: string,
  label: string,
  onClick: () => void,
  withArrow = false,
): HTMLElement {
  const wrap = el('p', { class: 'auth-switch' });
  if (prefix) wrap.appendChild(el('span', {}, `${prefix} `));
  const link = el('button', { class: 'link-button', type: 'button' }, label);
  if (withArrow) link.prepend(icon('arrowLeft', 13));
  link.addEventListener('click', onClick);
  wrap.appendChild(link);
  return wrap;
}

/** 底部服务器信息条：显示当前地址并提供更换入口 */
function authServerBar(serverUrl: string, onChange?: () => void): HTMLElement {
  const bar = el('div', { class: 'auth-server' });
  bar.appendChild(icon('server', 14));
  bar.appendChild(el('span', { class: 'truncate' }, serverUrl || '未配置服务器'));
  if (onChange) {
    const change = el('button', { class: 'link-button', type: 'button' }, '更换');
    change.appendChild(icon('chevronRight', 12));
    change.addEventListener('click', onChange);
    bar.appendChild(change);
  }
  return bar;
}

/** 登录页品牌侧栏：只承载产品信息与卖点，不包含任何模拟操作。 */
function authAside(): HTMLElement {
  const aside = el('aside', { class: 'auth-brand-pane' });
  const brand = el('div', { class: 'auth-brand' });
  brand.appendChild(el('span', { class: 'brand-mark', 'aria-hidden': 'true' }, 'L'));
  brand.appendChild(el('span', {}, 'Leonote'));
  aside.appendChild(brand);

  const copy = el('div', { class: 'auth-brand-copy' });
  const badge = el('div', { class: 'badge' }, '自托管 · 多端同步');
  const title = el('h1', {}, '把想法留下，');
  title.appendChild(el('br', {}));
  title.appendChild(document.createTextNode('把干扰放下。'));
  const desc = el('p', {}, '你的笔记、Todo 与思维导图，都保存在自己掌握的服务器中。离线也能持续记录。');
  const features = el('ul', { class: 'auth-feature-list' });
  for (const [iconName, text] of [
    ['shield', '数据由你的私有服务器承载'],
    ['offline', '离线可读、可写，联网自动合并'],
    ['sync', 'Windows、macOS 与 Linux 同步'],
  ] as const) {
    const item = el('li');
    item.appendChild(icon(iconName, 18));
    item.appendChild(el('span', {}, text));
    features.appendChild(item);
  }
  copy.append(badge, title, desc, features);
  aside.appendChild(copy);
  aside.appendChild(el('div', { class: 'auth-brand-footer' }, 'Leonote Desktop · 安静、可靠的知识工具'));
  aside.appendChild(el('div', { class: 'auth-decoration' }));
  return aside;
}

/** 主题切换按钮：单按钮在浅色/深色之间来回切换，图标表示点击后将切换到的目标主题 */
function authThemeControls(): HTMLElement {
  const controls = el('div', { class: 'auth-theme' });
  const button = el('button', {
    class: 'icon-button',
    type: 'button',
  });
  const sync = (): void => {
    // 以当前实际生效的主题为准（偏好可能是「跟随系统」）
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const label = isDark ? '切换到浅色主题' : '切换到深色主题';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(isDark));
    clear(button);
    button.appendChild(icon(isDark ? 'sun' : 'moon', 18));
  };
  button.addEventListener('click', () => {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    setTheme(isDark ? 'light' : 'dark');
    sync();
  });
  sync();
  controls.appendChild(button);
  return controls;
}

/** 服务器配置表单（登录页内嵌，地址保存后刷新到登录表单） */
function renderServerSetup(root: HTMLElement): HTMLElement {
  const wrap = el('div', { class: 'auth-form' });

  const urlInput = inputEl('text', 'https://notes.example.com');
  urlInput.setAttribute('type', 'url');
  urlInput.setAttribute('autocomplete', 'url');
  const err = fieldError();
  const status = el('div', { class: 'status' });

  // 地址输入框带地球图标
  const urlField = el('div', { class: 'field' });
  const urlLabel = el('label', { class: 'field-label' }, '服务器地址');
  urlLabel.appendChild(el('span', { class: 'required', 'aria-hidden': 'true' }, '*'));
  const urlRow = el('div', { class: 'input-with-icon' });
  urlRow.appendChild(icon('globe', 18));
  urlRow.appendChild(urlInput);
  urlField.append(urlLabel, urlRow);

  const form = el('form', { class: 'auth-form' });
  const attempt = async (url: string, confirmClear: boolean): Promise<void> => {
    err.textContent = '';
    submitBtn.disabled = true;
    status.textContent = '正在检查服务器连通性…';
    try {
      // 先本地保存并更新 API 基址，再调 /readyz 校验。
      const session = await configureServer(url, confirmClear);
      await checkServer();
      status.textContent = '';
      renderLogin(root, session);
    } catch (ex) {
      status.textContent = '';
      const code = (ex as { code?: string }).code;
      if (!confirmClear && code === 'SERVER_CHANGE_CONFIRM_REQUIRED') {
        openConfirm({
          title: '更换服务器',
          message: '更换服务器会先把当前本地数据备份到应用数据目录的 backups/，再重置工作库；备份会保留原笔记与待同步修改。',
          confirmText: '备份并切换',
          danger: true,
          onConfirm: () => {
            void attempt(url, true);
          },
        });
        return;
      }
      err.textContent = errorText(ex as { code: string; message: string });
    } finally {
      submitBtn.disabled = false;
    }
  };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const url = urlInput.value.trim();
    if (!url) {
      err.textContent = '服务器地址不能为空';
      return;
    }
    void attempt(url, false);
  });

  form.append(
    requiredField('服务器地址', urlInput),
    fieldHint('通常不需要填写 /api/v1，客户端会自动识别。'),
    err,
    status,
  );
  const submitBtn = el('button', { type: 'submit', class: 'primary' }, '验证并继续');
  submitBtn.classList.add('button-wide');
  submitBtn.appendChild(icon('arrowRight', 17));
  form.append(submitBtn);

  // HTTPS 风险提示
  const note = el('div', { class: 'auth-security-note' });
  note.appendChild(icon('shield', 18));
  note.appendChild(el('span', {}, '正式服务器建议使用 HTTPS。HTTP 仅允许 localhost 或局域网地址，并会显示明确风险提示。'));
  wrap.appendChild(form);
  wrap.appendChild(note);
  return wrap;
}

/** 登录表单 */
function loginForm(onGoForgot: () => void): HTMLElement {
  const form = el('form', { class: 'auth-form' });

  const email = inputEl('text', '邮箱或用户名');
  email.autocomplete = 'username';
  const password = inputEl('password', '输入密码');
  password.autocomplete = 'current-password';
  const err = fieldError();

  // 验证码区（触发 CAPTCHA_REQUIRED 后展示）
  const captchaRow = el('div', { class: 'captcha-row', hidden: 'true' });
  const captchaImg = el('img', { alt: '验证码' });
  const captchaInput = inputEl('text', '验证码');
  captchaRow.append(captchaImg, captchaInput);

  // TOTP 区（账号预探测需要 2FA 或服务端返回 TOTP_REQUIRED 后展示）
  const totpRow = el('div', { class: 'field', hidden: 'true' });
  const totpInput = inputEl('text', '双重验证动态码（或恢复码）');
  totpRow.append(el('label', { class: 'field-label' }, '双重验证'), totpInput);

  let captchaData: CaptchaData | null = null;
  // 记录最后一次探测的登录标识，避免用户改账号后仍误用旧的 TOTP 展示状态
  let probedIdent = '';

  const loadCaptcha = async (): Promise<void> => {
    try {
      captchaData = await getCaptcha();
      captchaImg.src = `data:image/png;base64,${captchaData.image_base64}`;
      captchaRow.removeAttribute('hidden');
    } catch {
      // 验证码加载失败不阻断登录，提交时由服务端再报错
      captchaRow.setAttribute('hidden', 'true');
      captchaData = null;
    }
  };

  // 账号失焦时预探测是否需要 TOTP（不泄露账号存在性，仅影响是否显示输入框）
  email.addEventListener('blur', async () => {
    const ident = email.value.trim();
    if (!ident || ident === probedIdent) return;
    probedIdent = ident;
    try {
      const need = await totpProbe(ident);
      if (need) totpRow.removeAttribute('hidden');
      else totpRow.setAttribute('hidden', 'true');
    } catch {
      // 探测失败不阻断，提交时由服务端返回 TOTP_REQUIRED 兜底
    }
  });

  const submitBtn = el('button', { type: 'submit', class: 'primary' }, '登录');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    submitBtn.disabled = true;

    // 动态码与恢复码二选一：输入内容非空时按动态码优先，识别到含连字符的恢复码形态则走恢复码
    const twoFactor = totpInput.value.trim();
    const usesRecoveryCode = twoFactor.includes('-');

    const attempt = async (confirmClear: boolean): Promise<void> => {
      submitBtn.disabled = true;
      try {
        const session = await login({
          email: email.value.trim(),
          password: password.value,
          captcha_id: captchaData?.captcha_id,
          captcha_code: captchaInput.value.trim() || undefined,
          totp_code: twoFactor && !usesRecoveryCode ? twoFactor : undefined,
          recovery_code: usesRecoveryCode ? twoFactor : undefined,
          confirm_clear: confirmClear,
          // 带上本机稳定设备 ID，服务端据此把同一台设备的登录归为一条记录。
          device_id: deviceId(),
        });
        setSession(session);
      } catch (ex) {
        const e2 = ex as { code: string; message: string };
        if (e2.code === 'ACCOUNT_CHANGE_CONFIRM_REQUIRED' && !confirmClear) {
          openConfirm({
            title: '切换本地账号',
            message: '新账号与原账号不同。继续会先备份原账号的本地笔记与待同步修改到 backups/，再重置工作库；备份不会删除。',
            confirmText: '备份并登录',
            danger: true,
            onConfirm: () => void attempt(true),
          });
          return;
        }
        err.textContent = errorText(e2);
        if (e2.code === 'CAPTCHA_REQUIRED' || e2.code === 'RATE_LIMITED') {
          await loadCaptcha();
        }
        if (e2.code === 'TOTP_REQUIRED') {
          totpRow.removeAttribute('hidden');
          totpInput.focus();
        }
      } finally {
        submitBtn.disabled = false;
      }
    };
    await attempt(false);
  });

  // 底部辅助链接：忘记密码
  const footer = el('div', { class: 'auth-form-footer' });
  const forgotLink = el('button', { class: 'link-button', type: 'button' }, '忘记密码？');
  forgotLink.addEventListener('click', onGoForgot);
  footer.appendChild(forgotLink);

  submitBtn.classList.add('button-wide');
  submitBtn.appendChild(icon('arrowRight', 17));

  form.append(
    requiredField('邮箱或用户名', email),
    passwordField('密码', password),
    totpRow,
    captchaRow,
    err,
    footer,
    submitBtn,
  );
  return form;
}

/** 注册表单 */
function registerForm(): HTMLElement {
  const form = el('form', { class: 'auth-form' });

  const email = inputEl('email', 'you@example.com');
  email.autocomplete = 'email';
  const username = inputEl('text', '用于显示与登录');
  username.autocomplete = 'username';
  const password = inputEl('password', '至少 8 位，避免常见弱口令');
  password.autocomplete = 'new-password';
  const err = fieldError();

  const submitBtn = el('button', { type: 'submit', class: 'primary' }, '注册并进入工作台');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    if (password.value.length < 8) {
      err.textContent = '密码至少 8 位';
      return;
    }
    submitBtn.disabled = true;
    const attempt = async (confirmClear: boolean): Promise<void> => {
      submitBtn.disabled = true;
      try {
        const session = await register({
          email: email.value.trim(),
          username: username.value.trim(),
          password: password.value,
          confirm_clear: confirmClear,
          // 带上本机稳定设备 ID，服务端据此把同一台设备的登录归为一条记录。
          device_id: deviceId(),
        });
        setSession(session);
      } catch (ex) {
        const e2 = ex as { code: string; message: string };
        if (e2.code === 'ACCOUNT_CHANGE_CONFIRM_REQUIRED' && !confirmClear) {
          openConfirm({
            title: '切换本地账号',
            message: '继续注册并登录会先备份原账号的本地笔记与待同步修改到 backups/，再重置工作库；备份不会删除。',
            confirmText: '备份并注册',
            danger: true,
            onConfirm: () => void attempt(true),
          });
          return;
        }
        err.textContent = errorText(e2);
      } finally {
        submitBtn.disabled = false;
      }
    };
    await attempt(false);
  });

  submitBtn.classList.add('button-wide');
  submitBtn.appendChild(icon('arrowRight', 17));

  form.append(
    requiredField('邮箱', email),
    requiredField('用户名', username),
    passwordField('密码', password),
    fieldHint('密码由服务器安全存储。注册成功后自动登录，并可能要求验证邮箱。'),
    err,
    submitBtn,
  );
  return form;
}

/** 找回密码表单（两步：发重置链接 → 填令牌与新密码） */
function forgotForm(backToLogin: () => void): HTMLElement {
  const form = el('form', { class: 'auth-form' });

  const email = inputEl('email', '注册邮箱');
  email.autocomplete = 'email';
  const err = fieldError();
  const ok = el('div', { class: 'auth-inline-status', hidden: 'true' });

  // 第二步：重置令牌 + 新密码（发送链接成功后展示）
  const step2 = el('div', { hidden: 'true' });
  const token = inputEl('text', '粘贴邮件中的重置令牌');
  const newPwd = inputEl('password', '至少 8 位');
  newPwd.autocomplete = 'new-password';
  step2.append(
    field('重置令牌', token),
    passwordField('新密码', newPwd),
  );

  const submitBtn = el('button', { type: 'submit', class: 'primary' }, '发送重置链接');

  // 当前处于哪一步：false=发链接，true=交令牌
  let isStep2 = false;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    ok.textContent = '';
    submitBtn.disabled = true;
    try {
      if (!isStep2) {
        // 第一步：发送重置链接（统一文案，不泄露账号是否存在）
        await forgotPassword(email.value.trim());
        ok.textContent = '如果该邮箱已注册，重置链接已发送。链接 2 小时内有效且只能使用一次。';
        ok.removeAttribute('hidden');
        isStep2 = true;
        step2.removeAttribute('hidden');
        submitBtn.textContent = '重置密码并返回登录';
      } else {
        // 第二步：提交令牌与新密码
        if (newPwd.value.length < 8) {
          err.textContent = '新密码至少 8 位';
          return;
        }
        await resetPassword(token.value.trim(), newPwd.value);
        ok.textContent = '密码已重置，请使用新密码登录';
        // 重置完成回到登录页，重置表单状态
        isStep2 = false;
        step2.setAttribute('hidden', 'true');
        submitBtn.textContent = '发送重置链接';
        backToLogin();
      }
    } catch (ex) {
      err.textContent = errorText(ex as { code: string; message: string });
    } finally {
      submitBtn.disabled = false;
    }
  });

  submitBtn.classList.add('button-wide');
  submitBtn.appendChild(icon('mail', 17));

  form.append(
    requiredField('注册邮箱', email),
    fieldHint('无论邮箱是否存在，页面都会显示相同结果，避免泄露账号信息。'),
    step2,
    err,
    ok,
    submitBtn,
  );
  return form;
}
