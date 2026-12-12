// sidebar-style.js：节点样式面板（对齐参考项目 Style.vue 的全部节点级样式项）。
// 分组：文字 / 边框 / 背景 / 形状 / 线条 / 节点内边距 / 图片布局 / 标签布局 / 清除样式。
//
// 单属性改动走 SET_NODE_STYLE；渐变方向需要同时写 startDir 与 endDir，
// 走 SET_NODE_STYLES 一次入历史栈，保证撤销粒度是「一次操作」。
//
// 读取一律用 node.getStyle(key, false)：它按「节点自身自定义 → 层级主题 → 最外层主题」
// 回落，拿到用户当前实际看到的值；node.getData(key) 只看节点自身，多数键为空。

import { el } from '../core/dom.js';
import { colorPicker } from './colorPicker.js';
import { select } from './select.js';
import { segmented, slider, svgNode, switchBtn } from './controls.js';
import {
  FONT_FAMILY_LIST, FONT_SIZE_LIST, LINE_WIDTH_LIST, DASHARRAY_LIST,
  BORDER_RADIUS_LIST, SHAPE_LIST, SHAPE_PATH_MAP, ALIGN_LIST,
  TEXT_DECORATION_LIST, GRADIENT_DIR_LIST, IMG_PLACEMENT_LIST, TAG_PLACEMENT_LIST,
} from './styleOptions.js';

// 取当前激活节点（优先 ctx 缓存的 lastActiveNode，回退到库激活列表）
function activeNode(ctx) {
  if (ctx.getActiveNode) return ctx.getActiveNode();
  const mm = ctx.getMindMap && ctx.getMindMap();
  if (!mm) return null;
  const list = mm.renderer && mm.renderer.activeNodeList;
  return list && list.length > 0 ? list[0] : null;
}

// 读取节点当前生效样式（带层级主题回落）
function styleOf(node, key) {
  if (!node) return '';
  const v = typeof node.getStyle === 'function' ? node.getStyle(key, false) : node.getData(key);
  return v === undefined || v === null ? '' : v;
}

// 取样式值，空值回退默认
function pick(node, key, fallback) {
  const v = styleOf(node, key);
  return v === '' ? fallback : v;
}

