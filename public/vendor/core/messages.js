// messages.js：错误码 → 中文文案映射，以及统一的错误 Toast 展示。
// 只向用户展示 message 与必要的字段提示，不渲染原始错误对象。
import { toast } from '../components/toast.js';
// 统一从本模块取 toast/toastError/toastSuccess，故将基础 toast 一并转出。
export { toast };

// 全局错误码文案（API 文档 1.6 + handler 实际使用的码）
export const ERROR_MESSAGES = {
  VALIDATION_FAILED: '提交的内容有问题，请检查后重试',
  UNAUTHORIZED: '未登录或登录已失效',
  FORBIDDEN: '没有权限执行该操作',
  NOT_FOUND: '内容不存在或已被删除',
  CONFLICT_VERSION: '内容已被其他人修改，请先处理版本冲突',
  CONFLICT: '操作冲突，请刷新后重试',
  NOTEBOOK_NOT_EMPTY: '笔记本非空，请先移走其中的笔记与子笔记本',
  EMAIL_TAKEN: '该邮箱已被注册',
  USERNAME_TAKEN: '该用户名已被使用',
  RATE_LIMITED: '操作过于频繁，请稍后再试',
  CAPTCHA_REQUIRED: '需要先完成图形验证码',
  REGISTER_DISABLED: '当前站点已关闭注册',
  QUOTA_EXCEEDED: '存储空间不足，请清理后再试',
  FILE_TOO_LARGE: '文件大小超过限制',
  FILE_TYPE_REJECTED: '文件类型或内容未通过安全校验',
  ATTACHMENT_TYPE_NOT_ALLOWED: '附件类型不在站点允许列表内，请联系管理员在「站点设置 → 文件安全」中放行',
  ATTACHMENT_QUOTA_EXCEEDED: '附件存储配额不足，请联系管理员调整',
  MAIL_NOT_CONFIGURED: '邮件服务未配置，请联系管理员',
  MAIL_SEND_FAILED: '邮件发送失败，请稍后再试',
  NOT_IMPLEMENTED: '该功能将在二期提供',
  INTERNAL: '服务器开小差了，请稍后再试',
};

export function codeMessage(code) {
  return ERROR_MESSAGES[code] || '';
}

// 字段级错误：优先返回服务端给出的中文字段文案
export function fieldMessage(err, field) {
  if (err && err.fields && err.fields[field]) return err.fields[field];
  return '';
}

// 组装给用户看的一句话错误
export function describeError(err) {
  return specificErrorText(err) || '操作失败，请稍后再试';
}

// 从错误对象中取出可直接展示的具体文案；没有则返回空串。
function specificErrorText(err) {
  if (!err || typeof err !== 'object') return '';
  if (err.code === 'RATE_LIMITED' && err.retry_after) {
    return `操作过于频繁，请 ${err.retry_after} 秒后再试`;
  }
  if (err.code === 'VALIDATION_FAILED' && err.fields) {
    const first = Object.values(err.fields)[0];
    if (first) return first;
  }
  // 服务端业务文案已经是具体中文（如 NOTEBOOK_NOT_EMPTY），优先展示
  if (err.message && err.code !== 'INTERNAL') return err.message;
  return codeMessage(err.code) || '';
}

export function toastError(err, fallback) {
  // 服务端业务错误（带错误码）自带具体文案（如「附件类型不在允许列表内」），优先透出；
  // 本地异常没有错误码，用调用方给的场景化兜底语，避免暴露原生异常信息。
  const text = (err && typeof err === 'object' && err.code
    ? specificErrorText(err)
    : '') || fallback || '操作失败，请稍后再试';
  toast(text, { type: 'error' });
  if (err && err.requestId) {
    // 仅写入控制台，便于支持排查，不展示给用户
    console.warn('请求失败 request_id=%s code=%s', err.requestId, err.code);
  }
}

export function toastSuccess(message, timeout) {
  toast(message, { type: 'success', timeout: timeout || 3600 });
}
