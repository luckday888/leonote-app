// mindmapEditor/index.js：思维导图编辑器对外入口。
// 负责实例生命周期、顶栏与画布 DOM、保存状态、搜索/小地图/导出/导入/视图辅助接线。
// 工具条构建见 toolbar.js，外观适配见 appearance.js，工具函数见 helpers.js。
import { el, icon, clear } from '../core/dom.js';
import { toastError } from '../core/messages.js';
import { downloadAttachment, openExternal } from '../api/mindmapAttachments.js';
import { buildToolbar } from './toolbar.js';
import { buildAdaptConfig } from './appearance.js';
import { isDark, themeMeta, getMindMapCtor, plainTextFromHTML } from './helpers.js';
import { openImport, importFile } from './import.js';
import { SETTINGS_KEYS, DEFAULT_SETTINGS } from './sidebar-settings.js';
import { NODE_ICON_EXT_LIST } from './nodeIconsExt.js';
import { openExportMenu as openExportMenuImpl } from './exporter.js';
import { insertImage, removeImage } from './image.js';
import { openSidebar, openIconSidebar, openOutlineSidebar } from './sidebar.js';
import { openHyperlinkDialog, openNoteDialog, openTagDialog, openAttachmentDialog } from './content-dialogs.js';
import { addGeneralization, removeGeneralization } from './generalization.js';
import { enterAssociativeLine, cancelAssociativeLine, guardAssociativeLineOverlap } from './associativeLine.js';
import { addOuterFrame, removeOuterFrame } from './outerFrame.js';
import { openBatchInsert } from './batchInsert.js';
import { openNodeTreePicker } from './nodeTreePicker.js';
import { enterPainter, exitPainter } from './painter.js';
import { openNodeMenu, openCanvasMenu } from './contextmenu.js';
import { initOutline, attachOutlineContainer, detachOutline, destroyOutline } from './outline.js';
import { toggleDemonstrate } from './demonstrate.js';
import { createDialog, addDialogActions } from './dialog.js';
import { createRichTextToolbar } from './richtext-toolbar.js';
import { openFormulaDialog } from './formulaDialog.js';

// 快捷键速查表（与库 KeyCommand 默认键对齐，Ctrl=⌘）
const SHORTCUT_ROWS = [
  ['插入下级节点', 'Tab / Insert'],
  ['插入同级节点', 'Enter'],
  ['插入父节点', 'Shift + Tab'],
  ['上移节点', 'Ctrl + ↑'],
  ['下移节点', 'Ctrl + ↓'],
  ['插入概要', 'Ctrl + G'],
  ['展开/收起节点', '/'],
  ['删除节点', 'Delete / Backspace'],
  ['仅删除当前节点', 'Shift + Backspace'],
  ['复制节点', 'Ctrl + C'],
  ['剪切节点', 'Ctrl + X'],
  ['粘贴节点', 'Ctrl + V'],
  ['编辑节点', 'F2'],
  ['文本换行', 'Shift + Enter'],
  ['撤销', 'Ctrl + Z'],
  ['重做', 'Ctrl + Y'],
  ['全选', 'Ctrl + A'],
  ['一键整理布局', 'Ctrl + L'],
  ['搜索和替换', 'Ctrl + F'],
  ['放大 / 缩小', 'Ctrl + + / Ctrl + -'],
  ['回到根节点', 'Ctrl + Enter'],
  ['适应画布', 'Ctrl + I'],
  ['保存', 'Ctrl + S'],
  // 多选与框选（库 select 插件的三种多选方式）
  ['多选：加选/取消节点', 'Ctrl / ⌘ + 单击'],
  ['多选：框选多个节点', 'Ctrl / ⌘ + 左键拖拽'],
  ['多选：框选多个节点', '右键拖拽'],
];

// 由 DOM 节点元素反查库的节点实例：遍历 renderer.nodeCache 比对实例的 group 元素。
// 右键不改变库的选中态，需要按 DOM 目标定位节点实例。
function nodeInstanceByDom(mm, domEl) {
  const renderer = mm && mm.renderer;
  if (!renderer || !domEl) return null;
  const cache = renderer.nodeCache || {};
  const uids = Object.keys(cache);
  for (let i = 0; i < uids.length; i++) {
    const node = cache[uids[i]];
    if (!node) continue;
    // 直接引用匹配（group 为 DOM 元素）
    if (node.group === domEl) return node;
    // group 为 DOM 元素且包含 domEl
    if (node.group && typeof node.group.contains === 'function' && node.group.contains(domEl)) return node;
    // group 或 node 上的其他属性可能持有指向 DOM 元素的引用（兼容非同一引用的情况）
    const walk = (obj) => {
      if (!obj || typeof obj !== 'object') return false;
      for (const key of Object.keys(obj)) {
        const val = obj[key];
        if (val && val.nodeType === 1) {
          if (val === domEl || (typeof val.contains === 'function' && val.contains(domEl))) return true;
        }
      }
      return false;
    };
    if (walk(node.group)) return node;
    if (walk(node)) return node;
  }
  return null;
}

