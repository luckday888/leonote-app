// 桌面设置、分享链接与更新入口 IPC

import { call } from './client';

export interface DesktopSettings {
  close_to_tray: boolean;
  autostart: boolean;
  global_shortcut: string;
  global_shortcut_enabled: boolean;
}

export function desktopGetSettings(): Promise<DesktopSettings> {
  return call('desktop_get_settings');
}

export function desktopSetCloseToTray(value: boolean): Promise<DesktopSettings> {
  return call('desktop_set_close_to_tray', { req: { value } });
}

export function desktopSetAutostart(value: boolean): Promise<DesktopSettings> {
  return call('desktop_set_autostart', { req: { value } });
}

export function desktopSetGlobalShortcut(shortcut: string): Promise<DesktopSettings> {
  return call('desktop_set_global_shortcut', { req: { shortcut } });
}

export function desktopSetGlobalShortcutEnabled(value: boolean): Promise<DesktopSettings> {
  return call('desktop_set_global_shortcut_enabled', { req: { value } });
}

export function desktopCheckUpdates(): Promise<void> {
  return call('desktop_check_updates');
}

export function desktopOpenShare(value: string): Promise<string> {
  return call('desktop_open_share', { req: { value } });
}

export function desktopLaunchArgs(): Promise<string[]> {
  return call('desktop_launch_args');
}

export function desktopSaveFile(input: {
  title?: string;
  fileName: string;
  filter?: string;
}): Promise<string | null> {
  return call('desktop_save_file', {
    req: {
      title: input.title ?? null,
      file_name: input.fileName,
      filter: input.filter ?? null,
    },
  });
}
