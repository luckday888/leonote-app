// contextmenu.js：节点右键 + 画布右键菜单（自绘）。
// 菜单结构与原项目 web/src/pages/Edit/components/Contextmenu.vue 保持一致：
// 菜单项带快捷键提示、危险项标红、子菜单（悬停展开）、写作模式（原项目的禅模式）。
// 本项目独有项按约定放进对应位置：上移一层归入上移/下移组，
// 移动到指定节点归入复制/剪切/粘贴组，移除图片/附件/标签并入「移除…」组。
// 根节点、概要节点、首/末子节点按原项目规则置灰。

import { el } from '../core/dom.js';
import { toastError, toastSuccess } from '../core/messages.js';
import { openNodeTreePicker } from './nodeTreePicker.js';
import { plainTextFromHTML } from './helpers.js';

let menu = null;
// 子菜单独立挂在 body 上：菜单自身有 overflow，固定定位的子菜单不受其裁切
const openSubmenus = [];
// 当前菜单所属的 ctx：菜单项构造时用它取 markDirty（数据变更后标记未保存）
let menuCtx = null;

// 取当前激活节点（优先 ctx 缓存的 lastActiveNode，回退到库激活列表）
function activeNode(ctx) {
  if (ctx.getActiveNode) return ctx.getActiveNode();
  const mm = ctx.getMindMap && ctx.getMindMap();
  if (!mm) return null;
  const list = mm.renderer && mm.renderer.activeNodeList;
  return list && list.length > 0 ? list[0] : null;
}

function close() {
  if (menu) {
    menu.remove();
    menu = null;
  }
  openSubmenus.forEach((s) => s.remove());
  openSubmenus.length = 0;
  document.removeEventListener('mousedown', onOutside);
  document.removeEventListener('keydown', onEscape, true);
}

// 点击菜单外部关闭：子菜单挂在 body 上，需一并判定，否则点子菜单会被误判为外部
function onOutside(e) {
  if (!menu) return;
  if (menu.contains(e.target)) return;
  if (openSubmenus.some((s) => s.contains(e.target))) return;
  close();
}
// Escape 关闭菜单：菜单弹出后只能靠点外部关闭会让它一直挂在屏幕上，
// 键盘操作更是完全无法退出，故显式监听 Escape。
function onEscape(e) {
  if (e.key === 'Escape' && menu) {
    e.stopPropagation();
    close();
  }
}

// 创建菜单项：desc 为右侧快捷键提示，danger 为红色危险项，changed 表示会改数据
function item(text, onclick, opts = {}) {
  const { desc = '', danger = false, disabled = false, changed = false } = opts;
  const btn = el('button', {
    class: 'mindmap-menu-item'
      + (danger ? ' is-danger' : '')
      + (disabled ? ' is-disabled' : ''),
    type: 'button',
    disabled,
  }, [
    el('span', { class: 'mindmap-menu-name', text }),
    desc ? el('span', { class: 'mindmap-menu-desc', text: desc }) : null,
  ]);
  if (!disabled) {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      close();
      if (changed) menuCtx && menuCtx.markDirty && menuCtx.markDirty();
      onclick();
    });
  }
  return btn;
}

function sep() {
  return el('div', { class: 'mindmap-menu-sep' });
}

// 带子菜单的菜单项：悬停展开（原项目行为），子菜单固定定位贴近父项
function submenuItem(text, desc, children) {
  const wrap = el('div', { class: 'mindmap-menu-item mindmap-menu-parent' }, [
    el('span', { class: 'mindmap-menu-name', text }),
    el('span', { class: 'mindmap-menu-desc mindmap-menu-arrow', text: desc || '›' }),
  ]);
  const sub = el('div', { class: 'mindmap-menu mindmap-menu-sub' });
  children.forEach((c) => sub.appendChild(c));
  let hideTimer = 0;
  const show = () => {
    clearTimeout(hideTimer);
    sub.classList.add('is-show');
    placeSubmenu(sub, wrap);
  };
  const hide = () => {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => sub.classList.remove('is-show'), 120);
  };
  wrap.addEventListener('mouseenter', show);
  wrap.addEventListener('mouseleave', hide);
  sub.addEventListener('mouseenter', () => clearTimeout(hideTimer));
  sub.addEventListener('mouseleave', hide);
  wrap._submenu = sub;
  return wrap;
}

// 把菜单内的子菜单挂到 body（固定定位，避免被菜单 overflow 裁切）
function attachSubmenus(root) {
  const subs = root.querySelectorAll('.mindmap-menu-parent');
  subs.forEach((s) => {
    const sub = s._submenu;
    if (!sub) return;
    document.body.appendChild(sub);
    openSubmenus.push(sub);
  });
}

