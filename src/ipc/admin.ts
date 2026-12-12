// 管理后台 IPC 薄封装：所有命令在 Rust 侧实时校验 /me.is_admin

import { call } from './client';

export interface AdminActor {
  pid: string;
  username: string;
  email: string;
  is_admin: boolean;
}

export interface AdminUser {
  pid: string;
  email: string;
  username: string;
  is_admin: boolean;
  is_active: boolean;
  email_verified: boolean;
  storage_quota: number;
  storage_used: number;
  last_login_at: string | null;
  created_at: string;
}

export interface AdminUserPage {
  users: AdminUser[];
  has_more: boolean;
  next_cursor: string;
}

export type AdminUserStatus = '' | 'active' | 'inactive';
export type AdminUserRole = '' | 'admin' | 'user';

export interface AdminUserListParams {
  search?: string;
  status?: AdminUserStatus;
  role?: AdminUserRole;
  cursor?: string;
  limit?: number;
}

export interface AdminUserCreateParams {
  email: string;
  username: string;
  password: string;
  is_admin: boolean;
  storage_quota?: number;
}

export interface AdminUserUpdateParams {
  is_active?: boolean;
  is_admin?: boolean;
  storage_quota?: number;
}

export interface AdminResetPasswordResult {
  ok: boolean;
  relogin_required: boolean;
}

export interface AdminDeleteResult {
  deleted: boolean;
}

export type AdminSettingPrimitive = string | number | boolean;
export type AdminSettingsGroup = Record<string, AdminSettingPrimitive>;
export type AdminSettings = Record<string, AdminSettingsGroup>;
export type AdminSettingsPatch = Record<string, AdminSettingsGroup>;

export type AdminSettingFieldType = 'bool' | 'int' | 'int64' | 'string' | 'enum';

export interface AdminSettingField {
  key: string;
  group: string;
  label: string;
  type: AdminSettingFieldType;
  default: string;
  sensitive: boolean;
  has_range: boolean;
  min: number;
  max: number;
  enum?: string[];
  suggest_min: number;
  suggest_max: number;
}

export interface AdminSettingsGroupSchema {
  group: string;
  title: string;
  fields: AdminSettingField[];
}

export interface AdminSettingsUpdateResult {
  settings: AdminSettings;
  rejected_extensions: string[];
}

/** 附件类型规则库条目；与服务端 fileup 规则库对齐。 */
export interface AdminAttachmentType {
  /** 扩展名（小写，不含点）。 */
  ext: string;
  mime: string;
  /** 分类标识（document/archive/media 等）。 */
  category: string;
  /** 中文展示名。 */
  label: string;
}

/** Redis 连接测试请求；字段全部可选，缺省项由服务端回退到已保存设置。 */
export interface AdminRedisTestRequest {
  /** Redis 地址，格式 host:port。 */
  addr?: string;
  /** Redis 6 ACL 用户名；未启用 ACL 时留空。 */
  username?: string;
  /** 访问口令；留空表示沿用已保存口令，不参与本次测试。 */
  password?: string;
  /** 逻辑库编号，范围 0–15；不传表示用已保存值。 */
  db?: number;
  /** 仅作提示位，服务端不因 false 阻断测试。 */
  enabled?: boolean;
}

/** Redis 连接测试结果；服务端仅回传是否连通，不回显任何敏感值。 */
export interface AdminRedisTestResult {
  ok: boolean;
}

/** MySQL 连接测试请求；口令留空表示沿用已保存口令。 */
export interface AdminDatabaseTestRequest {
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
}

/** MySQL 连接测试结果；服务端仅回传是否连通。 */
export interface AdminDatabaseTestResult {
  ok: boolean;
}

/** 敏感设置明文回显结果；仅管理员可读，服务端写审计。 */
export interface AdminSecretRevealResult {
  value: string;
}

export interface AdminAuditLog {
  pid: string;
  user_pid: string;
  action: string;
  target: string;
  ip: string;
  detail: string;
  created_at: string;
}

export interface AdminAuditPage {
  logs: AdminAuditLog[];
  has_more: boolean;
  next_cursor: string;
  /** 过滤命中的总条数，仅页码分页时由服务端下发。 */
  total: number;
  /** 当前页号，仅页码分页时由服务端下发。 */
  page: number;
}

export interface AdminAuditListParams {
  user_pid?: string;
  action?: string;
  from?: string;
  to?: string;
  cursor?: string;
  limit?: number;
  /** 页码分页页号（1 起）；不传时服务端按游标分页。 */
  page?: number;
}

/** 系统日志单条记录；与服务端 syslog.Record 对齐。 */
export interface AdminSystemLog {
  time: string;
  level: string;
  message: string;
  source: string;
  fields: Record<string, string>;
}

export interface AdminSystemLogPage {
  logs: AdminSystemLog[];
  has_more: boolean;
  next_cursor: string;
  /** 过滤命中的总条数，仅页码分页时由服务端下发。 */
  total: number;
  /** 当前页号，仅页码分页时由服务端下发。 */
  page: number;
}

export interface AdminSystemLogListParams {
  date?: string;
  level?: string;
  keyword?: string;
  cursor?: string;
  limit?: number;
  /** 页码分页页号（1 起）；不传时服务端按游标分页。 */
  page?: number;
}

