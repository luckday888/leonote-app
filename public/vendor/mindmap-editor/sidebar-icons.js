// sidebar-icons.js：节点图标面板（内置图标组 + 扩展图标组渲染 + 点选写 icon 字符串数组）。
// 图标数据源：
//   - 库内置的 nodeIconList（数据已提取到 nodeIcons.js）。库不把 nodeIconList 暴露到
//     运行时，故从 vendor bundle 提取一份静态数据使用；该数据与库渲染节点图标用的是
//     同一份，面板所选与节点上显示完全一致。
//   - 扩展图标（参考项目 web/src/config/icon.js 的 6 组，nodeIconsExt.js），
//     构造时经 opt.iconList 传给库，与内置清单合并渲染。

import { el } from '../core/dom.js';
import { toastError } from '../core/messages.js';
import { NODE_ICON_LIST } from './nodeIcons.js';
import { NODE_ICON_EXT_LIST } from './nodeIconsExt.js';

// 图标分组（name/type/items 与库内置 nodeIconList 对齐；
// item.name 用于构造 "type_name" 键，item.icon 为内联 SVG 或 dataURL）
function builtinIconGroups() {
  const toGroup = (g) => ({
    name: g.name,
    type: g.type,
    items: g.list.map((it) => ({ name: it.name, icon: it.icon })),
  });
  return [...NODE_ICON_LIST.map(toGroup), ...NODE_ICON_EXT_LIST.map(toGroup)];
}

// 取当前激活节点（优先 ctx 缓存的 lastActiveNode，回退到库激活列表）
function activeNode(ctx) {
  if (ctx.getActiveNode) return ctx.getActiveNode();
  const mm = ctx.getMindMap && ctx.getMindMap();
  if (!mm) return null;
  const list = mm.renderer && mm.renderer.activeNodeList;
  return list && list.length > 0 ? list[0] : null;
}

// 打开图标面板（挂在侧栏框架内）；ctx 需提供 getMindMap()、markDirty()
export function renderIconPanel(host, ctx) {
  // 清空 host 内容，避免重复追加
  while (host.firstChild) host.removeChild(host.firstChild);

  const mm = ctx.getMindMap();
  const node = activeNode(ctx);
  // 工具栏【图标】按钮在未选中节点时是置灰的，面板不会在无节点时打开；
  // 此处仅作防御，不渲染任何内容。
  if (!node || !mm) return;
  const curIcons = node.getData('icon') || [];

  builtinIconGroups().forEach((group) => {
    host.appendChild(el('div', { class: 'mindmap-icon-group-label', text: group.name }));
    const grid = el('div', { class: 'mindmap-icon-grid' });
    group.items.forEach((item) => {
      const key = group.type + '_' + item.name;
      const cell = el('div', { class: 'mindmap-icon-cell' + (curIcons.includes(key) ? ' is-on' : '') });
      // 图标内容有两种形态：内联 SVG 字符串与 base64 PNG 的 dataURL。
      // dataURL 走 innerHTML 会被当作文本显示，必须用 <img> 承载。
      if (/^\s*data:image\//i.test(item.icon)) {
        cell.appendChild(el('img', {
          class: 'mindmap-icon-img',
          src: item.icon,
          alt: '',
          draggable: 'false',
        }));
      } else {
        cell.innerHTML = item.icon;
      }
      cell.title = item.name;
      cell.addEventListener('click', () => {
        const nodeNow = activeNode(ctx);
        if (!nodeNow) { toastError('请先选中节点'); return; }
        let icons = nodeNow.getData('icon') || [];
        if (icons.includes(key)) {
          icons = icons.filter((k) => k !== key);
        } else {
          // 同 type 替换，不同 type 追加
          const typeIdx = icons.findIndex((k) => String(k).split('_')[0] === group.type);
          if (typeIdx !== -1) icons[typeIdx] = key;
          else icons.push(key);
        }
        mm.execCommand('SET_NODE_ICON', nodeNow, [...icons]);
        ctx.markDirty();
        // 重新渲染高亮
        renderIconPanel(host, ctx);
      });
      grid.appendChild(cell);
    });
    host.appendChild(grid);
  });

  // 清除当前节点的全部图标
  const clearBtn = el('button', {
    class: 'btn btn-outline-secondary btn-sm btn-block', type: 'button',
    text: '清除当前节点全部图标',
  });
  clearBtn.addEventListener('click', () => {
    const nodeNow = activeNode(ctx);
    if (!nodeNow) return;
    mm.execCommand('SET_NODE_ICON', nodeNow, []);
    ctx.markDirty();
    renderIconPanel(host, ctx);
  });
  host.appendChild(clearBtn);
}