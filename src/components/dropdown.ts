// Dropdown 下拉菜单：点击外部关闭、键盘可选、aria 标注
// 支持图标、分隔线与级联子菜单；子菜单在 hover/focus 时向右侧展开
// 约束：返回 destroy 函数移除监听；菜单项由调用方提供

import { el } from '../core/dom';
import { icon } from './icons';
import { markMenuClosed, markMenuOpened } from './menu-open-state';

/** 菜单项 */
export interface MenuItem {
  /** 唯一 key */
  key: string;
  /** 显示文案 */
  label: string;
  /** 前置图标名（icons.ts 中的名称） */
  icon?: string;
  /** 危险项（红色文案） */
  danger?: boolean;
  /** 禁用 */
  disabled?: boolean;
  /** 分隔线（其余字段忽略） */
  divider?: boolean;
  /** 子菜单项；非空时渲染为可展开父项 */
  children?: MenuItem[];
  /** 点击回调 */
  onSelect?: () => void;
}

/** 下拉菜单实例：destroy 后移除全部监听 */
export interface Dropdown {
  destroy(): void;
}

/** 绑定一个触发按钮：点击弹出菜单，点击外部/Esc 关闭 */
export function attachDropdown(trigger: HTMLElement, items: () => MenuItem[]): Dropdown {
  let root: HTMLElement | null = null;
  let menu: HTMLElement | null = null;
  let submenus: HTMLElement[] = [];

  function close(): void {
    if (!root) return;
    root.remove();
    root = null;
    menu = null;
    for (const sub of submenus) sub.remove();
    submenus = [];
    document.removeEventListener('mousedown', onDocMousedown, true);
    document.removeEventListener('keydown', onKeydown, true);
    markMenuClosed();
  }

  function open(): void {
    close();
    root = el('div', { class: 'dropdown is-open dropdown-context-root' });
    menu = el('div', { class: 'dropdown-menu', role: 'menu' });
    root.appendChild(menu);
    renderLevel(menu, items());
    // 优先在触发按钮下方展开；空间不足时向上翻转，并限制在视口内。
    const rect = trigger.getBoundingClientRect();
    document.body.appendChild(root);
    const menuWidth = menu.offsetWidth;
    const menuHeight = menu.offsetHeight;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - menuWidth - 8));
    const below = rect.bottom + 4;
    const top = below + menuHeight <= window.innerHeight - 8
      ? below
      : Math.max(8, rect.top - menuHeight - 4);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    // 菜单展开期间隐藏底层滚动容器的滚动条，避免滚动条穿透菜单形成双滚动条
    markMenuOpened();
    document.addEventListener('mousedown', onDocMousedown, true);
    document.addEventListener('keydown', onKeydown, true);
  }

  /**
   * 渲染一层菜单。父项带 children 时，hover/focus 展开子菜单；
   * 子菜单位于父项右侧，越出视口右缘时翻转到左侧。
   */
  function renderLevel(container: HTMLElement, levelItems: MenuItem[]): void {
    for (const item of levelItems) {
      if (item.divider) {
        container.appendChild(el('div', { class: 'dropdown-divider' }));
        continue;
      }
      const children = item.children ?? [];
      const button = el('button', {
        class: `dropdown-item${item.danger ? ' danger' : ''}${children.length ? ' has-submenu' : ''}`,
        role: 'menuitem',
        type: 'button',
      });
      if (item.icon) button.appendChild(icon(item.icon, 16));
      button.appendChild(el('span', { class: 'dropdown-item-text' }, item.label));
      if (children.length) {
        button.setAttribute('aria-haspopup', 'menu');
        button.setAttribute('aria-expanded', 'false');
        button.appendChild(icon('chevronRight', 14, 'dropdown-submenu-arrow'));
      }
      if (item.disabled) button.setAttribute('disabled', 'true');

      if (children.length) {
        // 子菜单只渲染一次并常驻浮层内，反复展开收起复用同一节点，
        // 避免二次弹出时内容重复或节点已被移除而无法显示。
        const submenu = el('div', { class: 'dropdown-menu dropdown-submenu', role: 'menu', hidden: 'true' });
        root!.appendChild(submenu);
        submenus.push(submenu);
        renderLevel(submenu, children);

        const closeSub = (): void => {
          if (submenu.hidden) return;
          submenu.hidden = true;
          button.setAttribute('aria-expanded', 'false');
        };

        const showSub = (): void => {
          submenu.hidden = false;
          button.setAttribute('aria-expanded', 'true');
          const anchor = button.getBoundingClientRect();
          const width = submenu.offsetWidth;
          const height = submenu.offsetHeight;
          let left = anchor.right - 4;
          // 越出视口右缘时翻到父项左侧
          if (left + width > window.innerWidth - 8) left = anchor.left - width + 4;
          left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
          let top = anchor.top - 6;
          if (top + height > window.innerHeight - 8) top = Math.max(8, window.innerHeight - height - 8);
          submenu.style.left = `${left}px`;
          submenu.style.top = `${top}px`;
        };

        button.addEventListener('mouseenter', showSub);
        button.addEventListener('focus', showSub);
        button.addEventListener('mouseleave', (event) => {
          // 指针仍留在子菜单内时不收起
          const to = event.relatedTarget as Node | null;
          if (to && submenu.contains(to)) return;
          closeSub();
        });
      }

      button.addEventListener('click', () => {
        if (item.disabled) return;
        close();
        item.onSelect?.();
      });
      container.appendChild(button);
    }
  }

  function onDocMousedown(e: MouseEvent): void {
    const target = e.target as Node;
    if (root && !root.contains(target) && target !== trigger) close();
  }

  function onKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape') close();
  }

  function onTriggerClick(): void {
    if (menu) close();
    else open();
  }

  trigger.addEventListener('click', onTriggerClick);

  return {
    destroy: () => {
      close();
      trigger.removeEventListener('click', onTriggerClick);
    },
  };
}
