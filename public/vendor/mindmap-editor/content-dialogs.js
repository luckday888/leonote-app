// content-dialogs.js：节点内容弹窗（超链接/备注/标签/附件 四个）。
// 公式项受 RichText 插件依赖阻塞（INSERT_FORMULA 强制 hasRichTextPlugin），
// 本文件不实现公式弹窗，调用方以 openFormulaBlocked 提示替代。
//
// 所有命令均以「当前激活节点」为操作对象，写库命令走历史栈，改后 markDirty。

import { el } from '../core/dom.js';
import { toastError } from '../core/messages.js';
import { uploadAttachment } from '../api/mindmapAttachments.js';
import { createDialog, addDialogActions } from './dialog.js';

// 取当前激活节点（优先 ctx 缓存的 lastActiveNode，回退到库激活列表）
function activeNode(ctx) {
  if (ctx.getActiveNode) return ctx.getActiveNode();
  const mm = ctx.getMindMap && ctx.getMindMap();
  if (!mm) return null;
  const list = mm.renderer && mm.renderer.activeNodeList;
  return list && list.length > 0 ? list[0] : null;
}

// 通用弹窗骨架：返回 {body, close, confirm} 供各弹窗复用
// 统一走 dialog.js 的骨架，天然带「×」/「取消」/Esc 三条关闭路径。
function dialogShell(title, subtitle, makeBody, onConfirm) {
  const dlg = createDialog({ title, subtitle });
  const content = makeBody(dlg.content, dlg.close);
  addDialogActions(dlg, [
    el('button', { class: 'btn btn-outline-secondary btn-sm', type: 'button', text: '取消', onclick: dlg.close }),
    el('button', {
      class: 'btn btn-primary btn-sm', type: 'button', text: '确定',
      onclick: async () => {
        try {
          const res = await onConfirm(content, dlg.close);
          // onConfirm 返回 false 表示校验未通过，保留弹窗以便用户修正；
          // 其余情况（含 undefined）视为成功，统一关闭弹窗。
          if (res !== false) dlg.close();
        } catch (err) {
          toastError(err, '操作失败');
        }
      },
    }),
  ]);
  return { close: dlg.close };
}

// URL 校验：仅 http(s):// 开头
function validUrl(u) {
  return /^https?:\/\//i.test(String(u || '').trim());
}

// ---------- 超链接 ----------
export function openHyperlinkDialog(ctx) {
  const mm = ctx.getMindMap();
  const node = activeNode(ctx);
  if (!node) { toastError('请先选中一个节点'); return; }
  const cur = node.getData('hyperlink') || '';
  const curTitle = node.getData('hyperlinkTitle') || '';

  dialogShell('超链接', '为当前节点设置跳转链接', (host) => {
    const urlInput = el('input', { class: 'input', type: 'text', value: cur, placeholder: 'https://example.com' });
    const titleInput = el('input', { class: 'input', type: 'text', value: curTitle, placeholder: '链接标题（可选）' });
    host.appendChild(field('链接地址', urlInput));
    host.appendChild(field('链接标题', titleInput));
    return { urlInput, titleInput };
  }, (c) => {
    const url = c.urlInput.value.trim();
    // 清空即移除
    if (!url) {
      mm.execCommand('SET_NODE_HYPERLINK', node, '', '');
      ctx.markDirty();
      return;
    }
    if (!validUrl(url)) {
      toastError('链接地址必须以 http:// 或 https:// 开头');
      return false; // 校验未通过，保留弹窗
    }
    mm.execCommand('SET_NODE_HYPERLINK', node, url, c.titleInput.value.trim());
    ctx.markDirty();
  });
}

// ---------- 备注 ----------
export function openNoteDialog(ctx) {
  const mm = ctx.getMindMap();
  const node = activeNode(ctx);
  if (!node) { toastError('请先选中一个节点'); return; }
  const cur = node.getData('note') || '';

  dialogShell('备注', '为当前节点添加纯文本备注', (host) => {
    const ta = el('textarea', { class: 'input mindmap-textarea', rows: '5', placeholder: '输入备注内容（纯文本）' });
    ta.value = cur;
    host.appendChild(field('备注内容', ta));
    return { ta };
  }, (c) => {
    mm.execCommand('SET_NODE_NOTE', node, c.ta.value);
    ctx.markDirty();
  });
}

