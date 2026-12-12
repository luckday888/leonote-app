// 应用内匿名分享 IPC：仅传链接令牌，访客 Cookie 由 Rust 独立保存

import { call } from './client';

export type ShareViewStatus = 'ok' | 'password_required' | 'invalid';
export type ShareViewTargetType =
  | 'note'
  | 'notebook'
  | 'mindmap'
  | 'mindmap_folder'
  | 'todo'
  | 'todo_folder';

export interface ShareViewMeta {
  status: ShareViewStatus;
  target_type?: ShareViewTargetType | null;
  target_pid?: string | null;
  title?: string | null;
  requires_password: boolean;
  permission?: 'read' | null;
}

export interface ShareViewNoteContent {
  pid: string;
  title: string;
  content_type: 'markdown' | 'html';
  rendered_html: string;
  updated_at: string;
}

export interface ShareViewTreeItem {
  pid: string;
  title: string;
  updated_at: string;
}

export interface ShareViewNotebookTree {
  notebook_pid: string;
  notes: ShareViewTreeItem[];
}

/** 导图只读内容；data 是 simple-mind-map JSON 字符串。 */
export interface ShareViewMindmapContent {
  pid: string;
  title: string;
  data: string;
  updated_at: string;
}

/** 导图文件夹链接下的只读导图目录。 */
export interface ShareViewMindmapFolderTree {
  folder_pid: string;
  mindmaps: ShareViewTreeItem[];
}

/** Todo 事项只读条目。 */
export interface ShareViewTodoItem {
  pid: string;
  title: string;
  note?: string | null;
  done: boolean;
  priority: number;
  due_at?: string | null;
  sort_order: number;
  updated_at: string;
}

/** Todo 文件夹链接下的只读事项清单。 */
export interface ShareViewTodoFolderList {
  folder_pid: string;
  todos: ShareViewTodoItem[];
}

/** 接受 43 位左右原始令牌或完整 /s/{token} 链接，不采用链接中的主机作为请求目标。 */
export function shareTokenFromInput(input: string): string {
  const value = input.trim();
  if (!value) return '';
  if (/^[A-Za-z0-9_-]+$/.test(value)) return value;
  try {
    const url = new URL(value);
    const match = /(?:^|\/)s\/([^/]+)\/?$/.exec(url.pathname);
    return match ? decodeURIComponent(match[1]) : '';
  } catch {
    return '';
  }
}

export function shareViewServerUrl(): Promise<string> {
  return call<string>('share_view_server_url');
}

export function shareViewMeta(token: string): Promise<ShareViewMeta> {
  return call<ShareViewMeta>('share_view_meta', { req: { token } });
}

export function shareViewVerify(token: string, password: string): Promise<ShareViewMeta> {
  return call<ShareViewMeta>('share_view_verify', { req: { token, password } });
}

export function shareViewNoteContent(token: string): Promise<ShareViewNoteContent> {
  return call<ShareViewNoteContent>('share_view_note_content', { req: { token } });
}

export function shareViewNotebookTree(token: string): Promise<ShareViewNotebookTree> {
  return call<ShareViewNotebookTree>('share_view_notebook_tree', { req: { token } });
}

export function shareViewLinkedNoteContent(token: string, notePid: string): Promise<ShareViewNoteContent> {
  return call<ShareViewNoteContent>('share_view_linked_note_content', {
    req: { token, note_pid: notePid },
  });
}

/** 导图只读内容；pid 缺省表示直连导图链接的链接目标，文件夹链接时传子导图 pid。 */
export function shareViewMindmapContent(
  token: string,
  pid?: string,
): Promise<ShareViewMindmapContent> {
  return call<ShareViewMindmapContent>('share_view_mindmap_content', {
    req: { token, pid: pid ?? null },
  });
}

/** 导图文件夹链接下的只读导图目录。 */
export function shareViewMindmapFolderTree(
  token: string,
): Promise<ShareViewMindmapFolderTree> {
  return call<ShareViewMindmapFolderTree>('share_view_mindmap_folder_tree', {
    req: { token },
  });
}

/** Todo 事项只读内容；pid 缺省表示直连事项链接的链接目标。 */
export function shareViewTodoContent(token: string, pid?: string): Promise<ShareViewTodoItem> {
  return call<ShareViewTodoItem>('share_view_todo_content', {
    req: { token, pid: pid ?? null },
  });
}

/** Todo 文件夹链接下的只读事项清单。 */
export function shareViewTodoFolderList(token: string): Promise<ShareViewTodoFolderList> {
  return call<ShareViewTodoFolderList>('share_view_todo_folder_list', {
    req: { token },
  });
}
