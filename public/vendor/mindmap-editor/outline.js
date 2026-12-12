// outline.js：思维导图大纲视图（渲染/编辑/双向同步）。
// 大纲以弹出侧栏面板形式呈现（非整屏切换）：面板打开时把大纲树渲染进侧栏内容区，
// 关闭时解绑 data_change 监听并清空容器引用。
// 导图→大纲：data_change 节流 300ms 全量重绘；
// 大纲→导图：失焦 SET_NODE_TEXT；Enter=INSERT_CHILD_NODE、Shift+Enter=INSERT_NODE、
// Delete 空文本=REMOVE_NODE、拖拽=MOVE_NODE_TO。
//
// 数据源为 renderer.renderTree（节点数据树），显示走数据字段；操作命令需要节点实例，
// 统一经 renderer.findNodeByUid(uid) 取回，避免把数据对象当实例传导致命令失效。

import { el, icon } from '../core/dom.js';

let outlineEl = null;
let treeEl = null;
let statEl = null;
let outlineTimer = null;
let active = false;
let mindMap = null;
let ctx = null;
let dragState = null;

// 初始化大纲模块；ctx 需提供 getMindMap()、markDirty()。
// 仅保存引用，不创建容器——容器由侧栏面板在打开时提供（attachOutlineContainer）。
export function initOutline(editCtx) {
  ctx = editCtx;
  mindMap = ctx.getMindMap();
}

// 挂载大纲容器（面板打开时传入侧栏内容区）并渲染。
// 容器内会 append 大纲树；面板关闭时调用 detachOutline 解绑。
export function attachOutlineContainer(container) {
  if (!mindMap || !container) return;
  detachOutline();
  outlineEl = container;
  outlineEl.classList.add('mindmap-outline');
  active = true;

  // 顶部统计条：节点总数 / 层级深度，帮助快速把握导图规模
  statEl = el('div', { class: 'mindmap-outline-stat' });
  treeEl = el('div', { class: 'mindmap-outline-tree' });
  outlineEl.appendChild(statEl);
  outlineEl.appendChild(treeEl);

  renderOutline();
  mindMap.on('data_change', onDataChange);
}

// 脱离大纲容器（面板关闭时调用）：解绑监听并清空容器引用。
export function detachOutline() {
  if (outlineTimer) { clearTimeout(outlineTimer); outlineTimer = null; }
  if (mindMap) {
    try { mindMap.off('data_change', onDataChange); } catch (e) { /* 忽略 */ }
  }
  if (outlineEl) {
    while (outlineEl.firstChild) outlineEl.removeChild(outlineEl.firstChild);
  }
  outlineEl = null;
  treeEl = null;
  statEl = null;
  active = false;
  dragState = null;
}

// 销毁大纲视图（编辑器销毁时调用）。
export function destroyOutline() {
  detachOutline();
  mindMap = null;
  ctx = null;
}

// 导图→大纲：data_change 节流重绘
function onDataChange() {
  if (outlineTimer) return;
  outlineTimer = setTimeout(() => {
    outlineTimer = null;
    if (active) renderOutline();
  }, 300);
}

// 节点的 uid 取自 data.data.uid（库把 uid 写在节点数据里用于节点复用），
// 见 layouts/Base.js 建节点时的 data.data.uid = newUid。
function uidOf(treeNode) {
  if (!treeNode) return '';
  if (treeNode.data && treeNode.data.uid) return treeNode.data.uid;
  return '';
}

// 取节点实例（按 uid）；取不到时返回 null。
function nodeInstance(uid) {
  const renderer = mindMap && mindMap.renderer;
  if (!renderer || !uid) return null;
  return renderer.findNodeByUid(uid);
}

// 标记未保存
function markDirty() {
  if (ctx && typeof ctx.markDirty === 'function') ctx.markDirty();
}

