// batchInsert.js：批量插入弹窗（多行文本 / 缩进层级）。
// 按行拆分；行首两个空格缩进表子级层级（INSERT_MULTI_CHILD_NODE 支持嵌套结构）。
// 弹窗确认后一次性建多节点，走历史栈，改后 markDirty。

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

// 当前打开的批量插入弹窗（供关闭与点击外部关闭共用）
let modal = null;

function close() {
  if (modal) {
    modal.close();
    modal = null;
  }
}

// 打开批量插入弹窗；mode: 'sibling'（同级）/ 'child'（子节点）
export function openBatchInsert(ctx, mode = 'sibling') {
  const mm = ctx.getMindMap();
  const node = activeNode(ctx);
  if (!node) { toastError('请先选中一个节点'); return; }

  close();
  modal = createDialog({ title: '批量插入', subtitle: '每行一个节点；行首两个空格表示子级层级' });
  const body = modal.content;

  // 插入位置选择：同级 / 子节点。根节点没有同级，默认落到子节点。
  let targetMode = mode;
  const isRoot = !!(node.getData && node.getData('isRoot'));
  if (isRoot) targetMode = 'child';

  const modeBar = el('div', { class: 'mindmap-dialog-tabs' });
  const mkModeBtn = (label, value, disabled) => {
    const b = el('button', {
      class: 'btn btn-sm mindmap-tab', type: 'button', text: label, disabled: disabled || false,
    });
    b.addEventListener('click', () => {
      targetMode = value;
      syncMode();
    });
    modeBar.appendChild(b);
    return b;
  };
  const siblingBtn = mkModeBtn('同级节点', 'sibling', isRoot);
  const childBtn = mkModeBtn('子节点', 'child', false);
  const syncMode = () => {
    modal.titleEl.textContent = targetMode === 'child' ? '批量插入子节点' : '批量插入同级节点';
    siblingBtn.classList.toggle('is-active', targetMode === 'sibling');
    childBtn.classList.toggle('is-active', targetMode === 'child');
  };

  body.appendChild(modeBar);
  const ta = el('textarea', { class: 'input mindmap-textarea', rows: '8', placeholder: '节点1\n  子节点1.1\n节点2' });
  body.appendChild(ta);
  syncMode();

  const ok = () => {
    const lines = ta.value.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l.trim().length > 0);
    if (lines.length <= 0) { close(); return; }
    // 按行首两个空格表层级，构建嵌套节点树（库的 insertMultiChildNode 支持嵌套 children）。
    const nodeList = buildNestedLines(lines);
    try {
      // 显式指定目标节点，不依赖库的激活列表：移动节点等操作会清空激活态，
      // 依赖激活列表会导致插入静默失败（无任何提示）。
      const target = activeNode(ctx);
      if (!target) { toastError('请先选中一个节点'); return; }
      if (targetMode === 'child') {
        mm.execCommand('INSERT_MULTI_CHILD_NODE', [target], nodeList);
      } else {
        mm.execCommand('INSERT_MULTI_NODE', [target], nodeList);
      }
      ctx.markDirty();
    } catch (err) {
      toastError(err, '批量插入失败');
    }
    close();
  };

  addDialogActions(modal, [
    el('button', { class: 'btn btn-outline-secondary btn-sm', type: 'button', text: '取消', onclick: close }),
    el('button', { class: 'btn btn-primary btn-sm', type: 'button', text: '确定', onclick: ok }),
  ]);
  ta.focus();
}

// buildNestedLines 按行首两个空格的缩进层级把文本行构建为嵌套节点树。
// 缩进回退到上一级时挂到最近的可用父节点下，避免层级断裂。
function buildNestedLines(lines) {
  const roots = [];
  // 栈记录各层级的最后一个节点，供下一行按缩进找父节点。
  const stack = [];
  lines.forEach((line) => {
    const match = line.match(/^( {2,})/);
    const indent = match ? Math.floor(match[0].length / 2) : 0;
    const text = line.replace(/^ {2,}/, '').trim();
    const node = { data: { text }, children: [] };
    // 弹出比当前缩进深的层级。
    while (stack.length > indent) stack.pop();
    if (stack.length === 0) {
      roots.push(node);
    } else {
      const parent = stack[stack.length - 1];
      parent.children.push(node);
    }
    stack.push(node);
  });
  return roots;
}