export interface AdminTag {
  pid: string;
  name: string;
  usage_count: number;
  user_email: string;
  username: string;
  user_pid: string;
  created_at: string;
  updated_at: string;
}

export interface AdminTagPage {
  tags: AdminTag[];
  has_more: boolean;
  next_cursor: string;
}

export interface AdminTagListParams {
  search?: string;
  user_pid?: string;
  cursor?: string;
  limit?: number;
}

export interface AdminDeleteTagsResult {
  deleted: number;
}

export function adminSession(): Promise<AdminActor> {
  return call<AdminActor>('admin_session');
}

export function adminUsersList(params: AdminUserListParams = {}): Promise<AdminUserPage> {
  return call<AdminUserPage>('admin_users_list', {
    req: {
      search: params.search ?? '',
      status: params.status ?? '',
      role: params.role ?? '',
      cursor: params.cursor ?? '',
      limit: params.limit ?? 20,
    },
  });
}

export function adminUserCreate(params: AdminUserCreateParams): Promise<AdminUser> {
  return call<AdminUser>('admin_user_create', { req: params });
}

export function adminUserUpdate(pid: string, patch: AdminUserUpdateParams): Promise<AdminUser> {
  return call<AdminUser>('admin_user_update', { req: { pid, ...patch } });
}

export function adminUserResetPassword(
  pid: string,
  password: string,
): Promise<AdminResetPasswordResult> {
  return call<AdminResetPasswordResult>('admin_user_reset_password', { req: { pid, password } });
}

export function adminUserDelete(pid: string): Promise<AdminDeleteResult> {
  return call<AdminDeleteResult>('admin_user_delete', { req: { pid } });
}

export function adminSettingsSchema(): Promise<AdminSettingsGroupSchema[]> {
  return call<AdminSettingsGroupSchema[]>('admin_settings_schema');
}

export function adminSettingsGet(): Promise<AdminSettings> {
  return call<AdminSettings>('admin_settings_get');
}

export function adminSettingsUpdate(
  patch: AdminSettingsPatch,
): Promise<AdminSettingsUpdateResult> {
  return call<AdminSettingsUpdateResult>('admin_settings_update', { req: { patch } });
}

export function adminMailTest(to: string): Promise<{ sent: boolean }> {
  return call<{ sent: boolean }>('admin_mail_test', { req: { to } });
}

/** 附件类型规则库清单；只读数据源，用于渲染附件类型多选开关。 */
export function adminAttachmentTypes(): Promise<AdminAttachmentType[]> {
  return call<AdminAttachmentType[]>('admin_attachment_types');
}

/** 测试 Redis 连通性；按草稿与已保存设置合成目标配置，不写任何设置。 */
export function adminRedisTest(req: AdminRedisTestRequest): Promise<AdminRedisTestResult> {
  return call<AdminRedisTestResult>('admin_redis_test', { req });
}

/** 测试 MySQL 连通性；按草稿与已保存设置合成目标配置，不写任何设置。 */
export function adminDatabaseTest(req: AdminDatabaseTestRequest): Promise<AdminDatabaseTestResult> {
  return call<AdminDatabaseTestResult>('admin_database_test', { req });
}

/** 回显敏感设置已保存明文；仅管理员可用，服务端写审计。 */
export function adminSecretReveal(key: string): Promise<AdminSecretRevealResult> {
  return call<AdminSecretRevealResult>('admin_settings_secret_reveal', { req: { key } });
}

/** 创建标签；user_pid 为属主 public_id。 */
export function adminTagCreate(userPid: string, name: string): Promise<AdminTag> {
  return call<AdminTag>('admin_tag_create', { req: { user_pid: userPid, name } });
}

export function adminAuditList(params: AdminAuditListParams = {}): Promise<AdminAuditPage> {
  return call<AdminAuditPage>('admin_audit_list', {
    req: {
      user_pid: params.user_pid ?? '',
      action: params.action ?? '',
      from: params.from ?? '',
      to: params.to ?? '',
      cursor: params.cursor ?? '',
      limit: params.limit ?? 50,
      page: params.page ?? null,
    },
  });
}

export function adminTagsList(params: AdminTagListParams = {}): Promise<AdminTagPage> {
  return call<AdminTagPage>('admin_tags_list', {
    req: {
      search: params.search ?? '',
      user_pid: params.user_pid ?? '',
      cursor: params.cursor ?? '',
      limit: params.limit ?? 20,
    },
  });
}

export function adminTagRename(pid: string, name: string): Promise<AdminTag> {
  return call<AdminTag>('admin_tag_rename', { req: { pid, name } });
}

export function adminTagsDelete(pids: string[]): Promise<AdminDeleteTagsResult> {
  return call<AdminDeleteTagsResult>('admin_tags_delete', { req: { pids } });
}

/** 查询系统日志；date 缺省时服务端取当天，level/keyword 缺省表示不过滤。 */
export function adminSystemLogsList(
  params: AdminSystemLogListParams = {},
): Promise<AdminSystemLogPage> {
  return call<AdminSystemLogPage>('admin_system_logs_list', {
    req: {
      date: params.date ?? '',
      level: params.level ?? '',
      keyword: params.keyword ?? '',
      cursor: params.cursor ?? '',
      limit: params.limit ?? 50,
      page: params.page ?? null,
    },
  });
}
