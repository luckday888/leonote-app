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

/** 更新信息（对应 Rust 侧 UpdateInfo） */
export interface UpdateInfo {
  /** 当前运行版本 */
  current_version: string;
  /** 发布源上的最新版本 */
  latest_version: string;
  /** 是否有可安装的新版本 */
  has_update: boolean;
  /** 更新说明 */
  notes: string;
  /** 当前平台对应的安装包名 */
  asset_name: string | null;
  /** 当前平台对应的安装包下载地址 */
  download_url: string | null;
  /** 发布时间 */
  published_at: string | null;
  /** 命中的发布源 */
  source: string;
}

/** 安装结果（对应 Rust 侧 InstallResult） */
export interface InstallResult {
  /** 是否已触发安装 */
  started: boolean;
  /** 面向用户的结果说明 */
  message: string;
}

export function desktopCheckUpdates(): Promise<UpdateInfo> {
  return call('desktop_check_updates');
}

export function desktopInstallUpdate(): Promise<InstallResult> {
  return call('desktop_install_update');
}

/** 取 IPC 错误文案；结构不认识时用兜底文案 */
export function desktopErrorText(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = String(error.message);
    if (message) return message;
  }
  return fallback;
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
