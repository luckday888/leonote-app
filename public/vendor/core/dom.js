// dom.js：极简 DOM 工具。所有动态文本一律走 textContent / el(text)，禁止拼 HTML。

// 创建元素：el('div', {class:'x', onclick:fn, 'aria-label':'y'}, '文本'|子节点|数组)
export function el(tag, props, children = []) {
  const node = document.createElement(tag);
  // 允许调用方显式传 null（无属性），默认参数不兜住 null，这里统一容错
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class' || key === 'className') {
      node.className = value;
    } else if (key === 'text') {
      node.textContent = value;
    } else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'checked' || key === 'disabled' || key === 'hidden' || key === 'selected') {
      node[key] = !!value;
    } else {
      node.setAttribute(key, value === true ? '' : String(value));
    }
  }
  appendChildren(node, children);
  return node;
}

function appendChildren(node, children) {
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' || typeof child === 'number'
      ? document.createTextNode(String(child))
      : child);
  }
}

// bootstrap-icons 字体图标。
// 允许调用方带或不带 bi- 前缀：统一去掉已有的 bi- 再补一次，
// 避免出现 bi-bi-chevron-right 这类不存在的类名导致图标渲染为空白。
export function icon(name, extraClass = '') {
  const i = document.createElement('i');
  const base = String(name || '').replace(/^bi-/, '');
  i.className = 'bi bi-' + base + (extraClass ? ' ' + extraClass : '');
  return i;
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

// 事件委托：匹配 selector 的最近祖先触发 handler
export function delegate(root, selector, eventName, handler) {
  const listener = (event) => {
    const target = event.target.closest(selector);
    if (target && root.contains(target)) handler(event, target);
  };
  root.addEventListener(eventName, listener);
  return () => root.removeEventListener(eventName, listener);
}

export function show(node) { node && (node.hidden = false); }
export function hide(node) { node && (node.hidden = true); }
