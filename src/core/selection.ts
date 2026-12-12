// 多选选区：与 Web 端 core/dom.js 的 createSelection 行为一致
// Ctrl/Cmd 点击切换单项，Shift 点击按可见顺序选区间

import { el } from './dom';

export interface Selection {
  /** 当前选中的 pid 集合 */
  readonly set: Set<string>;
  isSelected(pid: string): boolean;
  /** 只保留该 pid */
  selectOnly(pid: string | null): void;
  /** 切换该 pid 的选中状态 */
  toggle(pid: string): void;
  /** 选中 anchor 到 pid 之间的区间 */
  selectRange(orderedPids: string[], pid: string): void;
  /** 取消选中该 pid */
  remove(pid: string): void;
  /** 清空选区 */
  clear(): void;
  size(): number;
  pids(): string[];
  /** 选区变化回调 */
  onChange(listener: () => void): void;
}

export function createSelection(): Selection {
  const selected = new Set<string>();
  const listeners = new Set<() => void>();
  let anchor: string | null = null;

  const notify = (): void => {
    for (const listener of listeners) listener();
  };

  const selectOnly = (pid: string | null): void => {
    selected.clear();
    if (pid !== null) {
      selected.add(pid);
      anchor = pid;
    } else {
      anchor = null;
    }
    notify();
  };

  const toggle = (pid: string): void => {
    if (selected.has(pid)) {
      selected.delete(pid);
      if (anchor === pid) anchor = null;
    } else {
      selected.add(pid);
      anchor = pid;
    }
    notify();
  };

  const selectRange = (orderedPids: string[], pid: string): void => {
    const end = orderedPids.indexOf(pid);
    if (end === -1) {
      selectOnly(pid);
      return;
    }
    const start = anchor !== null && orderedPids.includes(anchor) ? orderedPids.indexOf(anchor) : end;
    const from = Math.min(start, end);
    const to = Math.max(start, end);
    selected.clear();
    for (let i = from; i <= to; i += 1) selected.add(orderedPids[i]);
    anchor = pid;
    notify();
  };

  return {
    set: selected,
    isSelected: (pid) => selected.has(pid),
    selectOnly,
    toggle,
    selectRange,
    remove: (pid) => {
      if (!selected.delete(pid)) return;
      if (anchor === pid) anchor = null;
      notify();
    },
    clear: () => {
      selected.clear();
      anchor = null;
      notify();
    },
    size: () => selected.size,
    pids: () => [...selected],
    onChange: (listener) => {
      listeners.add(listener);
    },
  };
}

/**
 * 处理带修饰键的选中操作。
 * 返回 true 表示这是普通操作（应触发打开/导航），false 表示仅改变选区。
 * modifiers 显式传入，键盘事件与鼠标事件共用同一套判定。
 */
export function handleSelectClick(
  selection: Selection,
  pid: string,
  orderedPids: string[],
  modifiers: { ctrl?: boolean; meta?: boolean; shift?: boolean } = {},
): boolean {
  if (modifiers.ctrl || modifiers.meta) {
    selection.toggle(pid);
    return false;
  }
  if (modifiers.shift) {
    selection.selectRange(orderedPids, pid);
    return false;
  }
  selection.selectOnly(pid);
  return true;
}

/** 树选区控制器：供笔记 / Todo / 导图三处左栏文件夹树复用 */
export interface TreeSelectionOptions {
  /** 行元素上标识 pid 的属性名，默认 data-tree-pid */
  pidAttribute?: string;
  /** 选区变化回调 */
  onChange?(count: number): void;
}

/**
 * 左栏文件夹树的选区控制器。
 * 负责选区状态、多选模式开关、复选框渲染与行高亮同步，
 * 三处左栏（笔记笔记本树 / Todo 文件夹树 / 导图文件夹树）共用同一套行为。
 */
export class TreeSelection {
  readonly selection: Selection = createSelection();
  /** 当前渲染出来的行序，用于 Shift 区间选择 */
  private visiblePids: string[] = [];
  private multiSelect = false;
  private readonly pidAttribute: string;

  constructor(private readonly container: HTMLElement, options: TreeSelectionOptions = {}) {
    this.pidAttribute = options.pidAttribute ?? 'data-tree-pid';
    this.selection.onChange(() => {
      options.onChange?.(this.selection.size());
      this.syncStyles();
    });
  }

  /** 是否处于多选模式 */
  isMultiSelect(): boolean {
    return this.multiSelect;
  }

  /** 进入或退出多选模式 */
  setMultiSelect(on: boolean): void {
    this.multiSelect = on;
    if (!on) this.selection.clear();
  }

  /** 清空选区 */
  clear(): void {
    this.selection.clear();
  }

  /**
   * 从选区移除某个 pid。
   * 对象被删除后必须调用，否则选区操作条会一直显示已经不存在的选中项。
   */
  remove(pid: string): void {
    this.selection.remove(pid);
  }

  /** 当前选中的 pid 列表 */
  pids(): string[] {
    return this.selection.pids();
  }

  /**
   * 处理一次行点击。
   * 返回 true 表示这是普通点击（应触发导航/打开），false 表示仅改变选区。
   */
  handleClick(
    pid: string,
    modifiers: { ctrl?: boolean; meta?: boolean; shift?: boolean } = {},
  ): boolean {
    if (this.multiSelect || modifiers.ctrl || modifiers.meta || modifiers.shift) {
      return handleSelectClick(this.selection, pid, this.visiblePids, modifiers);
    }
    this.selection.selectOnly(pid);
    return true;
  }

  /** 渲染行内复选框（多选模式下才显示）；返回该复选框节点 */
  createCheckbox(pid: string, label: string): HTMLInputElement {
    const box = el('input', {
      class: 'multi-select-checkbox',
      type: 'checkbox',
      'aria-label': `选择${label}`,
      title: '勾选以多选',
    });
    box.checked = this.selection.isSelected(pid);
    box.addEventListener('click', (event) => event.stopPropagation());
    box.addEventListener('keydown', (event) => event.stopPropagation());
    box.addEventListener('change', () => {
      this.selection.toggle(pid);
    });
    return box;
  }

  /**
   * 登记一行：记录可见顺序并设置 pid 属性。
   * 每次整树重绘前先调用 reset() 清空可见顺序。
   */
  registerRow(row: HTMLElement, pid: string): void {
    row.setAttribute(this.pidAttribute, pid);
    this.visiblePids.push(pid);
  }

  /** 清空可见行序，重绘前调用 */
  reset(): void {
    this.visiblePids = [];
  }

  /** 只更新行的选中样式，避免整棵树重绘打断键盘菜单锚点 */
  private syncStyles(): void {
    // 选区多于一项时才用多选高亮；单项时由导航焦点样式 is-selected 表达，避免两种高亮叠加
    const multiple = this.selection.size() > 1;
    for (const row of Array.from(this.container.querySelectorAll<HTMLElement>(`[${this.pidAttribute}]`))) {
      const pid = row.getAttribute(this.pidAttribute) ?? '';
      const picked = this.selection.isSelected(pid);
      row.classList.toggle('is-multi-selected', picked && multiple);
      const box = row.querySelector<HTMLInputElement>('.multi-select-checkbox');
      if (box) box.checked = picked;
    }
  }
}
