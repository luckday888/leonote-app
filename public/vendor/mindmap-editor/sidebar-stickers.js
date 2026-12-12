// sidebar-stickers.js：节点贴纸面板（对齐参考项目 NodeIconSidebar.vue 的「贴纸」页）。
// 贴纸是节点图片：点选即写入节点的 image 字段（url/width/height）。
// 素材取自参考项目 web/src/assets/svg（7 类 215 个 SVG），清单见 stickers.js。

import { el } from '../core/dom.js';
import { toastError } from '../core/messages.js';
import { STICKER_LIST } from './stickers.js';

// 取当前激活节点（优先 ctx 缓存的 lastActiveNode，回退到库激活列表）
function activeNode(ctx) {
  if (ctx.getActiveNode) return ctx.getActiveNode();
  const mm = ctx.getMindMap && ctx.getMindMap();
  if (!mm) return null;
  const list = mm.renderer && mm.renderer.activeNodeList;
  return list && list.length > 0 ? list[0] : null;
}

// 渲染贴纸面板；ctx 需提供 getMindMap()、markDirty()
export function renderStickerPanel(host, ctx) {
  while (host.firstChild) host.removeChild(host.firstChild);

  const mm = ctx.getMindMap();
  const node = activeNode(ctx);
  // 工具栏【图标】按钮在未选中节点时是置灰的，面板不会在无节点时打开；
  // 此处仅作防御，不渲染任何内容。
  if (!node || !mm) return;
  const curUrl = node.getImageUrl ? (node.getImageUrl() || '') : '';

  STICKER_LIST.forEach((group) => {
    host.appendChild(el('div', { class: 'mindmap-icon-group-label', text: group.name }));
    const grid = el('div', { class: 'mindmap-sticker-grid' });
    group.list.forEach((sticker) => {
      const cell = el('div', {
        class: 'mindmap-sticker-cell' + (curUrl && curUrl === sticker.url ? ' is-on' : ''),
        title: sticker.file,
      });
      cell.appendChild(el('img', {
        class: 'mindmap-sticker-img',
        src: sticker.url,
        alt: '',
        loading: 'lazy',
        draggable: 'false',
      }));
      cell.addEventListener('click', () => {
        const nodeNow = activeNode(ctx);
        if (!nodeNow) { toastError('请先选中节点'); return; }
        mm.execCommand('SET_NODE_IMAGE', nodeNow, {
          url: sticker.url,
          title: sticker.file,
          width: sticker.width,
          height: sticker.height,
          custom: false,
        });
        ctx.markDirty();
        renderStickerPanel(host, ctx);
      });
      grid.appendChild(cell);
    });
    host.appendChild(grid);
  });

  // 清除当前节点的全部贴纸（贴纸即节点图片，清除走 SET_NODE_IMAGE 置空 url）
  const clearBtn = el('button', {
    class: 'btn btn-outline-secondary btn-sm btn-block', type: 'button',
    text: '清除当前节点全部贴纸',
  });
  clearBtn.addEventListener('click', () => {
    const nodeNow = activeNode(ctx);
    if (!nodeNow) return;
    mm.execCommand('SET_NODE_IMAGE', nodeNow, { url: null });
    ctx.markDirty();
    renderStickerPanel(host, ctx);
  });
  host.appendChild(clearBtn);
}
