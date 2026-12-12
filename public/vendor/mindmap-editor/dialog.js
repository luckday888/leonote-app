// dialog.js：思维导图弹框统一骨架。
//
// 统一提供三条关闭路径，避免各弹框各写一套导致「关不掉」：
//   1. 右上角「×」按钮
//   2. 底部「取消」按钮（由调用方决定是否需要）
//   3. 按 Esc 关闭
//
// 说明：不提供「点击遮罩空白处关闭」——导图画布上点击空白是有意义的行为
//（取消节点选中、画布平移起点），误触遮罩会打断用户操作；显式关闭入口更稳妥。
//
// 用法：
//   const dlg = createDialog({ title: '标题' });
//   dlg.content.appendChild(...内容...);
//   dlg.close();

import { el } from '../core/dom.js';

// 打开中的浮层栈：Esc 优先关闭最上层（弹框与侧栏都注册进来）
const stack = [];

// 全局唯一的 Esc 监听（只装一次）
let escBound = false;

function bindEsc() {
  if (escBound) return;
  escBound = true;
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const top = stack[stack.length - 1];
    if (!top) return;
    // 阻止冒泡，避免同时触发库自己的 Esc 处理（如退出全屏/演示模式）
    e.preventDefault();
    e.stopPropagation();
    top.close();
  }, true);
}

// 把一个已挂载的浮层（弹框或侧栏）注册到 Esc 栈；
// 返回注销函数。侧栏类浮层用这个接入，与弹框共享 Esc 关闭行为。
export function registerDismissable(close) {
  bindEsc();
  const handle = { close };
  stack.push(handle);
  return () => {
    const i = stack.indexOf(handle);
    if (i >= 0) stack.splice(i, 1);
  };
}

// 创建弹框；opts: {title, subtitle, bodyClass, size(默认 'md')}
export function createDialog(opts = {}) {
  bindEsc();

  const modal = el('div', { class: 'mindmap-dialog-overlay' });
  const body = el('div', {
    class: 'mindmap-dialog-panel' + (opts.size ? ' is-' + opts.size : ''),
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': opts.title || '对话框',
  });

  // 头部：标题 + 关闭按钮
  const head = el('div', { class: 'mindmap-dialog-head' });
  const titleWrap = el('div', { class: 'mindmap-dialog-title-wrap' }, [
    el('div', { class: 'mindmap-dialog-title', text: opts.title || '' }),
  ]);
  if (opts.subtitle) {
    titleWrap.appendChild(el('div', { class: 'mindmap-dialog-subtitle', text: opts.subtitle }));
  }
  const closeBtn = el('button', {
    class: 'icon-btn mindmap-dialog-close', type: 'button',
    title: '关闭', 'aria-label': '关闭',
  }, [el('i', { class: 'bi bi-x-lg' })]);
  head.appendChild(titleWrap);
  head.appendChild(closeBtn);

  // 内容区：可滚动
  const content = el('div', { class: 'mindmap-dialog-content' });

  body.appendChild(head);
  body.appendChild(content);

  modal.appendChild(body);
  document.body.appendChild(modal);

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    modal.remove();
    unregister();
  };

  closeBtn.addEventListener('click', close);

  const handle = {
    modal, body, head, content, close,
    titleEl: titleWrap.querySelector('.mindmap-dialog-title'),
  };
  const unregister = registerDismissable(close);

  // 打开后把焦点移进弹框，键盘用户可直接操作；关闭后焦点归还给触发元素
  const prevFocus = document.activeElement;
  handle.restoreFocus = () => {
    if (prevFocus && typeof prevFocus.focus === 'function' && document.contains(prevFocus)) {
      prevFocus.focus();
    }
  };
  requestAnimationFrame(() => {
    const first = body.querySelector('input, textarea, select, button:not(.mindmap-dialog-close)');
    if (first) first.focus();
  });

  return handle;
}