// 渲染节点样式面板
export function renderStylePanel(host, ctx) {
  const node = activeNode(ctx);
  if (!node) {
    host.appendChild(el('p', { class: 'text-muted', text: '请先选中一个节点' }));
    return;
  }
  const mm = ctx.getMindMap();
  if (!mm) {
    host.appendChild(el('p', { class: 'text-muted', text: '请先选中一个节点' }));
    return;
  }

  const container = el('div', { class: 'mindmap-style-panel' });

  // ---- 文字 ----
  const textBody = [];
  textBody.push(rowFields(
    labeled('字体', select({
      options: FONT_FAMILY_LIST,
      value: pick(node, 'fontFamily', FONT_FAMILY_LIST[0].value),
      'aria-label': '字体',
      onChange: (v) => apply(ctx, node, 'fontFamily', v),
    }).el),
    labeled('字号', select({
      options: FONT_SIZE_LIST.map((n) => ({ name: String(n), value: n })),
      value: pick(node, 'fontSize', 14),
      'aria-label': '字号',
      onChange: (v) => apply(ctx, node, 'fontSize', v),
    }).el),
    labeled('对齐', select({
      options: ALIGN_LIST,
      value: pick(node, 'textAlign', 'left'),
      'aria-label': '文本对齐',
      onChange: (v) => apply(ctx, node, 'textAlign', v),
    }).el),
  ));

  textBody.push(row(
    '颜色',
    colorPicker({
      value: pick(node, 'color', '#000000'),
      'aria-label': '文字颜色',
      onChange: (v) => apply(ctx, node, 'color', v),
    }).el,
    fmtBtn('加粗', 'B', styleOf(node, 'fontWeight') === 'bold',
      (on) => apply(ctx, node, 'fontWeight', on ? 'bold' : 'normal')),
    fmtBtn('斜体', 'I', styleOf(node, 'fontStyle') === 'italic',
      (on) => apply(ctx, node, 'fontStyle', on ? 'italic' : 'normal')),
  ));

  textBody.push(row(
    '装饰',
    segmented({
      options: TEXT_DECORATION_LIST,
      value: pick(node, 'textDecoration', 'none'),
      'aria-label': '文字装饰',
      onChange: (v) => apply(ctx, node, 'textDecoration', v),
    }).el,
  ));

  container.appendChild(section('文字', textBody));

  // ---- 边框 ----
  const borderBody = [];
  borderBody.push(rowFields(
    labeled('颜色', colorPicker({
      value: pick(node, 'borderColor', '#000000'),
      'aria-label': '边框颜色',
      onChange: (v) => apply(ctx, node, 'borderColor', v),
    }).el),
    labeled('宽度', select({
      options: LINE_WIDTH_LIST.map((n) => ({ name: String(n), value: n })),
      value: pick(node, 'borderWidth', 1),
      'aria-label': '边框宽度',
      onChange: (v) => apply(ctx, node, 'borderWidth', v),
    }).el),
  ));

  borderBody.push(rowFields(
    labeled('样式', select({
      options: DASHARRAY_LIST,
      value: pick(node, 'borderDasharray', 'none'),
      'aria-label': '边框样式',
      onItemRender: dashPreview,
      iconOnly: true,
      onChange: (v) => apply(ctx, node, 'borderDasharray', v),
    }).el),
    // 圆角只有矩形形状有效
    styleOf(node, 'shape') === 'rectangle'
      ? labeled('圆角', select({
          options: BORDER_RADIUS_LIST.map((n) => ({ name: String(n), value: n })),
          value: pick(node, 'borderRadius', 5),
          'aria-label': '圆角',
          onChange: (v) => apply(ctx, node, 'borderRadius', v),
        }).el)
      : null,
  ));

  container.appendChild(section('边框', borderBody));

  // ---- 背景 ----
  const gradientOn = !!styleOf(node, 'gradientStyle');
  const bgBody = [];
  if (gradientOn) {
    bgBody.push(rowFields(
      labeled('起始色', colorPicker({
        value: pick(node, 'startColor', '#549688'),
        'aria-label': '渐变起始色',
        onChange: (v) => apply(ctx, node, 'startColor', v),
      }).el),
      labeled('结束色', colorPicker({
        value: pick(node, 'endColor', '#ffffff'),
        'aria-label': '渐变结束色',
        onChange: (v) => apply(ctx, node, 'endColor', v),
      }).el),
    ));
    // 渐变方向在库里是 startDir / endDir 两个向量键，必须一次写入
    const curDir = GRADIENT_DIR_LIST.find((d) => {
      const sd = styleOf(node, 'startDir');
      const ed = styleOf(node, 'endDir');
      return Array.isArray(sd) && Array.isArray(ed)
        && String(sd) === String(d.start) && String(ed) === String(d.end);
    });
    bgBody.push(rowFields(
      labeled('方向', select({
        options: GRADIENT_DIR_LIST,
        value: curDir ? curDir.value : GRADIENT_DIR_LIST[0].value,
        'aria-label': '渐变方向',
        onChange: (v) => {
          const d = GRADIENT_DIR_LIST.find((x) => String(x.value) === String(v));
          if (!d) return;
          applyMany(ctx, node, { startDir: d.start.slice(), endDir: d.end.slice() });
        },
      }).el),
    ));
  } else {
    bgBody.push(row(
      '填充色',
      colorPicker({
        value: pick(node, 'fillColor', '#ffffff'),
        'aria-label': '填充色',
        onChange: (v) => apply(ctx, node, 'fillColor', v),
      }).el,
    ));
  }
  bgBody.push(row(
    '渐变',
    toggleBtn('渐变背景', gradientOn, (on) => {
      apply(ctx, node, 'gradientStyle', on);
      remount(host, ctx);
    }),
  ));
  container.appendChild(section('背景', bgBody));

  // ---- 形状 ----
  container.appendChild(section('形状', [
    row(
      '形状',
      select({
        options: SHAPE_LIST,
        value: pick(node, 'shape', 'rectangle'),
        'aria-label': '节点形状',
        onItemRender: (o) => shapePreview(o.value),
        iconOnly: true,
        onChange: (v) => {
          apply(ctx, node, 'shape', v);
          // 形状变了，圆角行的可见性也跟着变
          remount(host, ctx);
        },
      }).el,
    ),
  ]));

  // ---- 线条（选中节点指向父节点的连线）----
  const lineBody = [];
  lineBody.push(rowFields(
    labeled('颜色', colorPicker({
      value: pick(node, 'lineColor', '#000000'),
      'aria-label': '线条颜色',
      onChange: (v) => apply(ctx, node, 'lineColor', v),
    }).el),
    labeled('宽度', select({
      options: LINE_WIDTH_LIST.map((n) => ({ name: String(n), value: n })),
      value: pick(node, 'lineWidth', 2),
      'aria-label': '线条宽度',
      onChange: (v) => apply(ctx, node, 'lineWidth', v),
    }).el),
  ));
  lineBody.push(rowFields(
    labeled('样式', select({
      options: DASHARRAY_LIST,
      value: pick(node, 'lineDasharray', 'none'),
      'aria-label': '线条样式',
      onItemRender: dashPreview,
      iconOnly: true,
      onChange: (v) => apply(ctx, node, 'lineDasharray', v),
    }).el),
    labeled('箭头', select({
      options: [{ name: '起点', value: 'start' }, { name: '终点', value: 'end' }],
      value: pick(node, 'lineMarkerDir', 'end'),
      'aria-label': '箭头方向',
      onChange: (v) => apply(ctx, node, 'lineMarkerDir', v),
    }).el),
  ));
  container.appendChild(section('线条', lineBody));

  // ---- 节点内边距 ----
  container.appendChild(section('内边距', [
    row(
      '水平',
      slider({
        min: 0, max: 50, step: 1,
        value: Number(pick(node, 'paddingX', 15)) || 0,
        'aria-label': '水平内边距',
        onChange: (v) => apply(ctx, node, 'paddingX', v),
      }).el,
    ),
    row(
      '垂直',
      slider({
        min: 0, max: 50, step: 1,
        value: Number(pick(node, 'paddingY', 5)) || 0,
        'aria-label': '垂直内边距',
        onChange: (v) => apply(ctx, node, 'paddingY', v),
      }).el,
    ),
  ]));

  // ---- 图片布局 ----
  container.appendChild(section('图片布局', [
    row(
      '布局',
      segmented({
        options: IMG_PLACEMENT_LIST,
        value: pick(node, 'imgPlacement', 'top'),
        'aria-label': '图片布局',
        onChange: (v) => apply(ctx, node, 'imgPlacement', v),
      }).el,
    ),
  ]));

  // ---- 标签布局 ----
  container.appendChild(section('标签布局', [
    row(
      '布局',
      segmented({
        options: TAG_PLACEMENT_LIST,
        value: pick(node, 'tagPlacement', 'right'),
        'aria-label': '标签布局',
        onChange: (v) => apply(ctx, node, 'tagPlacement', v),
      }).el,
    ),
  ]));

  container.appendChild(clearStyles(ctx, node, host));

  host.appendChild(container);
}

