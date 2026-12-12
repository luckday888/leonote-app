// import.js：思维导图四格式文件导入（smm/json/xmind/md），全浏览器端解析。
// 数据源：vendor 产物挂载的 MindMap.leonoteParseXmind / MindMap.leonoteParseMarkdown。

import { toastError, toastSuccess } from '../core/messages.js';
import { el } from '../core/dom.js';
import { getMindMapCtor } from './helpers.js';
import { createDialog, addDialogActions } from './dialog.js';

// 单文件预检上限兜底值（20 MiB）；真实上限取站点设置 mindmap.import_file_max_bytes，
// 由编辑器挂载时经 ctx.getClientConfig() 提供，改设置后下一次导入即生效。
const DEFAULT_MAX_IMPORT_BYTES = 20 * 1024 * 1024;

// 取当前生效的导入文件上限
function maxImportBytes(ctx) {
  const cfg = ctx && typeof ctx.getClientConfig === 'function' ? ctx.getClientConfig() : null;
  const v = cfg && Number(cfg.import_file_max_bytes);
  return v > 0 ? v : DEFAULT_MAX_IMPORT_BYTES;
}

// 读文件为文本
function readAsText(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error('读取文件失败'));
    r.readAsText(file);
  });
}

// 打开导入文件选择；ctx 需提供 getMindMap()、confirmDialog(msg)、save()、markDirty()
export function openImport(ctx) {
  const input = el('input', {
    type: 'file',
    accept: '.smm,.json,.xmind,.md',
    style: 'display:none',
  });
  document.body.appendChild(input);

  const cleanup = () => { input.remove(); };
  input.addEventListener('change', () => {
    const file = input.files && input.files[0];
    cleanup();
    if (!file) return;
    handleFile(file, ctx);
  });
  input.click();
}

// 直接以 File 对象导入（供拖拽导入复用同一套校验、解析、确认与保存流程）
export async function importFile(file, ctx) {
  return handleFile(file, ctx);
}

async function handleFile(file, ctx) {  const limit = maxImportBytes(ctx);
  if (file.size > limit) {
    toastError('文件超过 ' + Math.round(limit / (1024 * 1024)) + ' MiB，无法导入');
    return;
  }
  const ext = (file.name.match(/\.(\w+)$/) || [])[1] || '';
  try {
    const fullData = await parseFile(file, ext, ctx);
    if (!fullData) return; // 取消（多画布选择取消）
    // 覆盖确认
    if (typeof ctx.confirmDialog === 'function') {
      const ok = await ctx.confirmDialog('导入将覆盖当前画布内容，确定继续？');
      if (!ok) return;
    }
    const mm = ctx.getMindMap();
    if (!mm) return;
    // smm/json 带整包走 setFullData；xmind/md 仅根节点走 setData
    if (fullData.root) {
      mm.setFullData(fullData);
    } else {
      mm.setData(fullData);
    }
    // 换数据后重置视图，再走现有保存路径（导入即持久化）
    if (mm.view && typeof mm.view.reset === 'function') mm.view.reset();
    ctx.markDirty();
    if (typeof ctx.save === 'function') ctx.save();
    toastSuccess('导入成功');
  } catch (err) {
    console.warn('mindmap import failed', err);
    toastError('文件解析失败');
  }
}

// 按扩展名分派解析，返回「整包 {root,layout,theme,view}」或「纯根节点」
async function parseFile(file, ext, ctx) {
  if (ext === 'smm' || ext === 'json') {
    const text = await readAsText(file);
    const data = JSON.parse(text);
    if (typeof data !== 'object' || data === null) {
      throw new Error('文件内容不是有效对象');
    }
    return data; // 整包或纯根，下游按是否有 root 分派
  }
  if (ext === 'xmind') {
    const ctor = getMindMapCtor();
    if (!ctor || typeof ctor.leonoteParseXmind !== 'function') {
      throw new Error('xmind 解析器未加载');
    }
    // 多画布时回调返回 Promise，弹选择框；单画布直接解析
    const root = await ctor.leonoteParseXmind(file, (canvasList) => {
      return selectXmindCanvas(ctx, canvasList);
    });
    if (!root) throw new Error('xmind 解析结果为空');
    return root; // 纯根节点
  }
  if (ext === 'md') {
    const text = await readAsText(file);
    const ctor = getMindMapCtor();
    if (!ctor || typeof ctor.leonoteParseMarkdown !== 'function') {
      throw new Error('markdown 解析器未加载');
    }
    const root = ctor.leonoteParseMarkdown(text);
    if (!root) throw new Error('markdown 解析结果为空');
    return root; // 纯根节点
  }
  throw new Error('不支持的格式');
}

// xmind 多画布选择弹窗，返回所选画布数据项（content 数组元素，即 {rootTopic,...}）
function selectXmindCanvas(ctx, canvasList) {
  return new Promise((resolve) => {
    const names = canvasList.map((c, i) => {
      const title = (c && c.rootTopic && c.rootTopic.title) || ('画布 ' + (i + 1));
      return { index: i, title };
    });

    const dlg = createDialog({
      title: '选择要导入的画布',
      subtitle: '该 XMind 文件包含多个画布，请选择一个',
      size: 'sm',
    });
    const listHost = el('div', { class: 'mindmap-dialog-list' });
    names.forEach((n) => {
      listHost.appendChild(el('button', {
        class: 'btn btn-outline-secondary btn-sm btn-block', type: 'button',
        text: n.title,
        onclick: () => choose(n.index),
      }));
    });
    dlg.content.appendChild(listHost);

    const close = () => { dlg.close(); };
    function choose(index) {
      close();
      resolve(canvasList[index] || null);
    }
    addDialogActions(dlg, [
      el('button', {
        class: 'btn btn-outline-secondary btn-sm', type: 'button', text: '取消',
        onclick: () => { close(); resolve(null); },
      }),
    ]);
  });
}