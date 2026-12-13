// 桌面行为设置：关闭到托盘、开机自启、全局快捷键与检查更新

import { el, clear } from '../core/dom';
import { openModal } from './modal';
import { toast } from './toast';
import {
  desktopGetSettings,
  desktopSetCloseToTray,
  desktopSetAutostart,
  desktopSetGlobalShortcut,
  desktopSetGlobalShortcutEnabled,
  desktopCheckUpdates,
  desktopInstallUpdate,
  desktopErrorText,
  type DesktopSettings,
  type UpdateInfo,
} from '../ipc/desktop';

export async function openDesktopSettings(): Promise<void> {
  let settings = await desktopGetSettings();
  const form = el('div', { class: 'settings-form desktop-settings' });
  const closeTray = checkbox('关闭窗口时最小化到托盘', settings.close_to_tray);
  const autostart = checkbox('开机自动启动（默认关闭）', settings.autostart);
  const shortcutEnabled = checkbox('启用全局快速新建快捷键', settings.global_shortcut_enabled);
  const shortcutLabel = el('label', { class: 'form-label' }, '全局快速新建快捷键');
  const shortcut = el('input', {
    class: 'input',
    type: 'text',
    placeholder: 'CommandOrControl+Shift+L',
    spellcheck: 'false',
  });
  shortcut.value = settings.global_shortcut;
  shortcut.disabled = !settings.global_shortcut_enabled;
  shortcutLabel.appendChild(shortcut);
  const hint = el('p', { class: 'muted' },
    '使用 + 连接修饰键，例如 CommandOrControl+Shift+L；修改立即生效。');

  // 更新区：检查结果直接显示在弹窗内，有新版本时可一键安装，不跳转网页
  const updateStatus = el('div', { class: 'desktop-update-status' });
  const updates = el('button', { type: 'button', class: 'button button-secondary' }, '检查更新');
  const updatePanel = el('div', { class: 'desktop-update-panel' });
  updatePanel.append(updateStatus, updates);
  updates.addEventListener('click', () => {
    void checkForUpdates();
  });
  form.append(closeTray.label, autostart.label, shortcutEnabled.label, shortcutLabel, hint, updatePanel);

  closeTray.input.addEventListener('change', () => {
    void save(() => desktopSetCloseToTray(closeTray.input.checked), (next) => {
      settings = next;
    });
  });
  autostart.input.addEventListener('change', () => {
    void save(() => desktopSetAutostart(autostart.input.checked), (next) => {
      settings = next;
    });
  });
  shortcutEnabled.input.addEventListener('change', () => {
    void save(() => desktopSetGlobalShortcutEnabled(shortcutEnabled.input.checked), (next) => {
      settings = next;
      shortcutEnabled.input.checked = next.global_shortcut_enabled;
      shortcut.disabled = !next.global_shortcut_enabled;
    });
  });
  shortcut.addEventListener('change', () => {
    void save(() => desktopSetGlobalShortcut(shortcut.value.trim()), (next) => {
      settings = next;
      shortcut.value = next.global_shortcut;
    });
  });

  openModal({ title: '桌面设置', content: form });

  /** 检查更新：结果显示在弹窗内 */
  async function checkForUpdates(): Promise<void> {
    updates.disabled = true;
    updates.textContent = '检查中…';
    clear(updateStatus);
    try {
      renderUpdateResult(await desktopCheckUpdates());
    } catch (error) {
      const message = desktopErrorText(error, '检查更新失败');
      updateStatus.append(el('p', { class: 'desktop-update-error' }, message));
      toast(message, 'error');
    } finally {
      updates.disabled = false;
      updates.textContent = '检查更新';
    }
  }

  /** 渲染检查结果：无更新给结论，有更新给版本号、更新说明与安装入口 */
  function renderUpdateResult(info: UpdateInfo): void {
    clear(updateStatus);
    if (!info.has_update) {
      updateStatus.append(el('p', { class: 'desktop-update-latest' },
        `当前已是最新版本（${info.current_version}）`));
      return;
    }
    updateStatus.append(el('p', { class: 'desktop-update-new' },
      `发现新版本 ${info.latest_version}（当前 ${info.current_version}）`));
    const notes = info.notes.trim();
    if (notes) {
      updateStatus.append(el('p', { class: 'muted desktop-update-notes' }, notes));
    }
    if (!info.download_url) {
      updateStatus.append(el('p', { class: 'muted' }, '当前平台暂无可用安装包。'));
      return;
    }
    const install = el('button', { type: 'button', class: 'button button-primary' }, '立即安装');
    install.addEventListener('click', () => {
      void installUpdate(install);
    });
    updateStatus.append(install);
  }

  /** 一键安装：下载安装包 → 替换本机程序文件 → 重启应用 */
  async function installUpdate(button: HTMLButtonElement): Promise<void> {
    button.disabled = true;
    button.textContent = '正在下载并安装…';
    try {
      const result = await desktopInstallUpdate();
      button.textContent = '正在重启…';
      toast(result.message, 'success');
    } catch (error) {
      toast(desktopErrorText(error, '安装更新失败'), 'error');
      button.disabled = false;
      button.textContent = '立即安装';
    }
  }
}

async function save(
  operation: () => Promise<DesktopSettings>,
  applied: (settings: DesktopSettings) => void,
): Promise<void> {
  try {
    applied(await operation());
    toast('桌面设置已保存', 'success');
  } catch (error) {
    showError(error);
  }
}

function checkbox(text: string, checked: boolean): { label: HTMLElement; input: HTMLInputElement } {
  const input = el('input', { type: 'checkbox' });
  input.checked = checked;
  const label = el('label', { class: 'desktop-setting-toggle' });
  label.append(input, document.createTextNode(text));
  return { label, input };
}

function showError(error: unknown): void {
  toast(desktopErrorText(error, '桌面设置保存失败'), 'error');
}
