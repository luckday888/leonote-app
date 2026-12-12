// toolbar.js：思维导图编辑器工具条构建与按钮分派。
// 只负责 DOM 构建与事件绑定，命令执行与状态由 ctx（index.js 提供）注入。

import { el, icon, clear } from '../core/dom.js';
import { OUTER_FRAME_TIP } from './outerFrame.js';

// 预览图路径前缀与映射（图片来自 simple-mind-map 原项目导图缩略图）
// 静态资源走 /static/v1/ 版本前缀
const PREVIEW_BASE = '/vendor/mindmap-img/mindmap/';
const LAYOUT_PREVIEW = {
  logicalStructure: 'logicalStructure.jpg',
  logicalStructureLeft: 'logicalStructureLeft.jpg',
  mindMap: 'mindMap.jpg',
  organizationStructure: 'organizationStructure.jpg',
  catalogOrganization: 'catalogOrganization.jpg',
  timeline: 'timeline.jpg',
  timeline2: 'timeline2.jpg',
  verticalTimeline: 'verticalTimeline.jpg',
  fishbone: 'fishbone.jpg',
  rightFishbone: 'rightFishbone.jpg',
};
const THEME_PREVIEW = {
  skyGreen: 'skyGreen.jpg', classicGreen: 'classicGreen.jpg', classicBlue: 'classicBlue.jpg',
  blueSky: 'blueSky.jpg', brainImpairedPink: 'brainImpairedPink.jpg', earthYellow: 'earthYellow.jpg',
  freshGreen: 'freshGreen.jpg', freshRed: 'freshRed.jpg', romanticPurple: 'romanticPurple.jpg',
  pinkGrape: 'pinkGrape.jpg', mint: 'mint.jpg', gold: 'gold.jpg',
  vitalityOrange: 'vitalityOrange.jpg', greenLeaf: 'greenLeaf.jpg', minions: 'minions.jpg',
  simpleBlack: 'simpleBlack.jpg', courseGreen: 'courseGreen.jpg', coffee: 'coffee.jpg',
  redSpirit: 'redSpirit.jpg', avocado: 'avocado.jpg', autumn: 'autumn.jpg',
  oreo: 'oreo.jpg', shallowSea: 'shallowSea.jpg', lemonBubbles: 'lemonBubbles.jpg',
  rose: 'rose.jpg', seaBlueLine: 'seaBlueLine.jpg', morandi: 'morandi.jpg', cactus: 'cactus.jpg',
  classic2: 'classic2.jpg', classic3: 'classic3.jpg', classic4: 'classic4.jpg', classic5: 'classic5.jpg',
  classic6: 'classic6.jpg', classic7: 'classic7.jpg', classic8: 'classic8.png', classic9: 'classic9.png',
  classic10: 'classic10.png', classic11: 'classic11.png', classic12: 'classic12.png',
  classic13: 'classic13.png', classic14: 'classic14.png', classic15: 'classic15.png',
  classic: 'classic.jpg', blackHumour: 'blackHumour.jpg', lateNightOffice: 'lateNightOffice.jpg',
  blackGold: 'blackGold.jpg', orangeJuice: 'orangeJuice.jpg', neonLamp: 'neonLamp.jpg',
  darkNightLceBlade: 'darkNightLceBlade.jpg', dark: 'dark.jpg',
  dark2: 'dark2.jpg', dark3: 'dark3.jpg', dark4: 'dark4.jpg', dark5: 'dark5.png',
  dark6: 'dark6.png', dark7: 'dark7.png',
};
// 默认主题无独立预览图，复用经典样式图
THEME_PREVIEW.default = 'classic.jpg';

// 控件工厂：按钮/分组/下拉/分隔符
function btn(cls, label, aria, onclick, disabled = false) {
  const b = el('button', {
    class: 'mindmap-tb-btn ' + (cls || ''),
    type: 'button', title: label, 'aria-label': aria,
    disabled,
    onclick,
  });
  return b;
}

function group(host, ...buttons) {
  const wrap = el('div', { class: 'mindmap-tb-group' });
  buttons.forEach((b) => wrap.appendChild(b));
  host.appendChild(wrap);
  return wrap;
}

