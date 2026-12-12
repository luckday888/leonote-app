// 回收站 IPC 薄封装

import { call } from './client';

export type TrashKind = 'note' | 'notebook' | 'todo' | 'folder' | 'mindmap' | 'mindmap_folder';

export interface TrashItem {
  type: TrashKind;
  pid: string;
  title: string;
  deleted_at: string;
  expires_at: string;
  notebook_pid?: string | null;
}

export interface TrashEmptyResult {
  notes_purged: number;
  todos_purged: number;
  folders_purged: number;
  mindmaps_purged: number;
  mindmap_folders_purged: number;
  notebooks_purged: number;
  notebooks_skipped: number;
}

export interface TrashListResult {
  /** 站点当前回收站保留天数（实时取站点设置） */
  retention_days: number;
  /** 筛选后的总条数（分页前） */
  total: number;
  items: TrashItem[];
}

export interface TrashListOptions {
  /** 类型集合；不传表示全部类型 */
  kinds?: TrashKind[];
  /** 标题关键字，服务端模糊匹配 */
  q?: string;
  /** 页码，从 1 开始 */
  page?: number;
  /** 每页条数；不传或 0 表示不分页 */
  pageSize?: number;
}

export function trashList(options: TrashListOptions = {}): Promise<TrashListResult> {
  const { kinds, q, page = 1, pageSize = 0 } = options;
  return call<TrashListResult>('trash_list', {
    req: {
      kind: kinds?.length ? kinds.join(',') : null,
      q: q || null,
      page,
      page_size: pageSize,
    },
  });
}

export function trashRestore(kind: TrashKind, pid: string, targetNotebookPid?: string): Promise<{ restored: boolean }> {
  return call('trash_restore', {
    req: { kind, pid, target_notebook_pid: targetNotebookPid ?? null },
  });
}

export function trashPurge(kind: TrashKind, pid: string): Promise<{ purged: boolean }> {
  return call('trash_purge', { req: { kind, pid } });
}

export function trashEmpty(): Promise<TrashEmptyResult> {
  return call<TrashEmptyResult>('trash_empty');
}