// 在弹框底部加一排按钮（取消 / 确定）
export function addDialogActions(dlg, actions) {
  const bar = el('div', { class: 'mindmap-dialog-actions' });
  actions.forEach((a) => bar.appendChild(a));
  dlg.body.appendChild(bar);
  return bar;
}

// 通用确认弹框（Promise 风格）：确定 resolve(true)，取消/×/Esc resolve(false)。
// 用于富文本开关等需要二次确认、取消时回滚控件状态的场景。
export function confirmDialog({ title, message, confirmText = '确定', cancelText = '取消' } = {}) {
  return new Promise((resolve) => {
    const dlg = createDialog({ title: title || '请确认' });
    if (message) {
      dlg.content.appendChild(el('p', { class: 'mindmap-confirm-message', text: message }));
    }
    const finish = (ok) => { dlg.close(); resolve(ok); };
    addDialogActions(dlg, [
      el('button', {
        class: 'btn btn-outline-secondary btn-sm', type: 'button',
        text: cancelText, onclick: () => finish(false),
      }),
      el('button', {
        class: 'btn btn-primary btn-sm', type: 'button',
        text: confirmText, onclick: () => finish(true),
      }),
    ]);
  });
}

// ---------- 侧栏（节点面板 / 背景与设置） ----------
//
// 侧栏与弹框共用同一套视觉语言：头部（标题 + 副标题 + 「×」关闭）/ 可滚动内容区，
// 并注册到同一个 Esc 栈，保证「按 Esc 关闭」在弹框与侧栏上一致。

// 创建侧栏骨架；opts: {title, subtitle, ariaLabel, top}
// 返回 { panel, head, content, close, titleEl }
// top：侧栏顶部偏移（px）。贴边抽屉若从页面顶部开始会盖住顶栏与工具栏，
// 调用方可传入画布区顶部，使其只覆盖画布而不遮挡上方控件。
export function createSidebar(opts = {}) {
  const panel = el('div', {
    class: 'mindmap-sidebar',
    role: 'complementary',
    'aria-label': opts.ariaLabel || opts.title || '侧栏',
  });
  if (opts.top !== undefined && opts.top !== null) {
    panel.style.top = typeof opts.top === 'number' ? opts.top + 'px' : opts.top;
  }

  const head = el('div', { class: 'mindmap-sidebar-head' }, [
    el('div', { class: 'mindmap-sidebar-title-wrap' }, [
      el('div', { class: 'mindmap-sidebar-title', text: opts.title || '' }),
      opts.subtitle ? el('div', { class: 'mindmap-sidebar-subtitle', text: opts.subtitle }) : null,
    ].filter(Boolean)),
    el('button', {
      class: 'icon-btn mindmap-sidebar-close', type: 'button',
      title: '关闭', 'aria-label': '关闭',
    }, [el('i', { class: 'bi bi-x-lg' })]),
  ]);

  const content = el('div', { class: 'mindmap-sidebar-content' });

  panel.appendChild(head);
  panel.appendChild(content);
  document.body.appendChild(panel);

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    panel.remove();
    window.removeEventListener('resize', onResize);
    unregister();
    // 关闭回调：放在 close 内部，保证所有关闭路径（关闭按钮 / ESC / 外部点击）
    // 都会触发，调用方才能同步清理由它引入的副作用（如画布宽度收窄）。
    if (typeof opts.onClose === 'function') opts.onClose();
  };

  // 侧栏顶部随窗口尺寸变化重算（画布区位置会变）
  const onResize = () => {
    if (typeof opts.getTop === 'function') {
      const t = opts.getTop();
      panel.style.top = typeof t === 'number' ? t + 'px' : t;
    }
  };
  if (typeof opts.getTop === 'function') {
    window.addEventListener('resize', onResize);
  }

  head.querySelector('.mindmap-sidebar-close').addEventListener('click', close);

  const handle = {
    panel, head, content, close,
    titleEl: head.querySelector('.mindmap-sidebar-title'),
  };
  const unregister = registerDismissable(close);
  return handle;
}
