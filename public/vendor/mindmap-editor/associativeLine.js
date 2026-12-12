// associativeLine.js：关联线绘制模式接线。
// 进入模式：从当前激活节点开始创建连线（createLineFromActiveNode）；
// 之后点击目标节点自动连线（插件内部处理）；Esc 或画布点击取消。

import { toastError } from '../core/messages.js';

// 取当前激活节点（优先 ctx 缓存的 lastActiveNode，回退到库激活列表）
function activeNode(ctx) {
  if (ctx.getActiveNode) return ctx.getActiveNode();
  const mm = ctx.getMindMap && ctx.getMindMap();
  if (!mm) return null;
  const list = mm.renderer && mm.renderer.activeNodeList;
  return list && list.length > 0 ? list[0] : null;
}

// 给库的关联线插件打空值保护（幂等，只生效一次）。
//
// 库的 checkOverlapNode 里直接读 this.creatingStartNode.uid，而建线完成后
// 该字段已被置为 null。库对该方法做了防抖包装（延迟 100ms 才真正执行），
// 防抖闭包捕获的是原型方法，替换实例属性无法拦截到延迟执行的那一刻，
// 因此这里自己实现一层防抖：在真正执行前检查起点，为空则跳过。
export function guardAssociativeLineOverlap(plugin) {
  if (!plugin || plugin.__leonoteOverlapGuard) return;
  const proto = Object.getPrototypeOf(plugin);
  const origProto = proto && proto.checkOverlapNode;
  if (typeof origProto !== 'function') return;
  const delay = 100; // 与库一致的防抖间隔
  plugin.checkOverlapNode = function (...args) {
    // 与库的防抖语义一致：首次调用挂起定时器，期间的后续调用被忽略
    if (this.__leonoteOverlapPending) return;
    this.__leonoteOverlapPending = true;
    this.__leonoteOverlapTimer = setTimeout(() => {
      this.__leonoteOverlapPending = false;
      // 起点已清空（建线完成）时直接跳过，避免读 null.uid 抛错
      if (!this.creatingStartNode) return;
      origProto.apply(this, args);
    }, delay);
  };
  plugin.__leonoteOverlapGuard = true;
}

// 进入关联线绘制模式（从当前激活节点拉线）
export function enterAssociativeLine(ctx, setActive) {
  const mm = ctx.getMindMap();
  if (!mm) return;
  if (!mm.associativeLine) { toastError('关联线插件未加载'); return; }
  const node = activeNode(ctx);
  if (!node) {
    toastError('请先选中起始节点');
    return;
  }
  guardAssociativeLineOverlap(mm.associativeLine);
  // 库的 createLineFromActiveNode 取自激活列表，激活态被清空时无从连线，
  // 调用前先把选中节点激活。
  try {
    mm.execCommand('SET_NODE_ACTIVE', node, true);
  } catch (err) {
    // 激活失败不阻断
  }
  mm.associativeLine.createLineFromActiveNode();
  if (typeof setActive === 'function') setActive(true);
}

// 取消关联线创建
export function cancelAssociativeLine(ctx, setActive) {
  const mm = ctx.getMindMap();
  if (!mm || !mm.associativeLine) return;
  if (mm.associativeLine.isCreatingLine) {
    mm.associativeLine.cancelCreateLine();
  }
  if (typeof setActive === 'function') setActive(false);
}