// 子菜单定位：默认贴在父项右侧，越界时改贴左侧，并做视口内修正
function placeSubmenu(sub, anchor) {
  // 测量尺寸期间先隐藏，避免在左上角闪一下
  sub.style.visibility = 'hidden';
  const r = anchor.getBoundingClientRect();
  const sr = sub.getBoundingClientRect();
  let left = r.right + 2;
  if (left + sr.width > window.innerWidth - 8) {
    left = Math.max(8, r.left - sr.width - 2);
  }
  let top = r.top - 6;
  if (top + sr.height > window.innerHeight - 8) {
    top = Math.max(8, window.innerHeight - sr.height - 8);
  }
  sub.style.left = left + 'px';
  sub.style.top = top + 'px';
  sub.style.visibility = '';
}

// 打开节点右键菜单
// targetNode 为右键按下时命中的节点实例：右键不改变库的选中态，
// 没有它就无法定位右键目标，菜单会因取不到节点而打不开。
export function openNodeMenu(ctx, e, targetNode) {
  e.preventDefault();
  close();
  const mm = ctx.getMindMap();
  const node = targetNode || activeNode(ctx);
  if (!node) return;

  const isRoot = node.isRoot === true;
  const isGeneralization = node.isGeneralization === true;
  const data = node.getData ? node.getData() : {};
  const hasImage = !!data.image;
  const hasHyperlink = !!data.hyperlink;
  const hasNote = !!data.note;
  const hasAttachment = !!data.attachmentUrl;
  const hasTag = Array.isArray(data.tag) && data.tag.length > 0;

  // 上移：根节点/概要/首个兄弟不可用；下移：根节点/概要/末个兄弟不可用
  const siblings = (node.parent && node.parent.children) || [];
  const siblingIndex = siblings.indexOf(node);
  const upDisabled = isRoot || isGeneralization || siblingIndex <= 0;
  const downDisabled = isRoot || isGeneralization
    || siblingIndex < 0 || siblingIndex >= siblings.length - 1;

  // 先把右键的节点设为激活：库的插入概要等命令硬依赖激活列表，
  // 右键本身不改变选中态，不显式激活会导致这些命令静默失效。
  try {
    mm.execCommand('SET_NODE_ACTIVE', node, true);
  } catch (err) {
    // 激活失败不阻断菜单打开
  }

  menu = el('div', { class: 'mindmap-menu mindmap-menu-node' });
  menuCtx = ctx;

  const items = [
    item('插入同级节点', () => mm.execCommand('INSERT_NODE', true, node), {
      desc: 'Enter', disabled: isRoot || isGeneralization, changed: true,
    }),
    item('插入子级节点', () => mm.execCommand('INSERT_CHILD_NODE', true, node), {
      desc: 'Tab', disabled: isGeneralization, changed: true,
    }),
    item('插入父节点', () => mm.execCommand('INSERT_PARENT_NODE', true, node), {
      desc: 'Shift + Tab', disabled: isRoot || isGeneralization, changed: true,
    }),
    item('插入概要', () => mm.execCommand('ADD_GENERALIZATION'), {
      desc: 'Ctrl + G', disabled: isRoot || isGeneralization, changed: true,
    }),
    sep(),
    item('上移节点', () => mm.execCommand('UP_NODE', node), {
      desc: 'Ctrl + ↑', disabled: upDisabled, changed: true,
    }),
    item('下移节点', () => mm.execCommand('DOWN_NODE', node), {
      desc: 'Ctrl + ↓', disabled: downDisabled, changed: true,
    }),
    // 本项目独有项：与上移/下移同组
    item('上移一层', () => mm.execCommand('MOVE_UP_ONE_LEVEL', node), {
      disabled: isRoot || isGeneralization || (node.layerIndex || 0) <= 1,
      changed: true,
    }),
    item('收起所有下级节点', () => mm.execCommand('UNEXPAND_ALL', false, node.uid), {}),
    item('展开所有下级节点', () => mm.execCommand('EXPAND_ALL', node.uid), {}),
    sep(),
    item('删除节点', () => mm.execCommand('REMOVE_NODE', node), {
      desc: 'Delete', danger: true, changed: true,
    }),
    item('仅删除当前节点', () => mm.execCommand('REMOVE_CURRENT_NODE', node), {
      desc: 'Shift + Backspace', danger: true, changed: true,
    }),
    sep(),
    item('复制节点', () => mm.renderer.copy(), {
      desc: 'Ctrl + C', disabled: isGeneralization,
    }),
    item('剪切节点', () => mm.renderer.cut(), {
      desc: 'Ctrl + X', disabled: isGeneralization, changed: true,
    }),
    item('粘贴节点', () => mm.renderer.paste(), { desc: 'Ctrl + V', changed: true }),
    // 本项目独有项：与复制/剪切/粘贴同组
    item('移动到指定节点', () => openNodeTreePicker(ctx, node), {
      disabled: isRoot || isGeneralization, changed: true,
    }),
    sep(),
  ];

  // 移除类项：有对应内容才显示
  if (hasImage) {
    items.push(item('移除图片', () => mm.execCommand('SET_NODE_IMAGE', node, { url: null }), { changed: true }));
  }
  if (hasHyperlink) {
    items.push(item('移除超链接', () => mm.execCommand('SET_NODE_HYPERLINK', node, '', ''), { changed: true }));
  }
  if (hasNote) {
    items.push(item('移除备注', () => mm.execCommand('SET_NODE_NOTE', node, ''), { changed: true }));
  }
  if (hasAttachment) {
    items.push(item('移除附件', () => mm.execCommand('SET_NODE_ATTACHMENT', node, ''), { changed: true }));
  }
  if (hasTag) {
    items.push(item('移除标签', () => mm.execCommand('SET_NODE_TAG', node, []), { changed: true }));
  }
  items.push(item('一键去除自定义样式', () => mm.execCommand('REMOVE_CUSTOM_STYLES', node), { changed: true }));
  items.push(item('导出该节点为图片', () => exportNodePng(mm, node), {}));

  items.forEach((it) => menu.appendChild(it));
  positionMenu(menu, e.clientX, e.clientY);
}

