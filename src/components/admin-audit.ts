// 审计日志面板：组合筛选、页码分页与敏感详情二次脱敏

import { clear, el } from '../core/dom';
import { adminAuditList, type AdminAuditLog } from '../ipc/admin';
import { toast } from './toast';
import {
  AdminPagePager,
  adminTableMessage,
  describeAdminError,
  formatAdminDate,
} from './admin-ui';

const ACTION_LABELS: Record<string, string> = {
  login_success: '登录成功',
  login_fail: '登录失败',
  logout: '退出登录',
  password_change: '修改密码',
  password_reset_request: '申请找回密码',
  password_reset_done: '找回密码完成',
  captcha_triggered: '触发验证码',
  token_replay: '令牌重放',
  email_verify_request: '申请邮箱验证',
  email_verified: '邮箱验证完成',
  email_change_request: '申请更换邮箱',
  email_change_done: '更换邮箱完成',
  account_delete_request: '申请注销账号',
  account_restore: '恢复账号',
  account_purge: '物理清除账号',
  totp_enable: '启用双重验证',
  totp_confirm: '确认双重验证',
  totp_disable: '禁用双重验证',
  admin_user_create: '后台创建用户',
  admin_user_disable: '后台禁用用户',
  admin_user_enable: '后台启用用户',
  admin_user_delete: '后台删除用户',
  admin_user_reset_password: '后台重置密码',
  admin_user_quota_change: '后台调整配额',
  admin_user_role_change: '后台调整角色',
  admin_setting_update: '后台更新设置',
  mail_test: 'SMTP 测试发信',
  redis_test: 'Redis 连接测试',
  admin_tag_create: '后台创建标签',
  admin_tag_rename: '后台重命名标签',
  admin_tag_delete: '后台删除标签',
  note_permanent_delete: '永久删除笔记',
  share_create: '创建分享',
  share_revoke: '撤销分享',
  share_password_verify_fail: '分享密码校验失败',
};

const SENSITIVE_KEY = /password|passwd|token|secret|authorization|cookie|credential|api[-_]?key|private[-_]?key|recovery[-_]?code|totp/i;