// 单属性改动（一次入历史栈）
function apply(ctx, node, prop, value) {
  const mm = ctx.getMindMap();
  if (!mm) return;
  mm.execCommand('SET_NODE_STYLE', node, prop, value);
  ctx.markDirty();
}

// 多属性一次改动（一次入历史栈）
function applyMany(ctx, node, patch) {
  const mm = ctx.getMindMap();
  if (!mm) return;
  mm.execCommand('SET_NODE_STYLES', node, patch);
  ctx.markDirty();
}

// 重渲染当前面板（控件可见性随值变化时用）
function remount(host, ctx) {
  while (host.firstChild) host.removeChild(host.firstChild);
  renderStylePanel(host, ctx);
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

// 一行：左标签 + 右控件
function row(label, ...controls) {
  const wrap = el('div', { class: 'mindmap-settings-row' });
  wrap.appendChild(el('span', { class: 'mindmap-settings-label', text: label }));
  const ctl = el('div', { class: 'mindmap-settings-control' });
  controls.forEach((c) => { if (c) ctl.appendChild(c); });
  wrap.appendChild(ctl);
  return wrap;
}

// 一行放多个「标签 + 控件」小字段（紧凑排布）
function rowFields(...items) {
  const wrap = el('div', { class: 'mindmap-settings-row' });
  items.forEach((c) => { if (c) wrap.appendChild(c); });
  return wrap;
}

// 带标签的字段（标签在控件上方的小字）
function labeled(text, control) {
  if (!control) return null;
  return el('label', { class: 'mindmap-style-field' }, [
    el('span', { class: 'mindmap-style-field-label', text }),
    control,
  ]);
}

// 加粗 / 斜体切换按钮
function fmtBtn(title, text, pressed, onToggle) {
  let state = !!pressed;
  const btn = el('button', {
    class: 'mindmap-fmt-btn' + (state ? ' is-on' : ''),
    type: 'button',
    title,
    'aria-label': title,
    'aria-pressed': state ? 'true' : 'false',
    text,
  });
  btn.addEventListener('click', () => {
    state = !state;
    btn.classList.toggle('is-on', state);
    btn.setAttribute('aria-pressed', state ? 'true' : 'false');
    onToggle(state);
  });
  return btn;
}

// 开关按钮（渐变等布尔项）
function toggleBtn(label, on, onToggle) {
  return switchBtn({ label, on, onChange: onToggle });
}

// 形状选项预览
function shapePreview(shape) {
  const d = SHAPE_PATH_MAP[shape];
  if (!d) return null;
  return svgNode({
    viewBox: '0 0 60 24',
    children: [{ tag: 'path', attrs: { d, fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5' } }],
  });
}

// 虚线选项预览（一条带 dasharray 的横线）
function dashPreview(opt) {
  const attrs = {
    x1: '4', y1: '13', x2: '56', y2: '13',
    stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round',
  };
  if (opt.value !== 'none') attrs['stroke-dasharray'] = opt.value;
  return svgNode({ viewBox: '0 0 60 26', children: [{ tag: 'line', attrs }] });
}

// 清除样式
function clearStyles(ctx, node, host) {
  const mm = ctx.getMindMap();
  const wrap = el('div', { class: 'mindmap-style-clear' });
  const btnCur = el('button', { class: 'btn btn-outline-secondary btn-sm', type: 'button', text: '清除当前节点样式' });
  btnCur.addEventListener('click', () => {
    mm.execCommand('REMOVE_CUSTOM_STYLES', node);
    ctx.markDirty();
    remount(host, ctx);
  });
  const btnAll = el('button', { class: 'btn btn-outline-secondary btn-sm', type: 'button', text: '清除全部节点样式' });
  btnAll.addEventListener('click', () => {
    mm.execCommand('REMOVE_ALL_NODE_CUSTOM_STYLES');
    ctx.markDirty();
    remount(host, ctx);
  });
  wrap.appendChild(el('div', { class: 'mindmap-settings-section-label', text: '清除样式' }));
  wrap.appendChild(btnCur);
  wrap.appendChild(btnAll);
  return wrap;
}
