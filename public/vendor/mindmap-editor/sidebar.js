// sidebar.js：思维导图侧栏框架（右浮 320px，分组切换）。
// 节点面板含「节点样式 / 全局样式 / 设置」三个分组；
// 另有独立的「图标 / 贴纸」面板，由工具栏的【图标】按钮触发（对齐参考项目
// NodeIconSidebar.vue：图标与贴纸同属一个侧栏的两个 tab）。
// 各分组共用同一个侧栏面板：内容渲染到同一内容区，顶部分段按钮始终可见，可互相切换。
// 节点样式组用 sidebar-style（依赖选中节点），全局样式组用 sidebar-global（作用于整图，
// 不需选中），设置组用 sidebar-settings，图标组用 sidebar-icons，贴纸组用 sidebar-stickers。
//
// UI 规范：侧栏统一为「头部（标题 + 关闭）/ 分段切换 / 可滚动内容区」三段式，
// 与弹框（dialog.js）共用同一套视觉语言：同一圆角、同一分隔线、同一按钮规格。

import { el, icon } from '../core/dom.js';
import { renderIconPanel } from './sidebar-icons.js';
import { renderStickerPanel } from './sidebar-stickers.js';
import { renderStylePanel } from './sidebar-style.js';
import { renderGlobalPanel } from './sidebar-global.js';
import { renderSettingsPanel } from './sidebar-settings.js';
import { createSidebar } from './dialog.js';

// 节点面板的 tab：名称用于分派，图标仅作视觉提示（激活态判定走 data-tab）
const NODE_TABS = [
  { name: '设置', icon: 'sliders', render: renderSettingsPanel },
  { name: '全局样式', icon: 'palette', render: renderGlobalPanel },
  { name: '节点样式', icon: 'type', render: renderStylePanel },
];

// 图标/贴纸面板的 tab（工具栏【图标】按钮触发）
const ICON_TABS = [
  { name: '图标', icon: 'stars', render: renderIconPanel },
  { name: '贴纸', icon: 'image', render: renderStickerPanel },
];

