// 笔记 IPC 薄封装：元数据分页与创建

import { call } from './client';

export type NoteContentType = 'html' | 'markdown';
export type NotesSort = 'updated_desc' | 'updated_asc' | 'title_asc' | 'title_desc' | 'created_desc' | 'created_asc';

export interface Note {
  pid: string;
  notebook_pid: string;
  title: string;
  summary: string;
  content_type: NoteContentType;
  version: number;
  is_pinned: boolean;
  tag_pids: string[];
  created_at: string;
  updated_at: string;
  /** 在线搜索专用高亮片段，普通列表不返回 */
  search_snippet?: string;
}

export interface NoteContent {
  pid: string;
  title: string;
  content_type: NoteContentType;
  version: number;
  content: string;
  rendered_html?: string | null;
  is_pinned: boolean;
  updated_at: string;
}

export interface NoteList {
  notes: Note[];
  has_more: boolean;
  next_cursor: string | null;
}

export interface NoteListOptions {
  notebookPid?: string;
  tagPid?: string;
  cursor?: string;
  limit: number;
  sort: NotesSort;
  includeSub?: boolean;
}

export function notesList(options: NoteListOptions): Promise<NoteList> {
  const [sort, direction] = sortQuery(options.sort);
  return call<NoteList>('notes_list', {
    req: {
      notebook_pid: options.notebookPid ?? null,
      tag_pid: options.tagPid ?? null,
      cursor: options.cursor ?? null,
      limit: options.limit,
      sort,
      direction,
      include_sub: options.includeSub ?? true,
    },
  });
}

export function noteCreate(notebookPid: string, contentType: NoteContentType): Promise<Note> {
  return call<Note>('note_create', {
    req: { notebook_pid: notebookPid, content_type: contentType },
  });
}

export function noteContentGet(pid: string): Promise<NoteContent> {
  return call<NoteContent>('note_content_get', { req: { pid } });
}

export function noteSaveContent(input: {
  pid: string;
  baseVersion: number;
  title: string;
  content: string;
  contentType: NoteContentType;
  /** 是否为用户手动触发的保存；自动保存不写入版本历史 */
  manual?: boolean;
}): Promise<Note> {
  return call<Note>('note_save_content', {
    req: {
      pid: input.pid,
      base_version: input.baseVersion,
      title: input.title,
      content: input.content,
      content_type: input.contentType,
      manual: input.manual ?? false,
    },
  });
}

export function noteMove(pid: string, notebookPid: string): Promise<{ moved: boolean }> {
  return call('note_move', { req: { pid, notebook_pid: notebookPid } });
}

export function notePin(pid: string, pinned: boolean): Promise<{ pinned: boolean }> {
  return call('note_pin', { req: { pid, pinned } });
}

export function noteTrash(pid: string): Promise<{ deleted: boolean }> {
  return call('note_trash', { req: { pid } });
}

export function noteSetTags(pid: string, tagPids: string[]): Promise<Note> {
  return call<Note>('note_set_tags', { req: { pid, tag_pids: tagPids } });
}

function sortQuery(sort: NotesSort): [string, string] {
  switch (sort) {
    case 'updated_asc': return ['updated_at', 'asc'];
    case 'title_asc': return ['title', 'asc'];
    case 'title_desc': return ['title', 'desc'];
    case 'created_desc': return ['created_at', 'desc'];
    case 'created_asc': return ['created_at', 'asc'];
    default: return ['updated_at', 'desc'];
  }
}