// ---------- 标签 ----------
export function openTagDialog(ctx) {
  const mm = ctx.getMindMap();
  const node = activeNode(ctx);
  if (!node) { toastError('请先选中一个节点'); return; }
  const cur = node.getData('tag') || [];

  dialogShell('标签', '为当前节点添加标签，每行一个', (host) => {
    const ta = el('textarea', { class: 'input mindmap-textarea', rows: '4', placeholder: '每行一个标签' });
    ta.value = (cur || []).map((t) => (typeof t === 'string' ? t : (t && t.text) || '')).join('\n');
    host.appendChild(field('标签（每行一个）', ta));
    return { ta };
  }, (c) => {
    const tags = c.ta.value.split('\n').map((s) => s.trim()).filter(Boolean);
    // 空数组即移除标签
    mm.execCommand('SET_NODE_TAG', node, tags);
    ctx.markDirty();
  });
}

// ---------- 附件 ----------
export function openAttachmentDialog(ctx) {
  const mm = ctx.getMindMap();
  const node = activeNode(ctx);
  if (!node) { toastError('请先选中一个节点'); return; }
  const curUrl = node.getData('attachmentUrl') || '';
  const curName = node.getData('attachmentName') || '';

  dialogShell('附件', '为当前节点上传文件或引用外链', (host) => {
    // 双 Tab：上传 / 外链
    let activeTab = 'upload';
    const tabBar = el('div', { class: 'mindmap-dialog-tabs' });
    const uploadPane = el('div', { class: 'mindmap-dialog-tab' });
    const linkPane = el('div', { class: 'mindmap-dialog-tab', style: 'display:none;' });

    const fileInput = el('input', { type: 'file', style: 'display:none' });
    const fileLabel = el('span', { class: 'mindmap-upload-name', text: '' });
    const pickBtn = el('button', { class: 'btn btn-outline-secondary btn-sm', type: 'button', text: '选择文件' });
    pickBtn.addEventListener('click', () => fileInput.click());
    const uploadHint = el('p', { class: 'text-sm text-muted', text: '支持白名单类型，大小与配额受站点设置限制' });
    uploadPane.appendChild(field('上传文件', pickBtn, fileLabel));
    uploadPane.appendChild(uploadHint);

    const urlInput = el('input', { class: 'input', type: 'text', placeholder: 'https://example.com/file.pdf' });
    const nameInput = el('input', { class: 'input', type: 'text', placeholder: '附件名称（可选）' });
    linkPane.appendChild(field('附件链接', urlInput));
    linkPane.appendChild(field('附件名称', nameInput));

    // Tab 切换
    const mkTab = (label, pane) => {
      const b = el('button', { class: 'btn btn-sm mindmap-tab', type: 'button', text: label });
      b.addEventListener('click', () => {
        activeTab = label === '上传文件' ? 'upload' : 'link';
        uploadPane.style.display = activeTab === 'upload' ? '' : 'none';
        linkPane.style.display = activeTab === 'link' ? '' : 'none';
        [upTab, linkTab].forEach((t) => t.classList.toggle('is-active', t === b));
      });
      tabBar.appendChild(b);
      return b;
    };
    const upTab = mkTab('上传文件', uploadPane);
    const linkTab = mkTab('外链', linkPane);
    upTab.classList.add('is-active');

    host.appendChild(tabBar);
    host.appendChild(uploadPane);
    host.appendChild(linkPane);

    // 已有附件时给移除入口
    if (curUrl) {
      host.appendChild(el('p', { class: 'text-sm text-muted', text: '当前附件：' + (curName || curUrl) }));
    }

    fileInput.addEventListener('change', () => {
      const f = fileInput.files && fileInput.files[0];
      if (f) fileLabel.textContent = f.name;
    });

    return { fileInput, urlInput, nameInput, activeTab: () => activeTab };
  }, async (c) => {
    if (c.activeTab() === 'upload') {
      const f = c.fileInput.files && c.fileInput.files[0];
      if (!f) { toastError('请先选择文件'); return false; }
      // 上传中禁用确定（简单起见直接 await，失败 toast）
      const res = await uploadAttachment(f);
      const url = res.url || ('/api/v1/mindmap-attachments/' + res.pid);
      mm.execCommand('SET_NODE_ATTACHMENT', node, url, res.name || f.name);
    } else {
      const url = c.urlInput.value.trim();
      if (!url) { mm.execCommand('SET_NODE_ATTACHMENT', node, '', ''); ctx.markDirty(); return; }
      if (!validUrl(url)) {
        toastError('附件链接必须以 http:// 或 https:// 开头');
        return false; // 校验未通过，保留弹窗
      }
      mm.execCommand('SET_NODE_ATTACHMENT', node, url, c.nameInput.value.trim() || url);
    }
    ctx.markDirty();
  });
}

// ---------- 小工具 ----------
function field(label, ...controls) {
  const wrap = el('div', { class: 'field' });
  wrap.appendChild(el('label', { class: 'label', text: label }));
  controls.forEach((c) => { if (c) wrap.appendChild(c); });
  return wrap;
}