// 按钮悬停说明浮层：鼠标悬停即展示补充说明（比原生 title 更完整、可多行）。
// 浮层挂 body（编辑器容器有 overflow:hidden，挂内部会被裁切），fixed 定位贴按钮下方。
// 监听挂在按钮的包裹层上：部分浏览器不向 disabled 按钮派发鼠标事件，
// 而「外框」按钮在未选中节点时正处于禁用态，包裹层可保证悬停依然命中。
function attachHoverTip(button, tip) {
  const pop = el('div', { class: 'mindmap-tb-tip', role: 'tooltip' });
  tip.lines.forEach((line, i) => {
    pop.appendChild(el('div', {
      class: 'mindmap-tb-tip-line' + (i === 0 ? ' is-title' : ''),
      text: line,
    }));
  });
  document.body.appendChild(pop);

  const wrap = el('span', { class: 'mindmap-tb-btn-wrap' }, [button]);

  function place() {
    const b = button.getBoundingClientRect();
    pop.style.left = Math.max(b.left + b.width / 2 - pop.offsetWidth / 2, 4) + 'px';
    // 浮层显示在按钮下方（覆盖画布顶部空白）；下方空间不足时改显示在按钮上方。
    const below = b.bottom + 8;
    pop.style.top = (below + pop.offsetHeight <= window.innerHeight - 8 ? below : Math.max(b.top - pop.offsetHeight - 8, 4)) + 'px';
  }
  function show() {
    // 先置为可见再定位：隐藏态下 offsetWidth/offsetHeight 为 0，定位会算错。
    pop.classList.add('is-show');
    place();
  }
  function hide() {
    pop.classList.remove('is-show');
  }
  wrap.addEventListener('mouseenter', show);
  wrap.addEventListener('mouseleave', hide);
  return { wrap, pop };
}

