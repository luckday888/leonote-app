// image.js：节点图片插入（文件选择 → dataURL → SET_NODE_IMAGE）。
// NodeBase64ImageStorage 将重复 dataURL 去重到 imgMap。
//
// 尺寸：库的 setNodeImage 只把 width/height 原样存进 imageSize，
// 之后由 getImgShowSize 按 imgMaxWidth/imgMaxHeight 等比缩放。
// 因此必须写入图片的真实像素尺寸：传 0/0 会让缩放计算得到 NaN，
// 结果回退成原始尺寸，图片直接撑破节点（表现为溢出）。

import { el } from '../core/dom.js';
import { toastError } from '../core/messages.js';

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

// 取当前激活节点（优先 ctx 缓存的 lastActiveNode，回退到库激活列表）
function activeNode(ctx) {
  if (ctx.getActiveNode) return ctx.getActiveNode();
  const mm = ctx.getMindMap && ctx.getMindMap();
  if (!mm) return null;
  const list = mm.renderer && mm.renderer.activeNodeList;
  return list && list.length > 0 ? list[0] : null;
}

// 打开图片文件选择；选中后写入当前激活节点
export function insertImage(ctx) {
  const mm = ctx.getMindMap();
  const node = activeNode(ctx);
  if (!node) { toastError('请先选中一个节点'); return; }

  const input = el('input', { type: 'file', accept: 'image/*', style: 'display:none' });
  document.body.appendChild(input);
  input.addEventListener('change', () => {
    const f = input.files && input.files[0];
    input.remove();
    if (!f) return;
    if (f.size > MAX_IMAGE_BYTES) { toastError('图片超过 5 MiB'); return; }
    const r = new FileReader();
    r.onload = () => {
      const nodeNow = activeNode(ctx);
      if (!nodeNow) { toastError('请先选中一个节点'); return; }
      writeImage(ctx, mm, nodeNow, r.result, f.name);
    };
    r.onerror = () => toastError('读取图片失败');
    r.readAsDataURL(f);
  });
  input.click();
}

// 写入节点图片：先读出图片自然尺寸，再交给库按上限等比缩放
function writeImage(ctx, mm, node, dataURL, title) {
  const uid = node.uid;
  const img = new Image();
  img.onload = () => {
    // 图片解码是异步的，期间用户可能已删除节点或切换导图，
    // 此时节点实例已失效，写入会报错，故先确认节点仍在树上。
    const alive = mm.renderer && mm.renderer.findNodeByUid
      ? mm.renderer.findNodeByUid(uid)
      : node;
    if (!alive) { toastError('节点已删除，图片未插入'); return; }
    const w = img.naturalWidth || 0;
    const h = img.naturalHeight || 0;
    setImage(ctx, mm, alive, dataURL, title, w, h);
  };
  img.onerror = () => {
    // 尺寸读不到时用 1x1 兜底，至少让库走缩放分支而不是原图尺寸
    const alive = mm.renderer && mm.renderer.findNodeByUid
      ? mm.renderer.findNodeByUid(uid)
      : node;
    if (!alive) { toastError('节点已删除，图片未插入'); return; }
    setImage(ctx, mm, alive, dataURL, title, 1, 1);
  };
  img.src = dataURL;
}

// 执行写入图片命令
function setImage(ctx, mm, node, dataURL, title, width, height) {
  mm.execCommand('SET_NODE_IMAGE', node, {
    url: dataURL,
    title: title || '',
    width,
    height,
    custom: false,
  });
  ctx.markDirty();
}

// 移除当前激活节点图片
export function removeImage(ctx) {
  const mm = ctx.getMindMap();
  const node = activeNode(ctx);
  if (!node) return;
  mm.execCommand('SET_NODE_IMAGE', node, { url: null });
  ctx.markDirty();
}
