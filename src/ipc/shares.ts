// 分享管理 IPC 薄封装

import { call } from './client';

// 分享目标类型：0013 起新增思维导图与 Todo 域（后端仅支持链接分享，恒只读）。
export type ShareTargetType =
  | 'note'
  | 'notebook'
  | 'mindmap'
  | 'mindmap_folder'
  | 'todo'
  | 'todo_folder';
export type SharePermission = 'read' | 'write';

/** 目标类型是否支持用户授权分享；导图与 Todo 域后端仅开放链接分享。 */
export function supportsUserGrant(targetType: ShareTargetType): boolean {
  return targetType === 'note' || targetType === 'notebook';
}

export interface Share {
  pid: string;
  target_type: ShareTargetType;
  target_pid: string;
  target_title: string;
  share_type: 'link' | 'user';
  to_email?: string | null;
  permission: SharePermission;
  password_protected: boolean;
  expires_at?: string | null;
  revoked_at?: string | null;
  status: 'active' | 'expired' | 'revoked' | '';
  created_at: string;
  url?: string | null;
}

export interface ReceivedShare {
  target_type: ShareTargetType;
  target_pid: string;
  target_title: string;
  permission: SharePermission;
  owner_email: string;
  expires_at?: string | null;
  created_at: string;
}

export interface CreateShareInput {
  targetType: ShareTargetType;
  targetPid: string;
  shareType: 'link' | 'user';
  password?: string;
  expiresAt?: string;
  toEmail?: string;
  permission?: SharePermission;
}

export function sharesList(): Promise<Share[]> {
  return call('shares_list');
}

export function sharesReceived(): Promise<ReceivedShare[]> {
  return call('shares_received');
}

export function shareCreate(input: CreateShareInput): Promise<Share> {
  return call('share_create', {
    req: {
      target_type: input.targetType,
      target_pid: input.targetPid,
      share_type: input.shareType,
      password: input.password ?? null,
      expires_at: input.expiresAt ?? null,
      to_email: input.toEmail ?? null,
      permission: input.permission ?? null,
    },
  });
}

export function shareUpdate(input: {
  pid: string;
  permission?: SharePermission;
  expiresAt?: string;
  password?: string;
}): Promise<Share> {
  return call('share_update', {
    req: {
      pid: input.pid,
      permission: input.permission ?? null,
      expires_at: input.expiresAt ?? null,
      password: input.password ?? null,
    },
  });
}

export function shareRevoke(pid: string): Promise<{ revoked: boolean }> {
  return call('share_revoke', { req: { pid } });
}
