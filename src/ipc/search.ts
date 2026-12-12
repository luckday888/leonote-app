// 在线全局搜索 IPC 薄封装：聚合笔记、导图、Todo、标签四种类型

import { call } from './client';

/** 搜索类型过滤：all（默认）| note | mindmap | todo | tag */
export type SearchType = 'all' | 'note' | 'mindmap' | 'todo' | 'tag';

export interface NoteSearchHit {
  pid: string;
  title: string;
  snippet: string;
  notebook_pid: string;
  updated_at: string;
}

export interface MindmapSearchHit {
  pid: string;
  title: string;
  snippet: string;
  updated_at: string;
}

export interface TodoSearchHit {
  pid: string;
  title: string;
  snippet: string;
  done: boolean;
  updated_at: string;
}

export interface TagSearchHit {
  pid: string;
  name: string;
  usage_count: number;
}

/** 全局搜索分组结果 */
export interface GlobalSearchResult {
  notes: NoteSearchHit[];
  mindmaps: MindmapSearchHit[];
  todos: TodoSearchHit[];
  tags: TagSearchHit[];
}

export function searchOnline(input: {
  query: string;
  searchType?: SearchType;
  limit?: number;
}): Promise<GlobalSearchResult> {
  return call<GlobalSearchResult>('search_online', {
    req: {
      query: input.query,
      search_type: input.searchType ?? 'all',
      limit: input.limit ?? null,
    },
  });
}