export function createMindmapEditor(opts) {
  const { container, initialData, initialTitle, onSave, onDestroy } = opts;
  // clientConfig 由调用方从 GET /mindmaps/client-config 取得（实时读站点设置）；
  // 缺省时用编辑器内的兜底常量。
  const clientConfig = opts.clientConfig || {};

  let mindMap = null; // window.simpleMindMap 实例
  let currentPid = null;
  let currentFolderPid = null;
  let dirty = false;
  let lastSaveFailed = false;
  let readyPromise = null;
  let saving = false;
  // ---- 自动保存 ----
  // 面板内（节点样式 / 图标 / 全局样式 / 设置）的任何改动都只标脏，
  // 刷新页面就会回到改动前的状态。这里统一做防抖自动保存，与笔记编辑器一致。
  const AUTOSAVE_DELAY = 1500;
  let autosaveTimer = null;
  // 保存进行中又发生改动：本次保存完成后立刻再存一次，避免丢掉飞行期间的修改
  let queuedSave = false;
  // 改动序号：每次标脏自增。保存开始时记下当前值，结束后若序号变了，
  // 说明保存飞行期间又有新改动，需要重新标脏并补存一次。
  let changeSeq = 0;
  // 最近一次选中的节点（点击工具条按钮时 canvas 外的点击会清除库的激活态，
  // 保留最近一次选中节点，使内容组按钮仍可对该节点操作）
  let lastActiveNode = null;
  // 已打开的侧栏 handle（销毁编辑器实例时同步关闭，避免残留侧栏持有已销毁的 ctx）
  let sidebarHandle = null;
  // 当前打开的侧栏类型：'node'（节点面板）/ 'icon'（图标与贴纸）/ null（未打开）
  let sidebarKind = null;
  // 本次关闭是否为「切换到另一个面板」（true 时不还原画布宽度，避免宽度来回闪）
  let sidebarSwitching = false;
  // 格式刷激活态（与 toolbar 格式刷按钮同步）
  let painterActive = false;
  // 设置面板的配置快照（持久化进 data.config.settings；与 userThemeConfig 不同，
  // 这些是库实例级 opt，不参与主题模板合并，故单独持有，避免被 syncAppearance 覆盖）
  let userSettings = {};
  // 滚动条挂载状态
  let scrollbarOn = false;
  let scrollbarUnsub = null;
  // 拖拽文件导入开关
  let dragImportOn = false;
  let dragListeners = null;
  // 设置面板重挂载句柄（切换滚轮行为等需要重建控件时使用）
  let settingsRemount = null;
  // 行内富文本格式条（richtext-toolbar.js 创建，随导图实例销毁）
  let richtextToolbar = null;
  // 实例销毁标志：销毁后不再触发库的 resize 等操作
  let destroyed = false;

  // ---------- DOM 结构（顶栏 + 工具条在画布外）----------

  // 顶栏
  const header = el('header', { class: 'editor-head mindmap-editor-head' }, [
    el('button', {
      class: 'pane-back icon-btn', type: 'button', 'aria-label': '返回列表',
      onclick: () => {
        if (typeof opts.onBack === 'function') opts.onBack();
      },
    }, [icon('bi-chevron-left')]),
    el('input', {
      class: 'note-title-input mindmap-title', type: 'text',
      placeholder: '无标题', 'aria-label': '思维导图标题', maxlength: '200',
      value: initialTitle,
    }),
    el('span', { class: 'editor-head-spacer' }),
    el('span', { class: 'save-status mindmap-save-status', title: '保存状态' }, [
      el('span', { class: 'dot' }),
      el('span', { class: 'save-text' }),
    ]),
    el('span', { class: 'editor-tools-sep' }),
    el('button', {
      class: 'icon-btn', type: 'button', title: '保存（Ctrl/⌘+S）', 'aria-label': '保存',
      id: 'mindmap-btn-save',
      onclick: () => requestSave(),
    }, [icon('bi-check2-circle')]),
  ]);

  // 工具条（画布外，不随画布缩放滚动）；控件引用由 buildToolbar 返回
  const toolbarHost = el('div', { id: 'mindmap-toolbar-host', class: 'mindmap-toolbar-host' });
  const ctrl = buildToolbar(toolbarHost, {
    exec,
    setLayout,
    setTheme,
    view,
    openSearch,
    toggleMinimap,
    openExportMenu,
    openImport: () => openImport(importCtx()),
    fullscreen,
    toggleReadonly,
    openShortcut,
    insertImage: () => insertImage(importCtx()),
    removeImage: () => removeImage(importCtx()),
    openFormulaDialog: () => openFormulaDialog(importCtx()),
    openIconPanel,
    openNodePanel,
    openOutlinePanel,
    openHyperlinkDialog: () => openHyperlinkDialog(importCtx()),
    openNoteDialog: () => openNoteDialog(importCtx()),
    openTagDialog: () => openTagDialog(importCtx()),
    openAttachmentDialog: () => openAttachmentDialog(importCtx()),
    addGeneralization: () => addGeneralization(importCtx()),
    removeGeneralization: () => removeGeneralization(importCtx()),
    enterAssociativeLine: () => enterAssociativeLine(importCtx(), (on) => {
      if (ctrl.associativeLine) ctrl.associativeLine.classList.toggle('is-on', on);
    }),
    cancelAssociativeLine: () => cancelAssociativeLine(importCtx(), (on) => {
      if (ctrl.associativeLine) ctrl.associativeLine.classList.toggle('is-on', on);
    }),
    addOuterFrame: () => addOuterFrame(importCtx()),
    removeOuterFrame: () => removeOuterFrame(importCtx()),
    openBatchInsert: () => openBatchInsert(importCtx()),
    enterPainter: () => enterPainter(importCtx()),
    exitPainter: () => exitPainter(importCtx()),
    setPainterActive,
    isPainterActive: () => painterActive,
    moveToNode: () => openNodeTreePicker(importCtx(), lastActiveNode),
    toggleDemonstrate: () => toggleDemonstrate(importCtx()),
  });

  // 画布容器（唯一挂载点）
  const editorMain = el('div', { class: 'editor-main mindmap-editor-main' });
  const canvas = el('div', { id: 'mindmap-canvas', class: 'mindmap-canvas' });
  editorMain.appendChild(canvas);

  clear(container);
  container.appendChild(header);
  container.appendChild(toolbarHost);
  container.appendChild(editorMain);

  const titleInput = header.querySelector('.mindmap-title');
  const saveStatus = header.querySelector('.mindmap-save-status');
  const saveDot = saveStatus.querySelector('.dot');
  const saveText = saveStatus.querySelector('.save-text');
  const saveBtn = header.querySelector('#mindmap-btn-save');

  // ---------- 外观适配（实现见 appearance.js，状态在此持有）----------

  // 用户显式改过的主题配置（不含外观适配色）。库把 setThemeConfig 的入参写回
  // opt.themeConfig，而 getData(true) 又原样取它，故适配色必须单独存放，
  // 渲染时临时合并、取数前还原，避免把站点外观色写进同步数据。
  let userThemeConfig = {};
  // 主题模板原值（未叠加适配与用户自定义）。库的 getThemeConfig() 返回的是
  // 「模板 + opt.themeConfig」的合并结果，会随适配漂移，故单独缓存模板原值。
  let themeBaseConfig = null;

  // 刷新主题模板原值：需在 render 之后调用（initTheme 在 render 内合并模板）
  function refreshThemeBase() {
    if (!mindMap || !mindMap.getThemeConfig) return;
    themeBaseConfig = mindMap.getThemeConfig();
  }

  // 合并用户当前选中主题配置与外观适配表，notRender=true 避免首屏二次整树渲染
  function syncAppearance(notRender = true) {
    if (!mindMap) return;
    // 以主题模板原值为基准改写各层填充色，保留主题品牌色相
    const merged = buildAdaptConfig(isDark(), userThemeConfig, themeBaseConfig);
    mindMap.setThemeConfig(merged, notRender);
    // 先把画布容器底色设为目标底色，避免中间一帧旧底色闪烁
    canvas.style.backgroundColor = merged.backgroundColor || '';
  }

  // 取数前把 opt.themeConfig 还原为用户配置，保证导出不带外观适配色
  function collectData() {
    if (!mindMap) return null;
    const current = mindMap.getCustomThemeConfig ? mindMap.getCustomThemeConfig() : null;
    if (current) mindMap.setThemeConfig(userThemeConfig, true);
    const data = mindMap.getData ? mindMap.getData(true) : null;
    if (current) mindMap.setThemeConfig(current, true);
    // 手动添加实例级配置到导出数据（外框内边距等）
    if (data && mindMap.opt) {
      data.config = data.config || {};
      data.config.outerFramePaddingX = mindMap.opt.outerFramePaddingX;
      data.config.outerFramePaddingY = mindMap.opt.outerFramePaddingY;
      // 设置面板的交互配置（随导图保存，init 时恢复）
      if (Object.keys(userSettings).length > 0) {
        data.config.settings = { ...userSettings };
      }
      // 库把 smmVersion 打在 root 节点（getCopyData 返回的渲染树副本），
      // 但 getData(true) 里 root 是包装后的字段；若后端把 smmVersion 落到
      // 顶层 data.smmVersion，加载时 init 只取 doc.root，root 上缺失该字段，
      // RichText 插件会判定为旧版数据并剥掉全部内联格式（下划线等丢失）。
      // 这里把顶层 smmVersion 归一化回 root，确保重载后格式不丢。
      if (data.smmVersion !== undefined && data.root && data.root.smmVersion === undefined) {
        data.root.smmVersion = data.smmVersion;
      }
      delete data.smmVersion;
    }
    return data;
  }

  // ---------- 设置面板：配置快照与生效 ----------

  // 读取设置快照（侧栏渲染用）
  function getSettings() {
    return userSettings;
  }

  // 写入设置快照并标记脏（不负责生效）
  function setSetting(key, value) {
    userSettings = { ...userSettings, [key]: value };
    markDirty();
  }

  // ---------- 节点富文本编辑：对齐原项目 Setting.vue 的动态装卸 RichText 插件 ----------
  // 原项目不静态注册 RichText，而是按设置项 openNodeRichText 动态 addPlugin/removePlugin；
  // 插件类挂在构造器 .RichText 上，工具条生命周期与插件实例严格绑定。

  // 挂载/重建行内格式条（依赖 richText 实例，插件缺失时 createRichTextToolbar 返回 null）
  function mountRichTextToolbar() {
    if (richtextToolbar) { richtextToolbar.destroy(); richtextToolbar = null; }
    try {
      richtextToolbar = createRichTextToolbar(mindMap);
    } catch (err) {
      // 工具条失败不应拖垮插件挂载与编辑器主流程
      richtextToolbar = null;
      toastError(err, '富文本格式条初始化失败');
    }
  }

  // 开启富文本：动态注册 RichText 插件并确保行内格式条挂载。
  // 幂等：插件已注册时不重复 addPlugin，但若格式条缺失（首次创建失败/被销毁）则补建，
  // 保证「插件在 ↔ 工具条在」始终一致，避免出现插件挂载了却没有浮动工具条的状态。
  function addRichTextPlugin() {
    if (!mindMap) return;
    const Ctor = getMindMapCtor();
    if (!Ctor || !Ctor.RichText) return;
    if (!mindMap.richText) {
      mindMap.addPlugin(Ctor.RichText);
    }
    if (!richtextToolbar) mountRichTextToolbar();
  }

  // 关闭富文本：先退出正在进行的文本编辑，再移除插件与格式条
  function removeRichTextPlugin() {
    if (!mindMap || !mindMap.richText) return;
    const Ctor = getMindMapCtor();
    if (!Ctor || !Ctor.RichText) return;
    if (mindMap.renderer && mindMap.renderer.textEdit) {
      mindMap.renderer.textEdit.hideEditTextBox();
    }
    mindMap.removePlugin(Ctor.RichText);
    if (richtextToolbar) { richtextToolbar.destroy(); richtextToolbar = null; }
  }

  // 把一项设置写进库实例：updateConfig 后按需重绘
  function applySetting(key, value) {
    setSetting(key, value);
    if (!mindMap) return;
    switch (key) {
      case 'openRealtimeRenderOnNodeTextEdit':
        // 库在 after_update_config 中自行切换 node_text_edit_change 监听
        mindMap.updateConfig({ openRealtimeRenderOnNodeTextEdit: !!value });
        break;
      case 'rainbowLines': {
        const cfg = mindMap.opt.rainbowLinesConfig || {};
        // 彩虹线条插件自带更新入口，会同步 opt 与渲染
        if (mindMap.rainbowLines && typeof mindMap.rainbowLines.updateRainLinesConfig === 'function') {
          mindMap.rainbowLines.updateRainLinesConfig({
            open: !!value,
            colorsList: Array.isArray(cfg.colorsList) ? cfg.colorsList : [],
          });
        } else {
          mindMap.updateConfig({ rainbowLinesConfig: { ...cfg, open: !!value } });
          mindMap.render();
        }
        break;
      }
      case 'openPerformance':
      case 'enableFreeDrag':
      case 'enableAutoEnterTextEditWhenKeydown':
      case 'mousewheelAction':
      case 'mousewheelZoomActionReverse':
      case 'createNewNodeBehavior':
      case 'alwaysShowExpandBtn':
      case 'enableInheritAncestorLineStyle':
      case 'imgTextMargin':
      case 'textContentMargin':
        mindMap.updateConfig({ [key]: value });
        if (key === 'alwaysShowExpandBtn' || key === 'enableInheritAncestorLineStyle'
          || key === 'imgTextMargin' || key === 'textContentMargin') {
          mindMap.reRender();
        }
        break;
      case 'isShowScrollbar':
        setScrollbarVisible(!!value);
        break;
      case 'enableRichTextEdit':
        // 富文本开关：动态装卸 RichText 插件（确认弹窗在设置面板层处理，
        // 取消时面板会回滚开关，不会进到这里）
        if (value) addRichTextPlugin();
        else removeRichTextPlugin();
        break;
      case 'enableDragImport':
        setDragImportEnabled(!!value);
        break;
      default:
        break;
    }
    // 滚轮行为决定「缩放方向」项是否显示，需要重建当前设置面板。
    // 延迟到事件回调结束后再重建，避免在下拉控件自身的事件处理中移除其 DOM。
    if (key === 'mousewheelAction' && settingsRemount) {
      const remount = settingsRemount;
      setTimeout(() => { remount(); }, 0);
    }
  }

  // 恢复设置：init 时把快照逐项写进库实例；快照里没有的键用 DEFAULT_SETTINGS 兜底，
  // 保证新建导图（无快照）时面板显示与库实例实际生效一致。
  function restoreSettings() {
    // 富文本开关优先独立处理：它决定插件与浮动工具条的挂载，不能被其它设置项的
    // 异常中断；显式 false 才关闭，默认/无快照一律开启。
    const richTextOn = userSettings.enableRichTextEdit !== false;
    try {
      if (richTextOn) addRichTextPlugin();
      else removeRichTextPlugin();
    } catch (err) {
      toastError(err, '富文本编辑器初始化失败');
    }
    SETTINGS_KEYS.forEach((key) => {
      // 富文本已在上面单独处理，跳过避免重复
      if (key === 'enableRichTextEdit') return;
      try {
        if (Object.prototype.hasOwnProperty.call(userSettings, key)) {
          applySetting(key, userSettings[key]);
        } else if (Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, key)) {
          applySetting(key, DEFAULT_SETTINGS[key]);
        }
      } catch (err) {
        // 单项设置失败不影响其余设置恢复
        toastError(err, '设置项恢复失败：' + key);
      }
    });
  }

  // ---------- 画布滚动条（原生 DOM 叠层，驱动库的 scrollbar 插件）----------

  let scrollbarEl = null;
  let scrollbarV = null;
  let scrollbarH = null;
  let scrollbarVInner = null;
  let scrollbarHInner = null;

  function buildScrollbar() {
    if (scrollbarEl) return;
    scrollbarVInner = el('div', { class: 'mindmap-scrollbar-inner' });
    scrollbarHInner = el('div', { class: 'mindmap-scrollbar-inner' });
    scrollbarV = el('div', { class: 'mindmap-scrollbar is-vertical' }, [scrollbarVInner]);
    scrollbarH = el('div', { class: 'mindmap-scrollbar is-horizontal' }, [scrollbarHInner]);
    scrollbarEl = el('div', { class: 'mindmap-scrollbar-wrap', hidden: true }, [scrollbarV, scrollbarH]);
    canvas.appendChild(scrollbarEl);

    scrollbarVInner.addEventListener('mousedown', (e) => {
      if (mindMap && mindMap.scrollbar) mindMap.scrollbar.onMousedown(e, 'vertical');
    });
    scrollbarV.addEventListener('click', (e) => {
      if (mindMap && mindMap.scrollbar) mindMap.scrollbar.onClick(e, 'vertical');
    });
    scrollbarHInner.addEventListener('mousedown', (e) => {
      if (mindMap && mindMap.scrollbar) mindMap.scrollbar.onMousedown(e, 'horizontal');
    });
    scrollbarH.addEventListener('click', (e) => {
      if (mindMap && mindMap.scrollbar) mindMap.scrollbar.onClick(e, 'horizontal');
    });
    // 内层元素阻断点击冒泡，避免拖拽结束后再触发一次「点击跳转」
    scrollbarVInner.addEventListener('click', (e) => e.stopPropagation());
    scrollbarHInner.addEventListener('click', (e) => e.stopPropagation());
  }

  // 把滚动条容器尺寸告知插件（插件据此换算拖拽位移）
  function syncScrollbarWrapSize() {
    if (!mindMap || !mindMap.scrollbar || !scrollbarV || !scrollbarH) return;
    const v = scrollbarV.getBoundingClientRect();
    const h = scrollbarH.getBoundingClientRect();
    if (!v.height || !h.width) return;
    mindMap.scrollbar.setScrollBarWrapSize(h.width, v.height);
  }

  function setScrollbarVisible(on) {
    if (!mindMap || !mindMap.scrollbar) return;
    scrollbarOn = !!on;
    buildScrollbar();
    scrollbarEl.hidden = !scrollbarOn;
    if (scrollbarOn) {
      syncScrollbarWrapSize();
      updateScrollbar();
      // 库每次视图变换/渲染后都会派发 scrollbar_change，这里只需订阅一次
      if (!scrollbarUnsub) {
        scrollbarUnsub = (data) => {
          if (!scrollbarOn) return;
          if (data.vertical) {
            scrollbarVInner.style.top = data.vertical.top + '%';
            scrollbarVInner.style.height = data.vertical.height + '%';
          }
          if (data.horizontal) {
            scrollbarHInner.style.left = data.horizontal.left + '%';
            scrollbarHInner.style.width = data.horizontal.width + '%';
          }
        };
        mindMap.on('scrollbar_change', scrollbarUnsub);
      }
    } else if (scrollbarUnsub) {
      mindMap.off('scrollbar_change', scrollbarUnsub);
      scrollbarUnsub = null;
    }
  }

  // 主动刷新一次滚动条（尺寸变化后插件不会自动重算）
  function updateScrollbar() {
    if (!mindMap || !mindMap.scrollbar || !scrollbarOn) return;
    if (typeof mindMap.scrollbar.updateScrollbar === 'function') mindMap.scrollbar.updateScrollbar();
  }

  // ---------- 拖拽文件导入 ----------

  function setDragImportEnabled(on) {
    dragImportOn = !!on;
    if (!canvas) return;
    if (dragImportOn && !dragListeners) {
      let highlighted = false;
      const onOver = (e) => {
        if (!e.dataTransfer) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        if (!highlighted) {
          highlighted = true;
          canvas.classList.add('is-drop-target');
        }
      };
      const onLeave = () => {
        highlighted = false;
        canvas.classList.remove('is-drop-target');
      };
      const onDrop = (e) => {
        e.preventDefault();
        highlighted = false;
        canvas.classList.remove('is-drop-target');
        const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (!f) return;
        importFile(f, importCtx());
      };
      canvas.addEventListener('dragover', onOver, true);
      canvas.addEventListener('dragleave', onLeave, true);
      canvas.addEventListener('drop', onDrop, true);
      dragListeners = { onOver, onLeave, onDrop };
    } else if (!dragImportOn && dragListeners) {
      canvas.removeEventListener('dragover', dragListeners.onOver, true);
      canvas.removeEventListener('dragleave', dragListeners.onLeave, true);
      canvas.removeEventListener('drop', dragListeners.onDrop, true);
      dragListeners = null;
      canvas.classList.remove('is-drop-target');
    }
  }

  // ---------- 工具条回调（分派给库）----------

  // 节点类命令：库的这些命令以激活列表为默认目标，激活态被清空时（如刚执行过
  // 移动操作）会静默失败，这里显式传入最近选中的节点。
  // 注意各命令首参语义不同：插入类首参是 openEdit 布尔，删除/移动类首参就是节点。
  const NODE_CMD_WITH_OPENEDIT = ['INSERT_NODE', 'INSERT_CHILD_NODE', 'INSERT_PARENT_NODE'];
  const NODE_CMD_WITH_NODE = ['REMOVE_CURRENT_NODE', 'REMOVE_NODE', 'UP_NODE', 'DOWN_NODE'];
  // 库中硬依赖激活列表、无法显式传节点的命令：调用前先把选中节点激活。
  const NODE_CMD_NEED_ACTIVE = ['ADD_GENERALIZATION'];

  function exec(cmd, arg) {
    if (!mindMap) return;
    try {
      if (arg !== undefined) {
        mindMap.execCommand(cmd, arg);
      } else if (NODE_CMD_WITH_OPENEDIT.includes(cmd) && lastActiveNode) {
        mindMap.execCommand(cmd, true, lastActiveNode);
      } else if (NODE_CMD_WITH_NODE.includes(cmd) && lastActiveNode) {
        mindMap.execCommand(cmd, lastActiveNode);
      } else {
        if (NODE_CMD_NEED_ACTIVE.includes(cmd) && lastActiveNode) {
          mindMap.execCommand('SET_NODE_ACTIVE', lastActiveNode, true);
        }
        mindMap.execCommand(cmd);
      }
    } catch (err) {
      // 库命令对某些状态（如无选中节点）可能抛错，静默忽略并由按钮 disabled 兜底
      console.warn('mindmap command failed', cmd, err);
      return;
    }
    markDirty();
  }

  function setLayout(v) {
    if (!mindMap) return;
    mindMap.setLayout(v);
    markDirty();
  }

  function setTheme(v) {
    if (!mindMap) return;
    // 换主题：setTheme 内部会 render，render 时 initTheme 合并模板与 opt.themeConfig。
    // 先设置新主题（此时 opt.themeConfig 仍是旧值，但不影响模板合并），
    // 再清空用户自定义，最后刷新模板基线。
    mindMap.setTheme(v);
    // 清空用户自定义：新主题下旧的自定义不再适用，
    // 必须在 refreshThemeBase 之前清掉，否则模板原值里仍带着旧主题的底色。
    userThemeConfig = {};
    // 清空 opt.themeConfig，避免 syncAppearance 时旧配置污染新主题
    mindMap.setThemeConfig({}, true);
    refreshThemeBase();
    syncAppearance(false);
    markDirty();
    renderThemeList();
  }

  function view(name) {
    if (!mindMap || !mindMap.view) return;
    mindMap.view[name]();
  }

  // 主题包元数据清单填充下拉（保留「默认」主题项，主题包内不含 default）
  function renderThemeList() {
    if (!ctrl.themeSelect) return;
    const themes = themeMeta();
    const cur = mindMap && mindMap.getTheme ? mindMap.getTheme() : 'default';
    const all = [...themes.light, ...themes.dark];
    // 自定义下拉：选项以 [value, text, group] 数组形式设置（主题按亮/暗分组）
    const opts = [
      ['default', '默认主题'],
      ...themes.light.map((t) => [t.value, t.name, '亮色主题']),
      ...themes.dark.map((t) => [t.value, t.name, '暗色主题']),
    ];
    ctrl.themeSelect.setOptions(opts);
    ctrl.themeSelect.value = all.some((t) => t.value === cur) ? cur : 'default';
  }

  // ---------- 节点搜索与替换（库 Search 插件） ----------

  let searchPanel = null;

  function openSearch() {
    if (!mindMap || !mindMap.search) {
      toastError('搜索插件未加载');
      return;
    }
    if (searchPanel) {
      searchPanel.remove();
      searchPanel = null;
      return;
    }
    const input = el('input', {
      class: 'mindmap-search-input', type: 'text',
      placeholder: '搜索节点文本', 'aria-label': '搜索节点',
    });
    const replaceInput = el('input', {
      class: 'mindmap-search-input', type: 'text',
      placeholder: '替换为', 'aria-label': '替换为',
    });
    const hint = el('span', { class: 'mindmap-search-hint', text: '' });
    // 匹配计数：库维护 matchNodeList 与 currentIndex，供显示「第 n / 共 m 个」
    const counter = el('span', { class: 'mindmap-search-counter', text: '' });
    const close = () => {
      if (searchTimer) {
        clearTimeout(searchTimer);
        searchTimer = null;
      }
      if (searchPanel) searchPanel.remove();
      searchPanel = null;
      if (mindMap && mindMap.search) {
        mindMap.search.endSearch();
        mindMap.off('search_match_node_list_change', onMatchListChange);
      }
    };
    // 刷新匹配计数显示
    const updateCounter = () => {
      if (!mindMap || !mindMap.search) return;
      const list = mindMap.search.matchNodeList || [];
      if (!list.length) {
        counter.textContent = '';
        return;
      }
      const idx = mindMap.search.currentIndex;
      counter.textContent = (idx >= 0 ? idx + 1 : 1) + ' / ' + list.length;
    };
    const run = () => {
      const text = input.value.trim();
      if (!text) {
        close();
        return;
      }
      // 库的 search 回调不传节点，匹配结果在 matchNodeList 里
      mindMap.search.search(text, () => {
        const list = mindMap.search.matchNodeList || [];
        if (!list.length) {
          hint.textContent = '未找到匹配节点';
          updateCounter();
          return;
        }
        const cur = list[mindMap.search.currentIndex] || list[0];
        const nodeData = cur && cur.getData ? cur.getData() : (cur && cur.data) || {};
        hint.textContent = '已定位：' + (nodeData.text || '');
        updateCounter();
      });
    };
    // 跳到上/下一个匹配（库的 searchNext 第二个参数可直接指定目标索引）
    const jumpTo = (index) => {
      if (!mindMap || !mindMap.search) return;
      const list = mindMap.search.matchNodeList || [];
      if (!list.length) return;
      const target = ((index % list.length) + list.length) % list.length;
      mindMap.search.searchNext(() => {
        const cur = list[mindMap.search.currentIndex] || list[0];
        const nodeData = cur && cur.getData ? cur.getData() : (cur && cur.data) || {};
        hint.textContent = '已定位：' + (nodeData.text || '');
        updateCounter();
      }, target);
    };
    const gotoNext = () => {
      if (!mindMap || !mindMap.search) return;
      const list = mindMap.search.matchNodeList || [];
      if (!list.length) return;
      jumpTo(mindMap.search.currentIndex + 1);
    };
    const gotoPrev = () => {
      if (!mindMap || !mindMap.search) return;
      const list = mindMap.search.matchNodeList || [];
      if (!list.length) return;
      jumpTo(mindMap.search.currentIndex - 1);
    };
    // 库在匹配列表变化时派发事件，计数需同步刷新
    const onMatchListChange = () => updateCounter();
    mindMap.on('search_match_node_list_change', onMatchListChange);
    // 替换：当前匹配节点替换为 replaceInput 的内容
    const doReplace = (all) => {
      const rep = replaceInput.value;
      if (!mindMap.search.isSearching) {
        run();
      }
      if (all) {
        mindMap.search.replaceAll(rep);
      } else {
        mindMap.search.replace(rep, true);
      }
      markDirty();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); run(); }
      if (e.key === 'Escape') { e.preventDefault(); close(); }
    });
    // 输入即搜（防抖 300ms）：用户键入后无需再点「搜索」，
    // 否则只能命中第一个匹配，无法边输入边定位。
    let searchTimer = null;
    input.addEventListener('input', () => {
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        searchTimer = null;
        if (input.value.trim()) run();
      }, 300);
    });
    replaceInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); doReplace(false); }
      if (e.key === 'Escape') { e.preventDefault(); close(); }
    });
    const panel = el('div', { class: 'mindmap-search-panel' }, [
      input,
      replaceInput,
      hint,
      counter,
      el('button', {
        class: 'btn btn-outline-secondary btn-sm mindmap-search-nav', type: 'button',
        text: '上一个', title: '跳到上一个匹配节点', onclick: gotoPrev,
      }),
      el('button', {
        class: 'btn btn-outline-secondary btn-sm mindmap-search-nav', type: 'button',
        text: '下一个', title: '跳到下一个匹配节点', onclick: gotoNext,
      }),
      el('button', {
        class: 'btn btn-primary btn-sm', type: 'button', text: '搜索',
        onclick: run,
      }),
      el('button', {
        class: 'btn btn-outline-secondary btn-sm', type: 'button', text: '替换',
        onclick: () => doReplace(false),
      }),
      el('button', {
        class: 'btn btn-outline-secondary btn-sm', type: 'button', text: '全部替换',
        onclick: () => doReplace(true),
      }),
      el('button', {
        class: 'btn btn-outline-secondary btn-sm', type: 'button', text: '关闭',
        onclick: close,
      }),
    ]);
    canvas.appendChild(panel);
    searchPanel = panel;
    input.focus();
  }

  // ---------- 小地图（镜像主画布可见区域） ----------
  //
  // 小地图实时显示主画布当前可见区域的缩小版：主画布拖动/缩放，小地图内容同步
  // 移动。实现方式是克隆主画布 <svg>（其内部 <g> 已带当前 transform），按
  // 「小地图宽 / 主画布宽」等比缩小。只克隆 DOM，不调用库 calculationMiniMap，
  // 因此没有 getSvgData 的视图重入风险。
  //
  // 交互：拖动小地图本体 → 库 miniMap.onMousedown/onMousemove 平移主画布。
  let miniMapBox = null;
  let miniMapSvgWrap = null; // SVG 容器
  let miniMapBoxSize = { width: 180, height: 180 };
  let miniMapUnbind = null; // 解绑函数

  // 重新镜像小地图：主画布拖动/缩放/内容重绘后调用。
  // 只克隆主画布 DOM，不调用库的 calculationMiniMap，因此无 getSvgData 重入风险。
  // 用 requestAnimationFrame 调度（见 bindMiniMapInteraction），拖动中每帧最多一次。
  function refreshMiniMap() {
    if (!miniMapBox) return;
    try {
      applyMiniMapSvg();
    } catch (err) {
      console.warn('mindmap minimap refresh failed', err);
    }
  }

  // 写入小地图 SVG：只显示主画布当前窗口可视的内容（窗口外节点被裁掉）。
  //
  // 做法：克隆主画布 <svg>，清掉内部 <g> 的 transform，把该 transform 折算成 svg 的
  // viewBox = 主画布窗口可视的内容坐标范围。同时把小地图框的宽高比调整为与可视区
  // 一致，并用 preserveAspectRatio="none" 让 viewBox 精确填满框。这样：
  //   - 可视区内的节点等比缩小显示在框内；
  //   - 超出可视区（主画布窗口外）的节点，映射后落在框外，被 overflow:hidden 裁掉。
  //
  // 关键约束：小地图框宽高比必须等于可视区宽高比。否则（如框是方形而可视区是宽
  // 矩形）用 meet 居中缩放后，窗口外节点会重新落回框内，导致小地图显示整个导图而
  // 非可视区。也不能用 CSS transform:scale() 缩放整个 svg——scale 会连同 overflow
  // 裁剪窗口一起缩放，窗口外节点同样不被裁剪。
  function applyMiniMapSvg() {
    if (!miniMapSvgWrap || !mindMap || !mindMap.el) return;
    const mainSvg = mindMap.el.querySelector('svg');
    if (!mainSvg) return;
    const mainW = mainSvg.clientWidth || mainSvg.getBoundingClientRect().width;
    const mainH = mainSvg.clientHeight || mainSvg.getBoundingClientRect().height;
    if (!mainW || !mainH) return;

    // 主画布内容 transform（scale + translate），来自库的 draw
    const t = mindMap.draw.transform();
    const sx = t.scaleX || 1, sy = t.scaleY || 1;
    const tx = t.translateX || 0, ty = t.translateY || 0;
    // 主画布窗口可视像素 (0,0,mainW,mainH) 对应的内容坐标范围：
    //   内容坐标 = (像素 - translate) / scale
    const vbX = -tx / sx;
    const vbY = -ty / sy;
    const vbW = mainW / sx;
    const vbH = mainH / sy;

    // 小地图框宽高比 = 可视区宽高比，宽度固定，高度按比例算
    const boxW = miniMapBoxSize.width;
    const boxH = Math.max(1, Math.round(boxW * vbH / vbW));
    if (miniMapBox) miniMapBox.style.height = boxH + 'px';

    // 克隆主画布 SVG，清掉内部 <g> 的 transform，改用 viewBox 限定可视范围
    const clone = mainSvg.cloneNode(true);
    clone.removeAttribute('id');
    const g = clone.querySelector('g');
    if (g) g.removeAttribute('transform');
    clone.setAttribute('viewBox', `${vbX} ${vbY} ${vbW} ${vbH}`);
    clone.setAttribute('width', String(boxW));
    clone.setAttribute('height', String(boxH));
    clone.setAttribute('preserveAspectRatio', 'none');
    clone.style.position = 'absolute';
    clone.style.left = '0';
    clone.style.top = '0';
    clone.style.width = boxW + 'px';
    clone.style.height = boxH + 'px';
    clone.style.overflow = 'hidden';
    miniMapSvgWrap.innerHTML = '';
    miniMapSvgWrap.appendChild(clone);
  }

  // 绑定小地图交互：拖小地图本体平移主画布（镜像模式，无视口框）。
  // 返回解绑函数，统一清理 DOM 事件与库事件监听。
  function bindMiniMapInteraction(box) {
    const mini = mindMap.miniMap;
    // 拖小地图本体 → 库 translateXTo 平移主画布 → 触发 view_data_change → 重新镜像
    box.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      mini.onMousedown(e);
    });
    const onMove = (e) => { mini.onMousemove(e); };
    const onUp = (e) => { mini.onMouseup(e); };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);

    // 主画布任何视图变化（拖拽/缩放/平移）或内容重绘后，重新镜像小地图。
    // 监听 view_data_change：库主画布拖拽只 emit 它，不 emit translate/scale。
    // 用 requestAnimationFrame 调度：拖动中每帧最多重镜像一次，避免频繁克隆卡顿。
    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => { raf = 0; refreshMiniMap(); });
    };
    mindMap.on('view_data_change', schedule);
    mindMap.on('node_tree_render_end', schedule);

    return () => {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      mindMap.off('view_data_change', schedule);
      mindMap.off('node_tree_render_end', schedule);
    };
  }

  // 关闭小地图：移除 DOM、解绑事件与库监听
  function closeMiniMap() {
    if (miniMapUnbind) {
      miniMapUnbind();
      miniMapUnbind = null;
    }
    if (miniMapBox) {
      miniMapBox.remove();
      miniMapBox = null;
    }
    miniMapSvgWrap = null;
    if (ctrl.minimap) ctrl.minimap.classList.remove('is-on');
  }

  async function toggleMinimap() {
    if (!mindMap || !mindMap.miniMap) {
      toastError('小地图插件未加载');
      return;
    }
    if (miniMapBox) {
      closeMiniMap();
      return;
    }
    try {
      const rect = canvas.getBoundingClientRect();
      const boxWidth = 180;
      const boxHeight = Math.max(100, Math.min(180, Math.round(rect.height * 0.25)));
      miniMapBoxSize = { width: boxWidth, height: boxHeight };

      const svgWrap = el('div', { class: 'mindmap-minimap-svg' });
      const box = el('div', {
        class: 'mindmap-minimap-box',
        style: `width:${boxWidth}px;height:${boxHeight}px;`,
      }, [svgWrap]);

      // 小地图挂在库挂载点（canvas）之外的 editorMain：镜像要克隆主画布 SVG，
      // 若小地图在 canvas 内会被一起克隆进去造成自我嵌套。editorMain 是 canvas
      // 的父级且 position:relative，小地图绝对定位即可。
      editorMain.appendChild(box);
      miniMapBox = box;
      miniMapSvgWrap = svgWrap;
      applyMiniMapSvg();
      miniMapUnbind = bindMiniMapInteraction(box);

      if (ctrl.minimap) ctrl.minimap.classList.add('is-on');
    } catch (err) {
      toastError(err, '小地图生成失败');
    }
  }

  // ---------- 保存状态 ----------

  // resize 只调整画布布局，不改变导图数据；但库在 resize 后会派发 data_change，
  // 若照单标脏，打开导图就会被判定为「有改动」→ 自动保存一次 → 列表刷新，
  // 用户看到中栏闪一下。布局调整期间抑制标脏，避免这类假变更。
  let suppressDirty = false;

  function markDirty() {
    if (suppressDirty) return;
    dirty = true;
    changeSeq++;
    saveDot.classList.remove('is-saved');
    saveDot.classList.add('is-saving');
    saveDot.style.animation = 'save-pulse 1.2s ease-in-out infinite';
    saveText.textContent = '未保存';
    saveBtn.classList.remove('is-saved');
    scheduleAutosave();
  }

  // 调整画布尺寸的统一入口：resize 期间抑制脏标记，避免布局调整被当成内容变更。
  function safeResize() {
    if (!mindMap || typeof mindMap.resize !== 'function') return;
    suppressDirty = true;
    try {
      mindMap.resize();
    } finally {
      suppressDirty = false;
    }
  }

  // 调度一次防抖自动保存
  function scheduleAutosave(delay) {
    if (destroyed) return;
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(runAutosave, delay == null ? AUTOSAVE_DELAY : delay);
  }

  // 执行自动保存：保存中则排队，保存完再补一次
  async function runAutosave() {
    clearTimeout(autosaveTimer);
    if (destroyed || !mindMap) return;
    if (saving) { queuedSave = true; return; }
    if (!dirty) return;
    await requestSave({ auto: true });
  }

  function markSaved() {
    dirty = false;
    saveDot.classList.remove('is-saving');
    saveDot.classList.add('is-saved');
    saveDot.style.animation = '';
    saveText.textContent = '已保存';
    saveBtn.classList.add('is-saved');
    setTimeout(() => {
      saveText.textContent = '';
      saveBtn.classList.remove('is-saved');
      saveDot.classList.remove('is-saved');
    }, 2000);
  }

  function markSaving() {
    saveDot.classList.remove('is-saved');
    saveDot.classList.add('is-saving');
    saveDot.style.animation = 'save-pulse 1.2s ease-in-out infinite';
    saveText.textContent = '保存中…';
  }

  function markSaveFailed() {
    saveDot.classList.remove('is-saving', 'is-saved');
    saveDot.classList.add('is-error');
    saveDot.style.animation = '';
    saveText.textContent = '保存失败';
    saveBtn.classList.remove('is-saved');
  }

  // 保存导图。opts.auto=true 时为自动保存：跳过缩略图生成（PNG 导出较慢），
  // 并在保存完成后补跑排队中的保存。
  async function requestSave(opts) {
    if (!mindMap) return;
    const isAuto = !!(opts && opts.auto);
    const data = collectData();
    const title = (titleInput.value || '').trim() || '无标题';
    const seqAtStart = changeSeq;
    markSaving();
    saving = true;
    let failed = false;
    try {
      if (onSave) {
        await onSave({
          title,
          data: JSON.stringify(data || {}),
          folderPid: currentFolderPid,
          thumbnail: isAuto ? '' : await buildThumbnail(),
          // 标记自动保存：外层据此跳过成功提示（自动保存频繁，静默更合适）
          auto: isAuto,
        });
      }
    } catch (err) {
      failed = true;
      console.warn('mindmap save failed', err);
    } finally {
      saving = false;
      lastSaveFailed = failed;
    }
    if (destroyed) return;
    // 外层保存成功后会调 markSaved() 清掉 dirty；若保存期间又有新改动，
    // 这里按序号差把它重新标脏并补存一次，避免丢掉飞行期间的修改。
    if (!failed && changeSeq !== seqAtStart) {
      dirty = true;
      queuedSave = false;
      scheduleAutosave(0);
      return;
    }
    if (queuedSave) {
      queuedSave = false;
      if (dirty && !failed) { scheduleAutosave(0); return; }
    }
    if (failed) {
      markSaveFailed();
      return;
    }
  }

  // 生成缩略图：导出 PNG 后在离屏 canvas 缩放到宽 320px 并以 JPEG 0.7 压缩，
  // 返回 dataURL 供随保存提交。生成失败不影响保存本身（缩略图非关键数据）。
  const THUMBNAIL_WIDTH = 320;
  async function buildThumbnail() {
    if (!mindMap || typeof mindMap.export !== 'function') return '';
    try {
      const pngURL = await mindMap.export('png', false, '', false);
      if (!pngURL || typeof pngURL !== 'string') return '';
      const img = await loadImage(pngURL);
      const ratio = img.height / img.width;
      const w = THUMBNAIL_WIDTH;
      const h = Math.max(1, Math.round(img.width * ratio));
      const cv = document.createElement('canvas');
      cv.width = w;
      cv.height = h;
      const ctx2d = cv.getContext('2d');
      if (!ctx2d) return '';
      ctx2d.fillStyle = '#ffffff';
      ctx2d.fillRect(0, 0, w, h);
      ctx2d.drawImage(img, 0, 0, w, h);
      return cv.toDataURL('image/jpeg', 0.7);
    } catch (err) {
      console.warn('生成思维导图缩略图失败', err);
      return '';
    }
  }

  // 载入图片 dataURL
  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('图片载入失败'));
      img.src = src;
    });
  }

  // ---------- 导出/导入/视图辅助的上下文（供 exporter/import/settings 模块取用）----------

  // 侧栏顶部偏移：贴边抽屉若从页面顶部开始会盖住顶栏与工具栏，
  // 返回画布区顶部，使其只覆盖画布区域。
  function getSidebarTop() {
    const main = editorMain;
    if (!main || !main.getBoundingClientRect) return 0;
    const r = main.getBoundingClientRect();
    return Math.max(0, Math.round(r.top));
  }

  // 格式刷激活态统一入口：更新模块状态并同步按钮外观。
  // 工具栏与 painter 模块共用同一个实现，避免两处状态不一致。
  function setPainterActive(a) {
    painterActive = a;
    if (ctrl.painter) ctrl.painter.classList.toggle('is-on', a);
  }

  function importCtx() {
    return {
      getMindMap: () => mindMap,
      getTitle: () => (titleInput.value || '思维导图').trim(),
      getThemeState: () => ({ userThemeConfig, themeBaseConfig }),
      // 背景与设置面板改动背景样式时同步用户配置：
      // 用户的显式设置优先级最高，必须写进 userThemeConfig，
      // 否则随后的 syncAppearance 会用主题底色把它覆盖掉。
      setUserThemeConfig: (patch) => {
        userThemeConfig = { ...userThemeConfig, ...(patch || {}) };
      },
      // 客户端配置快照（导入文件上限等），供导入预检等模块读取。
      getClientConfig: () => clientConfig,
      setExportBusy,
      getActiveNode: () => lastActiveNode,
      markDirty,
      save: () => requestSave(),
      syncAppearance: () => syncAppearance(false),
      confirmDialog,
      // painter 模块需要它来同步格式刷激活态；缺了会导致「再次点击无法退出刷模式」。
      setPainterActive,
      isPainterActive: () => painterActive,
      // 侧栏顶部偏移（避免遮挡工具栏）
      getSidebarTop,
      // 侧栏关闭回调：还原画布宽度并清空当前面板记录
      // （关闭按钮 / ESC / 外部点击三条路径都会走这里）。
      // sidebarSwitching 为 true 表示本次是「切换到另一个面板」，
      // 此时不还原画布宽度（紧接着会打开新面板并再次收窄），避免宽度来回闪。
      onSidebarClose: () => {
        const switching = sidebarSwitching;
        sidebarKind = null;
        sidebarHandle = null;
        if (!switching) syncSidebarLayout(false);
      },
      // 大纲面板打开时把侧栏内容区交给 outline.js 渲染，关闭时解绑监听
      onOutlineAttach: (contentEl) => attachOutlineContainer(contentEl),
      onOutlineDetach: () => detachOutline(),
      // 设置面板读写快照
      getSettings,
      setSetting,
      applySetting,
      // 设置面板重挂载（切换滚轮行为后需要重建控件）
      remountSettings: () => { if (settingsRemount) settingsRemount(); },
      setSettingsRemount: (fn) => { settingsRemount = fn; },
      // 写作模式（原项目禅模式）：由工作区统一持有状态与开关
      isWritingMode: () => (opts.isWritingMode ? opts.isWritingMode() : false),
      toggleWritingMode: () => {
        if (opts.toggleWritingMode) opts.toggleWritingMode();
      },
    };
  }

  // 覆盖确认弹窗（简单 Promise 形态，供导入使用）
  function confirmDialog(msg) {
    return new Promise((resolve) => {
      const dlg = createDialog({ title: '请确认', size: 'sm' });
      dlg.content.appendChild(el('p', { class: 'mindmap-dialog-hint', text: msg }));
      const ok = () => { dlg.close(); resolve(true); };
      const cancel = () => { dlg.close(); resolve(false); };
      addDialogActions(dlg, [
        el('button', { class: 'btn btn-outline-secondary btn-sm', type: 'button', text: '取消', onclick: cancel }),
        el('button', { class: 'btn btn-primary btn-sm', type: 'button', text: '确定', onclick: ok }),
      ]);
    });
  }

  function openExportMenu() {
    openExportMenuImpl(importCtx());
  }

  // ---------- 视图辅助：全屏/只读/鼠标动作/速查 ----------
  //
  // Tauri WebKit 中原生 Fullscreen API 会让画布变黑，改用窗口内全屏：
  // 把库画布容器固定到整个窗口，叠加退出按钮，Esc 或再次点击按钮退出。
  let fullscreenShowActive = false;
  let fullscreenHost = null;
  let fullscreenExitButton = null;

  function scheduleCanvasResize() {
    setTimeout(() => {
      if (!mindMap || typeof mindMap.resize !== 'function') return;
      if (!canvas.offsetWidth || !canvas.offsetHeight) return;
      safeResize();
    }, 80);
  }

  function exitWindowedFullscreen() {
    if (!fullscreenShowActive) return;
    fullscreenShowActive = false;
    if (fullscreenHost) fullscreenHost.classList.remove('mindmap-demo-windowed');
    document.body.classList.remove('mindmap-demo-active');
    if (fullscreenExitButton) {
      fullscreenExitButton.remove();
      fullscreenExitButton = null;
    }
    fullscreenHost = null;
    if (ctrl.fullscreenShow) ctrl.fullscreenShow.classList.remove('is-on');
    if (mindMap) mindMap.setMode(readonly ? 'readonly' : 'edit');
    scheduleCanvasResize();
  }

  function enterWindowedFullscreen() {
    if (fullscreenShowActive) {
      exitWindowedFullscreen();
      return;
    }
    if (!mindMap) return;
    if (miniMapBox) closeMiniMap();
    fullscreenHost = mindMap.el || canvas;
    fullscreenHost.classList.add('mindmap-demo-windowed');
    document.body.classList.add('mindmap-demo-active');
    mindMap.setMode('readonly');
    fullscreenExitButton = el('button', {
      class: 'mindmap-fullscreen-exit', type: 'button', 'aria-label': '退出全屏',
    }, '退出全屏');
    fullscreenExitButton.addEventListener('click', exitWindowedFullscreen);
    document.body.appendChild(fullscreenExitButton);
    fullscreenShowActive = true;
    if (ctrl.fullscreenShow) ctrl.fullscreenShow.classList.add('is-on');
    scheduleCanvasResize();
  }

  function onFullscreenEscape(event) {
    if (event.key === 'Escape' && fullscreenShowActive) {
      event.preventDefault();
      exitWindowedFullscreen();
    }
  }
  document.addEventListener('keydown', onFullscreenEscape);

  async function fullscreen(mode) {
    if (!mindMap) return;
    // 全屏编辑入口暂未在工具栏展示；沿用窗口内全屏，不触碰原生 Fullscreen API。
    void mode;
    enterWindowedFullscreen();
  }

  let readonly = false;
  function toggleReadonly() {
    if (!mindMap) return;
    readonly = !readonly;
    mindMap.setMode(readonly ? 'readonly' : 'edit');
    // 只读态置灰保存与标题
    if (saveBtn) saveBtn.disabled = readonly;
    if (titleInput) titleInput.disabled = readonly;
    if (ctrl.readonly) ctrl.readonly.classList.toggle('is-on', readonly);
  }

  // 侧栏是 fixed 浮层，不占布局空间，会盖住画布右侧 320px，
  // 导致该区域内的节点收不到右键事件（菜单不弹出）、也无法操作。
  // 这里给画布容器让出等宽的右侧空间（宽度见 CSS .has-sidebar），
  // 并让库重新测量尺寸重排节点。
  function syncSidebarLayout(open) {
    if (!editorMain) return;
    editorMain.classList.toggle('has-sidebar', !!open);
    if (destroyed) return;
    if (!mindMap || typeof mindMap.resize !== 'function') return;
    // 等布局生效后再测量：容器宽度变化需要一帧
    requestAnimationFrame(() => {
      if (destroyed || !mindMap) return;
      if (!canvas.offsetWidth || !canvas.offsetHeight) return;
      safeResize();
    });
  }

  // 页面即将隐藏（切后台 / 刷新 / 关闭）时立即保存一次，
  // 避免防抖窗口（1.5s）内的改动随页面一起丢失。
  // visibilitychange 比 beforeunload 可靠：此时 fetch 仍能正常发出。
  function onVisibilityChange() {
    if (document.visibilityState !== 'hidden') return;
    if (!dirty || saving || !mindMap) return;
    // 直接发保存请求，不等待
    const data = collectData();
    const title = (titleInput.value || '').trim() || '无标题';
    if (onSave) {
      Promise.resolve(onSave({
        title,
        data: JSON.stringify(data || {}),
        folderPid: currentFolderPid,
        thumbnail: '',
        auto: true,
      })).catch(() => { /* 页面正在卸载，失败无需提示 */ });
    }
  }
  document.addEventListener('visibilitychange', onVisibilityChange);

  // 打开节点面板（设置 / 全局样式 / 节点样式）
  // 按钮为切换式：面板已开则关闭，未开则打开（点一次弹、再点一次收）；
  // 切换到另一个面板时先关掉当前这个，避免叠出多个侧栏。
  function openNodePanel() {
    if (sidebarKind === 'node') {
      closeSidebar(false);
      return;
    }
    closeSidebar(true);
    settingsRemount = null; // 丢弃上一个侧栏留下的句柄，再让新侧栏注册
    sidebarKind = 'node';
    sidebarHandle = openSidebar(importCtx());
    syncSidebarLayout(true);
  }

  // 打开「图标 / 贴纸」侧栏（工具栏【图标】按钮触发，对齐参考项目 NodeIconSidebar.vue）
  function openIconPanel() {
    if (sidebarKind === 'icon') {
      closeSidebar(false);
      return;
    }
    closeSidebar(true);
    settingsRemount = null;
    sidebarKind = 'icon';
    sidebarHandle = openIconSidebar(importCtx());
    syncSidebarLayout(true);
  }

  // 打开「大纲」侧栏（工具栏【大纲】按钮触发）。
  // 与节点面板/图标面板一致为切换式：面板已开则关、未开则开。
  function openOutlinePanel() {
    if (sidebarKind === 'outline') {
      closeSidebar(false);
      return;
    }
    closeSidebar(true);
    settingsRemount = null;
    sidebarKind = 'outline';
    sidebarHandle = openOutlineSidebar(importCtx());
    syncSidebarLayout(true);
  }

  // 关闭当前侧栏（若已打开）。switching 为 true 表示「接下来要打开另一个面板」，
  // 此时不还原画布宽度（紧接着会打开新面板并再次收窄），避免宽度来回闪。
  function closeSidebar(switching) {
    if (sidebarHandle && typeof sidebarHandle.close === 'function') {
      sidebarSwitching = !!switching;
      try {
        sidebarHandle.close();
      } catch { /* 忽略 */ } finally {
        sidebarSwitching = false;
      }
    }
    sidebarHandle = null;
    sidebarKind = null;
  }

  function openShortcut() {
    const rows = SHORTCUT_ROWS;
    const dlg = createDialog({
      title: '快捷键速查',
      subtitle: 'Ctrl=⌘，Mac 下同',
      size: 'lg',
    });
    const table = el('div', { class: 'mindmap-shortcut-table' });
    table.appendChild(el('div', { class: 'mindmap-shortcut-row mindmap-shortcut-head' }, [
      el('span', { text: '功能' }), el('span', { text: '快捷键' }),
    ]));
    rows.forEach(([name, keys]) => {
      table.appendChild(el('div', { class: 'mindmap-shortcut-row' }, [
        el('span', { text: name }), el('span', { class: 'mindmap-shortcut-key', text: keys }),
      ]));
    });
    dlg.content.appendChild(table);
    addDialogActions(dlg, [
      el('button', { class: 'btn btn-outline-secondary btn-sm', type: 'button', text: '取消', onclick: dlg.close }),
    ]);
  }

  let exportBusy = false;
  function setExportBusy(b) {
    exportBusy = b;
    if (ctrl.export) ctrl.export.disabled = b;
  }

  // ---------- 字数/节点统计（画布左下角常驻角标） ----------

  let statsEl = null;
  let statsTimer = null;

  function bindStats() {
    if (!mindMap) return;
    statsEl = el('div', { class: 'mindmap-stats', 'aria-label': '字数与节点统计' }, [
      el('span', { class: 'mindmap-stats-item' }, [el('span', { class: 'mindmap-stats-name', text: '字数' }), el('span', { class: 'mindmap-stats-value', text: '0' })]),
      el('span', { class: 'mindmap-stats-item' }, [el('span', { class: 'mindmap-stats-name', text: '节点' }), el('span', { class: 'mindmap-stats-value', text: '0' })]),
    ]);
    canvas.appendChild(statsEl);
    mindMap.on('data_change', updateStats);
    mindMap.on('data_change', syncPainterState);
    mindMap.on('data_change', syncAssociativeLineState);
    // 库的 Painter 插件在点画布空白结束刷模式时派发 painter_end，
    // 但主动调用 endPainter() 不派发事件，故两边都监听：painter_end 复位，
    // painter_start 补齐状态。
    mindMap.on('painter_end', () => setPainterActive(false));
    mindMap.on('painter_start', () => setPainterActive(true));
    updateStats(mindMap.getData());
  }

  // 库在格式刷复制完成后自行结束刷模式且不派发事件，
  // 这里借 data_change 同步按钮激活态，避免按钮停留在「已开启」外观。
  function syncPainterState() {
    if (!painterActive || !mindMap || !mindMap.painter) return;
    if (!mindMap.painter.isInPainter) {
      setPainterActive(false);
    }
  }

  // 同理：关联线创建完成后库自行结束，按钮激活态一并清理。
  function syncAssociativeLineState() {
    if (!mindMap || !mindMap.associativeLine) return;
    if (!mindMap.associativeLine.isCreatingLine && ctrl.associativeLine) {
      ctrl.associativeLine.classList.remove('is-on');
    }
  }

  function updateStats() {
    if (!mindMap) return;
    // 节流 500ms
    if (statsTimer) return;
    statsTimer = setTimeout(() => {
      statsTimer = null;
      if (!statsEl) return;
      const data = mindMap.getData();
      let words = 0;
      let nodes = 0;
      const walk = (node) => {
        if (!node) return;
        nodes++;
        // 节点文本可能是富文本 HTML，来源为本地编辑与导入，不可直接赋给 innerHTML。
        words += plainTextFromHTML(String((node.data && node.data.text) || '')).length;
        (node.children || []).forEach(walk);
      };
      walk(data);
      const vals = statsEl.querySelectorAll('.mindmap-stats-value');
      if (vals[0]) vals[0].textContent = String(words);
      if (vals[1]) vals[1].textContent = String(nodes);
    }, 500);
  }

  // ---------- 节点选中状态驱动按钮禁用 ----------

  // ---------- 节点内容交互（附件/备注/图标/标签） ----------
  //
  // 库在节点上渲染附件、备注、图标、标签角标并派发对应事件，但事件本身不带行为：
  //   node_attachmentClick(node, event, iconEl)
  //   node_note_click(node, event, noteEl)
  //   node_icon_click(node, iconKey, event, iconEl)
  //   node_tag_click(node, tagData, index, el)
  // 不接管的话，点击附件角标、备注角标都没有任何反应，看起来像「插入了但没用」。
  function bindNodeContentEvents() {
    if (!mindMap) return;

    // 点击附件角标：桌面适配层经 Tauri 下载并弹出原生保存框。
    mindMap.on('node_attachmentClick', (node) => {
      const url = node && node.getData ? (node.getData('attachmentUrl') || '') : '';
      if (!url) return;
      if (/^https?:\/\//i.test(url)) {
        openExternal(url);
        return;
      }
      const name = node.getData('attachmentName') || '导图附件';
      void downloadAttachment(url, name);
    });

    // 点击备注角标：弹框展示备注全文（hover 只是浮动提示，点击可明确查看）
    mindMap.on('node_note_click', (node) => {
      const note = node && node.getData ? (node.getData('note') || '') : '';
      if (!note) return;
      const dlg = createDialog({
        title: '备注',
        subtitle: node.getData('text') || '',
        size: 'sm',
      });
      const body = el('div', { class: 'mindmap-note-view', text: note });
      dlg.content.appendChild(body);
      addDialogActions(dlg, [
        el('button', {
          class: 'btn btn-outline-secondary btn-sm', type: 'button',
          text: '关闭', onclick: dlg.close,
        }),
      ]);
    });
  }

  function bindNodeActive() {
    if (!mindMap) return;
    // 库的 node_active 事件签名为 (node, activeNodeList)。
    // 首参 node 是「本次被激活的那个节点」，程序化改动激活列表时（如删除节点后
    // 自动激活相邻节点）会传 null，权威状态是第二参 activeNodeList，
    // 因此按钮禁用态必须以 activeNodeList 为准，不能只看首参。
    mindMap.on('node_active', (node, activeNodeList) => {
      const list = Array.isArray(activeNodeList) ? activeNodeList : [];
      const enabled = list.length > 0;
      // 记录最近选中的节点：优先用首参，退化时取激活列表末项（库以列表末项为
      // 当前节点），删除后落回相邻节点时也能拿到有效节点而非已删除的旧节点。
      const current = node || list[list.length - 1] || null;
      if (current) lastActiveNode = current;
      // 依赖选中节点的操作才置灰：节点组、内容组（图标与贴纸/图片/超链接/备注/
      // 标签/附件/概要/关联线/外框）、编辑组（批量插入/格式刷/移动到）均需节点上下文。
      for (const c of [ctrl.addChild, ctrl.addSibling, ctrl.deleteNode, ctrl.moveUp, ctrl.moveDown,
        ctrl.iconPanel, ctrl.image, ctrl.formula, ctrl.hyperlink, ctrl.note, ctrl.tag, ctrl.attachment,
        ctrl.generalization, ctrl.associativeLine, ctrl.outerFrame,
        ctrl.batchInsert, ctrl.painter, ctrl.moveTo]) {
        if (c) c.disabled = !enabled;
      }
      // 撤销/重做由库的历史栈自行判空，不随节点选中状态变化
      // 视图/辅助/导入导出与节点无关，始终可用
      for (const c of [ctrl.undo, ctrl.redo, ctrl.fit, ctrl.zoomOut, ctrl.zoomIn, ctrl.reset,
        ctrl.search, ctrl.minimap, ctrl.export, ctrl.import, ctrl.fullscreenShow, ctrl.fullscreenEdit,
        ctrl.readonly, ctrl.shortcut, ctrl.icon]) {
        if (c) c.disabled = false;
      }
      // 布局/主题始终可用（无节点时也可切整体布局/主题）
      if (ctrl.layoutSelect) ctrl.layoutSelect.disabled = false;
      if (ctrl.themeSelect) ctrl.themeSelect.disabled = false;
    });
  }

  // ---------- 实例化库 ----------

  // 退出全屏时恢复编辑态；销毁时须解绑，避免离开路由后监听残留叠加。
  function onFullscreenChange() {
    if (!document.fullscreenElement && mindMap) {
      // 退出全屏恢复编辑态
      mindMap.setMode('edit');
      // 容器隐藏时尺寸为 0，此时 resize 会让库测量到零宽高并抛错。
      if (canvas.offsetWidth && canvas.offsetHeight && typeof mindMap.resize === 'function') {
        safeResize();
      }
    }
  }
  document.addEventListener('fullscreenchange', onFullscreenChange);

  // 画布尺寸观察器（窗口/容器尺寸变化时调 resize），销毁时须断开。
  let resizeObserver = null;

  async function init() {
    // UMD 产物导出为 {default: 构造器}，取 default 才是真正的类
    const MindMap = getMindMapCtor();
    if (!MindMap) {
      toastError('思维导图库未加载，请刷新页面重试');
      return;
    }
    // initialData 允许传对象（接口已解析）或 JSON 字符串，统一成对象再交给库
    let doc = null;
    try {
      doc = typeof initialData === 'string' ? JSON.parse(initialData) : initialData;
    } catch {
      doc = null;
    }
    if (!doc || typeof doc !== 'object' || !doc.root) {
      doc = {
        root: { data: { text: '中心主题' }, children: [] },
        layout: 'logicalStructure',
        theme: { template: 'default', config: {} },
      };
    }
    // 库的 data 选项接收的是根节点对象本身（getData(true) 才返回 {root,...} 包装）
    const rootNode = doc.root;
    const layout = doc.layout || 'logicalStructure';
    const themeTemplate = (doc.theme && doc.theme.template) || 'default';
    userThemeConfig = (doc.theme && doc.theme.config) || {};
    // 恢复设置面板快照（随导图保存在 data.config.settings）
    userSettings = (doc.config && doc.config.settings) || {};
    try {
      canvas.style.backgroundColor = '';
      mindMap = new MindMap({
        el: canvas,
        data: rootNode,
        layout,
        theme: themeTemplate,
        // 构造时不透传用户自定义：先渲染出干净的主题模板原值，
        // 再由适配流程叠加用户配置，避免把适配色混进模板基线。
        themeConfig: {},
        readOnly: false,
        fit: false,
        initRootNodePosition: ['center', 'center'],
        // 扩展图标（参考项目 web/src/config/icon.js 的 6 组）：与库内置清单合并，
        // type 命名与内置不同，故不会覆盖内置图标。
        iconList: NODE_ICON_EXT_LIST,
        // 性能模式需在构造时确定（后改无效），优先取导图里保存的设置
        openPerformance: userSettings.openPerformance === undefined
          ? true
          : !!userSettings.openPerformance,
        // 撤销历史栈深度取站点设置 mindmap.max_history_count。
        maxHistoryCount: Number(clientConfig.max_history_count) > 0
          ? Number(clientConfig.max_history_count)
          : undefined,
        // katex 公式字体同源（见 vendor README）
        katexFontPath: opts.katexFontPath || '/vendor/katex/0.16.11/dist/',
        // 超链接跳转：库默认用 SVG <a target="_blank">，浏览器对该属性支持不一致
        // （点击无反应）。这里接管为原生 a 标签点击，走浏览器默认导航，
        // 语义一致（新标签页）且各浏览器可靠，也不易被弹窗拦截器拦。
        customHyperlinkJump: (url) => {
          if (!url) return;
          const a = document.createElement('a');
          a.href = url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          document.body.appendChild(a);
          a.click();
          a.remove();
        },
      });
      bindStats();
      // 构造后即可取到主题模板原值（构造函数内已执行 initTheme 合并模板）
      refreshThemeBase();
      // 恢复实例级配置（外框内边距等）
      if (doc.config) {
        if (doc.config.outerFramePaddingX !== undefined) {
          mindMap.updateConfig({ outerFramePaddingX: doc.config.outerFramePaddingX });
        }
        if (doc.config.outerFramePaddingY !== undefined) {
          mindMap.updateConfig({ outerFramePaddingY: doc.config.outerFramePaddingY });
        }
      }
      // 叠加外观适配（notRender=true，避免二次整树渲染）；随后首次 render 会应用
      syncAppearance(true);
      mindMap.render();
      // 恢复设置面板配置（富文本开关在此内优先处理：决定 RichText 插件与浮动工具条挂载）
      restoreSettings();
      // 库的关联线插件在起点为空时仍会调用 checkOverlapNode（读 .uid 抛错），
      // 初始化时统一打空值保护，覆盖所有触发路径。
      guardAssociativeLineOverlap(mindMap.associativeLine);
      // RichText 插件不静态注册：restoreSettings 按 enableRichTextEdit 设置项
      // 动态 addPlugin/removePlugin，并在挂载插件时创建行内格式条。
      // 数据变更统一标脏：文本编辑结束（库内部 SET_NODE_TEXT）、行内格式、公式等
      // 不经过工具条 exec() 的库命令也走 data_change，必须接到自动保存，
      // 否则双击改文字的内容永远不会落库。程序化恢复（演示退出还原快照）
      // 多触发一次保存无害（数据与服务器一致时外层照常落库）。
      mindMap.on('data_change', () => markDirty());
      bindNodeActive();
      bindNodeContentEvents();
      initOutline(importCtx());
      renderThemeList();
      if (ctrl.layoutSelect) ctrl.layoutSelect.value = layout;
      markSaved();
      // 画布右键菜单（节点右键 + 画布空白右键）
      // 右键不改变库的选中态，用 DOM 元素反查节点实例定位右键目标。
      // 必须用捕获阶段监听：库在节点上会 stopPropagation，冒泡阶段收不到事件。
      //
      // 右键在库里同时是「框选」手势（按住右键拖动画选框）。逻辑如下：
      //   contextmenu 记录右键按下位置与目标节点；
      //   mousemove 移动超过阈值即判定为框选手势，标记 isRightDragging；
      //   mouseup 若未拖动则立即弹出相应位置的菜单；若拖动则不弹（框选由库接管）。
      // 不再使用定时器延迟弹菜单，避免定时器与 mouseup 竞争导致"偶尔可用"。
      const CONTEXT_MENU_DRAG_THRESHOLD = 10; // 与库 select 插件的拖动判定阈值一致
      let rightDownPos = null;
      let rightDownTarget = null;
      let isRightDragging = false;

      const cancelRightDrag = () => {
        rightDownPos = null;
        rightDownTarget = null;
        isRightDragging = false;
      };

      // 右键按下：记录位置与目标节点（捕获阶段，库 stopPropagation 不影响）
      canvas.addEventListener('mousedown', (e) => {
        if (e.button !== 2) return;
        const domNode = e.target.closest && e.target.closest('.smm-node');
        rightDownPos = { x: e.clientX, y: e.clientY };
        rightDownTarget = domNode
          ? (nodeInstanceByDom(mindMap, domNode) || lastActiveNode)
          : null;
        isRightDragging = false;
      }, true);

      // 右键按下后的移动：超过阈值即判定为框选手势，取消菜单
      const onCanvasMouseMove = (e) => {
        if (!rightDownPos || (e.buttons & 2) === 0) return;
        const dx = Math.abs(e.clientX - rightDownPos.x);
        const dy = Math.abs(e.clientY - rightDownPos.y);
        if (dx > CONTEXT_MENU_DRAG_THRESHOLD || dy > CONTEXT_MENU_DRAG_THRESHOLD) {
          isRightDragging = true;
        }
      };
      canvas.addEventListener('mousemove', onCanvasMouseMove, true);

      // 右键释放：若未拖动则立即显示菜单；拖动则不弹（框选手势）。
      // 必须用捕获阶段：库的节点事件在冒泡阶段会 stopPropagation，
      // 冒泡监听收不到 mouseup，右键菜单就完全不弹。
      const onCanvasMouseUp = (e) => {
        if (!(e.button === 2)) return;
        if (!rightDownPos) return;
        if (!isRightDragging) {
          if (rightDownTarget) {
            openNodeMenu(importCtx(), e, rightDownTarget);
          } else {
            openCanvasMenu(importCtx(), e);
          }
        }
        cancelRightDrag();
      };
      canvas.addEventListener('mouseup', onCanvasMouseUp, true);

      // contextmenu：只阻止浏览器原生右键菜单，不立即弹自绘菜单。
      // 自绘菜单在 mouseup 中根据是否拖动决定是否弹出。
      canvas.addEventListener('contextmenu', (e) => {
        e.preventDefault();
      }, true);
      titleInput.addEventListener('change', () => markDirty());
      titleInput.addEventListener('input', () => markDirty());
      // 窗口/容器尺寸变化时调整画布
      resizeObserver = new ResizeObserver(() => {
        if (!mindMap || typeof mindMap.resize !== 'function') return;
        // 容器隐藏时尺寸为 0，此时调用 resize 会让库测量到零宽高并抛错；
        // 隐藏期间无需调整，等重新显示时 ResizeObserver 会再次触发。
        if (!canvas.offsetWidth || !canvas.offsetHeight) return;
        safeResize();
        syncScrollbarWrapSize();
      });
      resizeObserver.observe(canvas);
    } catch (err) {
      toastError(err, '编辑器初始化失败');
    }
  }

  readyPromise = init();

  // ---------- 对外 API ----------

  return {
    container,
    destroy() {
      destroyed = true;
      // 取消待执行的自动保存，避免销毁后仍发请求
      if (autosaveTimer) { clearTimeout(autosaveTimer); autosaveTimer = null; }
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (searchPanel) { searchPanel.remove(); searchPanel = null; }
      if (miniMapBox) { miniMapBox.remove(); miniMapBox = null; }
      if (statsEl) { statsEl.remove(); statsEl = null; }
      if (statsTimer) { clearTimeout(statsTimer); statsTimer = null; }
      // 悬停说明浮层挂在 body 上，不随容器清空，需单独移除避免切导图后残留。
      if (ctrl.outerFrameTipEl) { ctrl.outerFrameTipEl.remove(); ctrl.outerFrameTipEl = null; }
      // 行内格式条挂 body，需随实例销毁
      if (richtextToolbar) { richtextToolbar.destroy(); richtextToolbar = null; }
      // 断开画布尺寸观察器并解绑全屏监听，避免离开路由后残留叠加。
      if (resizeObserver) { resizeObserver.disconnect(); resizeObserver = null; }
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      destroyOutline();
      // 关闭已打开的侧栏：侧栏 ctx 依赖当前实例的 mindMap，实例销毁后侧栏会读到 null 导致面板清空。
      if (sidebarHandle && typeof sidebarHandle.close === 'function') {
        try { sidebarHandle.close(); } catch { /* 忽略 */ }
      }
      sidebarHandle = null;
      sidebarKind = null;
      // 卸载设置面板挂载的滚动条订阅与拖拽导入监听
      if (scrollbarUnsub && mindMap) {
        try { mindMap.off('scrollbar_change', scrollbarUnsub); } catch { /* 忽略 */ }
      }
      scrollbarUnsub = null;
      if (scrollbarEl) { scrollbarEl.remove(); scrollbarEl = null; }
      if (dragListeners && canvas) {
        canvas.removeEventListener('dragover', dragListeners.onOver, true);
        canvas.removeEventListener('dragleave', dragListeners.onLeave, true);
        canvas.removeEventListener('drop', dragListeners.onDrop, true);
        dragListeners = null;
      }
      settingsRemount = null;
      if (mindMap) {
        try { mindMap.destroy(); } catch { /* 忽略 */ }
        mindMap = null;
      }
      clear(container);
      if (typeof onDestroy === 'function') onDestroy();
    },
    ready() { return readyPromise || Promise.resolve(); },
    hasUnsavedChanges() { return dirty; },
    save() { return requestSave().then(() => !lastSaveFailed); },
    markSaved,
    markSaving,
    markSaveFailed,
    markDirty,
    syncAppearance() { syncAppearance(false); },
    setFolderPid(pid) { currentFolderPid = pid; },
    getData() { return collectData(); },
  };
}
