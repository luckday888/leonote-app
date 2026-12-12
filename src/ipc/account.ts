// 账号资料、设备与安全动作 IPC

import { call } from './client';

export interface AccountProfile {
  pid: string;
  email: string;
  email_verified: boolean;
  pending_email: string | null;
  username: string;
  avatar_url: string | null;
  storage_quota: number;
  storage_used: number;
  is_admin: boolean;
  preferences: unknown;
}

export interface DeviceInfo {
  device_id: string;
  device_name: string;
  ip: string;
  user_agent: string;
  last_used_at: string;
  active: boolean;
  current: boolean;
}

export interface AccountActionResult {
  relogin_required: boolean;
  deleted: boolean;
}

export function accountProfile(): Promise<AccountProfile> {
  return call('account_profile');
}

export function accountUpdateUsername(username: string): Promise<AccountProfile> {
  return call('account_update_username', { req: { username } });
}

export async function accountUploadAvatar(file: File): Promise<AccountProfile> {
  const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
  return call('account_upload_avatar', {
    req: { file_name: file.name, mime: file.type, bytes },
  });
}

export function accountClearAvatar(): Promise<AccountProfile> {
  return call('account_clear_avatar');
}

export function accountChangePassword(
  old_password: string,
  new_password: string,
): Promise<AccountActionResult> {
  return call('account_change_password', { req: { old_password, new_password } });
}

export function accountResendVerification(): Promise<void> {
  return call('account_resend_verification');
}

export function accountChangeEmail(new_email: string, password: string): Promise<void> {
  return call('account_change_email', { req: { new_email, password } });
}

export function accountConfirmEmailChange(token: string): Promise<AccountActionResult> {
  return call('account_confirm_email_change', { req: { token } });
}

export function accountDevices(): Promise<DeviceInfo[]> {
  return call('account_devices');
}

export function accountRevokeDevice(
  device_id: string,
  current: boolean,
): Promise<AccountActionResult> {
  return call('account_revoke_device', { req: { device_id, current } });
}

export function accountLogoutAll(): Promise<AccountActionResult> {
  return call('account_logout_all');
}

export function accountDelete(
  password: string,
  confirmation: string,
): Promise<AccountActionResult> {
  return call('account_delete', { req: { password, confirmation } });
}
