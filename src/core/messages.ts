// 错误码 → 中文文案唯一映射表
// 服务端错误码（ASD 1.6 枚举）与客户端本地错误码统一在此映射，前端不散落硬编码文案

import type { ClientError } from '../ipc/client';

/** 工作台通用界面文案，避免组件内散落重复字符串 */
export const WORKSPACE_TEXT = {
  allNotes: '全部笔记',
  notebooks: '笔记本',
  myNotebooks: '我的笔记本',
  sharedWithMe: '共享给我',
  readOnly: '只读',
  writable: '可编辑',
  newNotebook: '新建笔记本',
  newChildNotebook: '新建子笔记本',
  renameNotebook: '重命名笔记本',
  moveNotebook: '移动笔记本',
  deleteNotebook: '删除笔记本',
  notebookName: '笔记本名称',
  parentNotebook: '目标父笔记本',
  topLevel: '顶级笔记本',
  cancel: '取消',
  save: '保存',
  move: '移动',
  confirmDeleteNotebook: '删除后笔记本将进入回收站；如果其中仍有笔记或子笔记本，服务端会拒绝删除。',
  notebookCreated: '笔记本已创建',
  notebookRenamed: '笔记本已重命名',
  notebookMoved: '笔记本已移动',
  notebookDeleted: '笔记本已移入回收站',
  emptyNotebooks: '暂无笔记本，点击右上角新建',
  emptyShared: '暂无共享笔记本',
  moreActions: '更多操作',
  expand: '展开',
  collapse: '折叠',
  notesNextMilestone: '笔记列表将在 C2-2 接入',
} as const;

/** 服务端错误码 + 客户端本地错误码的统一文案映射 */
export const ERROR_MESSAGES: Record<string, string> = {
  // 服务端错误码
  VALIDATION_FAILED: '参数校验失败',
  UNAUTHORIZED: '登录已失效，请重新登录',
  FORBIDDEN: '没有权限执行此操作',
  NOT_FOUND: '对象不存在或无权访问',
  CONFLICT_VERSION: '内容已被其他设备修改',
  NOTEBOOK_NOT_EMPTY: '笔记本内还有内容，请先移动或删除',
  EMAIL_TAKEN: '该邮箱已被注册',
  USERNAME_TAKEN: '该用户名已被使用',
  RATE_LIMITED: '操作过于频繁，请稍后再试',
  CAPTCHA_REQUIRED: '需要输入图形验证码',
  TOTP_REQUIRED: '需要输入双重验证动态码',
  TOTP_INVALID: '动态码错误',
  TOTP_RECOVERY_INVALID: '恢复码错误或已使用',
  TOTP_ALREADY_ENABLED: '双重验证已启用',
  TOTP_NOT_ENABLED: '双重验证尚未启用',
  REGISTER_DISABLED: '注册已关闭，请联系管理员',
  SHARE_EXPIRED: '分享链接已失效',
  SHARE_PASSWORD_REQUIRED: '该分享需要密码访问',
  SHARE_PASSWORD_WRONG: '访问密码错误',
  QUOTA_EXCEEDED: '存储空间不足',
  FILE_TOO_LARGE: '文件超过大小限制',
  FILE_TYPE_REJECTED: '文件类型不被允许',
  ATTACHMENT_TYPE_NOT_ALLOWED: '附件类型不在站点允许列表内，请联系管理员在「站点设置 → 文件安全」中放行',
  ATTACHMENT_QUOTA_EXCEEDED: '附件存储配额不足，请联系管理员调整',
  MAIL_NOT_CONFIGURED: '邮件服务未配置，请联系管理员',
  MAIL_SEND_FAILED: '邮件发送失败',
  REDIS_NOT_CONFIGURED: '未配置 Redis 地址',
  REDIS_AUTH_FAILED: 'Redis 认证失败：用户名或密码错误',
  REDIS_UNREACHABLE: '无法连接 Redis：地址不可达或超时',
  NOT_IMPLEMENTED: '该功能将在二期提供',
  INTERNAL: '服务器内部错误',

  // 客户端本地错误码
  SERVER_NOT_CONFIGURED: '请先配置服务器地址',
  NETWORK_OFFLINE: '网络不可达，请检查网络连接或服务器地址',
  STORAGE: '本地存储错误',
  AUTH: '认证失败',
  CONFLICT: '数据冲突',
};

/**
 * 客户端本地错误码；这些码的 message 由 Rust 侧拼装了具体原因，
 * 展示时保留原文，其余错误码仍用固定文案。
 */
const LOCAL_ERROR_CODES = new Set(['STORAGE', 'AUTH']);

/**
 * 将 IPC 错误对象映射为可展示文案。
 *
 * 服务端错误码用固定文案，避免直接展示服务端原始提示；
 * 本地错误码（STORAGE/AUTH 等）的 message 本身已带「本地存储错误：<原因>」
 * 这类前缀与细节，丢掉它会让真实原因无从查起，故原样展示。
 */
export function errorText(err: ClientError): string {
  if (err.code && LOCAL_ERROR_CODES.has(err.code)) {
    return err.message || ERROR_MESSAGES[err.code];
  }
  if (err.code && ERROR_MESSAGES[err.code]) {
    return ERROR_MESSAGES[err.code];
  }
  return err.message || '未知错误';
}