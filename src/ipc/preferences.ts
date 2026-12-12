// 个人偏好 IPC 薄封装：DTO 与服务端 /me/preferences、Rust 命令保持一致

import { call } from './client';

export type DefaultEditor = 'html' | 'markdown';
export type PreferenceTheme = 'system' | 'light' | 'dark';
export type PreferenceNotesSort = 'updated_desc' | 'updated_asc' | 'title_asc' | 'title_desc' | 'created_desc' | 'created_asc';

/** 服务端完整偏好 DTO；最近笔记本不由七项设置表单修改。 */
export interface Preferences {
  default_editor: DefaultEditor;
  theme: PreferenceTheme;
  notes_sort: PreferenceNotesSort;
  page_size: number;
  default_notebook_pid: string | null;
  markdown_live_preview: boolean;
  last_notebook_pid: string | null;
  richtext_toolbar_icon_size: number;
  richtext_toolbar_items: string[];
}

/** 保存命令接受的七类设置；工具栏由图标大小和有序工具清单组成。 */
export interface SavePreferencesInput {
  default_editor: DefaultEditor;
  theme: PreferenceTheme;
  notes_sort: PreferenceNotesSort;
  page_size: number;
  default_notebook_pid: string | null;
  markdown_live_preview: boolean;
  richtext_toolbar_icon_size: number;
  richtext_toolbar_items: string[];
  /** 与 Web 端一致：新建笔记后记忆最近笔记本，仅在实际选择时传入 */
  last_notebook_pid?: string | null;
}

/** 只读 preferences_cache，不发起网络请求。 */
export function preferencesGet(): Promise<Preferences> {
  return call<Preferences>('preferences_get');
}

/** 在线拉取并写缓存；有待同步修改时 Rust 返回本地值。 */
export function preferencesRefresh(): Promise<Preferences> {
  return call<Preferences>('preferences_refresh');
}

/** 本地事务保存后返回，后台按 preference_save FIFO 同步。 */
export function preferencesSave(input: SavePreferencesInput): Promise<Preferences> {
  return call<Preferences>('preferences_save', { req: input });
}
