// 笔记本 IPC 薄封装：类型与 Rust 命令 DTO 对齐，组件不得直接 invoke

import { call } from './client';

export interface Notebook {
  pid: string;
  title: string;
  parent_pid: string | null;
  sort_order: number;
  note_count: number;
  owner_pid: string;
  shared_role: 'none' | 'read' | 'write';
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
}

export interface NotebookTree {
  notebooks: Notebook[];
}

export interface DeleteResult {
  deleted: boolean;
}

export function notebookTree(): Promise<NotebookTree> {
  return call<NotebookTree>('notebook_tree');
}

export function notebookCreate(title: string, parentPid?: string): Promise<Notebook> {
  return call<Notebook>('notebook_create', {
    req: { title, parent_pid: parentPid ?? null },
  });
}

export function notebookRename(pid: string, title: string): Promise<Notebook> {
  return call<Notebook>('notebook_rename', { req: { pid, title } });
}

export function notebookMove(pid: string, parentPid?: string): Promise<Notebook> {
  return call<Notebook>('notebook_move', {
    req: { pid, parent_pid: parentPid ?? null },
  });
}

export function notebookDelete(pid: string, moveTo?: string): Promise<DeleteResult> {
  return call<DeleteResult>('notebook_delete', { req: { pid, move_to: moveTo ?? null } });
}

/** 复制笔记本子树；targetPid 缺省表示复制到顶级。 */
export function notebookCopy(pid: string, targetPid?: string): Promise<Notebook> {
  return call<Notebook>('notebook_copy', { req: { pid, target_pid: targetPid ?? null } });
}
