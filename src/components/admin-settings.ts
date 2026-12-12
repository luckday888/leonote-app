// 站点设置面板：与 Web 端 admin.js createSettingsPane 对齐的完整实现
// 五个 Tab（基础/内容/标签管理/数据库/通知）、脏标记、一次保存全部、草稿保留、
// 字节单位联动、附件类型卡片控件、敏感明文回显、SMTP/Redis/MySQL 测试、错误回填。

import { clear, el } from '../core/dom';
import {
  adminAttachmentTypes,
  adminDatabaseTest,
  adminMailTest,
  adminRedisTest,
  adminSecretReveal,
  adminSettingsGet,
  adminSettingsSchema,
  adminSettingsUpdate,
  type AdminAttachmentType,
  type AdminDatabaseTestRequest,
  type AdminRedisTestRequest,
  type AdminSettingField,
  type AdminSettingPrimitive,
  type AdminSettings,
  type AdminSettingsGroup,
  type AdminSettingsGroupSchema,
} from '../ipc/admin';
import type { ClientError } from '../ipc/client';
import { openModal, type ModalOptions } from './modal';
import { toast } from './toast';
import { confirmAdminAction, describeAdminError, validAdminEmail } from './admin-ui';
import { renderAdminTags } from './admin-tags';

const CATEGORY_LABELS: Record<string, string> = {
  document: '文档',
  archive: '压缩包',
  media: '音视频',
};

const CATEGORY_ICONS: Record<string, string> = {
  document: 'file-earmark-text',
  archive: 'file-zip',
  media: 'film',
};

/** 与 Web 端 SETTINGS_TABS 完全一致；安全类组属独立安全设置页，不在本页渲染。 */
const SETTINGS_TABS: Array<{ id: string; label: string; icon: string; groups: string[] }> = [
  { id: 'base', label: '基础', icon: 'house', groups: ['site', 'account', 'upload', 'quota', 'log'] },
  { id: 'content', label: '内容', icon: 'file-earmark-text', groups: ['note', 'mindmap', 'history', 'sync', 'file', 'trash'] },
  { id: 'tags', label: '标签管理', icon: 'tags', groups: [] },
  { id: 'database', label: '数据库', icon: 'database', groups: ['database', 'redis'] },
  { id: 'mail', label: '通知', icon: 'envelope', groups: ['mail'] },
];

const DANGER_GROUPS = new Set(['trash', 'file']);

/** 与 Web 端 groupIcon 一致。 */
const GROUP_ICONS: Record<string, string> = {
  site: 'globe2', account: 'person-gear', password: 'shield-lock',
  auth: 'key', ratelimit: 'speedometer2', upload: 'cloud-arrow-up', note: 'file-earmark-text',
  filesecurity: 'file-earmark-lock',
  trash: 'trash3', history: 'clock-history', file: 'file-earmark-x',
  quota: 'hdd-stack', sync: 'arrow-left-right', mail: 'envelope',
  database: 'database', redis: 'database', log: 'journal-text',
};

function groupIcon(group: string): string {
  return GROUP_ICONS[group] ?? 'gear';
}

/** 与 Web 端 FIELD_TIPS 全量一致。 */
const FIELD_TIPS: Record<string, string> = {
  'site.url': '用于生成分享链接与找回密码邮件中的绝对地址。',
  'account.allow_register': '关闭后仅管理员可在后台创建用户；已注册用户不受影响。',
  'password.min_length': '口令最少字符数（按字符计，允许中文口令），对注册、改密、管理员建号/重置全部生效。',
  'password.max_length': '口令最多字符数，超长拒绝以防异常长输入拖慢密码哈希。',
  'password.require_upper': '开启后口令必须至少包含一个大写字母（A-Z）。',
  'password.require_lower': '开启后口令必须至少包含一个小写字母（a-z）。',
  'password.require_digit': '开启后口令必须至少包含一个数字（0-9）。',
  'password.require_special': '开启后口令必须至少包含一个非字母数字的特殊字符。',
  'password.weak_dictionary_check': '开启后命中内置常见弱口令字典（如 123456、password）的口令将被拒绝。',
  'password.user_association_check': '开启后口令不得与用户名或邮箱账号部分相同，长度足够时也不得包含之。',
  'mail.password': 'SMTP 授权码或登录口令，加密存储，保存后不回显；点击右侧眼睛图标可查看已保存明文。',
  'mail.encryption': '决定发信连接的安全方式；一般 465 端口选 SSL，587 选 STARTTLS。',
  'mail.test_per_hour': '每位管理员每小时最多可触发测试发信的次数。',
  'database.host': 'MySQL 主机地址。修改后保存将立即热切换运行中的连接池，无需重启服务。',
  'database.port': 'MySQL 端口，范围 1–65535，默认 3306。',
  'database.database': '目标数据库名。切换前必须先把原库数据完整迁移到新库，否则数据丢失且程序可能无法启动。',
  'database.user': 'MySQL 登录用户名。',
  'database.password': 'MySQL 登录口令，加密存储，保存后不回显；点击右侧眼睛图标可查看已保存明文。留空表示不修改。',
  'redis.enabled': '启用后限速等组件使用外部 Redis 多实例共享计数；关闭或不可达时回落单实例内存限流。',
  'redis.addr': 'Redis 地址，格式 host:port，如 127.0.0.1:6379。',
  'redis.username': 'Redis 6 ACL 用户名；未启用 ACL 时留空，使用 default 用户。',
  'redis.password': '访问密码，加密存储、保存后不回显；留空表示不修改已保存密码。点击右侧眼睛图标可查看已保存明文。',
  'redis.db': '逻辑库编号，范围 0–15，一般用 0。',
  'quota.default_bytes': '新注册用户的初始存储空间配额，超出后将无法继续上传。',
  'upload.allowed_extensions': '仅作用于笔记内嵌图片与头像上传入口，控制允许的图片扩展名；普通附件不受此项约束，请在下方「允许的附件类型」中配置。危险类型由服务端硬黑名单强制剔除。',
  'upload.allowed_attachment_types': '仅作用于笔记普通附件上传入口；勾选的类型才允许作为附件上传，未勾选一律拒绝。附件仍须通过服务端真实字节签名校验，危险类型由硬黑名单强制剔除。',
  'note.content_max_bytes': '单篇笔记正文允许的最大篇幅，超长正文将被拒绝。',
  'auth.access_ttl_minutes': '访问令牌的有效时长，过期后需用刷新令牌换取新令牌。',
  'auth.refresh_ttl_days': '刷新令牌的有效时长，过期后需重新登录。',
  'ratelimit.global_per_min': '对所有 API 请求的全局频控上限，防止服务被刷爆。',
  'ratelimit.login_per_min': '同一账号或同一 IP 在 1 分钟内登录失败达到该次数后，再次登录须通过图形验证码；设为 1 即失败一次就要求验证码。',
  'ratelimit.anon_per_hour': '匿名用户的邮件验证/找回等流程每小时的频控上限。',
  'trash.retention_days': '笔记进入回收站后保留的天数，到期自动永久清除且不可恢复。',
  'history.max_versions': '每篇笔记保留的历史版本数量，超过后旧版本被淘汰。',
  'file.deleted_retention_days': '删除后进入「已删文件」的文件保留天数，到期自动物理清除且不可恢复。',
  'sync.event_retention_days': '同步事件日志的保留天数，用于多端冲突检测。',
  'log.level': '系统记录日志的详细程度。debug 记录全部细节（含堆栈），info 为常规运行信息，warn 只记警告与错误，error 只记错误，off 完全停止记录。修改后立即生效，无需重启服务。',
  'log.retention_days': '系统日志文件的保留天数，到期自动删除旧日志文件；设为 0 表示不自动清理。',
};

