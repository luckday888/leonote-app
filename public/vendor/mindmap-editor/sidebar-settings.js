// sidebar-settings.js：思维导图「设置」面板（渲染行为开关 + 交互配置）。
// 背景颜色 / 背景图片 / 平铺 / 位置 / 大小等背景类功能已迁入「全局样式」面板
//（sidebar-global.js），本文件只保留与渲染、交互相关的配置。
//
// 配置项对齐参考项目 Setting.vue（排除本期不做的富文本、水印、AI），分四组：
//   渲染：文本实时渲染、彩虹线条、性能模式
//   交互：自由拖拽、键盘输入自动进入编辑、鼠标滚轮行为、滚轮缩放方向、拖拽文件导入
//   显示：一直显示展开按钮、显示滚动条、连线样式继承祖先
//   布局：新建节点行为、图片文字间距、文本内容间距
//
// 持久化：所有配置写入导图数据的 data.config.settings（随导图保存），
// 由 index.js 的 collectData() 采集、init() 恢复。实际生效逻辑集中在
// index.js 的 applySetting，本文件只负责渲染控件与回写取值。

import { el } from '../core/dom.js';
import { select } from './select.js';
import { slider, switchBtn } from './controls.js';
import { confirmDialog } from './dialog.js';

// 需要持久化到 data.config.settings 的键
export const SETTINGS_KEYS = [
  'openRealtimeRenderOnNodeTextEdit',
  'rainbowLines',
  'openPerformance',
  'enableFreeDrag',
  'enableRichTextEdit',
  'enableAutoEnterTextEditWhenKeydown',
  'mousewheelAction',
  'mousewheelZoomActionReverse',
  'enableDragImport',
  'alwaysShowExpandBtn',
  'isShowScrollbar',
  'enableInheritAncestorLineStyle',
  'createNewNodeBehavior',
  'imgTextMargin',
  'textContentMargin',
];

// 面板默认值表：快照（data.config.settings）里没有的键用这里的值。
// init 时 restoreSettings 会把这些默认值写进库实例，保证面板显示与实际生效一致。
export const DEFAULT_SETTINGS = {
  openRealtimeRenderOnNodeTextEdit: true,
  rainbowLines: true,
  openPerformance: false,
  enableFreeDrag: true,
  enableRichTextEdit: true,
  enableAutoEnterTextEditWhenKeydown: true,
  mousewheelAction: 'zoom',
  mousewheelZoomActionReverse: true,
  enableDragImport: false,
  alwaysShowExpandBtn: true,
  isShowScrollbar: true,
  enableInheritAncestorLineStyle: true,
  createNewNodeBehavior: 'default',
  imgTextMargin: 5,
  textContentMargin: 2,
};

// 滚轮行为选项
const MOUSEWHEEL_OPTIONS = [
  { name: '缩放画布', value: 'zoom' },
  { name: '上下移动画布', value: 'move' },
];

// 滚轮缩放方向选项（仅缩放模式显示）
const MOUSEWHEEL_ZOOM_REVERSE_OPTIONS = [
  { name: '向前滚动缩小 / 向后滚动放大', value: false },
  { name: '向前滚动放大 / 向后滚动缩小', value: true },
];

// 新建节点行为选项
const CREATE_NODE_OPTIONS = [
  { name: '默认（插入后激活并进入编辑）', value: 'default' },
  { name: '不激活', value: 'notActive' },
  { name: '仅激活不进入编辑', value: 'activeOnly' },
];

