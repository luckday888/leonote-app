// 离线本地搜索 IPC 薄封装

import { call } from './client';
import type { GlobalSearchResult, SearchType } from './search';

export type SyncState = 'idle' | 'pulling' | 'pushing' | 'offline' | 'error';
export type SyncObjectType = 'notebook' | 'note' | 'tag' | 'file' | 'share' | 'preference' | 'todo' | 'mindmap';
export type SyncChangeType = 'upsert' | 'delete';

/** sync_status 与 sync_now 的统一返回结构 */
export interface SyncStatus {
  state: SyncState;
  last_sync_at?: string | null;
  pending_outbound: number;
  last_error?: string | null;
  /** 未处理的冲突留档条数；只用于冲突入口角标，不代表同步失败 */
  conflict_count: number;
}

/** sync://event 的瘦事件载荷，不包含正文 */
export interface SyncChangeEvent {
  object_type: SyncObjectType;
  pid: string;
  change_type: SyncChangeType;
}

/** sync://conflict 的通知载荷，完整内容经 conflicts_list 获取 */
export interface SyncConflictEvent {
  conflict_id: number;
  note_pid: string;
}

export type ConflictState = 'open' | 'inbound_skipped' | 'kept_copy' | 'discarded' | 'copied';
export type ConflictResolution = 'keep_copy' | 'discard_local' | 'copy_local';

export interface Conflict {
  id: number;
  note_pid: string;
  note_title?: string | null;
  server_version: number;
  server_content?: string | null;
  local_content: string;
  state: ConflictState;
  created_at: string;
  /** 冲突副本笔记标题：告诉用户本地内容存到了哪 */
  copy_title?: string | null;
}

export interface ConflictResolveResult {
  id: number;
  state: Exclude<ConflictState, 'open'>;
}

/** 与 search_online 使用相同的分组结果结构，便于离线无缝切换 */
export interface SearchLocalInput {
  query: string;
  searchType?: SearchType;
  limit?: number;
}

export function syncStatus(): Promise<SyncStatus> {
  return call('sync_status');
}

export function syncNow(): Promise<SyncStatus> {
  return call('sync_now');
}

/** 同步设置：是否自动同步与自动同步间隔（秒） */
export interface SyncSettings {
  auto_sync_enabled: boolean;
  auto_sync_interval_seconds: number;
}

export function syncGetSettings(): Promise<SyncSettings> {
  return call('sync_get_settings');
}

export function syncSetAuto(autoSyncEnabled: boolean, autoSyncIntervalSeconds: number): Promise<SyncSettings> {
  return call('sync_set_auto', {
    req: { auto_sync_enabled: autoSyncEnabled, auto_sync_interval_seconds: autoSyncIntervalSeconds },
  });
}

export function conflictsList(): Promise<Conflict[]> {
  return call('conflicts_list');
}

export function conflictResolve(
  id: number,
  resolution: ConflictResolution,
): Promise<ConflictResolveResult> {
  return call('conflict_resolve', { req: { id, resolution } });
}

export function searchLocal(input: SearchLocalInput): Promise<GlobalSearchResult> {
  return call('search_local', {
    req: {
      query: input.query,
      search_type: input.searchType ?? 'all',
      limit: input.limit ?? null,
    },
  });
}
