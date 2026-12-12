// exporter.js：思维导图九格式导出弹框与分发。
// 统一封装「导出期间按钮 busy + 临时应用外观适配 + 导出后还原」，走库 export 方法。
// 弹框骨架走 dialog.js，统一提供「×」/「取消」/Esc 三条关闭路径。

import { el } from '../core/dom.js';
import { toastError, toastSuccess } from '../core/messages.js';
import { buildAdaptConfig } from './appearance.js';
import { isDark } from './helpers.js';
import { createDialog, addDialogActions } from './dialog.js';
import { downloadExport } from '../api/mindmapAttachments.js';

// 九格式：type → 显示名
const EXPORT_TYPES = [
  ['png', 'PNG 图片'],
  ['jpg', 'JPG 图片'],
  ['svg', 'SVG 矢量图'],
  ['pdf', 'PDF 文档'],
  ['json', 'JSON'],
  ['smm', 'SMM 专有格式'],
  ['md', 'Markdown'],
  ['txt', '纯文本'],
  ['xmind', 'XMind'],
];

// 打开导出弹框；ctx 需提供 getMindMap()、getTitle()、getThemeState()、setExportBusy()
export function openExportMenu(ctx) {
  const mm = ctx.getMindMap();
  if (!mm) return;

  const dlg = createDialog({
    title: '导出',
    subtitle: '导出内容与当前界面外观一致',
    size: 'sm',
  });

  // 格式下拉：九种格式不平铺，改为下拉选择，默认 PNG
  const field = el('div', { class: 'mindmap-dialog-field' });
  field.appendChild(el('label', { class: 'label', text: '导出格式' }));
  const select = el('select', { class: 'select mindmap-dialog-select', 'aria-label': '导出格式' });
  EXPORT_TYPES.forEach(([type, label]) => {
    select.appendChild(el('option', { value: type, text: label, selected: type === 'png' }));
  });
  field.appendChild(select);

  // 格式说明：跟随下拉选择变化
  const hint = el('p', { class: 'mindmap-dialog-hint', text: hintOf('png') });
  field.appendChild(hint);
  select.addEventListener('change', () => {
    hint.textContent = hintOf(select.value);
  });

  dlg.content.appendChild(field);

  addDialogActions(dlg, [
    el('button', { class: 'btn btn-outline-secondary btn-sm', type: 'button', text: '取消', onclick: dlg.close }),
    el('button', {
      class: 'btn btn-primary btn-sm', type: 'button', text: '导出',
      onclick: () => doExport(select.value),
    }),
  ]);

  async function doExport(type) {
    dlg.close();
    ctx.setExportBusy(true);
    try {
      const title = ctx.getTitle();
      const { userThemeConfig, themeBaseConfig } = ctx.getThemeState();
      // 导出为所见即所得：临时应用当前外观适配配色，导出后还原
      const before = mm.getCustomThemeConfig ? mm.getCustomThemeConfig() : {};
      const merged = buildAdaptConfig(isDark(), userThemeConfig, themeBaseConfig);
      mm.setThemeConfig(merged, false);

      // 库的 export(type, isDownload, name, ...args) 返回 data: URL 字符串
      let dataURL;
      if (type === 'jpg') {
        // jpg 默认不透明底；库 jpg 走 _image(format='image/jpg', name, transparent, ...)
        dataURL = await mm.export(type, false, title, false);
        dataURL = await toJpegDataUrl(dataURL);
      } else if (type === 'png') {
        dataURL = await mm.export(type, false, title, false);
      } else if (type === 'pdf') {
        // pdf：位图嵌入，transparent=false
        dataURL = await mm.export(type, false, title, false);
      } else if (type === 'smm' || type === 'json') {
        // 带配置整包导出
        dataURL = await mm.export(type, false, title, true);
      } else {
        dataURL = await mm.export(type, false, title);
      }

      // 还原运行时配置（不落库）
      mm.setThemeConfig(before, false);

      if (!dataURL || typeof dataURL !== 'string') {
        throw new Error('导出插件未返回文件内容');
      }
      // 桌面原生保存框 + Rust 写文件，浏览器 <a download> 不作为桌面落盘通道。
      const saved = await downloadExport(dataURL, (title || '无标题') + '.' + type);
      if (saved === null) return;
      toastSuccess('已导出 ' + type.toUpperCase());
    } catch (err) {
      toastError(err, '导出失败');
    } finally {
      ctx.setExportBusy(false);
    }
  }
}

// 各格式的产物说明
export function hintOf(type) {
  switch (type) {
    case 'png': return 'PNG 位图，适合直接插入文档或分享';
    case 'jpg': return 'JPG 位图，体积更小，不支持透明背景';
    case 'svg': return 'SVG 矢量图，可无损缩放，适合二次编辑';
    case 'pdf': return 'PDF 文档，适合打印与正式归档';
    case 'json': return 'JSON 整包，含节点树、布局与主题配置';
    case 'smm': return 'SMM 专有格式，可再次导入本工具';
    case 'md': return 'Markdown 大纲，适合粘贴到文档协作';
    case 'txt': return '纯文本缩进大纲，便于快速复制';
    case 'xmind': return 'XMind 文件，可用 XMind 打开';
    default: return '';
  }
}

// 库的 JPG 导出使用非标准 mime "image/jpg"，canvas.toDataURL 会回退成 PNG，
// 这里把结果统一转码回真正的 JPEG。
async function toJpegDataUrl(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string') return dataUrl;
  if (dataUrl.startsWith('data:image/jpeg')) return dataUrl;
  const image = new Image();
  image.src = dataUrl;
  await new Promise((resolve, reject) => {
    image.onload = resolve;
    image.onerror = () => reject(new Error('JPG 转码失败：图片解码错误'));
  });
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth || image.width;
  canvas.height = image.naturalHeight || image.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('JPG 转码失败：画布上下文不可用');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0);
  return canvas.toDataURL('image/jpeg');
}