export function renderAdminAudit(root: HTMLElement): () => void {
  clear(root);
  const panel = el('section', { class: 'admin-panel', 'aria-label': '审计日志' });
  const intro = el('p', { class: 'muted' }, '审计详情在服务端脱敏基础上再次隐藏口令、令牌、密钥等敏感值。');
  const toolbar = el('form', { class: 'admin-toolbar admin-audit-filter' });
  const userLabel = el('label', {}, '操作人 PID');
  const userPid = el('input', { type: 'text', placeholder: '用户 public_id' });
  userLabel.appendChild(userPid);
  const actionLabel = el('label', {}, '动作');
  const action = el('input', { type: 'text', list: 'admin-audit-actions', maxlength: '64', placeholder: '全部或输入动作标识' });
  const actionList = el('datalist', { id: 'admin-audit-actions' });
  for (const [value, label] of Object.entries(ACTION_LABELS)) {
    actionList.appendChild(el('option', { value }, label));
  }
  actionLabel.append(action, actionList);
  const fromLabel = el('label', {}, '起始时间（含）');
  const from = el('input', { type: 'datetime-local' });
  fromLabel.appendChild(from);
  const toLabel = el('label', {}, '结束时间（不含）');
  const to = el('input', { type: 'datetime-local' });
  toLabel.appendChild(to);
  const query = el('button', { type: 'submit', class: 'primary' }, '查询');
  const reset = el('button', { type: 'button' }, '重置');
  toolbar.append(userLabel, actionLabel, fromLabel, toLabel, query, reset);

  const tableWrap = el('div', { class: 'admin-table-wrap' });
  const table = el('table', { class: 'admin-table' });
  const head = el('thead');
  const headRow = el('tr');
  for (const title of ['时间', '操作人 PID', '动作', '目标', '来源 IP', '详情（已脱敏）']) {
    headRow.appendChild(el('th', { scope: 'col' }, title));
  }
  head.appendChild(headRow);
  const tbody = el('tbody');
  table.append(head, tbody);
  tableWrap.appendChild(table);
  const pager = new AdminPagePager(
    (page, pageSize) => void loadPage(page, pageSize),
    'leonote.admin.audit.page-size',
  );
  panel.append(intro, toolbar, tableWrap, pager.element);
  root.appendChild(panel);

  let loading = false;
  let sequence = 0;
  let disposed = false;
  /** 页码越界回落后需重新拉取该页数据。 */
  let pendingReload = false;

  function queryDates(): { from: string; to: string } {
    const fromValue = localDateTimeToRFC3339(from.value);
    const toValue = localDateTimeToRFC3339(to.value);
    if (fromValue && toValue && Date.parse(fromValue) >= Date.parse(toValue)) {
      throw new Error('起始时间必须早于结束时间');
    }
    return { from: fromValue, to: toValue };
  }

  async function loadPage(page: number, pageSize: number): Promise<void> {
    if (loading || disposed) return;
    let dates: { from: string; to: string };
    try {
      dates = queryDates();
    } catch (error) {
      toast(error instanceof Error ? error.message : '时间范围无效', 'error');
      return;
    }
    loading = true;
    const requestSequence = ++sequence;
    adminTableMessage(tbody, 6, '正在加载审计日志…');
    try {
      const result = await adminAuditList({
        user_pid: userPid.value.trim(),
        action: action.value.trim(),
        from: dates.from,
        to: dates.to,
        limit: pageSize,
        page,
      });
      if (disposed || requestSequence !== sequence) return;
      renderLogs(result.logs);
      // 总条数变少导致当前页越界时，分页器会回落到最后一页，需重新拉取该页。
      if (pager.setTotal(result.total)) pendingReload = true;
    } catch (error) {
      if (disposed || requestSequence !== sequence) return;
      adminTableMessage(tbody, 6, describeAdminError(error));
      toast(describeAdminError(error), 'error');
    } finally {
      if (requestSequence === sequence) loading = false;
    }
    // 加载锁已释放，此处才能安全地重新拉取回落后的页。
    if (pendingReload && !disposed) {
      pendingReload = false;
      void loadPage(pager.currentPage(), pager.currentPageSize());
    }
  }

  function restart(): void {
    loading = false;
    sequence += 1;
    pendingReload = false;
    pager.reset();
    void loadPage(1, pager.currentPageSize());
  }

  function renderLogs(logs: AdminAuditLog[]): void {
    clear(tbody);
    if (logs.length === 0) {
      adminTableMessage(tbody, 6, '没有符合条件的审计日志');
      return;
    }
    for (const log of logs) {
      const row = el('tr');
      const actionText = ACTION_LABELS[log.action]
        ? `${ACTION_LABELS[log.action]}（${log.action}）`
        : log.action;
      row.append(
        el('td', {}, formatAdminDate(log.created_at)),
        el('td', {}, log.user_pid || '匿名 / 已删除用户'),
        el('td', {}, actionText),
        el('td', {}, log.target || '—'),
        el('td', {}, log.ip || '—'),
        el('td', { class: 'admin-detail' }, maskAuditDetail(log.detail) || '—'),
      );
      tbody.appendChild(row);
    }
  }

  toolbar.addEventListener('submit', (event) => {
    event.preventDefault();
    restart();
  });
  reset.addEventListener('click', () => {
    userPid.value = '';
    action.value = '';
    from.value = '';
    to.value = '';
    restart();
  });
  void loadPage(1, pager.currentPageSize());

  return () => {
    disposed = true;
    sequence += 1;
    clear(root);
  };
}

function localDateTimeToRFC3339(value: string): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error('请输入合法的起始和结束时间');
  return date.toISOString();
}

/** 防御性脱敏：即使旧审计行绕过服务端 SanitizeDetail，也不在桌面端展示敏感明文 */
export function maskAuditDetail(detail: string): string {
  const raw = detail.trim();
  if (!raw) return '';
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return JSON.stringify(maskJsonValue(parsed));
    }
  } catch {
    // 服务端常规格式不是 JSON，继续按 k=v; 与自由文本处理
  }
  const parts = raw.split(';').map((part) => {
    const separator = part.indexOf('=');
    if (separator < 0) return maskFreeText(part);
    const key = part.slice(0, separator);
    const value = part.slice(separator + 1);
    return SENSITIVE_KEY.test(key) ? `${key}=***` : `${key}=${maskFreeText(value)}`;
  });
  return maskFreeText(parts.join(';'));
}

function maskJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskJsonValue);
  if (value && typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      output[key] = SENSITIVE_KEY.test(key) ? '***' : maskJsonValue(item);
    }
    return output;
  }
  return typeof value === 'string' ? maskFreeText(value) : value;
}

function maskFreeText(value: string): string {
  return value
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1***')
    .replace(
      /(password|passwd|token|secret|authorization|cookie|credential|api[-_]?key|private[-_]?key)(\s*[:=]\s*)([^\s;,}&]+)/gi,
      '$1$2***',
    );
}