// 自定义下拉：按钮 + 浮层选项列表。
// 原生 select 展开后选项由浏览器接管，鼠标悬停不会派发事件到页面，
// 无法实现"悬停即预览"，因此必须自绘列表。
// 返回的对象带 value/options/disabled/setValue 等能力，接口对齐原生 select 的用法。
function customSelect(options, value, label, onchange, previewMap, host) {
  let cur = value;
  let optionsList = options.map((o) => o.slice());
  let disabled = false;
  let open = false;

  const btnEl = el('button', {
    class: 'mindmap-tb-select', type: 'button',
    'aria-label': label, 'aria-haspopup': 'listbox', 'aria-expanded': 'false',
  }, [
    el('span', { class: 'mindmap-tb-select-text' }),
    icon('bi-chevron-down', 'mindmap-tb-select-arrow'),
  ]);
  const textEl = btnEl.querySelector('.mindmap-tb-select-text');

  const listEl = el('div', { class: 'mindmap-tb-menu', role: 'listbox', 'aria-label': label }, [
    el('input', {
      class: 'mindmap-tb-menu-search', type: 'text',
      placeholder: '搜索…', 'aria-label': '搜索' + label,
    }),
    el('div', { class: 'mindmap-tb-menu-list' }),
  ]);
  const searchEl = listEl.querySelector('.mindmap-tb-menu-search');
  const menuListEl = listEl.querySelector('.mindmap-tb-menu-list');
  searchEl.addEventListener('input', () => renderList(searchEl.value.trim()));
  const previewEl = el('div', { class: 'mindmap-tb-preview', role: 'img', 'aria-hidden': 'true' }, [
    el('img', { class: 'mindmap-tb-preview-img', alt: '' }),
    el('div', { class: 'mindmap-tb-preview-cap' }),
  ]);
  const previewImg = previewEl.querySelector('.mindmap-tb-preview-img');
  const previewCap = previewEl.querySelector('.mindmap-tb-preview-cap');
  // 预览卡挂到 body，避免被编辑器容器 overflow 裁切
  document.body.appendChild(previewEl);

  function labelOf(v) {
    const o = optionsList.find((x) => x[0] === v);
    return o ? o[1] : '';
  }
  function renderText() {
    textEl.textContent = labelOf(cur) || '默认主题';
  }
  function renderList(filter = '') {
    clear(menuListEl);
    const kw = filter.toLowerCase();
    const shown = optionsList.filter(([, text]) => !kw || text.toLowerCase().includes(kw));
    if (!shown.length) {
      menuListEl.appendChild(el('div', { class: 'mindmap-tb-menu-empty', text: '无匹配项' }));
      return;
    }
    let lastGroup = null;
    shown.forEach(([v, text, group]) => {
      // 分组标题（选项第三段给出组名时插入，仅在组首插入；搜索过滤时不显示分组）
      if (group && group !== lastGroup && !kw) {
        menuListEl.appendChild(el('div', { class: 'mindmap-tb-menu-group', text: group }));
        lastGroup = group;
      }
      const item = el('div', {
        class: 'mindmap-tb-menu-item' + (v === cur ? ' is-on' : ''),
        role: 'option', 'aria-selected': v === cur ? 'true' : 'false',
        'data-value': v, title: text,
      }, [text]);      // 悬停即显示预览图（与鼠标同步，不滞后）
      item.addEventListener('mouseenter', () => {
        // 高亮当前悬停项
        menuListEl.querySelectorAll('.mindmap-tb-menu-item.is-hover').forEach((x) => x.classList.remove('is-hover'));
        item.classList.add('is-hover');
        // 保证悬停项在可视区域内（列表较长时）
        item.scrollIntoView({ block: 'nearest' });
        showPreview(v, text);
      });
      item.addEventListener('click', () => {
        cur = v;
        renderText();
        renderList(searchEl.value.trim());
        close();
        onchange(v);
      });
      menuListEl.appendChild(item);
    });
  }
  function showPreview(v, text) {
    const file = previewMap && previewMap[v];
    if (!file) {
      previewEl.classList.remove('is-show');
      return;
    }
    const src = PREVIEW_BASE + file;
    if (previewImg.getAttribute('src') !== src) previewImg.src = src;
    previewCap.textContent = text;
    previewEl.classList.add('is-show');
    placePreview(v);
  }
  function hidePreview() {
    previewEl.classList.remove('is-show');
  }
  // 预览卡固定在菜单右侧垂直居中（fixed 定位，不被父级 overflow 裁切）
  function placePreview() {
    const b = btnEl.getBoundingClientRect();
    // 菜单展开时贴在菜单右侧，避免与菜单重叠；未展开时贴在按钮右侧
    const menuBox = open ? listEl.getBoundingClientRect() : null;
    const anchorRight = menuBox ? menuBox.right : b.right;
    const anchorTop = menuBox ? menuBox.top : b.top;
    const anchorH = menuBox ? menuBox.height : b.height;
    const left = Math.min(anchorRight + 8, window.innerWidth - 224);
    previewEl.style.left = Math.max(left, 4) + 'px';
    previewEl.style.top = Math.max(anchorTop + anchorH / 2 - 82, 4) + 'px';
  }
  function openMenu() {
    if (disabled || open) return;
    open = true;
    renderList();
    btnEl.classList.add('is-open');
    btnEl.setAttribute('aria-expanded', 'true');
    listEl.classList.add('is-show');
    // 浮层挂到 body：编辑器容器有 overflow:hidden，挂内部会被裁切
    document.body.appendChild(listEl);
    // 先定位菜单再显示预览，保证预览卡贴在菜单右侧而非重叠
    placeMenu();
    // 默认高亮当前项并显示其预览
    const on = listEl.querySelector('.mindmap-tb-menu-item.is-on') || listEl.querySelector('.mindmap-tb-menu-item');
    if (on) {
      on.classList.add('is-hover');
      showPreview(on.getAttribute('data-value'), on.textContent);
    }
    document.addEventListener('mousedown', onDocMouseDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    // 聚焦搜索框，便于直接输入筛选（主题选项较多）
    setTimeout(() => searchEl.focus(), 0);
  }
  // 列表定位到按钮正下方（fixed 定位，不被父级 overflow 裁切）
  function placeMenu() {
    const b = btnEl.getBoundingClientRect();
    listEl.style.left = Math.min(b.left, window.innerWidth - 150) + 'px';
    // 下方空间不足时向上弹出，避免超出视口
    const h = listEl.getBoundingClientRect().height || 200;
    if (b.bottom + 4 + h > window.innerHeight - 8 && b.top - 4 - h > 8) {
      listEl.style.top = (b.top - 4 - h) + 'px';
    } else {
      listEl.style.top = Math.min(b.bottom + 4, window.innerHeight - h - 8) + 'px';
    }
  }
  function close() {
    if (!open) return;
    open = false;
    btnEl.classList.remove('is-open');
    btnEl.setAttribute('aria-expanded', 'false');
    listEl.classList.remove('is-show');
    listEl.remove();
    hidePreview();
    searchEl.value = '';
    document.removeEventListener('mousedown', onDocMouseDown, true);
    document.removeEventListener('keydown', onKeyDown, true);
  }
  function onDocMouseDown(e) {
    if (!btnEl.contains(e.target) && !listEl.contains(e.target)) close();
  }
  function onKeyDown(e) {
    if (e.key === 'Escape') { e.preventDefault(); close(); btnEl.focus(); return; }
    if (e.key === 'Enter') {
      const target = listEl.querySelector('.mindmap-tb-menu-item.is-hover');
      if (target) {
        e.preventDefault();
        target.click();
      }
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = Array.from(menuListEl.querySelectorAll('.mindmap-tb-menu-item'));
    if (!items.length) return;
    let idx = items.findIndex((i) => i.classList.contains('is-hover'));
    idx = e.key === 'ArrowDown' ? (idx + 1) % items.length : (idx - 1 + items.length) % items.length;
    items.forEach((i) => i.classList.remove('is-hover'));
    const target = items[idx];
    target.classList.add('is-hover');
    target.scrollIntoView({ block: 'nearest' });
    showPreview(target.getAttribute('data-value'), target.textContent);
  }

  btnEl.addEventListener('click', () => (open ? close() : openMenu()));
  btnEl.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openMenu();
    }
  });

  renderText();

  // 对外接口：与原生 select 用法兼容（index.js 会读取 .value / .options / .disabled）
  return {
    el: btnEl,
    get value() { return cur; },
    set value(v) { cur = v; renderText(); },
    get options() { return optionsList.map((o) => ({ value: o[0], textContent: o[1] })); },
    get disabled() { return disabled; },
    set disabled(v) {
      disabled = !!v;
      btnEl.disabled = disabled;
      if (disabled) close();
    },
    setOptions(list) {
      optionsList = list.map((o) => o.slice());
      renderText();
      renderList();
    },
  };
}

