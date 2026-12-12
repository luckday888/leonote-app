// 完整日期时间选择器：只读输入框 + 下方弹出浮层，含月份切换、日期网格、时间选择与确认/取消。
// 与服务端 Web 端 todoList.js 的截止时间选择器保持等价行为，浮层不套二级模态框。

import { el } from '../core/dom';
import { icon } from './icons';

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

export interface DateTimePickerOptions {
  /** 初始值，ISO 字符串或本地 datetime-local 字符串 */
  value?: string | null;
  /** 变更回调，value 为本地 datetime-local 字符串，空串表示清除 */
  onChange(value: string): void;
  /** 无障碍标签 */
  label?: string;
}

export interface DateTimePicker {
  /** 根节点 */
  element: HTMLElement;
  /** 读取当前值（本地 datetime-local 字符串） */
  value(): string;
  /** 写入当前值 */
  setValue(value: string | null): void;
  /** 关闭浮层 */
  close(): void;
  /** 销毁：移除浮层节点与全局监听 */
  destroy(): void;
}

/** ISO 字符串转本地 datetime-local 字符串 */
export function toLocalDateTimeInput(value: string | null | undefined): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

/** 本地 datetime-local 字符串转 ISO 字符串 */
export function fromLocalDateTimeInput(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error('截止时间无效');
  return date.toISOString();
}

