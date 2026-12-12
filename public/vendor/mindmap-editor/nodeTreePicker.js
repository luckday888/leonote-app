// nodeTreePicker.js：移动到指定节点的节点树选择器（自绘）。
// 数据源为库的 renderer.renderTree（节点树），选中项经 renderer.findNodeByUid
// 取回节点实例，再走库命令 MOVE_NODE_TO 把源节点挂到目标节点下。
// 防环：自身与其全部子孙节点一律不可选（挂到自己的子孙下会形成环）。

import { el } from '../core/dom.js';
import { toastError } from '../core/messages.js';
import { createDialog, addDialogActions } from './dialog.js';

// 取当前激活节点（优先 ctx 缓存的 lastActiveNode，回退到库激活列表）
function activeNode(ctx) {
  if (ctx.getActiveNode) return ctx.getActiveNode();
  const mm = ctx.getMindMap && ctx.getMindMap();
  if (!mm) return null;
  const list = mm.renderer && mm.renderer.activeNodeList;
  return list && list.length > 0 ? list[0] : null;
}

// 节点的 uid 取自 data.data.uid（库把 uid 写在节点数据里用于节点复用），
// 见 layouts/Base.js 建节点时的 data.data.uid = newUid。
function uidOf(treeNode) {
  if (!treeNode) return '';
  if (treeNode.data && treeNode.data.uid) return treeNode.data.uid;
  return '';
}

// 收集节点自身及其全部后代的 uid（用于防环排除）
function collectSelfAndDescendants(node) {
  const uids = new Set();
  if (!node) return uids;
  const walk = (n) => {
    if (!n) return;
    const uid = uidOf(n);
    if (uid) uids.add(uid);
    (n.children || []).forEach(walk);
  };
  walk(node.nodeData || node);
  return uids;
}

// 从 renderTree 找出与给定节点实例对应的树节点（按 uid 匹配）
function findTreeNode(treeNode, uid) {
  if (!treeNode) return null;
  if (uidOf(treeNode) === uid) return treeNode;
  for (const c of treeNode.children || []) {
    const hit = findTreeNode(c, uid);
    if (hit) return hit;
  }
  return null;
}

// 打开节点树选择器；ctx 需提供 getMindMap()、markDirty()
// sourceNode 可选：指定要移动的源节点（右键菜单场景下用）。
export function openNodeTreePicker(ctx, sourceNode) {
  const mm = ctx.getMindMap();
  if (!mm) return;
  const srcNode = sourceNode || activeNode(ctx);
  if (!srcNode) { toastError('请先选中要移动的节点'); return; }

  const renderer = mm.renderer;
  const tree = renderer && renderer.renderTree;
  if (!tree) { toastError('导图数据未就绪'); return; }

  const srcUid = uidOf(srcNode.nodeData || srcNode);
  const banned = collectSelfAndDescendants(srcNode);

  const dlg = createDialog({
    title: '移动到指定节点',
    subtitle: '选择目标节点，当前节点将挂到它下面（自身与下级不可选）',
  });
  const body = dlg.content;
  const listHost = el('div', { class: 'mindmap-node-picker-list' });
  body.appendChild(listHost);

  let selectedUid = null;

  const renderList = () => {
    while (listHost.firstChild) listHost.removeChild(listHost.firstChild);
    const ul = buildTree(tree, 0, banned);
    listHost.appendChild(ul);
  };

  const buildTree = (treeNode, depth, banSet) => {
    const ul = el('ul', { class: 'mindmap-node-picker-ul' });
    if (!treeNode) return ul;
    const nodeUid = uidOf(treeNode);
    const isBanned = banSet.has(nodeUid);
    const li = el('li', { class: 'mindmap-node-picker-li' });
    const text = (treeNode.data && treeNode.data.text) || '(空节点)';
    if (isBanned) {
      li.appendChild(el('span', {
        class: 'mindmap-node-picker-item is-disabled',
        text: text + '（不可选）',
      }));
    } else {
      const btn = el('button', {
        class: 'mindmap-node-picker-item' + (selectedUid === nodeUid ? ' is-on' : ''),
        type: 'button',
        text,
        style: 'padding-left:' + (depth * 14 + 8) + 'px;',
        onclick: () => {
          selectedUid = nodeUid;
          renderList();
        },
      });
      li.appendChild(btn);
    }
    (treeNode.children || []).forEach((c) => li.appendChild(buildTree(c, depth + 1, banSet)));
    ul.appendChild(li);
    return ul;
  };

  renderList();

  const close = () => dlg.close();

  const ok = () => {
    if (!selectedUid) { toastError('请选择目标节点'); return; }
    const target = renderer.findNodeByUid(selectedUid);
    if (!target) { toastError('目标节点不存在'); return; }
    // 二次防环：目标不得是自身或其子孙。
    if (banned.has(selectedUid) || selectedUid === srcUid) {
      toastError('不能移动到自身或自己的下级');
      return;
    }
    mm.execCommand('MOVE_NODE_TO', srcNode, target);
    ctx.markDirty();
    close();
  };

  addDialogActions(dlg, [
    el('button', { class: 'btn btn-outline-secondary btn-sm', type: 'button', text: '取消', onclick: close }),
    el('button', { class: 'btn btn-primary btn-sm', type: 'button', text: '确定', onclick: ok }),
  ]);
}
