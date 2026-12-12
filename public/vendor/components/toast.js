// toast.js：全局轻提示，单例容器，自动消失
import { el, icon } from '../core/dom.js';

let wrap = null;

function ensureWrap() {
  if (!wrap) {
    wrap = el('div', { class: 'toast-wrap', role: 'status', 'aria-live': 'polite' });
    document.body.appendChild(wrap);
  }
  return wrap;
}

// toast('已保存') | toast('失败', {type:'error', timeout:5000})
export function toast(message, { type = '', timeout = 3600 } = {}) {
  const node = el('div', {
    class: 'toast toast-visible' + (type ? ` is-${type} toast-${type}` : ''),
  });
  const name = type === 'success' ? 'bi-check-circle-fill'
    : type === 'error' ? 'bi-exclamation-circle-fill'
      : type === 'warning' ? 'bi-exclamation-triangle-fill'
        : 'bi-info-circle-fill';
  node.appendChild(icon(name));
  node.appendChild(el('span', { text: message }));
  ensureWrap().appendChild(node);

  // 退场动画走 CSS 类（与后台 toast 风格统一），避免内联样式覆盖。
  const remove = () => {
    node.classList.add('is-leaving');
    setTimeout(() => node.remove(), 220);
  };
  const timer = setTimeout(remove, timeout);
  // 悬停时暂停自动消失，便于用户看清内容。
  node.addEventListener('mouseenter', () => clearTimeout(timer));
  node.addEventListener('mouseleave', () => setTimeout(remove, 1200));
  return node;
}