// 渲染设置面板内容到给定容器。
// ctx 需提供：getMindMap()、markDirty()、getSettings()、setSetting(key, value)、
//             applySetting(key, value)、remountSettings()
export function renderSettingsPanel(host, ctx) {
  const mm = ctx.getMindMap();
  if (!mm) return;

  const snap = () => (typeof ctx.getSettings === 'function' ? ctx.getSettings() : {}) || {};
  // 读取当前值：优先快照，其次默认值表，最后库实例 opt（保证未保存过的导图展示真实生效值）
  const read = (key, fallback) => {
    const v = snap()[key];
    if (v !== undefined && v !== null) return v;
    // 快照没有时优先用默认值表（与 restoreSettings 写进库实例的值一致）
    if (Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, key)) {
      return DEFAULT_SETTINGS[key];
    }
    // 默认值表也没有时回落到库实例当前生效值
    const mmNow = (ctx.getMindMap && ctx.getMindMap()) || null;
    const opt = (mmNow && mmNow.opt) || {};
    if (key === 'rainbowLines') {
      const rc = opt.rainbowLinesConfig;
      if (rc && rc.open !== undefined) return !!rc.open;
      return fallback;
    }
    if (opt[key] !== undefined) return opt[key];
    return fallback;
  };
  const write = (key, value) => {
    // applySetting 内部已写快照并标记脏，没有它时退化为只存快照
    if (typeof ctx.applySetting === 'function') ctx.applySetting(key, value);
    else if (typeof ctx.setSetting === 'function') ctx.setSetting(key, value);
  };

  const container = el('div', { class: 'mindmap-style-panel' });

  // ---- 渲染 ----
  container.appendChild(section('渲染', [
    toggleRow('文本实时渲染', read('openRealtimeRenderOnNodeTextEdit', true), (v) => write('openRealtimeRenderOnNodeTextEdit', v)),
    toggleRow('彩虹线条', read('rainbowLines', true), (v) => write('rainbowLines', v)),
    withHint(
      toggleRow('性能模式', read('openPerformance', false), (v) => write('openPerformance', v)),
      '仅渲染视口附近的节点，节点较多时降低卡顿'
    ),
  ]));

  // ---- 交互 ----
  container.appendChild(section('交互', [
    withHint(
      toggleRow('自由拖拽节点', read('enableFreeDrag', true), (v) => write('enableFreeDrag', v)),
      '把节点拖到画布空白处可脱离树形布局'
    ),
    withHint(
      richTextToggleRow(ctx, read, write),
      '开启后双击节点进入富文本编辑器，可设置加粗、下划线等内联格式；关闭后仅保留纯文本编辑'
    ),
    withHint(
      toggleRow('按键自动进入编辑', read('enableAutoEnterTextEditWhenKeydown', true), (v) => write('enableAutoEnterTextEditWhenKeydown', v)),
      '选中节点后直接敲字符键即进入文本编辑，无需按 F2 或双击'
    ),
    selectRow('鼠标滚轮行为', MOUSEWHEEL_OPTIONS, read('mousewheelAction', 'zoom'), (v) => write('mousewheelAction', v)),
    // 仅缩放模式才有方向可选项
    read('mousewheelAction', 'zoom') === 'zoom'
      ? selectRow('滚轮缩放方向', MOUSEWHEEL_ZOOM_REVERSE_OPTIONS, read('mousewheelZoomActionReverse', true), (v) => write('mousewheelZoomActionReverse', v))
      : null,
    toggleRow('拖拽文件导入导图', read('enableDragImport', false), (v) => write('enableDragImport', v)),
  ]));

  // ---- 显示 ----
  container.appendChild(section('显示', [
    withHint(
      toggleRow('一直显示展开按钮', read('alwaysShowExpandBtn', true), (v) => write('alwaysShowExpandBtn', v)),
      '折叠的子节点也常驻显示展开按钮'
    ),
    withHint(
      toggleRow('显示滚动条', read('isShowScrollbar', true), (v) => write('isShowScrollbar', v)),
      '内容超出画布时可拖动滚动条平移视图'
    ),
    withHint(
      toggleRow('连线样式继承祖先', read('enableInheritAncestorLineStyle', true), (v) => write('enableInheritAncestorLineStyle', v)),
      '子节点未单独设置连线样式时，沿用父节点的连线颜色与线型'
    ),
  ]));

  // ---- 布局 ----
  container.appendChild(section('布局', [
    selectRow('新建节点行为', CREATE_NODE_OPTIONS, read('createNewNodeBehavior', 'default'), (v) => write('createNewNodeBehavior', v)),
    withHint(
      sliderRow('图片文字间距', { min: 0, max: 30, step: 1 }, read('imgTextMargin', 5), (v) => write('imgTextMargin', Number(v))),
      '节点同时有图片和文字时生效'
    ),
    withHint(
      sliderRow('文本内容间距', { min: 0, max: 30, step: 1 }, read('textContentMargin', 2), (v) => write('textContentMargin', Number(v))),
      '节点带标签、图标、备注等内容时生效'
    ),
  ]));

  host.appendChild(container);
  return container;
}

// 分组卡片：标题 + 内容
function section(title, children) {
  const wrap = el('section', { class: 'mindmap-settings-section' });
  wrap.appendChild(el('div', { class: 'mindmap-settings-section-label', text: title }));
  const list = el('div', { class: 'mindmap-settings-section-body' });
  children.forEach((c) => { if (c) list.appendChild(c); });
  wrap.appendChild(list);
  return wrap;
}

