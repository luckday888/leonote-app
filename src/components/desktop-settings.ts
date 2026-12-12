// 桌面行为设置：关闭到托盘、开机自启、全局快捷键与检查更新

import { el } from '../core/dom';
import { openModal } from './modal';
import { toast } from './toast';
import {
  desktopGetSettings,
  desktopSetCloseToTray,
  desktopSetAutostart,
  desktopSetGlobalShortcut,
  desktopSetGlobalShortcutEnabled,
  desktopCheckUpdates,
  type DesktopSettings,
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

  const updates = el('button', { type: 'button' }, '检查更新');
  updates.addEventListener('click', () => {
    void desktopCheckUpdates().catch(showError);
  });
  form.append(closeTray.label, autostart.label, shortcutEnabled.label, shortcutLabel, hint, updates);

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
  const message = error && typeof error === 'object' && 'message' in error
    ? String(error.message)
    : '桌面设置保存失败';
  toast(message, 'error');
}