// 渲染大纲树：walk renderTree → <ul> 嵌套
function renderOutline() {
  if (!mindMap || !outlineEl || !treeEl) return;
  const renderTree = mindMap.renderer && mindMap.renderer.renderTree;
  if (!renderTree) return;
  treeEl.innerHTML = '';
  const tree = renderTree;
  if (!tree) {
    renderStat({ count: 0, depth: 0 });
    return;
  }
  renderStat(countStats(tree));
  treeEl.appendChild(buildUl(tree));
}

// 统计节点总数与最大层级深度，用于顶部统计条
function countStats(treeNode) {
  const stats = { count: 0, depth: 0 };
  const walk = (n, depth) => {
    if (!n) return;
    stats.count += 1;
    if (depth > stats.depth) stats.depth = depth;
    (n.children || []).forEach((c) => walk(c, depth + 1));
  };
  walk(treeNode, 1);
  return stats;
}

// 顶部统计条：两个指标卡片（节点数 / 层级深度）
function renderStat(stats) {
  if (!statEl) return;
  statEl.innerHTML = '';
  const item = (label, value) => {
    return el('div', { class: 'mindmap-outline-stat-item' }, [
      el('span', { class: 'mindmap-outline-stat-value', text: String(value) }),
      el('span', { class: 'mindmap-outline-stat-label', text: label }),
    ]);
  };
  statEl.appendChild(item('节点', stats.count));
  statEl.appendChild(item('层级', stats.depth));
}

function buildUl(treeNode) {
  const ul = el('ul', { class: 'mindmap-outline-list' });
  if (!treeNode) return ul;
  ul.appendChild(buildLi(treeNode, 1));
  return ul;
}

function buildLi(treeNode, depth) {
  const li = el('li', { class: 'mindmap-outline-node' });
  const nodeData = treeNode.data || {};
  const isGeneralization = !!nodeData.isGeneralization;
  const text = nodeData.text || '';
  const uid = uidOf(treeNode);
  const children = treeNode.children || [];
  const expanded = nodeData.expand !== false && children.length > 0;
  const hasChildren = children.length > 0;

  const row = el('div', {
    class: 'mindmap-outline-row' + (isGeneralization ? ' is-generalization' : ''),
    draggable: 'false',
  });

  // 展开箭头：有子节点时显示 chevron，无子节点时留同宽占位以保持文本对齐
  const toggle = hasChildren
    ? el('button', {
      class: 'mindmap-outline-toggle',
      type: 'button',
      'aria-label': expanded ? '收起' : '展开',
      'aria-expanded': expanded ? 'true' : 'false',
    }, [icon(expanded ? 'chevron-down' : 'chevron-right', 'mindmap-outline-toggle-icon')])
    : el('span', { class: 'mindmap-outline-toggle is-empty', 'aria-hidden': 'true' });
  toggle.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!hasChildren) return;
    const node = nodeInstance(uid);
    if (!node) return;
    mindMap.execCommand('SET_NODE_EXPAND', node, !expanded);
    renderOutline();
  });

  // 文本（contenteditable）
  const txt = el('span', {
    class: 'mindmap-outline-text' + (isGeneralization ? ' is-generalization' : ''),
    contenteditable: isGeneralization ? 'false' : 'true',
    'data-placeholder': '未命名节点',
  });
  if (text) txt.textContent = text;
  txt.addEventListener('blur', () => {
    const newText = txt.textContent.trim();
    if (newText === text) return;
    const node = nodeInstance(uid);
    if (!node) return;
    mindMap.execCommand('SET_NODE_TEXT', node, newText);
    markDirty();
  });
  txt.addEventListener('keydown', (e) => {
    const node = nodeInstance(uid);
    if (!node) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      // Enter=插入子节点；Shift+Enter=插入同级节点。
      // 库的 insertChildNode/insertNode 首参是 openEdit 布尔、次参才是节点列表。
      if (e.shiftKey) {
        mindMap.execCommand('INSERT_NODE', true, node);
      } else {
        mindMap.execCommand('INSERT_CHILD_NODE', true, node);
      }
      markDirty();
      renderOutline();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (!txt.textContent.trim()) {
        e.preventDefault();
        mindMap.execCommand('REMOVE_NODE', node);
        markDirty();
        renderOutline();
      }
    }
  });

  // 删除钮
  const del = el('button', {
    class: 'mindmap-outline-delete', type: 'button',
    'aria-label': '删除节点', title: '删除节点',
  }, [icon('trash3', 'mindmap-outline-delete-icon')]);
  del.addEventListener('click', (e) => {
    e.stopPropagation();
    const node = nodeInstance(uid);
    if (!node) return;
    mindMap.execCommand('REMOVE_NODE', node);
    markDirty();
    renderOutline();
  });

  // 拖拽柄：按下 ⠿ 才允许本行可拖，松开/拖完自动恢复不可拖，
