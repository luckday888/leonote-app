// outerFrame.js：节点外框添加/删除（库命令 ADD_OUTER_FRAME / REMOVE_OUTER_FRAME）。
//
// 外框的语义是「框住一组节点」。库按「父节点 + 连续子节点区间」分组，
// 只选一个节点时会给它的全部兄弟都套上外框，不是用户预期的「框住所选节点」。
// 因此仅在多选（≥2 个节点）时才执行；单选时给出多选操作提示。

import { toast, toastError } from '../core/messages.js';

// 悬停提示：工具条「外框」按钮鼠标悬停即展示完整的多选操作说明。
// 首行是按钮名，替代原生 title（原生 title 与浮层同时出现会重复显示）。
export const OUTER_FRAME_TIP = {
  lines: [
    '外框',
    '外框用于框住多个节点，请先多选：',
    'Ctrl/⌘ + 单击逐个加选、Ctrl/⌘ + 左键拖拽框选、右键拖拽框选',
  ],
};

// 点击提示：完整说明已在悬停时展示，点击未多选只给一句简短提醒。
export const OUTER_FRAME_SHORT_HINT = '请先多选节点';

// 取当前激活节点（优先 ctx 缓存的 lastActiveNode，回退到库激活列表）
function activeNode(ctx) {
  if (ctx.getActiveNode) return ctx.getActiveNode();
  const mm = ctx.getMindMap && ctx.getMindMap();
  if (!mm) return null;
  const list = mm.renderer && mm.renderer.activeNodeList;
  return list && list.length > 0 ? list[0] : null;
}

// 取当前激活的节点列表（可能多个）
function activeNodes(ctx) {
  const mm = ctx.getMindMap && ctx.getMindMap();
  const list = mm && mm.renderer && mm.renderer.activeNodeList;
  return list && list.length > 0 ? list : [];
}

// 添加外框：对当前激活（可多选）节点
export function addOuterFrame(ctx) {
  const mm = ctx.getMindMap();
  if (!mm) return;
  if (!mm.outerFrame) { toastError('外框插件未加载'); return; }

  const nodes = activeNodes(ctx);
  if (nodes.length === 0) {
    toast(OUTER_FRAME_SHORT_HINT, { type: 'info', timeout: 3000 });
    return;
  }
  // 单选时库会框住该节点的全部兄弟，不是「只框所选节点」，故不执行并提示多选方式。
  if (nodes.length === 1) {
    toast(OUTER_FRAME_SHORT_HINT, { type: 'info', timeout: 3000 });
    return;
  }

  const node = activeNode(ctx);
  // 库的 ADD_OUTER_FRAME 取自激活列表，激活态被清空时无从取到节点，
  // 调用前先把选中节点激活。
  try {
    mm.execCommand('SET_NODE_ACTIVE', node, true);
  } catch (err) {
    // 激活失败不阻断
  }
  mm.execCommand('ADD_OUTER_FRAME');
  ctx.markDirty();
}

// 删除外框：选中外框节点后执行（插件内置 Delete 快捷键也可）
export function removeOuterFrame(ctx) {
  const mm = ctx.getMindMap();
  if (!mm) return;
  mm.execCommand('REMOVE_OUTER_FRAME');
  ctx.markDirty();
}