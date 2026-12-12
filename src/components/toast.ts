// Toast 轻提示：全局单例容器，右下角堆叠，自动消失
// 约束：销毁时移除节点与定时器；不入 store（瞬态 UI）

import { el } from '../core/dom';
import { icon } from './icons';

/** toast 类型 */
export type ToastType = 'success' | 'error' | 'info';

/** 全局容器（懒创建，复用） */
let container: HTMLElement | null = null;

/** 单条 toast 展示时长（ms） */
const TOAST_DURATION = 3000;

function ensureContainer(): HTMLElement {
  if (!container || !container.isConnected) {
    container = el('div', { class: 'toast-region', role: 'status', 'aria-live': 'polite' });
    document.body.appendChild(container);
  }
  return container;
}

/** 显示一条 toast，返回移除函数（供测试/特殊场景提前关闭） */
export function toast(message: string, type: ToastType = 'info'): () => void {
  const box = el('div', { class: `toast toast-${type}` });
  box.appendChild(icon(type === 'error' ? 'alert' : type === 'success' ? 'check' : 'info', 17));
  box.appendChild(el('span', {}, message));
  ensureContainer().appendChild(box);

  // 入场动画
  requestAnimationFrame(() => box.classList.add('toast-visible'));

  const timer = window.setTimeout(() => remove(), TOAST_DURATION);

  function remove(): void {
    window.clearTimeout(timer);
    box.classList.remove('toast-visible');
    // 等退场动画结束后移除节点
    box.addEventListener('transitionend', () => box.remove(), { once: true });
    // transitionend 可能不触发（如 reduced motion），兜底定时移除
    window.setTimeout(() => box.remove(), 400);
  }

  // 点击立即关闭
  box.addEventListener('click', remove);

  return remove;
}
