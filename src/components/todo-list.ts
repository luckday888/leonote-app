// Todo 事项列表：原生 DOM 渲染，数据请求与本地刷新由视图注入

import { clear, el } from '../core/dom';
import { icon, iconButton } from './icons';
import type { Todo, TodoFolder } from '../ipc/todos';
import { openContextMenu } from './context-menu';
import type { MenuItem } from './dropdown';

export interface TodoGroup {
  key: string;
  title: string;
  todos: Todo[];
  /** 分页时显示分组总数，避免标题里的计数随可见条数变化 */
  total?: number;
}

export interface TodoListActions {
  onToggle(todo: Todo): Promise<void>;
  onEdit(todo: Todo): void;
  onShare(todo: Todo): void;
  onDelete(todo: Todo): void;
  /** 事项行右键菜单项；缺省时不弹菜单 */
  menuItems?(todo: Todo): MenuItem[];
}

export class TodoListView {
  private folders = new Map<string, TodoFolder>();

  constructor(
    private readonly container: HTMLElement,
    private readonly actions: TodoListActions,
  ) {}

  setItems(todos: Todo[], folders: TodoFolder[]): void {
    this.setGroups([{ key: 'all', title: '', todos }], folders);
  }

  /** 按「已逾期 / 今天 / 稍后」分组渲染，保持原型的时间分区结构 */
  setGroups(groups: TodoGroup[], folders: TodoFolder[]): void {
    this.folders = new Map(folders.map((folder) => [folder.pid, folder]));
    clear(this.container);
    for (const group of groups) {
      if (group.todos.length === 0) continue;
      const section = el('section', { class: 'todo-section' });
      if (group.title) {
        const heading = el('h3', { class: 'todo-section-title' });
        heading.append(document.createTextNode(group.title), el('span', {}, `${group.total ?? group.todos.length} 项`));
        section.appendChild(heading);
      }
      const list = el('div', { class: 'todo-list' });
      for (const todo of group.todos) list.appendChild(this.renderTodo(todo));
      section.appendChild(list);
      this.container.appendChild(section);
    }
  }

  destroy(): void {
    clear(this.container);
  }

  private renderTodo(todo: Todo): HTMLElement {
    const item = el('div', {
      class: `todo-item${todo.done ? ' done is-done' : ''}`,
      'data-todo-pid': todo.pid,
    });

    const check = el('label', { class: 'todo-check' });
    const checkbox = el('input', {
      type: 'checkbox',
      'aria-label': `${todo.done ? '恢复' : '完成'}事项：${todo.title}`,
    });
    checkbox.checked = todo.done;
    checkbox.addEventListener('change', () => {
      checkbox.disabled = true;
      void this.actions.onToggle(todo)
        .catch(() => {
          checkbox.checked = todo.done;
        })
        .finally(() => {
          if (checkbox.isConnected) checkbox.disabled = false;
        });
    });
    const visual = el('span', { class: 'todo-check-visual' });
    visual.appendChild(icon('check', 13));
    check.append(checkbox, visual);

    const main = el('div', { class: 'todo-main' });
    const title = el('button', { class: 'todo-title', type: 'button' }, todo.title);
    title.addEventListener('click', () => this.actions.onEdit(todo));
    main.appendChild(title);
    if (todo.note) main.appendChild(el('p', { class: 'todo-note' }, todo.note));

    const meta = el('div', { class: 'todo-meta' });
    if (todo.due_at) {
      const due = el('span', { class: todo.done ? '' : 'todo-due' });
      due.append(icon('calendar', 13), document.createTextNode(formatDue(todo.due_at)));
      meta.appendChild(due);
    }
    const folder = el('span');
    folder.append(icon('folder', 13), document.createTextNode(this.folderPath(todo.folder_pid)));
    meta.appendChild(folder);
    meta.appendChild(el('span', {}, formatUpdated(todo.updated_at)));
    main.appendChild(meta);

    item.append(check, main);
    if (todo.priority !== 0) {
      item.appendChild(el('span', {
        class: `todo-priority ${todo.priority === 3 ? 'danger-text' : 'muted'}`,
      }, priorityText(todo.priority)));
    }

    const actions = el('div', { class: 'row todo-item-actions' });
    const edit = iconButton('edit', '编辑事项', { className: 'icon-button small', size: 15 });
    edit.addEventListener('click', () => this.actions.onEdit(todo));
    const remove = iconButton('trash', '删除事项', { className: 'icon-button small', size: 15 });
    remove.addEventListener('click', () => this.actions.onDelete(todo));
    actions.append(edit, remove);
    item.appendChild(actions);

    // 右键菜单与 Web 端一致：标题、备注等操作统一走菜单
    const menuItems = this.actions.menuItems?.(todo);
    if (menuItems) {
      item.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
        openContextMenu(event, menuItems);
      });
    }
    return item;
  }

  private folderPath(pid: string | null): string {
    if (!pid) return '未分类';
    const parts: string[] = [];
    const seen = new Set<string>();
    let current = this.folders.get(pid);
    while (current && !seen.has(current.pid)) {
      seen.add(current.pid);
      parts.unshift(current.title);
      current = current.parent_pid ? this.folders.get(current.parent_pid) : undefined;
    }
    return parts.join(' / ') || '未分类';
  }
}

function priorityText(priority: number): string {
  if (priority === 1) return '低优先级';
  if (priority === 2) return '中优先级';
  if (priority === 3) return '高优先级';
  return `优先级 ${priority}`;
}

function formatDue(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '时间未知';
  if (sameDay(date, new Date())) return `今天 ${clock(date)}`;
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (sameDay(date, yesterday)) return `昨天 ${clock(date)}`;
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

function formatUpdated(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '更新时间未知';
  if (sameDay(date, new Date())) return `更新于今天 ${clock(date)}`;
  const pad = (part: number): string => String(part).padStart(2, '0');
  return `更新于 ${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function sameDay(left: Date, right: Date): boolean {
  return left.getFullYear() === right.getFullYear()
    && left.getMonth() === right.getMonth()
    && left.getDate() === right.getDate();
}

function clock(date: Date): string {
  const pad = (part: number): string => String(part).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
