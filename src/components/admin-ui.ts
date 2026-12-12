// 管理后台共用 UI：确认框、错误文案、游标分页、格式化与局部样式

import { clear, el } from '../core/dom';
import { storageGet, storageSet } from '../core/storage';
import { errorText } from '../core/messages';
import { openConfirm } from './modal';
import type { ClientError } from '../ipc/client';

/** 把服务端字段级错误放在最前，确保“末位管理员”等具体原因不被通用文案覆盖 */
export function describeAdminError(error: unknown): string {
  if (error && typeof error === 'object') {
    const candidate = error as Partial<ClientError>;
    if (candidate.fields) {
      const first = Object.values(candidate.fields).find((value) => String(value).length > 0);
      if (first !== undefined) return String(first);
    }
    if (typeof candidate.code === 'string' && typeof candidate.message === 'string') {
      return errorText(candidate as ClientError);
    }
  }
  return '操作失败，请稍后重试';
}

/** Promise 化确认框，所有危险写操作均在调用 IPC 前等待用户确认 */
export function confirmAdminAction(options: {
  title: string;
  message: string;
  confirmText: string;
  danger?: boolean;
}): Promise<boolean> {
  return new Promise((resolve) => {
    openConfirm({
      title: options.title,
      message: options.message,
      confirmText: options.confirmText,
      danger: options.danger ?? true,
      onConfirm: () => resolve(true),
      onCancel: () => resolve(false),
    });
  });
}

export function formatAdminDate(raw: string | null): string {
  if (!raw) return '—';
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw;
  return date.toLocaleString('zh-CN', { hour12: false });
}