// 打开侧栏；ctx 需提供 getMindMap()、markDirty() 等（透传给各分组）
// opts.tabs 指定分组；opts.title/subtitle/ariaLabel 覆盖默认文案。
// opts.tabs 为 null/空数组时表示无分段条（如「大纲」面板），
// 此时由 opts.onContentAttach(content) 填充内容区，关闭时回调 opts.onContentDetach()。
export function openSidebar(ctx, opts) {
  const conf = opts || {};
  // tabs 未提供（undefined）时走默认节点面板（有分段条）；
  // 只有显式传 null 或空数组才表示「无分段条」的面板（如大纲）。
  const hasTabs = conf.tabs === undefined ? true : (Array.isArray(conf.tabs) && conf.tabs.length > 0);
  const tabDefs = hasTabs ? (conf.tabs || NODE_TABS) : NODE_TABS;
  const s = createSidebar({
    title: conf.title || '节点面板',
    subtitle: conf.subtitle || '节点样式针对选中节点，全局样式作用于整张导图',
    ariaLabel: conf.ariaLabel || '节点面板',
    // 贴边抽屉从画布区顶部开始，避免遮挡顶栏与工具栏
    top: ctx.getSidebarTop ? ctx.getSidebarTop() : 0,
    getTop: ctx.getSidebarTop ? () => ctx.getSidebarTop() : undefined,
    // 关闭回调：面板关闭时需把画布宽度还回去（onClose 挂在 close 内部，
    // 关闭按钮 / ESC / 外部点击三条路径都会触发）
    onClose: typeof ctx.onSidebarClose === 'function' ? ctx.onSidebarClose : undefined,
  });
  const panel = s.panel;
  const tabs = el('div', { class: 'mindmap-sidebar-tabs', role: 'tablist' });

  // 分段切换放在头部与内容区之间（无分段条的面板不插入）
  if (hasTabs) panel.insertBefore(tabs, s.content);

  function show(name) {
    while (s.content.firstChild) s.content.removeChild(s.content.firstChild);
    const def = tabDefs.find((t) => t.name === name);
    if (def) def.render(s.content, ctx);
    tabs.querySelectorAll('.mindmap-tab').forEach((t) => {
      const on = t.dataset.tab === name;
      t.classList.toggle('is-active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
    });
    // 内容区回到顶部，避免切 tab 后停留在上一次的滚动位置
    s.content.scrollTop = 0;
  }

  tabDefs.forEach(({ name, icon: iconName }) => {
    const b = el('button', {
      class: 'mindmap-tab', type: 'button', role: 'tab',
      'data-tab': name, 'aria-label': name, title: name,
    }, [
      icon(iconName, 'mindmap-tab-icon'),
      el('span', { class: 'mindmap-tab-text', text: name }),
    ]);
    b.addEventListener('click', () => show(name));
    tabs.appendChild(b);
  });

  // 左右方向键在 tab 间移动（WAI-ARIA tabs 模式）
  tabs.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const list = Array.from(tabs.querySelectorAll('.mindmap-tab'));
    const idx = list.indexOf(document.activeElement);
    if (idx === -1) return;
    e.preventDefault();
    const next = list[(idx + (e.key === 'ArrowRight' ? 1 : list.length - 1)) % list.length];
    next.focus();
    show(next.dataset.tab);
  });

  const activeTabName = () => {
    const t = tabs.querySelector('.mindmap-tab.is-active');
    return t ? t.dataset.tab : '';
  };

  if (hasTabs) {
    show(tabDefs[0].name);
  } else {
    // 无分段条的面板：直接由外部回调填充内容区
    if (typeof conf.onContentAttach === 'function') conf.onContentAttach(s.content);
  }

  // 设置面板在滚轮行为变化时需要重建自身（缩放方向项按需显隐），
  // 这里向编辑器暴露一个「重挂当前设置面板」句柄。
  if (typeof ctx.setSettingsRemount === 'function') {
    ctx.setSettingsRemount(() => {
      if (activeTabName() === '设置') show('设置');
    });
  }

  // 监听节点激活事件，依赖选中节点的分组打开时自动刷新面板
  const mm = ctx.getMindMap && ctx.getMindMap();
  if (mm && hasTabs) {
    const onNodeActive = () => {
      const at = activeTabName();
      if (at === '节点样式' || at === '图标' || at === '贴纸') show(at);
    };
    mm.on('node_active', onNodeActive);

    // 侧栏关闭时移除监听
    const origClose = s.close;
    s.close = function() {
      mm.off('node_active', onNodeActive);
      origClose.call(this);
    };
  }

  // 无分段条面板的关闭清理回调（如大纲面板解绑 data_change 监听）
  if (!hasTabs && typeof conf.onContentDetach === 'function') {
    const origClose = s.close;
    s.close = function() {
      conf.onContentDetach();
      origClose.call(this);
    };
  }

  // 返回侧栏 handle（含 close），供编辑器销毁时同步关闭已打开的侧栏。
  return s;
}

// 打开「图标 / 贴纸」侧栏（工具栏【图标】按钮触发）
export function openIconSidebar(ctx) {
  return openSidebar(ctx, {
    tabs: ICON_TABS,
    title: '图标与贴纸',
    subtitle: '为选中的节点设置图标或贴纸',
    ariaLabel: '图标与贴纸',
  });
}

// 打开「大纲」侧栏（工具栏【大纲】按钮触发）。
// 大纲无分段 tab，内容区直接渲染大纲树；树由 outline.js 的 attachOutlineContainer 填充，
// 关闭时调用 detachOutline 解绑监听并清空容器。
export function openOutlineSidebar(ctx) {
  return openSidebar(ctx, {
    tabs: null, // 无分段条
    title: '大纲',
    subtitle: '大纲与画布双向同步，支持编辑、拖拽调整层级',
    ariaLabel: '大纲',
    onContentAttach: typeof ctx.onOutlineAttach === 'function' ? ctx.onOutlineAttach : undefined,
    onContentDetach: typeof ctx.onOutlineDetach === 'function' ? ctx.onOutlineDetach : undefined,
  });
}
