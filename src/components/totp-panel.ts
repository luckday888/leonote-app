// 双重验证面板：账号设置页内联展示的五态流程（未启用 / 绑定中 / 恢复码 / 已启用 / 关闭确认）。
// 结构与交互对齐 Web 端 totp-settings.js，但全程内联渲染、不使用弹出框；
// 配色沿用客户端既有色板（--accent / --success / --danger 等 token），不引入 Web 端的白蓝系。

import { clear, el } from '../core/dom';
import { icon } from './icons';
import { drawQRCode } from './qr';
import { toast } from './toast';
import { totpConfirm, totpDisable, totpEnable, totpStatus, type TotpStatus } from '../ipc/auth';
import type { ClientError } from '../ipc/client';

export interface TotpPanelOptions {
  /** 启用成功后需要重新登录 */
  onSessionInvalid(): void;
  /** 出错回调（沿用宿主的错误展示） */
  onError(error: ClientError): void;
  /** 面板宿主元素 */
  host: HTMLElement;
}

/** 面板内错误：紧贴出错字段展示，可被读屏聚焦 */
function inlineError(message: string): HTMLParagraphElement {
  const box = el('p', { class: 'totp-field-error', role: 'alert' });
  box.textContent = message;
  return box;
}

/** 复制文本到剪贴板；失败时回退到选区复制 */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = el('textarea', { style: 'position:fixed;left:-9999px;top:0' });
    area.value = text;
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

/**
 * 创建双重验证面板并挂载到宿主元素。
 * 返回 reload 方法，供外部在需要时刷新当前状态。
 */
