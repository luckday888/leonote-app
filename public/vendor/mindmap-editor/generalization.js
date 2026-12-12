// generalization.js：节点概要添加/删除（库命令 ADD_GENERALIZATION / REMOVE_GENERALIZATION）。

import { toastError } from '../core/messages.js';

// 取当前激活节点（优先 ctx 缓存的 lastActiveNode，回退到库激活列表）
function activeNode(ctx) {
  if (ctx.getActiveNode) return ctx.getActiveNode();
  const mm = ctx.getMindMap && ctx.getMindMap();
  if (!mm) return null;
  const list = mm.renderer && mm.renderer.activeNodeList;
  return list && list.length > 0 ? list[0] : null;
}

// 添加概要：对当前激活节点（可多选，需非根、非概要、无已有概要）
export function addGeneralization(ctx) {
  const mm = ctx.getMindMap();
  if (!mm) return;
  const node = activeNode(ctx);
  if (!node) {
    toastError('请先选中节点');
    return;
  }
  // 库的 addGeneralization 硬依赖激活列表且无法显式传节点，
  // 调用前先把选中节点激活，避免激活态被清空时概要静默不添加。
  try {
    mm.execCommand('SET_NODE_ACTIVE', node, true);
  } catch (err) {
    // 激活失败不阻断
  }
  mm.execCommand('ADD_GENERALIZATION');
  ctx.markDirty();
}

// 移除概要：选中概要节点后执行
export function removeGeneralization(ctx) {
  const mm = ctx.getMindMap();
  if (!mm) return;
  mm.execCommand('REMOVE_GENERALIZATION');
  ctx.markDirty();
}