export function formatAdminBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return '—';
  if (Math.abs(bytes) < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
  let value = bytes;
  let index = -1;
  do {
    value /= 1024;
    index += 1;
  } while (Math.abs(value) >= 1024 && index < units.length - 1);
  const digits = Math.abs(value) >= 100 ? 0 : Math.abs(value) >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[index]}`;
}

export function validAdminEmail(raw: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw);
}

export function adminTableMessage(tbody: HTMLElement, columns: number, message: string): void {
  clear(tbody);
  const row = el('tr');
  const cell = el('td', { class: 'admin-empty', colspan: String(columns) }, message);
  row.appendChild(cell);
  tbody.appendChild(row);
}

/** 仅依赖服务端不透明游标的前后端分页控件 */
/** 三个后台页统一的分页档位；与服务端单页上限一致。 */
const ADMIN_PAGE_SIZES = [10, 20, 50, 100];

/**
 * 统一页码控件（UI/UX Pro Max：Form Labels + 稳定布局 + 焦点可见）。
 * 显示为「当前页/总页数」，如 1/2；只有当前页数字可直接编辑，回车提交、Esc 取消。
 * 外观为圆角矩形，与上一页/下一页同高。
 */
function createPageInput(options: {
  ariaLabel: string;
  getValue: () => string;
  getTotal: () => string;
  getMax: () => number;
  onSubmit: (value: number) => void;
}): { box: HTMLElement; input: HTMLInputElement; totalLabel: HTMLElement } {
  const input = el('input', {
    type: 'text',
    class: 'admin-pager-edit',
    inputmode: 'numeric',
    maxlength: '4',
    'aria-label': options.ariaLabel,
    title: '直接编辑当前页，回车跳转',
  });
  // 用 label 包裹 input 形成隐式关联：键盘/读屏用户明确知道这是页码输入
  const label = el('label', { class: 'admin-pager-label', title: options.ariaLabel });
  label.appendChild(input);
  const totalLabel = el('span', { class: 'admin-pager-total-pages' }, options.getTotal());
  const box = el('span', {
    class: 'admin-pager-page',
    tabindex: '0',
    role: 'group',
    'aria-label': options.ariaLabel,
  });
  box.append(label, el('span', { class: 'admin-pager-sep' }, '/'), totalLabel);

  const commit = (): void => {
    const parsed = Number(input.value);
    if (!Number.isInteger(parsed) || parsed < 1) {
      input.value = options.getValue();
      return;
    }
    // 超出总页数时钳制到最后一页，并把输入框回填为实际跳转的页码
    const value = Math.min(parsed, options.getMax());
    input.value = String(value);
    options.onSubmit(value);
    input.blur();
  };
  const beginEdit = (): void => {
    input.value = options.getValue();
    input.focus();
    input.select();
  };
  box.addEventListener('click', beginEdit);
  box.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === 'F2') {
      event.preventDefault();
      beginEdit();
    }
  });
  input.addEventListener('click', (event) => event.stopPropagation());
  input.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      input.value = options.getValue();
      input.blur();
    }
  });
  input.addEventListener('input', () => {
    input.value = input.value.replace(/\D/g, '');
  });
  return { box, input, totalLabel };
}

export class AdminCursorPager {
  readonly element: HTMLElement;
  private readonly previousButton: HTMLButtonElement;
  private readonly nextButton: HTMLButtonElement;
  private readonly pageBox: HTMLElement;
  private readonly editInput: HTMLInputElement;
  private readonly totalLabel: HTMLElement;
  private readonly sizeSelect: HTMLSelectElement;
  readonly pageSize: number;
  private currentPage = 0;
  private hasMore = false;

  constructor(
    onPage: (page: number) => void,
    onPageSize?: (size: number) => void,
    sizeKey = 'admin.cursor.page-size',
  ) {
    this.element = el('nav', { class: 'admin-pager', 'aria-label': '分页' });
    this.previousButton = el('button', { type: 'button' }, '上一页');
    this.nextButton = el('button', { type: 'button' }, '下一页');
    const pageInput = createPageInput({
      ariaLabel: '输入页码后按回车跳转',
      getValue: () => String(this.currentPage + 1),
      // 游标分页无服务端总页数：hasMore 时至少还有一页，显示下界
      getTotal: () => String(this.currentPage + 1 + (this.hasMore ? 1 : 0)),
      getMax: () => this.currentPage + 1 + (this.hasMore ? 1 : 0),
      onSubmit: (value) => onPage(value - 1),
    });
    this.pageBox = pageInput.box;
    this.editInput = pageInput.input;
    this.totalLabel = pageInput.totalLabel;
    this.sizeSelect = el('select', { class: 'admin-pager-size', 'aria-label': '每页显示条数' });
    for (const size of ADMIN_PAGE_SIZES) {
      this.sizeSelect.appendChild(el('option', { value: String(size) }, `${size} 条/页`));
    }
    let saved = 20;
    try {
      const value = Number(localStorage.getItem(sizeKey));
      if (ADMIN_PAGE_SIZES.includes(value)) saved = value;
    } catch {
      // localStorage 不可用时用默认值
    }
    this.pageSize = saved;
    this.sizeSelect.value = String(saved);
    this.sizeSelect.addEventListener('change', () => {
      const size = Number(this.sizeSelect.value);
      try {
        localStorage.setItem(sizeKey, String(size));
      } catch {
        // 忽略存储失败
      }
      onPageSize?.(size);
    });
    // 三页统一：上一页 → 页码 → 下一页 → 每页条数（无首页按钮）
    this.element.append(
      this.previousButton,
      this.pageBox,
      this.nextButton,
      this.sizeSelect,
    );

    this.previousButton.addEventListener('click', () => onPage(Math.max(0, this.currentPage - 1)));
    this.nextButton.addEventListener('click', () => {
      if (this.hasMore) onPage(this.currentPage + 1);
    });
    this.update = (page, next, loading = false): void => {
      this.currentPage = page;
      this.hasMore = next;
      this.editInput.value = String(page + 1);
      this.totalLabel.textContent = String(page + 1 + (next ? 1 : 0));
      this.previousButton.disabled = loading || page === 0;
      // 始终保留"下一页"，禁用即可，避免控件在末页消失造成布局跳动
      this.nextButton.disabled = loading || !next;
      this.nextButton.hidden = false;
    };
  }

  readonly update: (page: number, hasMore: boolean, loading?: boolean) => void;
}

/**
 * 页码分页控件：总条数 + 上一页 + 页码胶囊（可点击跳页）+ 下一页 + 每页条数。
 *
 * 跳页采用胶囊内联编辑：点击当前页号进入编辑态，回车提交、Esc 取消、
 * 上下键步进，失焦时提交；非法页号标红并留在编辑态。
 */
export class AdminPagePager {
  readonly element: HTMLElement;
  private readonly totalCountLabel: HTMLElement;
  private readonly previousButton: HTMLButtonElement;
  private readonly nextButton: HTMLButtonElement;
  private readonly pageBox: HTMLElement;
  private readonly editInput: HTMLInputElement;
  private readonly totalPagesLabel: HTMLElement;
  private readonly sizeSelect: HTMLSelectElement;

  private page = 1;
  private pageSize = 20;
  private total = 0;
  private totalPages = 1;
  private readonly onPage: (page: number, pageSize: number) => void;

  /** sizeKey 为每页条数的本地存储键，两个页签各自记忆。 */
  constructor(onPage: (page: number, pageSize: number) => void, sizeKey: string) {
    this.onPage = onPage;
    this.element = el('nav', { class: 'admin-pager', 'aria-label': '分页' });
    this.totalCountLabel = el('span', { class: 'admin-pager-total' }, '共 0 条');
    this.previousButton = el('button', { type: 'button' }, '上一页');
    this.nextButton = el('button', { type: 'button' }, '下一页');
    const pageInput = createPageInput({
      ariaLabel: '输入页码后按回车跳转',
      getValue: () => String(this.page),
      getTotal: () => String(this.totalPages),
      getMax: () => this.totalPages,
      onSubmit: (value) => {
        if (value === this.page) return;
        this.page = value;
        this.render();
        this.onPage(this.page, this.pageSize);
      },
    });
    this.pageBox = pageInput.box;
    this.editInput = pageInput.input;
    this.totalPagesLabel = pageInput.totalLabel;
    this.sizeSelect = el('select', { class: 'admin-pager-size', 'aria-label': '每页显示条数' });
    for (const size of ADMIN_PAGE_SIZES) {
      this.sizeSelect.appendChild(el('option', { value: String(size) }, `${size} 条/页`));
    }

    // 三页统一：总数 → 上一页 → 页码 → 下一页 → 每页条数（无首页按钮）
    this.element.append(
      this.totalCountLabel,
      this.previousButton,
      this.pageBox,
      this.nextButton,
      this.sizeSelect,
    );

    this.pageSize = this.readStoredSize(sizeKey);
    this.sizeSelect.value = String(this.pageSize);
    this.render();

    this.sizeSelect.addEventListener('change', () => {
      this.pageSize = Number(this.sizeSelect.value) || 20;
      this.storeSize(sizeKey, this.pageSize);
      this.page = 1;
      this.render();
      this.onPage(this.page, this.pageSize);
    });
    this.previousButton.addEventListener('click', () => {
      if (this.page <= 1) return;
      this.page -= 1;
      this.render();
      this.onPage(this.page, this.pageSize);
    });
    this.nextButton.addEventListener('click', () => {
      if (this.page >= this.totalPages) return;
      this.page += 1;
      this.render();
      this.onPage(this.page, this.pageSize);
    });
  }

  /**
   * 设置总条数；页数随之重算。
   *
   * 返回 true 表示当前页因总条数变少而回落到最后一页，
   * 调用方需在解除加载锁后重新拉取该页数据。
   */
  setTotal(total: number): boolean {
    this.total = Number(total) || 0;
    const before = this.page;
    this.render();
    return this.page !== before;
  }

  /** 回到第 1 页；筛选条件变化后调用。 */
  reset(): void {
    this.page = 1;
    this.render();
  }

  /** 当前页号（1 起）。 */
  currentPage(): number {
    return this.page;
  }

  /** 当前每页条数。 */
  currentPageSize(): number {
    return this.pageSize;
  }

  private render(): void {
    this.totalPages = Math.max(1, Math.ceil(this.total / this.pageSize));
    if (this.page > this.totalPages) this.page = this.totalPages;
    if (this.page < 1) this.page = 1;
    this.editInput.value = String(this.page);
    this.totalPagesLabel.textContent = String(this.totalPages);
    this.totalCountLabel.textContent = `共 ${this.total} 条`;
    this.pageBox.classList.toggle('is-single', this.totalPages <= 1);
    this.previousButton.disabled = this.page <= 1;
    this.nextButton.disabled = this.page >= this.totalPages;
  }

  private readStoredSize(sizeKey: string): number {
    try {
      const saved = Number(storageGet(sizeKey));
      if (ADMIN_PAGE_SIZES.includes(saved)) return saved;
    } catch {
      // localStorage 不可用时用默认值
    }
    return 20;
  }

  private storeSize(sizeKey: string, size: number): void {
    try {
      storageSet(sizeKey, String(size));
    } catch {
      // localStorage 不可用时忽略
    }
  }
}

/** 样式限定在 admin-app 内，避免修改共享样式文件 */
export function createAdminStyles(): HTMLStyleElement {
  const style = el('style');
  style.textContent = `