export function createTotpPanel(options: TotpPanelOptions): { reload: () => void } {
  const { host, onError, onSessionInvalid } = options;
  let destroyed = false;
  let busy = false;

  const showError = (error: unknown, fallback: string): void => {
    const clientError = error as Partial<ClientError>;
    onError({
      code: clientError?.code ?? 'TOTP_FAILED',
      message: clientError?.message ?? fallback,
    } as ClientError);
  };

  /** 提示条：对应 Web 端的 alert（success / warning / danger 三种语气） */
  const alertBox = (tone: 'success' | 'warning' | 'danger', title: string, description: string): HTMLElement => {
    const box = el('div', { class: `totp-alert totp-alert-${tone}`, role: 'status' });
    if (tone === 'success') {
      const iconBox = el('span', { class: 'totp-alert-icon', 'aria-hidden': 'true' });
      iconBox.appendChild(icon('shield', 22));
      const text = el('div', { class: 'totp-alert-text' });
      text.append(
        el('strong', { class: 'totp-alert-title' }, title),
        el('span', { class: 'totp-alert-desc' }, description),
      );
      box.append(iconBox, text);
      return box;
    }
    box.append(
      el('strong', { class: 'totp-alert-title' }, title),
      el('span', { class: 'totp-alert-desc' }, description),
    );
    return box;
  };

  /** 操作按钮：带图标，忙碌时禁用并显示进行中文案 */
  const actionButton = (
    label: string,
    busyLabel: string,
    iconName: string,
    onClick: () => Promise<void>,
    variant: 'p' | 'g' | 'd' | 'df' = 'p',
  ): HTMLButtonElement => {
    const button = el('button', { class: `btn btn-${variant} totp-btn`, type: 'button' });
    const iconBox = el('span', { class: 'totp-btn-icon', 'aria-hidden': 'true' });
    iconBox.appendChild(icon(iconName, 15));
    const labelEl = el('span', {}, label);
    button.append(iconBox, labelEl);
    button.addEventListener('click', () => {
      if (busy || button.disabled) return;
      busy = true;
      button.disabled = true;
      labelEl.textContent = busyLabel;
      void onClick().finally(() => {
        busy = false;
        if (!destroyed) {
          button.disabled = false;
          labelEl.textContent = label;
        }
      });
    });
    return button;
  };

  /** 未启用态：图标 + 标题 + 说明 + 「开始设置」 */
  const renderDisabled = (status: TotpStatus | null): void => {
    clear(host);
    const intro = el('div', { class: 'totp-intro' });
    const iconBox = el('span', { class: 'totp-intro-icon', 'aria-hidden': 'true' });
    iconBox.appendChild(icon('shield', 28));
    const text = el('div', { class: 'totp-intro-text' });
    text.append(
      el('strong', { class: 'totp-intro-title' }, '为账号增加第二层保护'),
      el('span', { class: 'totp-intro-desc' }, '登录时除了密码，还需输入验证器生成的 6 位动态码。'),
    );
    intro.append(iconBox, text);
    host.appendChild(intro);
    if (status?.configured) {
      host.appendChild(alertBox('warning', '上次绑定尚未确认', '可重新生成二维码继续。'));
    }
    const actions = el('div', { class: 'totp-actions' });
    actions.appendChild(actionButton('开始设置', '正在生成二维码…', 'qrCode', async () => {
      const setup = await totpEnable();
      renderSetup(setup.secret, setup.otpauth_uri);
    }));
    host.appendChild(actions);
  };

  /** 绑定态：居中竖排，两步走 */
  const renderSetup = (secret: string, otpauthUri: string): void => {
    clear(host);
    const flow = el('div', { class: 'totp-flow' });

    // 第 1 步：扫码或手动输入密钥
    const step1 = el('p', { class: 'totp-step-text' }, '1. 使用验证器扫描二维码');
    const canvas = el('canvas', { class: 'totp-qr', 'aria-label': '双重验证绑定二维码' });
    const qrError = inlineError('');
    qrError.hidden = true;
    const secretBox = el('div', { class: 'totp-secret-box' });
    const secretHint = el('p', { class: 'totp-muted' }, '无法扫码时，手动输入此密钥：');
    const secretRow = el('div', { class: 'totp-secret-row' });
    const secretCode = el('code', { class: 'totp-secret-code' }, secret);
    const copySecret = el('button', {
      class: 'totp-copy-btn',
      type: 'button',
      'aria-label': '复制密钥',
      title: '复制密钥',
    });
    const copyIcon = el('span', { 'aria-hidden': 'true' });
    copyIcon.appendChild(icon('copy', 15));
    copySecret.appendChild(copyIcon);
    copySecret.addEventListener('click', () => {
      void copyText(secret).then((ok) => {
        toast(ok ? '已复制' : '复制失败，请手动选中', ok ? 'success' : 'error');
      });
    });
    secretRow.append(secretCode, copySecret);
    secretBox.append(secretHint, secretRow);

    // 第 2 步：输入动态码完成绑定
    const step2 = el('p', { class: 'totp-step-text totp-step-text-gap' }, '2. 输入验证器显示的动态码完成绑定');
    const code = el('input', {
      class: 'inp totp-code-input',
      type: 'text',
      placeholder: '输入 6 位动态码',
      autocomplete: 'one-time-code',
      inputmode: 'numeric',
      maxlength: '6',
      'aria-label': '6 位动态验证码',
    });
    const codeError = inlineError('');
    codeError.hidden = true;
    code.setAttribute('aria-describedby', 'totp-code-error');
    codeError.id = 'totp-code-error';
    const codeActions = el('div', { class: 'totp-actions totp-actions-center' });
    const confirmButton = actionButton('确认启用', '正在校验…', 'check', async () => {
      const value = code.value.replace(/\s/g, '');
      if (!/^\d{6}$/.test(value)) {
        codeError.textContent = '请输入 6 位数字动态码';
        codeError.hidden = false;
        code.setAttribute('aria-invalid', 'true');
        code.focus();
        return;
      }
      codeError.hidden = true;
      code.removeAttribute('aria-invalid');
      const result = await totpConfirm(value);
      renderRecovery(result.recovery_codes, result.relogin_required);
    });
    const cancelButton = actionButton('取消', '正在返回…', 'close', async () => {
      renderDisabled(null);
    }, 'g');
    codeActions.append(confirmButton, cancelButton);

    flow.append(
      step1, canvas, secretBox, qrError,
      step2, code, codeError, codeActions,
    );
    host.appendChild(flow);

    try {
      drawQRCode(canvas, otpauthUri);
    } catch (error) {
      qrError.textContent = '二维码生成失败，请改用手动输入密钥';
      qrError.hidden = false;
      showError(error, '二维码生成失败');
    }
    code.focus();
  };

  /** 恢复码态：警告条 + 2 列网格 + 复制/完成 */
  const renderRecovery = (codes: string[], reloginRequired: boolean): void => {
    clear(host);
    host.appendChild(alertBox(
      'warning',
      '请立即保存恢复码。',
      '每个恢复码只能使用一次，关闭后无法再次查看。',
    ));
    const grid = el('div', { class: 'totp-recovery-grid' });
    for (const code of codes) grid.appendChild(el('code', { class: 'totp-recovery-code' }, code));
    const actions = el('div', { class: 'totp-actions totp-actions-center' });
    const copyButton = actionButton('复制恢复码', '正在复制…', 'copy', async () => {
      const ok = await copyText(codes.join('\n'));
      toast(ok ? '恢复码已复制' : '复制失败，请手动抄写', ok ? 'success' : 'error');
    }, 'g');
    const doneButton = actionButton(
      reloginRequired ? '保存完成，返回登录' : '完成',
      '正在完成…',
      'check',
      async () => {
        if (reloginRequired) onSessionInvalid();
        else await load();
      },
    );
    actions.append(copyButton, doneButton);
    host.append(grid, actions);
  };

  /** 已启用态：成功提示条 + 关闭入口 */
  const renderEnabled = (status: TotpStatus): void => {
    clear(host);
    host.appendChild(alertBox(
      'success',
      '双重验证已启用',
      `剩余 ${status.recovery_remaining} 个未使用恢复码。如需关闭，请先验证当前密码或验证器动态码。`,
    ));
    const actions = el('div', { class: 'totp-actions' });
    actions.appendChild(actionButton('关闭双重验证', '正在校验…', 'close', async () => {
      renderDisable();
    }, 'd'));
    host.appendChild(actions);
  };

  /** 关闭确认态：内联确认块（不是弹出框） */
  const renderDisable = (): void => {
    clear(host);
    host.appendChild(alertBox(
      'danger',
      '关闭双重验证',
      '关闭后，登录将不再要求动态验证码，全部恢复码也会立即失效。',
    ));
    const password = el('input', {
      class: 'inp',
      type: 'password',
      placeholder: '当前密码',
      autocomplete: 'current-password',
      'aria-label': '当前密码',
    });
    const code = el('input', {
      class: 'inp totp-code-input',
      type: 'text',
      placeholder: '或输入 6 位动态码',
      autocomplete: 'one-time-code',
      inputmode: 'numeric',
      maxlength: '6',
      'aria-label': '6 位动态验证码',
    });
    const formError = inlineError('');
    formError.hidden = true;
    const fields = el('div', { class: 'totp-fields' });
    fields.append(password, code, formError);
    const actions = el('div', { class: 'totp-actions' });
    const confirmButton = actionButton('确认关闭', '正在关闭…', 'close', async () => {
      const passwordValue = password.value.trim();
      const codeValue = code.value.replace(/\s/g, '');
      if (!passwordValue && !codeValue) {
        formError.textContent = '请输入当前密码或动态验证码';
        formError.hidden = false;
        password.focus();
        return;
      }
      formError.hidden = true;
      await totpDisable({
        password: passwordValue || undefined,
        totp_code: codeValue || undefined,
      });
      toast('双重验证已关闭', 'success');
      await load();
    }, 'df');
    const backButton = actionButton('返回', '正在返回…', 'undo', async () => {
      await load();
    }, 'g');
    actions.append(confirmButton, backButton);
    host.append(fields, actions);
    password.focus();
  };

  const load = async (): Promise<void> => {
    try {
      const status = await totpStatus();
      if (destroyed) return;
      if (status.enabled) renderEnabled(status);
      else renderDisabled(status);
    } catch (error) {
      if (destroyed) return;
      clear(host);
      host.appendChild(alertBox('danger', '双重验证加载失败', '请稍后重试。'));
      const actions = el('div', { class: 'totp-actions' });
      actions.appendChild(actionButton('重新加载', '正在重试…', 'sync', async () => {
        await load();
      }));
      host.appendChild(actions);
      showError(error, '双重验证加载失败');
    }
  };

  void load();

  return {
    reload: () => {
      void load();
    },
  };
}