// 打开画布右键菜单
export function openCanvasMenu(ctx, e) {
  e.preventDefault();
  close();
  const mm = ctx.getMindMap();

  menu = el('div', { class: 'mindmap-menu mindmap-menu-canvas' });
  menuCtx = ctx;

  const expandItems = [];
  for (let level = 1; level <= 6; level++) {
    expandItems.push(item(`${level}级主题`, () => {
      mm.execCommand('UNEXPAND_TO_LEVEL', level);
    }, { changed: true }));
  }

  const copyItems = [
    item('SMM', () => copyAs(ctx, 'smm'), {}),
    item('JSON', () => copyAs(ctx, 'json'), {}),
    item('Markdown', () => copyAs(ctx, 'md'), {}),
    item('Txt', () => copyAs(ctx, 'txt'), {}),
  ];
  // 图片复制依赖剪贴板 API，浏览器不支持时不显示该项（同原项目降级逻辑）
  if (navigator.clipboard) {
    copyItems.push(item('图片', () => copyAs(ctx, 'png'), {}));
  }

  const writingModeOn = !!(ctx.isWritingMode && ctx.isWritingMode());

  const items = [
    item('回到根节点', () => mm.renderer.setRootNodeCenter(), { desc: 'Ctrl + Enter' }),
    sep(),
    item('展开所有', () => mm.execCommand('EXPAND_ALL'), { changed: true }),
    item('收起所有', () => mm.execCommand('UNEXPAND_ALL'), { changed: true }),
    submenuItem('展开到', '', expandItems),
    sep(),
    item('一键整理布局', () => mm.execCommand('RESET_LAYOUT'), { desc: 'Ctrl + L', changed: true }),
    item('适应画布', () => mm.view && mm.view.fit(), { desc: 'Ctrl + I' }),
    // 原项目的禅模式在本项目对应工作区写作模式
    item('写作模式', () => {
      if (ctx.toggleWritingMode) ctx.toggleWritingMode();
    }, { desc: writingModeOn ? '√' : '' }),
    sep(),
    item('一键去除所有节点自定义样式', () => mm.execCommand('REMOVE_ALL_NODE_CUSTOM_STYLES'), { changed: true }),
    submenuItem('复制到剪贴板', '', copyItems),
  ];

  items.forEach((it) => menu.appendChild(it));
  positionMenu(menu, e.clientX, e.clientY);

  // 收集子菜单挂到 body（固定定位，避免被菜单 overflow 裁切）
  attachSubmenus(menu);
}

function positionMenu(menu, x, y) {
  menu.style.position = 'fixed';
  menu.style.left = x + 'px';
  menu.style.top = y + 'px';
  document.body.appendChild(menu);
  // 菜单可能很长（节点菜单二十余项），靠近视口下/右边缘时用点击坐标定位会溢出
  // 视口导致菜单点不到。此处按实际尺寸向内修正，保证整份菜单可见可点。
  const rect = menu.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const margin = 8;
  let left = x;
  let top = y;
  if (rect.width > 0 && x + rect.width > vw - margin) {
    left = Math.max(margin, vw - margin - rect.width);
  }
  if (rect.height > 0 && y + rect.height > vh - margin) {
    top = Math.max(margin, vh - margin - rect.height);
  }
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';
  document.addEventListener('mousedown', onOutside);
  document.addEventListener('keydown', onEscape, true);
}

