// 标签 IPC 薄封装

import { call } from './client';

export interface Tag {
  pid: string;
  name: string;
  sort_order: number;
  usage_count: number;
  created_at: string;
  updated_at: string;
}

export function tagsList(): Promise<Tag[]> {
  return call<Tag[]>('tags_list');
}

export function tagCreate(name: string): Promise<Tag> {
  return call<Tag>('tag_create', { req: { name } });
}

export function tagRename(pid: string, name: string): Promise<Tag> {
  return call<Tag>('tag_rename', { req: { pid, name } });
}

export function tagDelete(pid: string): Promise<{ deleted: boolean }> {
  return call('tag_delete', { req: { pid } });
}