.admin-app{height:100%;overflow:auto;background:var(--bg-app);color:var(--text)}
/* 内容区此前没有样式定义，宽度由内容撑开；显式约束后子元素才会随主区一起收缩 */
.admin-content{width:100%;min-width:0;box-sizing:border-box;padding:var(--space-5) var(--space-6) var(--space-8)}
.admin-shell{min-height:100%;display:grid;grid-template-columns:210px minmax(0,1fr);grid-template-rows:auto 1fr}
.admin-header{grid-column:1/-1;display:flex;align-items:center;gap:16px;min-height:64px;padding:0 24px;border-bottom:1px solid var(--border);background:var(--bg-surface)}
.admin-header h1{margin:0;font-size:22px}.admin-header .admin-spacer{flex:1}
.admin-tabs{display:flex;flex-direction:column;gap:5px;padding:18px 12px;border-right:1px solid var(--border);background:var(--bg-surface);overflow:auto}
.admin-tab{border:0;border-radius:8px;background:transparent;padding:10px 14px;white-space:nowrap;text-align:left;color:var(--text-subtle)}
.admin-tab:hover{background:var(--bg-subtle);color:var(--text)}.admin-tab.is-active{background:var(--c-primary-weak);color:var(--c-primary);font-weight:500}
.admin-shell>div:last-child{width:100%;max-width:1280px;min-width:0;padding:28px 32px 60px;box-sizing:border-box}
.admin-panel{width:100%;min-width:0;padding-bottom:24px}.admin-toolbar{display:flex;align-items:end;gap:12px;flex-wrap:wrap;margin-bottom:16px}
/* 工具栏控件统一高度：原生 input/select/date 控件各有内建高度（39/47/37px），需显式归一 */
.admin-toolbar input,.admin-toolbar select,.admin-toolbar button{height:var(--control-h);min-height:var(--control-h);box-sizing:border-box}
.admin-toolbar input,.admin-toolbar select{padding:0 10px}
.admin-toolbar button{padding:0 13px}
.admin-toolbar label,.admin-dialog-form label{display:flex;flex-direction:column;gap:5px;font-size:13px;color:var(--text-subtle)}
.admin-toolbar input,.admin-toolbar select{min-width:150px}.admin-toolbar .admin-grow{flex:1;min-width:220px}
/* 原生日期时间控件内建宽度大，统一与其它输入框同宽 */
.admin-audit-filter input[type=datetime-local],.admin-audit-filter input[type=date]{min-width:150px;width:150px}
.admin-table-wrap{overflow:auto;overscroll-behavior:contain;border:1px solid var(--border);border-radius:var(--radius);background:var(--bg-surface)}
/* 表格下限压到 760px，操作列按钮可换行，避免窄窗口把末列挤出可视区 */
.admin-table{border-collapse:collapse;width:100%;min-width:760px;font-size:13px}
.admin-table th,.admin-table td{padding:11px 12px;border-bottom:1px solid var(--border);text-align:left;vertical-align:middle}
.admin-table th{background:var(--bg-subtle);color:var(--text-subtle);font-weight:600;white-space:nowrap}
.admin-table tr:last-child td{border-bottom:0}.admin-table td{max-width:360px;overflow-wrap:anywhere}
.admin-actions{display:flex;gap:6px;flex-wrap:wrap;min-width:0}.admin-actions button{padding:4px 8px;font-size:12px}
.admin-status,.admin-role{display:inline-block;padding:2px 8px;border-radius:999px;background:var(--bg-subtle);white-space:nowrap}
.admin-status.is-active{color:var(--c-success)}.admin-status.is-inactive,.admin-danger-text{color:var(--c-danger)}
.admin-role.is-admin{color:var(--c-primary)}.admin-usage{white-space:nowrap}.admin-over{color:var(--c-danger)}
.admin-empty{text-align:center!important;color:var(--text-muted);padding:32px!important}
/* 三个后台页分页统一：上一页 → 页码 → 下一页 → 每页条数（无首页按钮） */
.admin-pager{display:flex;justify-content:flex-end;align-items:center;gap:8px;flex-wrap:wrap;margin-top:14px;margin-bottom:24px;padding-bottom:8px}
/* 所有控件严格同高 32px、同一圆角，避免高度参差；上下页同色，无强调色 */
.admin-pager button,.admin-pager .admin-pager-page,.admin-pager .admin-pager-size{height:32px;min-height:32px;line-height:30px;box-sizing:border-box;border:1px solid var(--border-strong);border-radius:var(--radius-sm,8px);background:var(--bg-surface);color:var(--text);font-size:13px;display:inline-flex;align-items:center;justify-content:center}
.admin-pager button{padding:0 12px}
.admin-pager button:disabled{opacity:.5;cursor:not-allowed}
.admin-pager-total{color:var(--text-muted);font-size:13px;margin-right:auto}
/* 保留原生 appearance 才能弹出下拉；固定 height 与按钮对齐 */
.admin-pager .admin-pager-size{appearance:auto;-webkit-appearance:menulist;padding:0 8px;line-height:normal}
/* 页码控件「当前页/总页数」：只有当前页数字可编辑；宽度按 4 位数预留，多位数不截断 */
.admin-pager-page{min-width:82px;padding:0 10px;cursor:pointer;gap:3px}
.admin-pager-page.is-single{cursor:default}
.admin-pager-label{display:flex;align-items:center;justify-content:center;height:100%}
.admin-pager-label:focus-within{outline:2px solid var(--focus-ring,var(--c-primary));outline-offset:1px;border-radius:var(--radius-sm,8px)}
.admin-pager-sep{color:var(--text-muted)}
.admin-pager-total-pages{color:var(--text-muted);text-align:center;min-width:2.6em}
.admin-pager-edit{width:2.6em;border:0;outline:none;text-align:right;font-size:13px;background:transparent;color:inherit;padding:0}
.admin-card{padding:20px;border:1px solid var(--border);border-radius:var(--radius);background:var(--bg-surface);min-width:0}
.admin-card-head{display:flex;align-items:center;gap:10px;margin-bottom:16px}.admin-card-head h2,.admin-card-head h3{margin:0;font-size:17px;flex:1}
.admin-card-head-text{flex:1;min-width:0}
.admin-card-meta{margin:2px 0 0;color:var(--text-muted);font-size:12px}
.admin-card-icon{display:grid;place-items:center;width:32px;height:32px;flex:0 0 auto;border-radius:8px;background:var(--accent-soft);color:var(--accent)}
.admin-fields{display:flex;flex-direction:column;gap:14px}.admin-field{display:grid;grid-template-columns:minmax(150px,1fr) 2fr;gap:14px;align-items:start}
.admin-field-label{padding-top:8px;min-width:0;overflow-wrap:anywhere}.admin-field-control{min-width:0}.admin-field-control>input:not([type=checkbox]),.admin-field-control>select{width:100%}
.admin-field-error{color:var(--c-danger);font-size:12px;min-height:0;margin:4px 0 0}.admin-field-error:empty{display:none}
.admin-hint{color:var(--text-muted);font-size:12px;margin:5px 0 0}.admin-switch{display:flex;align-items:center;gap:8px;padding-top:6px}
.admin-card-footer{display:flex;justify-content:flex-end;gap:8px;margin-top:0}.admin-card-footer button{height:var(--control-h);min-height:var(--control-h);box-sizing:border-box;padding:0 13px}.admin-check{display:flex!important;flex-direction:row!important;align-items:center;gap:8px}
/* ---- 站点设置页：与 Web 端 admin.css 对齐（adm-* 类名 + bootstrap-icons）---- */
.adm-settings-wide{max-width:1150px;margin:0 auto;display:flex;flex-direction:column;gap:var(--space-5)}
.adm-pane-head{margin-bottom:20px}
.adm-pane-head h1{font-size:22px;font-weight:600;margin:0 0 5px}
.adm-pane-sub{color:var(--text-muted);margin:0;font-size:13.5px}
.adm-settings-head{display:flex;align-items:center;justify-content:space-between;gap:16px}
.adm-settings-head-tools{display:flex;align-items:center;gap:12px}
.adm-empty{text-align:center;color:var(--text-faint);padding:32px 12px}
/* 按钮与表单控件（作用域限定，替代 Web 端 Bootstrap 组件） */
.adm-settings-wide .btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:36px;padding:0 14px;border-radius:var(--radius-sm);border:1px solid var(--control-border);background:var(--bg-surface);color:var(--text-primary);font-size:14px;font-weight:500;font-family:inherit;line-height:1;white-space:nowrap;cursor:pointer;transition:background .18s ease,border-color .18s ease,color .18s ease}
.adm-settings-wide .btn:hover:not(:disabled){background:var(--bg-hover)}
.adm-settings-wide .btn:disabled{opacity:.5;cursor:not-allowed}
.adm-settings-wide .btn-sm{height:30px;padding:0 11px;font-size:13px}
.adm-settings-wide .btn-primary{background:var(--primary);border-color:var(--primary);color:var(--on-primary)}
.adm-settings-wide .btn-primary:hover:not(:disabled){background:var(--primary-hover)}
.adm-settings-wide .btn-outline-secondary{background:var(--bg-surface);border-color:var(--control-border);color:var(--text-secondary)}
.adm-settings-wide .btn-outline-secondary:hover:not(:disabled){background:var(--bg-hover);color:var(--text-primary)}
.adm-settings-wide .form-control,.adm-settings-wide .form-select{width:100%;height:38px;min-height:38px;box-sizing:border-box;padding:8px 12px;font-size:13.5px;line-height:20px;font-family:inherit;color:var(--text-primary);background:var(--bg-surface);border:1px solid var(--control-border);border-radius:var(--radius-sm);transition:border-color .18s ease,box-shadow .18s ease}
.adm-settings-wide .form-control::placeholder{color:var(--text-faint)}
.adm-settings-wide .form-control:focus,.adm-settings-wide .form-select:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}
.adm-settings-wide .form-select{height:38px;min-height:38px;line-height:36px;padding:0 32px 0 12px;cursor:pointer}
.adm-settings-wide .form-control.is-invalid,.adm-settings-wide .form-select.is-invalid,.adm-settings-wide .is-invalid{border-color:var(--c-danger);box-shadow:0 0 0 3px var(--c-danger-weak)}
/* Tab 栏 */
.adm-settings-tabs{display:flex;gap:2px;border-bottom:1px solid var(--border);margin-bottom:24px}
.adm-settings-tab{position:relative;display:inline-flex;align-items:center;gap:8px;padding:11px 18px;font-size:14px;font-weight:500;color:var(--text-muted);background:transparent;border:0;border-bottom:2px solid transparent;cursor:pointer;transition:color .15s ease,border-color .15s ease;margin-bottom:-1px}
.adm-settings-tab:hover{color:var(--text-primary)}
.adm-settings-tab.is-active{color:var(--accent);font-weight:600;border-bottom-color:var(--accent)}
.adm-settings-tab i{font-size:16px}
.adm-settings-pane[hidden]{display:none}
.adm-dirty-dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--c-danger);margin-left:6px;flex:none}
.adm-settings-tab .adm-dirty-dot{position:absolute;top:8px;right:6px}
/* 分组块 */
.adm-wide-group{padding:4px 0 22px;margin-bottom:8px;border-bottom:1px solid var(--border)}
.adm-wide-group:last-child{border-bottom:0}
.adm-wide-group.is-danger{background:var(--c-danger-weak);border:1px solid var(--c-danger);border-radius:var(--radius);padding:14px 18px 18px;margin-bottom:16px}
.adm-wide-group.is-danger .adm-wide-fields{background:var(--bg-surface);border-color:var(--c-danger)}
.adm-wide-group-head{display:flex;align-items:center;gap:10px;margin-bottom:14px}
.adm-wide-group-head .adm-group-icon{width:30px;height:30px;border-radius:8px;flex:none;display:grid;place-items:center;font-size:15px;background:var(--accent-soft);color:var(--accent)}
.adm-wide-group.is-danger .adm-wide-group-head .adm-group-icon{background:var(--c-danger-weak);color:var(--c-danger)}
.adm-wide-group-head h3{margin:0;font-size:15.5px;font-weight:600;color:var(--text-primary)}
.adm-danger-badge{display:inline-flex;align-items:center;gap:4px;margin-left:auto;font-size:12px;font-weight:600;color:var(--c-danger)}
.adm-wide-group-actions{margin-left:auto;display:flex;align-items:center;gap:8px}
.adm-test-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-width:116px;height:30px;padding:0 12px;font-size:13px;line-height:1;white-space:nowrap}
.adm-test-btn i{display:inline-block;width:auto;height:auto;min-width:0;flex:none;font-size:14px;line-height:1;background:none;border-radius:0;color:inherit}
.adm-test-btn:hover,.adm-test-btn:focus-visible{color:var(--accent);border-color:var(--accent);background:var(--accent-soft)}
.adm-test-btn:disabled{opacity:.7;cursor:progress}
.adm-test-btn .bi-arrow-repeat,.adm-eye-btn .bi-hourglass-split{display:inline-block;animation:adm-spin .8s linear infinite}
@keyframes adm-spin{to{transform:rotate(360deg)}}
/* 字段卡片与字段行 */
.adm-wide-fields{background:var(--bg-surface);border:1px solid var(--border);border-radius:14px;box-shadow:var(--shadow-sm);padding:18px 22px;display:flex;flex-direction:column;gap:18px}
.adm-wide-fields .adm-wide-row{display:flex;align-items:flex-start;gap:16px;padding:0}
.adm-wide-label{flex:0 0 240px;display:flex;align-items:center;gap:6px;padding-top:6px}
.adm-wide-label label{font-size:13.5px;font-weight:500;color:var(--text-primary);margin:0}
.adm-wide-control{flex:1 1 auto;min-width:0}
.adm-wide-control .form-control,.adm-wide-control .form-select{max-width:440px}
.adm-wide-control .adm-tag-box{max-width:560px}
.adm-range-hint{font-size:12px;color:var(--text-faint);margin-top:5px}
.adm-field-error{font-size:12px;color:var(--c-danger);margin-top:5px}
/* 开关（与 Web 端 switch/track 一致） */
.adm-settings-wide .switch{position:relative;display:inline-block;width:40px;height:22px;flex:none;vertical-align:middle;cursor:pointer}
.adm-settings-wide .switch input{position:absolute;opacity:0;width:100%;height:100%;margin:0;cursor:pointer}
.adm-settings-wide .switch .track{position:absolute;inset:0;background:var(--control-border);border-radius:999px;transition:background .18s ease}
.adm-settings-wide .switch .track::after{content:"";position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:var(--bg-surface);transition:transform .18s ease;box-shadow:var(--shadow-sm)}
.adm-settings-wide .switch input:checked+.track{background:var(--accent)}
.adm-settings-wide .switch input:checked+.track::after{transform:translateX(18px)}
.adm-settings-wide .switch input:focus-visible~.track{outline:2px solid var(--focus-ring);outline-offset:2px}
/* 字节复合控件：大小输入框 + 单位下拉同高（38px），组合总宽与其它输入框一致（440px） */
.adm-byte-input{display:flex;align-items:stretch;gap:8px;flex-wrap:nowrap;width:100%;max-width:440px}
.adm-byte-input .form-control{flex:1 1 auto;min-width:0;max-width:none;width:auto;height:38px}
.adm-byte-input .form-select{flex:0 0 auto;width:auto;min-width:80px;height:38px;line-height:36px;padding:0 32px 0 12px}
/* 扩展名芯片 */
.adm-tag-box{display:flex;flex-wrap:wrap;gap:6px;border:1px solid var(--control-border);border-radius:var(--radius-sm);padding:6px 8px;min-height:38px;background:var(--bg-surface)}
.adm-tag-box:focus-within{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}
.adm-tag{display:inline-flex;align-items:center;gap:4px;padding:2px 6px 2px 9px;border-radius:6px;background:var(--accent-soft);color:var(--accent);font-size:12px;font-weight:500}
.adm-tag button{border:0;background:none;color:inherit;padding:0 2px;line-height:1;cursor:pointer}
.adm-tag-input{border:0;outline:none;flex:1 1 100px;min-width:90px;font-size:13px;padding:2px 4px;background:transparent;color:var(--text-primary)}
.adm-tag-rejected{margin-top:6px;display:flex;flex-wrap:wrap;gap:6px}
.adm-tag-rejected .adm-tag{background:var(--c-danger-weak);color:var(--c-danger);cursor:help}
/* 附件类型卡片控件 */
.adm-attachment-types .adm-tag-box-hidden{display:none}
.adm-att-toolbar{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;padding:10px 12px;margin-bottom:14px;background:var(--bg-subtle);border:1px solid var(--border);border-radius:var(--radius-sm)}
.adm-att-actions{display:flex;gap:8px;flex-wrap:wrap}
.adm-att-actions .btn{display:inline-flex;align-items:center;gap:4px}
.adm-att-count{font-size:12px;font-weight:600;color:var(--accent);font-variant-numeric:tabular-nums;white-space:nowrap}
.adm-att-group{margin-top:16px}
.adm-att-group:first-of-type{margin-top:0}
.adm-att-group-head{display:flex;align-items:center;gap:6px;margin-bottom:8px;color:var(--text-secondary)}
.adm-att-group-head>.bi{font-size:14px;color:var(--text-muted)}
.adm-att-group-title{font-size:13px;font-weight:600;color:var(--text-secondary)}
.adm-att-group-count{margin-left:auto;font-size:12px;color:var(--text-faint);font-variant-numeric:tabular-nums}
.adm-att-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(168px,1fr));gap:8px}
.adm-att-item{position:relative;display:flex;align-items:center;gap:8px;padding:9px 12px;margin:0;font-size:13px;font-weight:400;line-height:1.3;color:var(--text-primary);background:var(--bg-surface);border:1px solid var(--border);border-radius:var(--radius-sm);cursor:pointer;transition:border-color .18s ease,background-color .18s ease}
.adm-att-item:hover{border-color:var(--accent);background:var(--bg-hover)}
.adm-att-check{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border:1.5px solid var(--control-border);border-radius:5px;background:var(--bg-surface);color:transparent;transition:all .18s ease}
.adm-att-check .bi{font-size:12px;font-weight:700}
.adm-att-label{flex:1 1 auto;min-width:0}
.adm-att-ext{flex:0 0 auto;padding:1px 7px;font-family:var(--font-mono);font-size:11px;color:var(--text-muted);background:var(--bg-subtle);border-radius:999px}
.adm-att-cb{position:absolute;width:1px;height:1px;margin:-1px;padding:0;border:0;clip:rect(0 0 0 0);overflow:hidden;white-space:nowrap}
.adm-att-item:has(.adm-att-cb:checked),.adm-att-item.is-checked{border-color:var(--accent);background:var(--accent-soft);box-shadow:var(--shadow-sm)}
.adm-att-item:has(.adm-att-cb:checked) .adm-att-check,.adm-att-item.is-checked .adm-att-check{background:var(--accent);border-color:var(--accent);color:var(--on-primary)}
.adm-att-item:has(.adm-att-cb:checked) .adm-att-ext,.adm-att-item.is-checked .adm-att-ext{color:var(--accent);background:var(--bg-surface)}
.adm-att-item:has(.adm-att-cb:focus-visible){outline:2px solid var(--focus-ring);outline-offset:2px}
/* ? 悬浮提示 */
.adm-tip{position:relative;display:inline-flex;align-items:center;color:var(--text-faint);cursor:help}
.adm-tip i{font-size:14px}
.adm-tip-pop{position:absolute;left:24px;top:50%;transform:translateY(-50%);z-index:30;width:300px;padding:10px 12px;font-size:12.5px;font-weight:400;line-height:1.5;color:var(--text-primary);background:var(--bg-surface);border:1px solid var(--control-border);border-radius:var(--radius-sm);box-shadow:var(--shadow-pop);opacity:0;pointer-events:none;transition:opacity .18s ease}
.adm-tip:hover .adm-tip-pop,.adm-tip:focus-visible .adm-tip-pop{opacity:1}
/* 敏感字段：输入框 + 内嵌眼睛按钮 */
.adm-secret-wrap{display:flex;flex-direction:column;gap:4px;max-width:440px;width:100%}
.adm-secret-field{display:flex;align-items:center;width:100%;height:38px;min-height:38px;box-sizing:border-box;background:var(--bg-surface);border:1px solid var(--control-border);border-radius:var(--radius-sm);transition:border-color .18s ease,box-shadow .18s ease}
.adm-secret-field:focus-within{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}
.adm-secret-field:has(.adm-secret-input.is-invalid){border-color:var(--c-danger);box-shadow:0 0 0 3px var(--c-danger-weak)}
.adm-secret-input{flex:1 1 auto;min-width:0;border:0;background:transparent;padding:8px 0 8px 12px;font-size:13.5px;font-family:inherit;color:var(--text-primary);outline:none}
.adm-secret-input::placeholder{color:var(--text-faint)}
.adm-eye-btn{flex:none;display:inline-flex;align-items:center;justify-content:center;width:44px;min-height:38px;margin:0;padding:0;border:0;border-left:1px solid var(--border);border-radius:0 var(--radius-sm) var(--radius-sm) 0;background:transparent;color:var(--text-secondary);cursor:pointer;font-size:16px;transition:background .15s ease,color .15s ease}
.adm-eye-btn:hover{background:var(--bg-subtle);color:var(--accent)}
.adm-eye-btn[aria-pressed="true"]{color:var(--accent)}
/* 启用联动灰显 */
.adm-settings-wide .is-mail-dep{opacity:.45;pointer-events:none}
.adm-settings-wide .is-mail-dep .form-control,.adm-settings-wide .is-mail-dep .form-select,.adm-settings-wide .is-mail-dep .adm-secret-field{background:var(--bg-subtle)}
/* 开关：透明原生勾选框覆盖整个开关区域，轨道 + 状态文字负责视觉表达 */
.admin-switch{display:inline-flex;align-items:center;gap:10px;padding-top:0;cursor:pointer;width:auto;position:relative}
.admin-switch input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;z-index:1}
.admin-switch .switch-track{flex:0 0 auto;position:relative;width:40px;height:22px;border-radius:999px;background:var(--control-border)}
.admin-switch .switch-track::after{content:"";display:block;width:16px;height:16px;margin:3px;border-radius:50%;background:var(--bg-surface);box-shadow:var(--shadow-sm);transition:transform var(--motion-base) var(--ease-out)}
.admin-switch input:checked+.switch-track{background:var(--accent)}
.admin-switch input:checked+.switch-track::after{transform:translateX(18px)}
.admin-switch input:focus-visible+.switch-track{outline:2px solid var(--focus-ring);outline-offset:2px}
.admin-switch-state{font-size:13px;color:var(--text-secondary)}
.admin-field.is-on .admin-switch-state{color:var(--accent);font-weight:600}
/* 分组级错误框：无内容时不占位，避免在 gap 布局里留下空行 */
.admin-settings-group .error{margin:0;min-height:0}
.admin-settings-group .error:empty{display:none}
.admin-dialog-form{display:flex;flex-direction:column;gap:12px}.admin-dialog-form input:not([type=checkbox]),.admin-dialog-form select{width:100%}
.admin-dialog-form .admin-check{flex-direction:row;align-items:center;width:auto}
.admin-dialog-form .admin-check input[type=checkbox]{width:auto;flex:0 0 auto}
.admin-dialog-form .error{margin:0;min-height:0}.admin-dialog-form .error:empty{display:none}
.admin-modal-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:0}
.admin-danger-note{padding:10px;border:1px solid var(--c-danger);border-radius:var(--radius-sm);color:var(--c-danger);background:var(--c-danger-weak)}
.admin-chip-box{display:flex;gap:6px;flex-wrap:wrap;padding:6px 8px;border:1px solid var(--border-strong);border-radius:var(--radius-sm);background:var(--bg-surface);min-width:0;max-width:560px;min-height:38px}
.admin-chip-box input{flex:1;min-width:90px;border:0;box-shadow:none;padding:2px 4px}.admin-chip{display:inline-flex;align-items:center;gap:4px;padding:2px 6px 2px 9px;border-radius:6px;background:var(--accent-soft);color:var(--accent);font-size:12px;font-weight:500}
.admin-chip button{border:0;padding:0;background:transparent;font-size:12px}.admin-chip.is-blocked{background:var(--c-danger-weak);color:var(--c-danger);border:1px solid var(--c-danger)}
.admin-extension-control{display:flex;flex-direction:column;gap:10px}.admin-type-picker{border:1px solid var(--border);border-radius:var(--radius-sm);padding:10px;background:var(--bg-subtle)}
.admin-type-group+.admin-type-group{margin-top:10px}.admin-type-group-title{font-size:12px;color:var(--text-muted);margin-bottom:6px}
.admin-type-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:4px}
.admin-type-item{display:flex;align-items:center;gap:6px;font-size:13px;cursor:pointer;min-width:0}
.admin-type-ext{font-family:var(--font-mono,monospace);font-size:12px;flex:0 0 auto}.admin-type-label{color:var(--text-muted);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.admin-rejected{margin-top:8px;color:var(--c-danger);font-size:12px}.admin-rejected .admin-chip{margin:3px}
.admin-detail{font-family:var(--font-mono,monospace);font-size:12px;white-space:pre-wrap;min-width:0;max-width:360px;overflow-wrap:anywhere}.admin-selection{display:flex;align-items:center;gap:10px;margin-bottom:12px}
.admin-self{font-size:12px;color:var(--text-muted)}
.admin-toolbar-btns{display:flex;gap:8px;align-items:flex-end}
.admin-toolbar-spacer{flex:1}
@media(max-width:760px){.admin-shell{grid-template-columns:1fr}.admin-tabs{flex-direction:row;border-right:0;border-bottom:1px solid var(--border);padding:8px 12px}.admin-header{flex-wrap:wrap;padding:10px 14px}.admin-shell>div:last-child{padding:20px 14px 40px}.admin-content{padding:var(--space-4) var(--space-3) var(--space-6)}.admin-field{grid-template-columns:1fr}.admin-field-label{padding-top:0}.admin-toolbar{align-items:stretch}.admin-toolbar label{width:100%}.admin-toolbar input,.admin-toolbar select{width:100%;min-width:0}}
`;
  return style;
}