// 避免文本区、删除钮等区域误触发整行拖拽。
  const handle = el('span', {
    class: 'mindmap-outline-drag', 'aria-label': '拖拽移动', title: '拖拽调整层级',
  }, [icon('grip-vertical', 'mindmap-outline-drag-icon')]);
  handle.addEventListener('mousedown', (e) => {
    e.stopPropagation();
    row.draggable = true;
  });

  row.appendChild(toggle);
  row.appendChild(txt);
  row.appendChild(handle);
  row.appendChild(del);
  li.appendChild(row);

  // HTML5 拖放：拖起本行 → 放到另一行节点下
  row.addEventListener('dragstart', (e) => {
    dragState = { uid, text };
    if (outlineEl) outlineEl.classList.add('is-dragging');
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', uid); } catch (err) { /* 忽略 */ }
    }
  });
  row.addEventListener('dragend', () => {
    dragState = null;
    row.draggable = false;
    if (outlineEl) outlineEl.classList.remove('is-dragging');
  });

  // 拖放目标：把拖起的节点挂到本行节点下
  row.addEventListener('dragover', (e) => {
    if (!dragState || dragState.uid === uid) return;
    e.preventDefault();
    row.classList.add('is-drop-target');
  });
  row.addEventListener('dragleave', () => {
    row.classList.remove('is-drop-target');
  });
  row.addEventListener('drop', (e) => {
    e.preventDefault();
    row.classList.remove('is-drop-target');
    if (!dragState) return;
    const srcUid = dragState.uid;
    dragState = null;
    if (outlineEl) outlineEl.classList.remove('is-dragging');
    if (srcUid === uid) return;
    const src = nodeInstance(srcUid);
    const target = nodeInstance(uid);
    if (!src || !target) return;
    // 防环：不能挂到自身或自己的子孙下。
    if (isDescendant(src, target)) {
      toastErrorInline('不能移动到自己的下级');
      return;
    }
    mindMap.execCommand('MOVE_NODE_TO', src, target);
    markDirty();
    renderOutline();
  });

  if (expanded && children.length > 0) {
    const childrenUl = el('ul', { class: 'mindmap-outline-list' });
    children.forEach((c) => childrenUl.appendChild(buildLi(c, depth + 1)));
    li.appendChild(childrenUl);
  }
  return li;
}
// 判断 target 是否在 node 的子树内（node 含自身）：用于防环。
function isDescendant(node, target) {
  if (!node || !target) return false;
  const targetUid = uidOf(target.nodeData || target);
  if (!targetUid) return false;
  let found = false;
  const walk = (n) => {
    if (found || !n) return;
    if (uidOf(n) === targetUid) {
      found = true;
      return;
    }
    (n.children || []).forEach(walk);
  };
  walk(node.nodeData || node);
  return found;
}

// 大纲内的轻提示（避免为此引入全局 toast 依赖）
function toastErrorInline(msg) {
  if (!outlineEl) return;
  const tip = el('div', { class: 'mindmap-outline-tip', text: msg });
  outlineEl.appendChild(tip);
  setTimeout(() => tip.remove(), 2000);
}
