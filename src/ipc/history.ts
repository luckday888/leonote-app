// 历史版本 IPC 薄封装

import { call } from './client';
import type { Note } from './notes';

export interface HistorySummary {
  version: number;
  title: string;
  created_by?: string | null;
  created_at: string;
}

export interface HistoryDetail extends HistorySummary {
  content?: string | null;
  rendered_html?: string | null;
}

export function historyList(pid: string): Promise<HistorySummary[]> {
  return call('history_list', { req: { pid } });
}

export function historyGet(pid: string, version: number): Promise<HistoryDetail> {
  return call('history_get', { req: { pid, version } });
}

export function historyRollback(pid: string, version: number): Promise<Note> {
  return call('history_rollback', { req: { pid, version } });
}