// 导出当前节点为 PNG（走库 Export.doExport.png，返回 dataURL 后下载）
// 库的 export 是异步方法，必须 await 后才是 dataURL 字符串。
async function exportNodePng(mm, node) {
  try {
    const name = (node.getData && node.getData('text')) || '节点';
    const dataURL = await mm.export('png', false, name, false, node);
    if (!dataURL || typeof dataURL !== 'string') {
      throw new Error('导出插件未返回文件内容');
    }
    const a = document.createElement('a');
    a.href = dataURL;
    a.download = name + '.png';
    document.body.appendChild(a);
    a.click();
    a.remove();
    toastSuccess('已导出节点 PNG');
  } catch (err) {
    toastError(err, '节点 PNG 导出失败');
  }
}

// 复制为指定格式
function copyAs(ctx, type) {
  const mm = ctx.getMindMap();
  if (!mm) return;
  const data = mm.getData ? mm.getData(true) : null;
  if (!data) return;
  if (type === 'png') {
    copyPngToClipboard(mm);
    return;
  }
  let text;
  if (type === 'smm' || type === 'json') {
    // SMM 与 JSON 同为整包数据，原项目也是同一份内容，仅标签不同
    text = JSON.stringify(data);
  } else if (type === 'md') {
    text = treeToMd(data.root);
  } else if (type === 'txt') {
    text = treeToTxt(data.root);
  }
  if (text && navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => toastSuccess('已复制到剪贴板', 1200))
      .catch(() => toastError('复制失败'));
  } else if (text) {
    // 无剪贴板 API 时降级为 execCommand 复制（同原项目降级逻辑）
    copyByExecCommand(text);
  } else {
    toastError('浏览器不支持剪贴板写入');
  }
}

// execCommand 降级复制：用 textarea 承载文本以保留换行
function copyByExecCommand(text) {
  const input = document.createElement('textarea');
  input.value = text;
  document.body.appendChild(input);
  input.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch (err) {
    ok = false;
  }
  document.body.removeChild(input);
  if (ok) toastSuccess('已复制到剪贴板', 1200);
  else toastError('复制失败');
}

// 复制整图到剪贴板：库导出 PNG dataURL，再转 Blob 交给 ClipboardItem
function copyPngToClipboard(mm) {
  mm.export('png', false).then(async (dataURL) => {
    if (!dataURL) throw new Error('导出插件未返回文件内容');
    if (!navigator.clipboard || !navigator.clipboard.write || typeof ClipboardItem === 'undefined') {
      throw new Error('浏览器不支持图片复制');
    }
    const blob = await fetch(dataURL).then((r) => r.blob());
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    toastSuccess('已复制到剪贴板', 1200);
  }).catch(() => toastError('复制失败'));
}

// 节点文本取纯文本（富文本节点按库规则剥离标签）
// 节点数据来自本地编辑与文件导入，不是服务端净化字段，
// 统一用 helpers.plainTextFromHTML 解析，绝不把节点文本赋给 innerHTML。
function nodeText(data) {
  if (!data) return '';
  if (data.richText) {
    return plainTextFromHTML(data.text || '');
  }
  return data.text || '';
}

// 概要文本：库允许概要为数组或单对象
function generalizationText(data) {
  const g = data && data.generalization;
  if (Array.isArray(g)) {
    return g.map((item) => nodeText(item)).join(' ');
  }
  if (g && g.text) return nodeText(g);
  return '';
}

// 转换为 Markdown（与库 parse/toMarkdown.js 规则一致）
function treeToMd(node, depth = 0) {
  if (!node) return '';
  const level = depth + 1;
  let mark;
  if (level <= 6) {
    mark = '#'.repeat(level);
  } else {
    mark = '   '.repeat(level - 6) + '*';
  }
  let out = mark + ' ' + nodeText(node.data);
  const g = generalizationText(node.data);
  if (g) out += ' [' + g + ']';
  out += '\n\n';
  if (node.data && node.data.note) out += node.data.note + '\n\n';
  (node.children || []).forEach((c) => { out += treeToMd(c, depth + 1); });
  return out;
}

// 转换为纯文本缩进大纲（与库 parse/toTxt.js 规则一致）
function treeToTxt(node, depth = 0) {
  if (!node) return '';
  let out = '   '.repeat(depth) + ' ' + nodeText(node.data);
  const g = generalizationText(node.data);
  if (g) out += ' [' + g + ']';
  out += '\n\n';
  (node.children || []).forEach((c) => { out += treeToTxt(c, depth + 1); });
  return out;
}