const BYTE_UNITS: Record<string, number> = { KB: 1024, MB: 1024 * 1024, GB: 1024 * 1024 * 1024 };
const BYTE_UNIT_ORDER = ['KB', 'MB', 'GB'];
const INT64_MAX = 9223372036854775807;

function isByteField(key: string): boolean {
  return /_bytes$/.test(key);
}

function bytesToDisplay(b: number): { value: number; unit: string } {
  const n = Number(b);
  if (!Number.isFinite(n) || n < 0) return { value: 0, unit: 'MB' };
  for (let i = BYTE_UNIT_ORDER.length - 1; i >= 0; i--) {
    const unit = BYTE_UNIT_ORDER[i];
    const factor = BYTE_UNITS[unit];
    if (n >= factor && n % factor === 0) return { value: n / factor, unit };
  }
  return { value: n / BYTE_UNITS.KB, unit: 'KB' };
}

function displayToBytes(value: string, unit: string): number {
  const v = Number(value);
  if (!Number.isFinite(v) || v < 0) return NaN;
  return Math.round(v * BYTE_UNITS[unit]);
}

function formatBytes(n: number): string {
  if (n === null || n === undefined) return '-';
  if (n < 1024) return n + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = -1;
  do { v /= 1024; i++; } while (v >= 1024 && i < units.length - 1);
  return v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2) + ' ' + units[i];
}

/** bootstrap-icons 图标节点，与 Web 端 icon() 一致。 */
function bi(name: string, extraClass = ''): HTMLElement {
  return el('i', { class: `bi bi-${name}${extraClass ? ' ' + extraClass : ''}`, 'aria-hidden': 'true' });
}

let iconsInjected = false;
function ensureIcons(): void {
  if (iconsInjected) return;
  const link = el('link', { rel: 'stylesheet', href: '/vendor/bootstrap-icons/font/bootstrap-icons.min.css' });
  document.head.appendChild(link);
  iconsInjected = true;
}

