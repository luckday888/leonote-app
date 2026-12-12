// Todo 清单 IPC 薄封装：字段与 Rust 请求 DTO 一一对应，视图不得直接 invoke

import { call } from './client';
import { pickSavePath } from '../components/save-dialog';

export type TodoStatus = 'open' | 'done' | 'all';

export interface TodoFolder {
  pid: string;
  parent_pid: string | null;
  title: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
}

export interface TodoFolderTree {
  folders: TodoFolder[];
}

export interface Todo {
  pid: string;
  folder_pid: string | null;
  title: string;
  note: string | null;
  done: boolean;
  priority: number;
  due_at: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
}

export interface TodoList {
  todos: Todo[];
  has_more: boolean;
  next_cursor: string | null;
}

export interface DeleteResult {
  deleted: boolean;
}

export interface TodoJsonExport {
  version: 1;
  exported_at: string;
  folders: TodoFolder[];
  todos: Todo[];
}

export interface TodoListOptions {
  status?: TodoStatus;
  /** undefined/null 为全部；空串为未分类；其他值为指定文件夹及子孙 */
  folderPid?: string | null;
}

export interface TodoDraft {
  folderPid: string | null;
  title: string;
  note: string | null;
  done: boolean;
  priority: number;
  dueAt: string | null;
  sortOrder: number;
}

export type TodoUpdateDraft = Omit<TodoDraft, 'done'>;

export async function todoJsonExport(data: TodoJsonExport): Promise<number | null> {
  const destination = await pickSavePath({
    title: '导出 Todo JSON',
    fileName: 'leonote-todos.json',
    filter: 'Todo JSON',
  });
  if (!destination) return null;
  const result = await call<{ bytes: number }>('todo_json_write', {
    req: { destination, content: JSON.stringify(data, null, 2) },
  });
  return result.bytes;
}

export function todoFolderTree(): Promise<TodoFolderTree> {
  return call<TodoFolderTree>('todo_folder_tree');
}

export function todosList(options: TodoListOptions = {}): Promise<TodoList> {
  return call<TodoList>('todos_list', {
    req: {
      status: options.status ?? 'all',
      folder_pid: options.folderPid ?? null,
    },
  });
}

export function todoCreate(input: TodoDraft): Promise<Todo> {
  return call<Todo>('todo_create', {
    req: {
      folder_pid: input.folderPid ?? '',
      title: input.title,
      note: input.note,
      done: input.done,
      priority: input.priority,
      due_at: input.dueAt,
      sort_order: input.sortOrder,
    },
  });
}

export function todoUpdate(pid: string, input: TodoUpdateDraft): Promise<Todo> {
  return call<Todo>('todo_update', {
    req: {
      pid,
      folder_pid: input.folderPid ?? '',
      title: input.title,
      note: input.note,
      priority: input.priority,
      due_at: input.dueAt,
      sort_order: input.sortOrder,
    },
  });
}

export function todoToggle(pid: string): Promise<Todo> {
  return call<Todo>('todo_toggle', { req: { pid } });
}

export function todoDelete(pid: string): Promise<DeleteResult> {
  return call<DeleteResult>('todo_delete', { req: { pid } });
}

export function todoFolderCreate(
  title: string,
  parentPid: string | null = null,
  sortOrder = 0,
): Promise<TodoFolder> {
  return call<TodoFolder>('todo_folder_create', {
    req: { title, parent_pid: parentPid ?? '', sort_order: sortOrder },
  });
}

export function todoFolderUpdate(
  pid: string,
  title: string,
  sortOrder?: number,
): Promise<TodoFolder> {
  return call<TodoFolder>('todo_folder_update', {
    req: { pid, title, sort_order: sortOrder ?? null },
  });
}

export function todoFolderMove(pid: string, parentPid: string | null): Promise<TodoFolder> {
  return call<TodoFolder>('todo_folder_move', {
    req: { pid, parent_pid: parentPid ?? '' },
  });
}

export function todoFolderDelete(pid: string): Promise<DeleteResult> {
  return call<DeleteResult>('todo_folder_delete', { req: { pid } });
}