// 一行：左标签（可带说明）+ 右控件
// 说明文字用于解释「什么条件下才有效果」，避免用户在简单导图上误以为控件失效。
function row(label, ...controls) {
  const wrap = el('div', { class: 'mindmap-settings-row' });
  const labelBox = el('div', { class: 'mindmap-settings-label-box' }, [
    el('span', { class: 'mindmap-settings-label', text: label }),
  ]);
  wrap.appendChild(labelBox);
  const ctl = el('div', { class: 'mindmap-settings-control' });
  controls.forEach((c) => { if (c) ctl.appendChild(c); });
  wrap.appendChild(ctl);
  return wrap;
}

// 给某行追加说明：说明文字收进标签右侧的 ? 图标，悬停时浮层展示。
// 浮层挂 body + fixed 定位：侧栏内容区是 overflow-y:auto，浮层放内部会被裁切。
function withHint(rowEl, hint) {
  if (!rowEl || !hint) return rowEl;
  const box = rowEl.querySelector('.mindmap-settings-label-box');
  if (!box) return rowEl;

  const pop = el('div', { class: 'mindmap-hint-pop', role: 'tooltip', text: hint });
  document.body.appendChild(pop);

  const icon = el('button', {
    class: 'mindmap-hint-icon',
    type: 'button',
    'aria-label': '说明：' + hint,
  }, [el('i', { class: 'bi bi-question-circle' })]);

  function place() {
    const r = icon.getBoundingClientRect();
    pop.style.left = Math.min(r.left, window.innerWidth - pop.offsetWidth - 8) + 'px';
    // 下方空间不足时显示在图标上方
    const below = r.bottom + 6;
    pop.style.top = (below + pop.offsetHeight <= window.innerHeight - 8
      ? below
      : Math.max(r.top - pop.offsetHeight - 6, 4)) + 'px';
  }
  function show() {
    pop.classList.add('is-show');
    place();
  }
  function hide() {
    pop.classList.remove('is-show');
  }
  icon.addEventListener('mouseenter', show);
  icon.addEventListener('mouseleave', hide);
  icon.addEventListener('focus', show);
  icon.addEventListener('blur', hide);

  box.appendChild(icon);
  // 浮层随行一起被移除，避免侧栏重渲染后残留在 body 上。
  // 用 MutationObserver 而非废弃的 DOMNodeRemovedFromDocument 事件。
  const observer = new MutationObserver(() => {
    if (!document.body.contains(box)) {
      pop.remove();
      observer.disconnect();
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  return rowEl;
}

// 开关按钮行（滑动开关，实现见 controls.switchBtn）
function toggleRow(label, on, onToggle) {
  return row(label, switchBtn({ label, on, onChange: onToggle }));
}

// 富文本编辑开关行：对齐原项目 Setting.vue，切换前弹确认框；
// 取消则回滚开关视觉态（remount 面板让其恢复实际生效值），不写设置。
function richTextToggleRow(ctx, read, write) {
  const label = '富文本编辑';
  const btn = switchBtn({
    label,
    on: read('enableRichTextEdit', true),
    onChange: (next) => {
      const message = '该操作会清空所有历史修改记录，并且修改思维导图数据，是否继续？';
      const title = next ? '是否切换为富文本模式？' : '是否切换为非富文本模式？';
      confirmDialog({ title, message, confirmText: '确定', cancelText: '取消' }).then((ok) => {
        if (ok) {
          write('enableRichTextEdit', next);
        } else if (typeof ctx.remountSettings === 'function') {
          // 回滚：重建面板，开关恢复为当前实际生效值
          ctx.remountSettings();
        }
      });
    },
  });
  return row(label, btn);
}

// 下拉选择行
function selectRow(label, options, value, onChange) {
  const sel = select({ options, value, 'aria-label': label, onChange });
  return row(label, sel.el);
}

// 滑块行（拖动结束才提交，避免频繁整树重绘）
function sliderRow(label, conf, value, onChange) {
  const s = slider({
    min: conf.min,
    max: conf.max,
    step: conf.step,
    value: Number(value) || 0,
    'aria-label': label,
    onChange: (v) => onChange(v),
  });
  // 当前值由 slider 组件自带展示（拖动实时更新，change 时提交）
  return row(label, s.el);
}