/** 构造日期网格：周一为一周之首，空白位补 null */
function buildMonthGrid(year: number, month: number): (number | null)[] {
  const first = new Date(year, month, 1);
  // JS 的 0 是周日，转换为以周一为起始的偏移。
  const offset = (first.getDay() + 6) % 7;
  const days = new Date(year, month + 1, 0).getDate();
  const cells: (number | null)[] = [];
  for (let i = 0; i < offset; i += 1) cells.push(null);
  for (let day = 1; day <= days; day += 1) cells.push(day);
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

export function createDateTimePicker(options: DateTimePickerOptions): DateTimePicker {
  let current = options.value ?? '';
  let viewYear: number;
  let viewMonth: number;
  let draft: { year: number; month: number; day: number; hour: number; minute: number } | null = null;
  let open = false;

  const parsed = current ? new Date(current) : null;
  const base = parsed && !Number.isNaN(parsed.getTime()) ? parsed : new Date();
  viewYear = base.getFullYear();
  viewMonth = base.getMonth();

  const input = el('input', {
    class: 'input date-time-picker-input',
    type: 'text',
    readonly: 'true',
    'aria-label': options.label ?? '截止时间',
    placeholder: '未设置',
  });
  const trigger = el('button', {
    type: 'button',
    class: 'icon-button small date-time-picker-trigger',
    'aria-label': '打开日期选择器',
    'aria-expanded': 'false',
  });
  trigger.appendChild(icon('calendar', 16));

  const field = el('div', { class: 'date-time-picker' });
  const control = el('div', { class: 'date-time-picker-control' });
  control.append(input, trigger);
  field.appendChild(control);

  // 浮层挂到 body：模态框内容区是 overflow-y:auto，浮层留在表单内会被裁掉。
  const overlay = el('div', { class: 'date-time-picker-overlay', hidden: 'true' });

  const monthTitle = el('span', { class: 'date-time-picker-month' });
  const prevButton = el('button', { type: 'button', class: 'icon-button small', 'aria-label': '上个月' });
  prevButton.appendChild(icon('chevronLeft', 16));
  const nextButton = el('button', { type: 'button', class: 'icon-button small', 'aria-label': '下个月' });
  nextButton.appendChild(icon('chevronRight', 16));
  const monthNav = el('div', { class: 'date-time-picker-nav' });
  monthNav.append(prevButton, monthTitle, nextButton);

  const weekdayRow = el('div', { class: 'date-time-picker-weekdays' });
  for (const label of WEEKDAYS) {
    weekdayRow.appendChild(el('span', { class: 'date-time-picker-weekday' }, label));
  }

  const grid = el('div', { class: 'date-time-picker-grid' });
  const timeRow = el('div', { class: 'date-time-picker-time' });
  const hourInput = el('input', { class: 'input date-time-picker-hour', type: 'number', min: '0', max: '23', 'aria-label': '小时' });
  const minuteInput = el('input', { class: 'input date-time-picker-minute', type: 'number', min: '0', max: '59', 'aria-label': '分钟' });
  timeRow.append(
    el('span', { class: 'date-time-picker-time-label' }, '时间'),
    hourInput,
    el('span', { class: 'date-time-picker-time-sep' }, ':'),
    minuteInput,
  );

  const actions = el('div', { class: 'date-time-picker-actions' });
  const actionsLeft = el('div', { class: 'date-time-picker-actions-left' });
  const actionsRight = el('div', { class: 'date-time-picker-actions-right' });
  const clearButton = el('button', { type: 'button', class: 'button button-ghost button-small' }, '清除');
  const todayButton = el('button', { type: 'button', class: 'button button-ghost button-small' }, '今天');
  const cancelButton = el('button', { type: 'button', class: 'button button-secondary button-small' }, '取消');
  const confirmButton = el('button', { type: 'button', class: 'button button-primary button-small' }, '确定');
  actionsLeft.append(clearButton, todayButton);
  actionsRight.append(cancelButton, confirmButton);
  actions.append(actionsLeft, actionsRight);

  overlay.append(monthNav, weekdayRow, grid, timeRow, actions);
  document.body.appendChild(overlay);

  function positionOverlay(): void {
    const anchor = control.getBoundingClientRect();
    const width = overlay.offsetWidth || 300;
    const left = Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8));
    overlay.style.left = `${left}px`;
    overlay.style.top = `${anchor.bottom + 6}px`;
    // 贴底时改为向上展开，避免浮层超出视口下沿。
    const height = overlay.offsetHeight || 320;
    if (anchor.bottom + 6 + height > window.innerHeight - 8) {
      overlay.style.top = `${Math.max(8, anchor.top - 6 - height)}px`;
    }
  }

  function formatValue(value: string): string {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const pad = (part: number): string => String(part).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function refreshInput(): void {
    input.value = formatValue(current);
  }

  function selectedStamp(): { year: number; month: number; day: number } | null {
    if (draft) {
      return { year: draft.year, month: draft.month, day: draft.day };
    }
    if (!current) return null;
    const date = new Date(current);
    if (Number.isNaN(date.getTime())) return null;
    return { year: date.getFullYear(), month: date.getMonth(), day: date.getDate() };
  }

  function renderGrid(): void {
    grid.replaceChildren();
    const selected = selectedStamp();
    const today = new Date();
    const cells = buildMonthGrid(viewYear, viewMonth);
    for (const day of cells) {
      if (day === null) {
        grid.appendChild(el('span', { class: 'date-time-picker-cell is-empty' }));
        continue;
      }
      const isSelected = selected
        && selected.year === viewYear
        && selected.month === viewMonth
        && selected.day === day;
      const isToday = today.getFullYear() === viewYear
        && today.getMonth() === viewMonth
        && today.getDate() === day;
      const cell = el('button', {
        type: 'button',
        class: `date-time-picker-cell${isSelected ? ' is-selected' : ''}${isToday ? ' is-today' : ''}`,
        'aria-label': `${viewYear} 年 ${viewMonth + 1} 月 ${day} 日`,
        'aria-pressed': isSelected ? 'true' : 'false',
      }, String(day));
      cell.addEventListener('click', () => {
        const hour = Number(hourInput.value);
        const minute = Number(minuteInput.value);
        draft = {
          year: viewYear,
          month: viewMonth,
          day,
          hour: Number.isFinite(hour) ? hour : 0,
          minute: Number.isFinite(minute) ? minute : 0,
        };
        renderGrid();
      });
      grid.appendChild(cell);
    }
    monthTitle.textContent = `${viewYear} 年 ${viewMonth + 1} 月`;
  }

  function syncTimeInputs(): void {
    if (draft) {
      hourInput.value = String(draft.hour).padStart(2, '0');
      minuteInput.value = String(draft.minute).padStart(2, '0');
      return;
    }
    const date = current ? new Date(current) : new Date();
    if (Number.isNaN(date.getTime())) return;
    hourInput.value = String(date.getHours()).padStart(2, '0');
    minuteInput.value = String(date.getMinutes()).padStart(2, '0');
  }

  function onWindowKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || !open) return;
    event.preventDefault();
    event.stopPropagation();
    closeOverlay();
    trigger.focus();
  }

  function openOverlay(): void {
    open = true;
    overlay.hidden = false;
    // window 捕获阶段先于模态框的 document 监听器，确保 Esc 只关闭当前浮层。
    window.addEventListener('keydown', onWindowKeydown, true);
    trigger.setAttribute('aria-expanded', 'true');
    const date = current ? new Date(current) : new Date();
    if (!Number.isNaN(date.getTime())) {
      viewYear = date.getFullYear();
      viewMonth = date.getMonth();
    }
    draft = null;
    syncTimeInputs();
    renderGrid();
    positionOverlay();
  }

  function closeOverlay(): void {
    window.removeEventListener('keydown', onWindowKeydown, true);
    if (!open) return;
    open = false;
    overlay.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
  }

  function commit(value: string): void {
    current = value;
    refreshInput();
    options.onChange(value);
  }

  prevButton.addEventListener('click', () => {
    viewMonth -= 1;
    if (viewMonth < 0) {
      viewMonth = 11;
      viewYear -= 1;
    }
    renderGrid();
  });
  nextButton.addEventListener('click', () => {
    viewMonth += 1;
    if (viewMonth > 11) {
      viewMonth = 0;
      viewYear += 1;
    }
    renderGrid();
  });
  hourInput.addEventListener('input', () => {
    if (!draft) return;
    const hour = Number(hourInput.value);
    draft.hour = Number.isFinite(hour) ? Math.min(23, Math.max(0, hour)) : 0;
  });
  minuteInput.addEventListener('input', () => {
    if (!draft) return;
    const minute = Number(minuteInput.value);
    draft.minute = Number.isFinite(minute) ? Math.min(59, Math.max(0, minute)) : 0;
  });
  clearButton.addEventListener('click', () => {
    commit('');
    closeOverlay();
  });
  todayButton.addEventListener('click', () => {
    const now = new Date();
    const hour = Number(hourInput.value);
    const minute = Number(minuteInput.value);
    const keepHour = Number.isFinite(hour) ? Math.min(23, Math.max(0, hour)) : 9;
    const keepMinute = Number.isFinite(minute) ? Math.min(59, Math.max(0, minute)) : 0;
    draft = {
      year: now.getFullYear(),
      month: now.getMonth(),
      day: now.getDate(),
      hour: keepHour,
      minute: keepMinute,
    };
    viewYear = draft.year;
    viewMonth = draft.month;
    hourInput.value = String(keepHour).padStart(2, '0');
    minuteInput.value = String(keepMinute).padStart(2, '0');
    renderGrid();
  });
  cancelButton.addEventListener('click', () => {
    closeOverlay();
  });
  confirmButton.addEventListener('click', () => {
    const hour = Number(hourInput.value);
    const minute = Number(minuteInput.value);
    const base = draft ?? (() => {
      const date = current ? new Date(current) : new Date();
      return Number.isNaN(date.getTime())
        ? null
        : { year: date.getFullYear(), month: date.getMonth(), day: date.getDate() };
    })();
    if (!base) return;
    const picked = new Date(
      base.year,
      base.month,
      base.day,
      Number.isFinite(hour) ? hour : 0,
      Number.isFinite(minute) ? minute : 0,
      0,
      0,
    );
    if (Number.isNaN(picked.getTime())) return;
    const local = new Date(picked.getTime() - picked.getTimezoneOffset() * 60_000);
    commit(local.toISOString().slice(0, 16));
    closeOverlay();
  });

  input.addEventListener('click', () => {
    if (open) closeOverlay();
    else openOverlay();
  });
  trigger.addEventListener('click', (event) => {
    event.stopPropagation();
    if (open) closeOverlay();
    else openOverlay();
  });
  const onDocumentClick = (event: MouseEvent): void => {
    if (!open) return;
    const target = event.target as Node | null;
    if (target && (field.contains(target) || overlay.contains(target))) return;
    closeOverlay();
  };
  document.addEventListener('click', onDocumentClick);
  overlay.addEventListener('click', (event) => {
    event.stopPropagation();
  });

  refreshInput();

  return {
    element: field,
    value: () => current,
    setValue: (value: string | null) => {
      current = value ?? '';
      refreshInput();
      if (!open) return;
      const date = current ? new Date(current) : null;
      if (date && !Number.isNaN(date.getTime())) {
        viewYear = date.getFullYear();
        viewMonth = date.getMonth();
      }
      syncTimeInputs();
      renderGrid();
    },
    close: closeOverlay,
    destroy: () => {
      closeOverlay();
      document.removeEventListener('click', onDocumentClick);
      overlay.remove();
    },
  };
}