function sep(host) {
  const s = el('span', { class: 'mindmap-tb-sep' });
  host.appendChild(s);
  return s;
}

// 构建工具条；返回控件引用集合（index.js 持有用于禁用态与取值）。
// ctx 提供回调：exec(cmd, arg)、setLayout(v)、setTheme(v)、view(name)、
// openSearch()、toggleMinimap()、openExportMenu()。
export function buildToolbar(host, ctx) {
  clear(host);
  host.className = 'mindmap-toolbar-host';
  const ctrl = {};

  // 结构组：布局与主题放在工具条最左侧（先定结构，再定外观）
  const layouts = [
    ['logicalStructure', '逻辑结构图'],
    ['logicalStructureLeft', '逻辑结构图（左）'],
    ['mindMap', '思维导图'],
    ['organizationStructure', '组织结构图'],
    ['catalogOrganization', '目录组织'],
    ['timeline', '时间线'],
    ['timeline2', '时间线 2'],
    ['verticalTimeline', '纵向时间线'],
    ['fishbone', '鱼骨图'],
    ['rightFishbone', '右鱼骨图'],
  ];
  ctrl.layoutSelect = customSelect(layouts, 'logicalStructure', '布局', (v) => ctx.setLayout(v), LAYOUT_PREVIEW, host);
  // 主题组（来自主题包元数据，构造器上挂了 leonoteThemes）
  ctrl.themeSelect = customSelect([], 'default', '主题', (v) => ctx.setTheme(v), THEME_PREVIEW, host);
  group(host, ctrl.layoutSelect.el, ctrl.themeSelect.el);
  sep(host);

  // 节点组：命令名取自库注册的 command.add 清单
  ctrl.addChild = btn('bi-plus-square', '添加子节点', '添加子节点', () => ctx.exec('INSERT_CHILD_NODE'), true);
  ctrl.addSibling = btn('bi-plus', '添加同级节点', '添加同级节点', () => ctx.exec('INSERT_NODE'), true);
  ctrl.deleteNode = btn('bi-trash', '删除节点', '删除节点', () => ctx.exec('REMOVE_CURRENT_NODE'), true);
  ctrl.moveUp = btn('bi-arrow-up', '上移', '上移', () => ctx.exec('UP_NODE'), true);
  ctrl.moveDown = btn('bi-arrow-down', '下移', '下移', () => ctx.exec('DOWN_NODE'), true);
  group(host, ctrl.addChild, ctrl.addSibling, ctrl.deleteNode, ctrl.moveUp, ctrl.moveDown);
  sep(host);

  // 历史组：撤销/重做走库的 history 命令
  ctrl.undo = btn('bi-arrow-counterclockwise', '撤销', '撤销', () => ctx.exec('BACK'), true);
  ctrl.redo = btn('bi-arrow-clockwise', '重做', '重做', () => ctx.exec('FORWARD'), true);
  group(host, ctrl.undo, ctrl.redo);
  sep(host);

  // 视图组：缩放/适应画布/重置走库的 view API
  ctrl.fit = btn('bi-arrows-fullscreen', '适应画布', '适应画布', () => ctx.view('fit'), false);
  ctrl.zoomOut = btn('bi-dash', '缩小', '缩小', () => ctx.view('narrow'), false);
  ctrl.zoomIn = btn('bi-plus', '放大', '放大', () => ctx.view('enlarge'), false);
  ctrl.reset = btn('bi-arrows-angle-contract', '重置视图', '重置视图', () => ctx.view('reset'), false);
  ctrl.search = btn('bi-search', '搜索节点', '搜索节点', () => ctx.openSearch(), false);
  ctrl.minimap = btn('bi-map', '小地图', '小地图', () => ctx.toggleMinimap(), false);
  group(host, ctrl.fit, ctrl.zoomOut, ctrl.zoomIn, ctrl.reset, ctrl.search, ctrl.minimap);
  sep(host);

  // 内容组：图片/超链接/备注/标签/附件/概要/关联线/外框（需选中节点）
  // 【图标】按钮打开「图标 / 贴纸」侧栏（对齐参考项目 NodeIconSidebar.vue），
  // 放在插入图片之前；图标与贴纸都作用于选中节点，故未选中时置灰不可点。
  ctrl.iconPanel = btn('bi-stars', '图标', '图标与贴纸', () => ctx.openIconPanel(), true);
  ctrl.image = btn('bi-image', '插入图片', '插入图片', () => ctx.insertImage(), true);
  ctrl.formula = btn('bi-calculator', '公式', '插入公式', () => ctx.openFormulaDialog(), true);
  ctrl.hyperlink = btn('bi-link', '超链接', '超链接', () => ctx.openHyperlinkDialog(), true);
  ctrl.note = btn('bi-chat-text', '备注', '备注', () => ctx.openNoteDialog(), true);
  ctrl.tag = btn('bi-card-text', '标签', '标签', () => ctx.openTagDialog(), true);
  ctrl.attachment = btn('bi-paperclip', '附件', '附件', () => ctx.openAttachmentDialog(), true);
  ctrl.generalization = btn('bi-layout-text-window', '概要', '概要', () => ctx.addGeneralization(), true);
  ctrl.associativeLine = btn('bi-share', '关联线', '关联线', () => ctx.enterAssociativeLine(), true);
  ctrl.outerFrame = btn('bi-square', '外框', '外框', () => ctx.addOuterFrame(), true);
  // 外框的多选说明较长，原生 title 一行显示不下，改用悬停浮层展示完整说明。
  // 同时移除原生 title，避免浏览器自带的黄色提示与浮层重复弹出；脚本定位改用 data-title。
  ctrl.outerFrame.removeAttribute('title');
  ctrl.outerFrame.setAttribute('data-title', '外框');
  const outerFrameTip = attachHoverTip(ctrl.outerFrame, OUTER_FRAME_TIP);
  ctrl.outerFrameTipEl = outerFrameTip.pop;
  group(host, ctrl.iconPanel, ctrl.image, ctrl.formula, ctrl.hyperlink, ctrl.note, ctrl.tag, ctrl.attachment, ctrl.generalization, ctrl.associativeLine, outerFrameTip.wrap);
  sep(host);

  // 编辑操作组：批量插入/格式刷/移动到指定节点（需选中节点）
  ctrl.batchInsert = btn('bi-layout-text-window-reverse', '批量插入', '批量插入', () => ctx.openBatchInsert(), true);
  ctrl.painter = btn('bi-palette-fill', '格式刷', '格式刷', () => {
    // 再次点击退出刷模式（画布上点击目标节点后库也会自动结束）
    if (ctx.isPainterActive && ctx.isPainterActive()) {
      ctx.exitPainter();
      return;
    }
    ctx.enterPainter();
    // 进入刷模式后同步按钮激活态（由 index.js 的 setPainterActive 回写）
    if (ctx.setPainterActive) ctx.setPainterActive(true);
  }, true);
  ctrl.moveTo = btn('bi-arrow-repeat', '移动到', '移动到指定节点', () => ctx.moveToNode(), true);
  group(host, ctrl.batchInsert, ctrl.painter, ctrl.moveTo);
  sep(host);

  // 视图辅助组：全屏/只读/速查/节点图标
  ctrl.fullscreenShow = btn('bi-aspect-ratio', '全屏查看', '全屏查看', () => ctx.fullscreen('show'), false);
  // 全屏编辑按钮暂不在工具栏展示：按钮对象与 fullscreen('edit') 功能代码保留，
  // 需要时把 ctrl.fullscreenEdit 加回下面的 group(...) 即可恢复入口。
  ctrl.fullscreenEdit = btn('bi-arrows-fullscreen', '全屏编辑', '全屏编辑', () => ctx.fullscreen('edit'), false);
  ctrl.readonly = btn('bi-lock', '只读模式', '只读模式', () => ctx.toggleReadonly(), false);
  ctrl.shortcut = btn('bi-keyboard', '快捷键', '快捷键', () => ctx.openShortcut(), false);
  // 节点图标入口移到此处（原「背景与设置」按钮位置）。
  // 「背景与设置」不再单独占工具栏按钮，改从节点面板的「设置」分段进入，
  // 故此按钮不能依赖选中节点（否则无节点时打不开面板，也就进不了设置）。
  // 面板内真正操作节点时（选图标/改样式）才提示需先选中节点。
  ctrl.icon = btn('bi-tag', '节点面板', '节点面板', () => ctx.openNodePanel(), false);
  // group(host, ctrl.fullscreenShow, ctrl.fullscreenEdit, ctrl.readonly, ctrl.shortcut, ctrl.settings);
  group(host, ctrl.fullscreenShow, ctrl.readonly, ctrl.shortcut, ctrl.icon);
  sep(host);

  // 导入导出组
  ctrl.import = btn('bi-box-arrow-in-down', '导入', '导入', () => ctx.openImport(), false);
  ctrl.export = btn('bi-box-arrow-down', '导出', '导出', () => ctx.openExportMenu(), false);
  group(host, ctrl.import, ctrl.export);

  // 大纲/演示组
  ctrl.outline = btn('bi-list-ul', '大纲', '大纲', () => ctx.openOutlinePanel(), false);
  ctrl.demonstrate = btn('bi-play-btn', '演示', '演示模式', () => ctx.toggleDemonstrate(), false);
  group(host, ctrl.outline, ctrl.demonstrate);

  return ctrl;
}
