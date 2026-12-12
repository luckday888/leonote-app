// painter.js：格式刷模式接线（Painter 插件命令流）。
// 点击「格式刷」进入刷模式（按钮 active 态）→ 点击目标节点复制源节点全部自定义样式 → Esc 或再次点击退出。

import { toastError, toastSuccess } from '../core/messages.js';

// 格式刷状态：是否已激活
let active = false;

// 取当前激活节点（优先 ctx 缓存的 lastActiveNode，回退到库激活列表）
function activeNode(ctx) {
  if (ctx.getActiveNode) return ctx.getActiveNode();
  const mm = ctx.getMindMap && ctx.getMindMap();
  if (!mm) return null;
  const list = mm.renderer && mm.renderer.activeNodeList;
  return list && list.length > 0 ? list[0] : null;
}

// 进入格式刷模式：从当前激活节点复制样式
export function enterPainter(ctx) {
  const mm = ctx.getMindMap();
  if (!mm) return;
  const painter = mm.painter;
  if (!painter) { toastError('格式刷插件未加载'); return; }
  const node = activeNode(ctx);
  if (!node) {
    toastError('请先选中源节点');
    return;
  }
  // 库的 Painter 依赖节点点击事件与激活态，激活态被清空时无从取到源节点，
  // 调用前先把选中节点激活。
  try {
    mm.execCommand('SET_NODE_ACTIVE', node, true);
  } catch (err) {
    // 激活失败不阻断
  }
  painter.startPainter();
  active = true;
  if (ctx.setPainterActive) ctx.setPainterActive(true);
  toastSuccess('格式刷已开启，点击目标节点复制样式', 1200);
}

// 退出格式刷模式
export function exitPainter(ctx) {
  const mm = ctx.getMindMap();
  const painter = mm && mm.painter;
  // 库的 endPainter() 不派发事件，故此处必须自行同步激活态；
  // 即使插件缺失也要复位，否则按钮会停留在「已开启」外观且无法再次开启。
  if (painter) painter.endPainter();
  active = false;
  if (ctx.setPainterActive) ctx.setPainterActive(false);
}