export function renderAdminSettings(root: HTMLElement): () => void {
  ensureIcons();
  clear(root);
  const panel = el('section', { class: 'adm-settings-wide', 'aria-label': '站点设置' });

  // 页头：标题 + 副标题 + 保存全部（与 Web 端 adm-pane-head 一致）
  const head = el('div', { class: 'adm-pane-head adm-settings-head' });
  const headText = el('div', {});
  headText.append(
    el('h1', {}, '站点设置'),
    el('p', { class: 'adm-pane-sub' }, '所有修改保存后立即对后续请求生效，无需重启服务。'),
  );
  const headTools = el('div', { class: 'adm-settings-head-tools' });
  const saveAllBtn = el('button', { class: 'btn btn-primary btn-sm', type: 'button', id: 'adm-settings-save' });
  saveAllBtn.append(bi('check2'), document.createTextNode(' 保存全部'));
  headTools.appendChild(saveAllBtn);
  head.append(headText, headTools);

  const tabBar = el('div', { class: 'adm-settings-tabs', role: 'tablist', 'aria-label': '站点设置分组' });
  const panes = el('div', { class: 'adm-settings-panes' });
  const loading = el('div', { class: 'adm-empty' }, '加载中…');
  panel.append(head, loading, tabBar, panes);
  root.appendChild(panel);

  let schema: AdminSettingsGroupSchema[] = [];
  let values: AdminSettings = {};
  let attachmentTypes: AdminAttachmentType[] = [];
  let activeTabId = 'base';
  const dirty = new Set<string>();
  const dirtyFields: Record<string, Record<string, boolean>> = {};
  const drafts: Record<string, AdminSettingPrimitive> = {};
  let disposed = false;
  let tagsCleanup: (() => void) | undefined;
  const dialogClosers = new Set<() => void>();

  const pageGroups = new Set(SETTINGS_TABS.flatMap((t) => t.groups));

  function trackedModal(options: ModalOptions): () => void {
    let close: () => void;
    close = openModal({
      ...options,
      size: 'admin',
      onClose: () => {
        dialogClosers.delete(close);
        options.onClose?.();
      },
    });
    dialogClosers.add(close);
    return close;
  }

  function groupValues(group: string): AdminSettingsGroup {
    const gv = values[group];
    return gv && typeof gv === 'object' ? gv : {};
  }

  function fieldValue(f: AdminSettingField, group: string): AdminSettingPrimitive | undefined {
    if (f.key in drafts) return drafts[f.key];
    return groupValues(group)[f.key];
  }

  async function initialize(): Promise<void> {
    try {
      const [schemaPayload, valuePayload] = await Promise.all([adminSettingsSchema(), adminSettingsGet()]);
      if (disposed) return;
      schema = schemaPayload.filter((g) => pageGroups.has(g.group));
      values = valuePayload;
      try {
        attachmentTypes = await adminAttachmentTypes();
      } catch {
        attachmentTypes = [];
      }
      if (disposed) return;
      loading.remove();
      renderWide();
    } catch (error) {
      if (disposed) return;
      loading.textContent = describeAdminError(error);
      toast(describeAdminError(error), 'error');
    }
  }

  function captureDrafts(): void {
    for (const node of Array.from(panel.querySelectorAll('[data-field]'))) {
      const el2 = node as HTMLElement;
      const key = el2.dataset.field;
      if (!key) continue;
      const gs = schema.find((g) => g.fields.some((f) => f.key === key));
      if (!gs || !dirty.has(gs.group)) continue;
      if (el2.dataset.revealed === '1') continue;
      const input = el2 as HTMLInputElement;
      if (input.type === 'password' && input.value === '') continue;
      const v = controlValue(el2);
      if (v !== undefined) drafts[key] = v;
    }
  }

  function renderWide(): void {
    captureDrafts();
    clear(tabBar);
    clear(panes);

    for (const tab of SETTINGS_TABS) {
      const isActive = tab.id === activeTabId;
      const dirtyGroups = tab.groups.filter((g) => dirty.has(g));
      const tabBtn = el('button', {
        class: `adm-settings-tab${isActive ? ' is-active' : ''}`,
        type: 'button', role: 'tab',
        'aria-selected': isActive ? 'true' : 'false',
        'aria-controls': `adm-tab-${tab.id}`,
        'data-tab': tab.id,
      });
      tabBtn.append(bi(tab.icon), el('span', {}, tab.label));
      if (dirtyGroups.length) tabBtn.appendChild(el('span', { class: 'adm-dirty-dot', title: '有未保存修改' }));
      tabBtn.addEventListener('click', () => activateTab(tab.id));
      tabBar.appendChild(tabBtn);

      const pane = el('div', {
        class: 'adm-settings-pane', role: 'tabpanel',
        id: `adm-tab-${tab.id}`, 'aria-labelledby': tab.id,
      });
      pane.hidden = !isActive;
      for (const g of tab.groups) {
        const gs = schema.find((x) => x.group === g);
        if (gs) pane.appendChild(groupBlock(gs));
      }
      if (tab.id === 'tags') {
        const host = el('div', { class: 'adm-tags-host', 'data-tags-host': '1' });
        pane.appendChild(host);
      }
      panes.appendChild(pane);
    }

    bindTagInputs();
    bindAttachmentTypes();
    bindByteInputs();
    bindDirtyTracking();
    bindSecretReveal();
    syncMailFields();
    syncRedisFields();

    if (activeTabId === 'tags') mountTags();
  }

  function mountTags(): void {
    const pane = panes.querySelector('#adm-tab-tags');
    const host = pane?.querySelector('[data-tags-host]');
    if (host && !tagsCleanup) tagsCleanup = renderAdminTags(host as HTMLElement);
  }

  function activateTab(id: string): void {
    activeTabId = id;
    for (const node of Array.from(tabBar.children)) {
      const btn = node as HTMLElement;
      const on = btn.getAttribute('data-tab') === id;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', String(on));
    }
    for (const node of Array.from(panes.children)) {
      (node as HTMLElement).hidden = node.id !== `adm-tab-${id}`;
    }
    if (id === 'tags') mountTags();
    else {
      tagsCleanup?.();
      tagsCleanup = undefined;
    }
  }

  function groupBlock(g: AdminSettingsGroupSchema): HTMLElement {
    const danger = DANGER_GROUPS.has(g.group);
    const block = el('section', {
      class: `adm-wide-group${danger ? ' is-danger' : ''}`,
      'data-group': g.group,
    });
    const head = el('div', { class: 'adm-wide-group-head' });
    head.append(bi(groupIcon(g.group), 'adm-group-icon'), el('h3', {}, g.title));
    if (danger) {
      const badge = el('span', { class: 'adm-danger-badge' });
      badge.append(bi('exclamation-triangle-fill'), el('span', {}, '不可逆'));
      head.appendChild(badge);
    }
    const actions = el('div', { class: 'adm-wide-group-actions' });
    if (g.group === 'mail') actions.appendChild(testBtn('data-test-mail', 'send', '发送测试邮件'));
    if (g.group === 'redis') actions.appendChild(testBtn('data-test-redis', 'database-check', '测试连接'));
    if (g.group === 'database') actions.appendChild(testBtn('data-test-database', 'database-check', '测试连接'));
    if (actions.childNodes.length) head.appendChild(actions);
    block.appendChild(head);

    const fields = el('div', { class: 'adm-wide-fields' });
    for (const f of g.fields) fields.appendChild(wideField(f, g.group));
    block.appendChild(fields);
    return block;
  }

  function testBtn(attr: string, iconName: string, label: string): HTMLElement {
    const btn = el('button', { class: 'btn btn-outline-secondary btn-sm adm-test-btn', type: 'button' });
    btn.setAttribute(attr, '');
    btn.append(bi(iconName), el('span', {}, ` ${label}`));
    btn.addEventListener('click', () => {
      if (attr === 'data-test-mail') void testMail();
      else if (attr === 'data-test-redis') void testRedis(btn as HTMLButtonElement);
      else void testDatabase(btn as HTMLButtonElement);
    });
    return btn;
  }

  function wideField(f: AdminSettingField, group: string): HTMLElement {
    const val = fieldValue(f, group);
    const isMailDep = group === 'mail' && f.key !== 'mail.enabled';
    const isRedisDep = group === 'redis' && f.key !== 'redis.enabled';
    const row = el('div', { class: 'adm-wide-row', 'data-row': f.key });
    if (isMailDep) row.setAttribute('data-mail-dep', '');
    if (isRedisDep) row.setAttribute('data-redis-dep', '');

    const tip = fieldTip(f);
    const labelWrap = el('div', { class: 'adm-wide-label' });
    labelWrap.appendChild(el('label', { for: `wf-${b64(f.key)}` }, f.label));
    if (tip) {
      const tipEl = el('span', { class: 'adm-tip', tabindex: '0', role: 'button', 'aria-label': '查看说明' });
      tipEl.append(bi('question-circle'), el('span', { class: 'adm-tip-pop' }, tip));
      labelWrap.appendChild(tipEl);
    }
    row.appendChild(labelWrap);

    const ctrlWrap = el('div', { class: 'adm-wide-control' });
    ctrlWrap.appendChild(buildControl(f, group, val));
    row.appendChild(ctrlWrap);
    return row;
  }

  function zeroText(f: AdminSettingField): string {
    if (f.key.startsWith('auth.')) return '0 表示永不过期';
    if (f.key.endsWith('retention_days')) return '0 表示永久保留、不自动清理';
    return '0 表示不设限';
  }

  function fieldTip(f: AdminSettingField): string {
    const base = FIELD_TIPS[f.key];
    let range = '';
    if (f.type === 'int' || f.type === 'int64') {
      if (f.max > 0 && f.max <= Number.MAX_SAFE_INTEGER) {
        range = `允许范围 ${f.min} ~ ${f.max}`;
      } else {
        const isBytes = isByteField(f.key) || f.key === 'quota.default_bytes';
        const lo = Number(f.suggest_min), hi = Number(f.suggest_max);
        const inRange = Number.isFinite(lo) && Number.isFinite(hi) && (lo || hi);
        const zero = zeroText(f);
        if (inRange) {
          range = isBytes
            ? `建议范围 ${formatBytes(lo)} ~ ${formatBytes(hi)}；${zero}`
            : `建议范围 ${lo} ~ ${hi}；${zero}`;
        } else {
          range = zero;
        }
      }
    }
    if (base && range) return `${base} ${range}`;
    if (base) return base;
    return range;
  }

  function buildControl(f: AdminSettingField, group: string, val: AdminSettingPrimitive | undefined): HTMLElement {
    const fid = `wf-${b64(f.key)}`;
    const gv = groupValues(group);
    switch (f.type) {
      case 'bool': {
        const label = el('label', { class: 'switch' });
        const input = el('input', { type: 'checkbox', id: fid, 'data-type': 'bool', 'data-field': f.key });
        input.checked = val === true;
        label.append(input, el('span', { class: 'track' }));
        return label;
      }
      case 'enum': {
        const sel = el('select', { id: fid, class: 'form-select form-select-sm', 'data-type': 'enum', 'data-field': f.key });
        for (const o of f.enum ?? []) {
          const opt = el('option', { value: o }, o);
          if (o === val) opt.selected = true;
          sel.appendChild(opt);
        }
        return sel;
      }
      case 'int':
      case 'int64': {
        if (isByteField(f.key)) return buildByteControl(f, val, fid);
        const hasHardMax = Number(f.max) > 0 && Number(f.max) <= Number.MAX_SAFE_INTEGER;
        const wrap = el('div', {});
        const input = el('input', {
          id: fid, class: 'form-control form-control-sm', type: 'number',
          step: '1', min: String(f.min || 0),
          value: String(val ?? f.default),
          'data-type': 'number', 'data-field': f.key,
          'data-min': String(f.min || 0),
        });
        if (hasHardMax) input.setAttribute('data-max', String(f.max));
        input.max = hasHardMax ? String(f.max) : '';
        if (!hasHardMax) input.removeAttribute('max');
        wrap.append(input, fieldError(f.key));
        return wrap;
      }
      default: {
        if (f.key === 'upload.allowed_attachment_types') return buildAttachmentTypesControl(f, val);
        if (f.key === 'upload.allowed_extensions') {
          const tags = Array.isArray(val) ? val : String(val || '').split(',').filter(Boolean);
          const box = el('div', { class: 'adm-tag-box', 'data-type': 'tags', 'data-field': f.key });
          for (const t of tags) box.appendChild(tagNode(t));
          box.appendChild(el('input', { class: 'adm-tag-input', placeholder: '输入图片扩展名后回车，如 webp' }));
          const wrap = el('div', {});
          wrap.append(box,
            el('div', { class: 'adm-range-hint' }, '仅作用于图片与头像上传；回车添加，危险类型由服务端硬黑名单剔除。'),
            el('div', { class: 'adm-tag-rejected', 'data-rejected': '' }),
            fieldError(f.key));
          return wrap;
        }
        if (f.sensitive) {
          const set = gv.has_password === true ? '已设置（留空表示不修改）' : '未设置';
          const input = el('input', {
            id: fid, class: 'adm-secret-input', type: 'password',
            autocomplete: 'new-password', placeholder: set,
            'data-type': 'string', 'data-field': f.key,
          });
          const eye = el('button', {
            type: 'button', class: 'adm-eye-btn', 'data-reveal': f.key,
            'aria-label': '显示已保存口令', title: '显示已保存口令', 'aria-pressed': 'false',
          });
          eye.appendChild(bi('eye'));
          const wrap = el('div', { class: 'adm-secret-wrap' });
          const fieldBox = el('div', { class: 'adm-secret-field' });
          fieldBox.append(input, eye);
          wrap.append(fieldBox, fieldError(f.key));
          return wrap;
        }
        const wrap = el('div', {});
        const input = el('input', {
          id: fid, class: 'form-control form-control-sm', type: 'text',
          value: String(val ?? ''), 'data-type': 'string', 'data-field': f.key,
        });
        wrap.append(input, fieldError(f.key));
        return wrap;
      }
    }
  }

  function fieldError(key: string): HTMLElement {
    const err = el('div', { class: 'adm-field-error', 'data-field-error': key });
    err.hidden = true;
    return err;
  }

  function buildByteControl(f: AdminSettingField, val: AdminSettingPrimitive | undefined, fid: string): HTMLElement {
    const bytes = Number(val ?? f.default);
    const disp = bytesToDisplay(bytes);
    const wrap = el('div', {
      class: 'adm-byte-input', 'data-type': 'number', 'data-field': f.key,
      'data-byte': '', 'data-min': '0',
    });
    const num = el('input', {
      id: fid, class: 'form-control form-control-sm', type: 'number',
      min: '0', step: 'any', value: String(disp.value), 'data-bf-value': '',
    });
    const sel = el('select', { class: 'form-select form-select-sm', 'data-bf-unit': '', 'aria-label': `${f.label} 单位` });
    sel.dataset.unit = disp.unit;
    for (const u of BYTE_UNIT_ORDER) {
      const opt = el('option', { value: u }, u);
      if (u === disp.unit) opt.selected = true;
      sel.appendChild(opt);
    }
    wrap.append(num, sel, fieldError(f.key));
    return wrap;
  }

  function buildAttachmentTypesControl(f: AdminSettingField, val: AdminSettingPrimitive | undefined): HTMLElement {
    const selected = new Set(
      (Array.isArray(val) ? val : String(val || '').split(',')).map((s) => s.trim()).filter(Boolean),
    );
    const wrap = el('div', { 'data-type': 'tags', 'data-field': f.key, class: 'adm-attachment-types' });
    const tagBox = el('div', { class: 'adm-tag-box adm-tag-box-hidden', 'aria-hidden': 'true' });
    wrap.appendChild(tagBox);
    const syncTags = (): void => {
      clear(tagBox);
      [...selected].sort().forEach((ext) => tagBox.appendChild(tagNode(ext)));
    };
    syncTags();

    const catalog = Array.isArray(attachmentTypes) ? attachmentTypes : [];
    const counter = el('span', { class: 'adm-att-count', 'data-att-count': '' });
    const toolbar = el('div', { class: 'adm-att-toolbar' });
    const actions = el('div', { class: 'adm-att-actions' });
    const allBtn = el('button', { type: 'button', class: 'btn btn-outline-secondary btn-sm', 'data-att-all': '' });
    allBtn.append(bi('check2-all'), el('span', {}, ' 全选'));
    const invertBtn = el('button', { type: 'button', class: 'btn btn-outline-secondary btn-sm', 'data-att-invert': '' });
    invertBtn.append(bi('arrow-left-right'), el('span', {}, ' 反选'));
    actions.append(allBtn, invertBtn);
    toolbar.append(actions, counter);
    wrap.appendChild(toolbar);

    for (const cat of ['document', 'archive', 'media']) {
      const items = catalog.filter((t) => t.category === cat);
      if (!items.length) continue;
      const group = el('div', { class: 'adm-att-group' });
      const ghead = el('div', { class: 'adm-att-group-head' });
      ghead.append(bi(CATEGORY_ICONS[cat]),
        el('span', { class: 'adm-att-group-title' }, CATEGORY_LABELS[cat]),
        el('span', { class: 'adm-att-group-count', 'data-att-group-count': cat },
          `${items.filter((t) => selected.has(t.ext)).length}/${items.length}`));
      group.appendChild(ghead);
      const grid = el('div', { class: 'adm-att-grid' });
      for (const t of items) {
        const cb = el('input', { type: 'checkbox', class: 'adm-att-cb', value: t.ext, 'aria-label': t.label });
        cb.checked = selected.has(t.ext);
        const card = el('label', { class: 'adm-att-item', title: t.mime });
        const check = el('span', { class: 'adm-att-check' });
        check.appendChild(bi('check-lg'));
        card.append(check,
          el('span', { class: 'adm-att-label' }, t.label),
          el('span', { class: 'adm-att-ext' }, t.ext),
          cb);
        grid.appendChild(card);
      }
      group.appendChild(grid);
      wrap.appendChild(group);
    }
    wrap.append(
      el('div', { class: 'adm-range-hint' }, '仅勾选的附件类型可上传；扩展名仍受硬黑名单与真实字节签名校验，未勾选一律拒绝。'),
      fieldError(f.key));
    return wrap;
  }

  function tagNode(ext: string): HTMLElement {
    const chip = el('span', { class: 'adm-tag', 'data-ext': ext });
    chip.appendChild(document.createTextNode(ext));
    const btn = el('button', { type: 'button', 'data-remove': '', 'aria-label': '移除' });
    btn.appendChild(bi('x'));
    chip.appendChild(btn);
    return chip;
  }

  function bindTagInputs(): void {
    for (const box of Array.from(panel.querySelectorAll('.adm-tag-box'))) {
      const input = box.querySelector('.adm-tag-input') as HTMLInputElement | null;
      if (!input) continue;
      const add = (raw: string): void => {
        const ext = raw.trim().toLowerCase().replace(/^\./, '');
        if (!ext) return;
        const exists = Array.from(box.querySelectorAll('.adm-tag')).some((t) => (t as HTMLElement).dataset.ext === ext);
        if (exists) return;
        input.insertAdjacentElement('beforebegin', tagNode(ext));
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ',') {
          e.preventDefault();
          add(input.value);
          input.value = '';
          markDirty((box as HTMLElement).dataset.field || '');
        } else if (e.key === 'Backspace' && !input.value) {
          const chips = box.querySelectorAll('.adm-tag');
          const last = chips[chips.length - 1];
          if (last) last.remove();
          markDirty((box as HTMLElement).dataset.field || '');
        }
      });
      input.addEventListener('blur', () => {
        if (input.value.trim()) {
          add(input.value);
          input.value = '';
          markDirty((box as HTMLElement).dataset.field || '');
        }
      });
      box.addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest('button[data-remove]');
        if (btn) {
          btn.closest('.adm-tag')?.remove();
          markDirty((box as HTMLElement).dataset.field || '');
        }
      });
    }
  }

  function bindAttachmentTypes(): void {
    for (const wrap of Array.from(panel.querySelectorAll('.adm-attachment-types'))) {
      const tagBox = wrap.querySelector('.adm-tag-box-hidden');
      if (!tagBox) continue;
      const field = (wrap as HTMLElement).dataset.field || '';
      const checkboxes = Array.from(wrap.querySelectorAll('.adm-att-cb')) as HTMLInputElement[];
      const countEl = wrap.querySelector('[data-att-count]');
      const syncCardState = (): void => {
        for (const cb of checkboxes) {
          cb.closest('.adm-att-item')?.classList.toggle('is-checked', cb.checked);
        }
      };
      const refreshCount = (): void => {
        const checked = wrap.querySelectorAll('.adm-att-cb:checked');
        if (countEl) countEl.textContent = `已选 ${checked.length}/${checkboxes.length}`;
        for (const group of Array.from(wrap.querySelectorAll('.adm-att-group'))) {
          const badge = group.querySelector('[data-att-group-count]');
          if (!badge) continue;
          const all = group.querySelectorAll('.adm-att-cb');
          const on = group.querySelectorAll('.adm-att-cb:checked');
          badge.textContent = `${on.length}/${all.length}`;
        }
      };
      const rebuild = (): void => {
        const selected = (Array.from(wrap.querySelectorAll('.adm-att-cb:checked')) as HTMLInputElement[])
          .map((cb) => cb.value).sort();
        clear(tagBox as HTMLElement);
        for (const ext of selected) (tagBox as HTMLElement).appendChild(tagNode(ext));
        syncCardState();
        refreshCount();
      };
      for (const cb of checkboxes) cb.addEventListener('change', () => { rebuild(); markDirty(field); });
      const apply = (mutate: (cb: HTMLInputElement) => void): void => {
        checkboxes.forEach(mutate);
        rebuild();
        markDirty(field);
      };
      const btnAll = wrap.querySelector('[data-att-all]');
      const btnInvert = wrap.querySelector('[data-att-invert]');
      if (btnAll) btnAll.addEventListener('click', () => apply((cb) => { cb.checked = true; }));
      if (btnInvert) btnInvert.addEventListener('click', () => apply((cb) => { cb.checked = !cb.checked; }));
      rebuild();
    }
  }

  function bindByteInputs(): void {
    for (const wrap of Array.from(panel.querySelectorAll('.adm-byte-input'))) {
      const num = wrap.querySelector('[data-bf-value]') as HTMLInputElement | null;
      const sel = wrap.querySelector('[data-bf-unit]') as HTMLSelectElement | null;
      if (!num || !sel) continue;
      let currentUnit = sel.dataset.unit || sel.value;
      sel.addEventListener('change', () => {
        const bytes = displayToBytes(num.value, currentUnit);
        currentUnit = sel.value;
        if (Number.isFinite(bytes)) num.value = String(bytes / BYTE_UNITS[sel.value]);
        markDirty((wrap as HTMLElement).dataset.field || '');
      });
      num.addEventListener('input', () => markDirty((wrap as HTMLElement).dataset.field || ''));
    }
  }

  function controlValue(node: HTMLElement): AdminSettingPrimitive | undefined {
    switch (node.dataset.type) {
      case 'bool': return (node as HTMLInputElement).checked;
      case 'number': {
        if (node.dataset.byte !== undefined) {
          const num = node.querySelector('[data-bf-value]') as HTMLInputElement | null;
          const sel = node.querySelector('[data-bf-unit]') as HTMLSelectElement | null;
          const n = displayToBytes(num ? num.value : '', sel ? sel.value : 'MB');
          return Number.isFinite(n) ? Math.round(n) : NaN;
        }
        const n = Number((node as HTMLInputElement).value);
        return Number.isInteger(n) ? n : NaN;
      }
      case 'tags': {
        const exts = Array.from(node.querySelectorAll('.adm-tag')).map((t) => (t as HTMLElement).dataset.ext).filter(Boolean);
        return exts.join(',');
      }
      default: return (node as HTMLInputElement).value;
    }
  }

  function fieldMatchesSaved(node: HTMLElement, group: string, key: string): boolean {
    const input = node as HTMLInputElement;
    if (input.type === 'password' && input.value === '') return true;
    if (node.dataset.revealed === '1') return true;
    const saved = groupValues(group)[key];
    const cur = controlValue(node);
    const savedNorm = Array.isArray(saved) ? saved.join(',') : saved;
    return cur === savedNorm;
  }

  function markDirty(key: string): void {
    if (!key) return;
    const gs = schema.find((g) => g.fields.some((f) => f.key === key));
    if (!gs) return;
    dirtyFields[gs.group] = dirtyFields[gs.group] || {};
    const ctrl = panel.querySelector(`[data-field="${cssEscape(key)}"]`) as HTMLElement | null;
    if (ctrl && fieldMatchesSaved(ctrl, gs.group, key)) {
      delete dirtyFields[gs.group][key];
    } else {
      dirtyFields[gs.group][key] = true;
    }
    if (Object.keys(dirtyFields[gs.group]).length) dirty.add(gs.group);
    else dirty.delete(gs.group);
    refreshDirtyIndicators();
  }

  function refreshDirtyIndicators(): void {
    for (const t of Array.from(tabBar.children)) {
      const btn = t as HTMLElement;
      const tab = SETTINGS_TABS.find((x) => x.id === btn.getAttribute('data-tab'));
      const hasDirty = tab && tab.groups.some((g) => dirty.has(g));
      const dot = btn.querySelector('.adm-dirty-dot');
      if (hasDirty && !dot) btn.appendChild(el('span', { class: 'adm-dirty-dot', title: '有未保存修改' }));
      else if (!hasDirty && dot) dot.remove();
    }
  }

  function bindDirtyTracking(): void {
    panel.addEventListener('input', (e) => {
      const node = (e.target as HTMLElement).closest('[data-field]') as HTMLElement | null;
      if (node) markDirty(node.dataset.field || '');
    });
    panel.addEventListener('change', (e) => {
      const node = (e.target as HTMLElement).closest('[data-field]') as HTMLElement | null;
      if (node) {
        markDirty(node.dataset.field || '');
        if (node.dataset.field === 'mail.enabled') syncMailFields();
        if (node.dataset.field === 'redis.enabled') syncRedisFields();
      }
    });
  }

  function syncMailFields(): void {
    const enabledInput = panel.querySelector('[data-field="mail.enabled"]') as HTMLInputElement | null;
    const enabled = enabledInput ? enabledInput.checked : true;
    for (const dep of Array.from(panel.querySelectorAll('[data-mail-dep]'))) {
      dep.classList.toggle('is-mail-dep', !enabled);
      for (const ctrl of Array.from(dep.querySelectorAll('[data-field]'))) (ctrl as HTMLInputElement).disabled = !enabled;
    }
  }

  function syncRedisFields(): void {
    const enabledInput = panel.querySelector('[data-field="redis.enabled"]') as HTMLInputElement | null;
    const enabled = enabledInput ? enabledInput.checked : true;
    for (const dep of Array.from(panel.querySelectorAll('[data-redis-dep]'))) {
      dep.classList.toggle('is-mail-dep', !enabled);
      for (const ctrl of Array.from(dep.querySelectorAll('[data-field]'))) (ctrl as HTMLInputElement).disabled = !enabled;
    }
  }

  function collectPatch(scope: HTMLElement): { patch: AdminSettingsGroup; invalid: boolean } {
    const patch: AdminSettingsGroup = {};
    let invalid = false;
    for (const node of Array.from(scope.querySelectorAll('[data-field]'))) {
      const el2 = node as HTMLElement;
      const key = el2.dataset.field;
      if (!key) continue;
      for (const err of Array.from(scope.querySelectorAll(`[data-field-error="${cssEscape(key)}"]`))) {
        (err as HTMLElement).textContent = '';
        (err as HTMLElement).hidden = true;
      }
      el2.classList.remove('is-invalid');
      switch (el2.dataset.type) {
        case 'bool':
          patch[key] = (el2 as HTMLInputElement).checked;
          break;
        case 'number': {
          const min = Number(el2.dataset.min) || 0;
          const hasHardMax = el2.dataset.max !== undefined && el2.dataset.max !== '';
          const hardMax = hasHardMax ? Number(el2.dataset.max) : null;
          if (el2.dataset.byte !== undefined) {
            const num = el2.querySelector('[data-bf-value]') as HTMLInputElement | null;
            const sel = el2.querySelector('[data-bf-unit]') as HTMLSelectElement | null;
            const unit = sel ? sel.value : 'MB';
            const n = displayToBytes(num ? num.value : '', unit);
            const err = scope.querySelector(`[data-field-error="${cssEscape(key)}"]`) as HTMLElement | null;
            if (!Number.isFinite(n) || n < min || n > INT64_MAX) {
              invalid = true;
              el2.classList.add('is-invalid');
              if (err) { err.textContent = `请输入不小于 0 且不超过 ${INT64_MAX} 的数值（0 表示不设限）`; err.hidden = false; }
              continue;
            }
            patch[key] = Math.round(n);
            break;
          }
          const n = Number((el2 as HTMLInputElement).value);
          if (!Number.isInteger(n) || n < min || n > INT64_MAX || (hardMax !== null && n > hardMax)) {
            invalid = true;
            el2.classList.add('is-invalid');
            const err = scope.querySelector(`[data-field-error="${cssEscape(key)}"]`) as HTMLElement | null;
            if (err) {
              err.textContent = hardMax !== null
                ? `必须是 ${min} ~ ${hardMax} 之间的整数`
                : `请输入不小于 0 且不超过 ${INT64_MAX} 的整数`;
              err.hidden = false;
            }
            continue;
          }
          patch[key] = n;
          break;
        }
        case 'tags': {
          const exts = Array.from(el2.querySelectorAll('.adm-tag')).map((t) => (t as HTMLElement).dataset.ext);
          patch[key] = exts.join(',');
          break;
        }
        default: {
          const input = el2 as HTMLInputElement;
          if (input.type === 'password' && input.value === '') continue;
          if (el2.dataset.revealed === '1') continue;
          patch[key] = input.value;
        }
      }
    }
    return { patch, invalid };
  }

  async function saveAll(): Promise<void> {
    if (!dirty.size) { toast('没有需要保存的修改', 'info'); return; }
    const body: Record<string, AdminSettingsGroup> = {};
    const dirtyGroups = schema.filter((g) => dirty.has(g.group));
    for (const g of dirtyGroups) {
      const scope = panel.querySelector(`.adm-wide-group[data-group="${cssEscape(g.group)}"]`) as HTMLElement | null;
      if (!scope) continue;
      const { patch, invalid } = collectPatch(scope);
      if (invalid) {
        revealGroup(g.group);
        toast('存在超出允许范围的字段，请修正后再保存', 'error');
        return;
      }
      body[g.group] = patch;
    }
    if (!Object.keys(body).length) { toast('没有需要保存的修改', 'info'); return; }

    if (body.database) {
      const ok = await confirmAdminAction({
        title: '切换数据库',
        message: '保存后将立即切换到新的数据库连接，且不会自动迁移或播种任何数据。请确认你已先将原数据库的完整数据迁移到新数据库；若未迁移，切换后数据将丢失，程序可能无法启动。确定继续保存吗？',
        confirmText: '确认保存',
        danger: true,
      });
      if (!ok) return;
    }

    saveAllBtn.disabled = true;
    try {
      const result = await adminSettingsUpdate(body);
      if (disposed) return;
      values = result.settings;
      dirty.clear();
      for (const k of Object.keys(dirtyFields)) delete dirtyFields[k];
      for (const k of Object.keys(drafts)) delete drafts[k];
      toast('设置已保存并即时生效', 'success');
      applyRejectedExtensions(result.rejected_extensions);
      for (const input of Array.from(panel.querySelectorAll('input[type="password"], input[data-revealed]'))) {
        const el2 = input as HTMLInputElement;
        el2.value = '';
        el2.type = 'password';
        delete el2.dataset.revealed;
      }
      for (const btn of Array.from(panel.querySelectorAll('[data-reveal]'))) {
        clear(btn as HTMLElement);
        btn.appendChild(bi('eye'));
        btn.setAttribute('aria-label', '显示已保存口令');
        btn.setAttribute('title', '显示已保存口令');
        btn.setAttribute('aria-pressed', 'false');
      }
      refreshDirtyIndicators();
      renderWide();
    } catch (error) {
      if (disposed) return;
      applyFieldErrors(error);
      toast(describeAdminError(error), 'error');
    } finally {
      saveAllBtn.disabled = false;
    }
  }

  function revealGroup(group: string): void {
    const tab = SETTINGS_TABS.find((x) => x.groups.includes(group));
    if (tab) activateTab(tab.id);
  }

  function applyRejectedExtensions(rejected: string[]): void {
    if (!rejected.length) return;
    for (const box of Array.from(panel.querySelectorAll('[data-rejected]'))) {
      clear(box as HTMLElement);
      for (const ext of rejected) {
        const chip = el('span', { class: 'adm-tag', title: '该类型存在安全风险，禁止开放' }, ext);
        chip.appendChild(bi('slash-circle'));
        box.appendChild(chip);
      }
    }
  }

  function applyFieldErrors(error: unknown): void {
    const fields = (error as Partial<ClientError>)?.fields;
    if (!fields) return;
    for (const [key, text] of Object.entries(fields)) {
      const errEl = panel.querySelector(`[data-field-error="${cssEscape(key)}"]`) as HTMLElement | null;
      const input = panel.querySelector(`[data-field="${cssEscape(key)}"]`) as HTMLElement | null;
      if (errEl) { errEl.textContent = String(text); errEl.hidden = false; }
      if (input) input.classList.add('is-invalid');
    }
  }

  async function testMail(): Promise<void> {
    const content = el('div', { class: 'admin-dialog-form' });
    const label = el('label', {}, '收件邮箱');
    const input = el('input', { type: 'email', placeholder: 'you@example.com', autocomplete: 'off' });
    label.appendChild(input);
    const errorBox = el('p', { class: 'error', role: 'alert' });
    content.append(label, errorBox);
    const footer = el('div', { class: 'admin-modal-actions' });
    const cancel = el('button', { type: 'button' }, '取消');
    const send = el('button', { type: 'button', class: 'primary' }, '发送');
    footer.append(cancel, send);
    const close = trackedModal({ title: '发送 SMTP 测试邮件', content, footer });
    cancel.addEventListener('click', close);
    send.addEventListener('click', () => {
      void (async () => {
        const to = input.value.trim();
        if (!validAdminEmail(to)) {
          errorBox.textContent = '请输入合法的收件邮箱';
          return;
        }
        send.disabled = true;
        send.textContent = '发送中…';
        try {
          await adminMailTest(to);
          close();
          toast(`测试邮件已发送至 ${to}`, 'success');
        } catch (error) {
          errorBox.textContent = describeAdminError(error);
        } finally {
          send.disabled = false;
          send.textContent = '发送';
        }
      })();
    });
    input.focus();
  }

  function setTestBusy(btn: HTMLButtonElement, busy: boolean, iconName: string, label: string): void {
    if (busy) {
      btn.dataset.origIcon = iconName;
      btn.dataset.origLabel = label;
      btn.disabled = true;
      btn.setAttribute('aria-busy', 'true');
      clear(btn);
      btn.append(bi('arrow-repeat'), el('span', {}, ' 测试中…'));
      return;
    }
    btn.disabled = false;
    btn.removeAttribute('aria-busy');
    clear(btn);
    btn.append(bi(btn.dataset.origIcon || iconName), el('span', {}, ` ${btn.dataset.origLabel || label}`));
    delete btn.dataset.origIcon;
    delete btn.dataset.origLabel;
  }

  async function testRedis(btn: HTMLButtonElement): Promise<void> {
    const scope = panel.querySelector('.adm-wide-group[data-group="redis"]') as HTMLElement | null;
    if (!scope) return;
    const { patch, invalid } = collectPatch(scope);
    if (invalid) {
      toast('Redis 配置存在超出允许范围的字段，请修正后再测试', 'error');
      return;
    }
    const request: AdminRedisTestRequest = {
      addr: String(patch['redis.addr'] ?? ''),
      username: String(patch['redis.username'] ?? ''),
      db: Number(patch['redis.db'] ?? 0),
      enabled: Boolean(patch['redis.enabled']),
    };
    if (patch['redis.password'] !== undefined) request.password = String(patch['redis.password']);
    setTestBusy(btn, true, 'database-check', '测试连接');
    try {
      await adminRedisTest(request);
      toast('Redis 连接正常', 'success');
    } catch (error) {
      toast(describeAdminError(error), 'error');
    } finally {
      setTestBusy(btn, false, 'database-check', '测试连接');
    }
  }

  async function testDatabase(btn: HTMLButtonElement): Promise<void> {
    const scope = panel.querySelector('.adm-wide-group[data-group="database"]') as HTMLElement | null;
    if (!scope) return;
    const { patch, invalid } = collectPatch(scope);
    if (invalid) {
      toast('数据库配置存在超出允许范围的字段，请修正后再测试', 'error');
      return;
    }
    const request: AdminDatabaseTestRequest = {
      host: String(patch['database.host'] ?? ''),
      port: Number(patch['database.port'] ?? 3306),
      database: String(patch['database.database'] ?? ''),
      user: String(patch['database.user'] ?? ''),
    };
    if (patch['database.password'] !== undefined) request.password = String(patch['database.password']);
    setTestBusy(btn, true, 'database-check', '测试连接');
    try {
      await adminDatabaseTest(request);
      toast('数据库连接正常', 'success');
    } catch (error) {
      toast(describeAdminError(error), 'error');
    } finally {
      setTestBusy(btn, false, 'database-check', '测试连接');
    }
  }

  async function toggleSecretReveal(btn: HTMLElement, input: HTMLInputElement): Promise<void> {
    if (input.dataset.revealed === '1') {
      input.value = '';
      input.type = 'password';
      input.dataset.revealed = '0';
      clear(btn);
      btn.appendChild(bi('eye'));
      btn.setAttribute('aria-label', '显示已保存口令');
      btn.setAttribute('title', '显示已保存口令');
      btn.setAttribute('aria-pressed', 'false');
      return;
    }
    (btn as HTMLButtonElement).disabled = true;
    btn.setAttribute('aria-busy', 'true');
    clear(btn);
    btn.appendChild(bi('hourglass-split'));
    try {
      const result = await adminSecretReveal(btn.getAttribute('data-reveal') || '');
      input.value = result.value || '';
      input.type = 'text';
      input.dataset.revealed = '1';
      input.addEventListener('input', () => { delete input.dataset.revealed; }, { once: true });
      clear(btn);
      btn.appendChild(bi('eye-slash'));
      btn.setAttribute('aria-label', '隐藏口令');
      btn.setAttribute('title', '隐藏口令');
      btn.setAttribute('aria-pressed', 'true');
    } catch (error) {
      toast(describeAdminError(error), 'error');
    } finally {
      (btn as HTMLButtonElement).disabled = false;
      btn.removeAttribute('aria-busy');
    }
  }

  function bindSecretReveal(): void {
    if (panel.dataset.secretRevealBound === '1') return;
    panel.dataset.secretRevealBound = '1';
    panel.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('[data-reveal]') as HTMLElement | null;
      if (!btn || !panel.contains(btn)) return;
      const field = btn.closest('.adm-secret-field');
      const input = field ? field.querySelector('input') as HTMLInputElement | null : null;
      if (input) void toggleSecretReveal(btn, input);
    });
  }

  saveAllBtn.addEventListener('click', () => void saveAll());

  void initialize();
  return () => {
    disposed = true;
    tagsCleanup?.();
    for (const close of Array.from(dialogClosers)) close();
    clear(root);
  };
}

function b64(s: string): string {
  return s.replace(/[^a-z0-9_-]/g, '-');
}

function cssEscape(s: string): string {
  return s.replace(/["\\]/g, '\\$&');
}
