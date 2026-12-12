// sidebar-global.js：全局样式面板（对齐参考项目 BaseStyle.vue 的基础样式项，作用于整张导图）。
// 分组：背景 / 连线 / 根节点连线 / 概要 / 关联线 / 节点连线样式 / 节点内边距 /
//       图片限制 / 图标大小 / 外框内边距 / 节点外边距。
//
// 写入通道分三类：
//  1. themeConfig 顶层键（背景、连线、概要、关联线、内边距、图标大小等）：
//     走 setThemeConfig(merged, false)，同时写 userThemeConfig，否则随后的
//     syncAppearance 会用外观适配色把它覆盖掉。
//  2. mm.updateConfig（外框内边距 outerFramePaddingX/Y）：实例级配置，不在 themeConfig 里。
//  3. themeConfig.second / node 下的 marginX / marginY：层级键，同样走 setThemeConfig。
//
// 说明：lineFlow 连线流动动画本轮不做（与参考项目面板露出范围一致）。

import { el } from '../core/dom.js';
import { toastError } from '../core/messages.js';
import { colorPicker } from './colorPicker.js';
import { select } from './select.js';
import { segmented, slider, svgNode, switchBtn } from './controls.js';
import {
  LINE_WIDTH_LIST, DASHARRAY_LIST, LINE_STYLE_LIST, LINE_RADIUS_LIST,
  ROOT_LINE_KEEP_SAME_LIST, ROOT_LINE_START_POS_LIST,
  BG_REPEAT_LIST, BG_POSITION_LIST, BG_SIZE_LIST,
  FONT_FAMILY_LIST, FONT_SIZE_LIST, RAINBOW_OPTIONS,
} from './styleOptions.js';

// 渲染全局样式面板
export function renderGlobalPanel(host, ctx) {
  const mm = ctx.getMindMap();
  if (!mm) return;
  const tc = mm.themeConfig || {};

  const container = el('div', { class: 'mindmap-style-panel' });

  // ---- 背景 ----
  const bgBody = [];

  // 背景颜色
  const bgColor = colorPicker({
    value: tc.backgroundColor || '#ffffff',
    'aria-label': '画布背景色',
    onChange: (v) => applyTheme({ backgroundColor: v }),
  });
  bgBody.push(row('背景颜色', bgColor.el));

  // 背景图片（dataURL）
  const imgInput = el('input', { type: 'file', accept: 'image/*', style: 'display:none' });
  const imgName = el('span', {
    class: 'mindmap-settings-value',
    text: tc.backgroundImage && tc.backgroundImage !== 'none' ? '已设置' : '未设置',
  });
  const imgBtn = el('button', { class: 'btn btn-outline-secondary btn-sm', type: 'button', text: '选择图片' });
  const imgClear = el('button', { class: 'btn btn-outline-secondary btn-sm', type: 'button', text: '清除' });
  imgBtn.addEventListener('click', () => imgInput.click());
  imgInput.addEventListener('change', () => {
    const f = imgInput.files && imgInput.files[0];
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) { toastError('背景图片超过 5 MiB'); return; }
    const r = new FileReader();
    r.onload = () => {
      applyTheme({ backgroundImage: r.result });
      imgName.textContent = '已设置';
      // 上传背景图后重新渲染面板，启用平铺/位置/大小下拉
      remount(host, ctx);
    };
    r.onerror = () => toastError('读取图片失败');
    r.readAsDataURL(f);
  });
  imgClear.addEventListener('click', () => {
    applyTheme({ backgroundImage: 'none' });
    imgName.textContent = '未设置';
    // 清除背景图后重新渲染面板，禁用平铺/位置/大小下拉
    remount(host, ctx);
  });
  bgBody.push(row('背景图片', imgBtn, imgClear, imgName, imgInput));

  // 平铺 / 位置 / 大小（有背景图才有意义，未设置时禁用）
  const imgSet = () => tc.backgroundImage && tc.backgroundImage !== 'none';
  const repeatSel = select({
    options: BG_REPEAT_LIST,
    value: tc.backgroundRepeat || 'no-repeat',
    'aria-label': '背景平铺',
    onChange: (v) => applyTheme({ backgroundRepeat: v }),
  });
  const posSel = select({
    options: BG_POSITION_LIST,
    value: tc.backgroundPosition || '0% 0%',
    'aria-label': '背景位置',
    onChange: (v) => applyTheme({ backgroundPosition: v }),
  });
  const sizeSel = select({
    options: BG_SIZE_LIST,
    value: tc.backgroundSize || 'auto',
    'aria-label': '背景大小',
    onChange: (v) => applyTheme({ backgroundSize: v }),
  });
  [repeatSel, posSel, sizeSel].forEach((s) => {
    if (!imgSet()) {
      // 禁用 select 按钮（而非 wrapper div）
      const btn = s.el.querySelector('.mindmap-select-btn');
      if (btn) {
        btn.disabled = true;
        // 说明禁用原因，避免用户以为控件坏了
        btn.title = '需先设置背景图片';
        btn.setAttribute('aria-disabled', 'true');
      }
    }
  });
  bgBody.push(row('平铺', repeatSel.el));
  bgBody.push(row('图片位置', posSel.el));
  bgBody.push(row('图片大小', sizeSel.el));
  // 未设置背景图时给出明确说明（平铺/位置/大小此时无意义，故禁用）
  if (!imgSet()) {
    bgBody.push(el('p', {
      class: 'mindmap-style-hint-text',
      text: '设置背景图片后，平铺、位置与大小方可调整。',
    }));
  }

  container.appendChild(section('背景', bgBody));

  // ---- 连线 ----
  const lineBody = [];
  lineBody.push(row('颜色', colorPicker({
    value: tc.lineColor || '#000000',
    'aria-label': '连线颜色',
    onChange: (v) => applyTheme({ lineColor: v }),
  }).el));
  lineBody.push(rowFields(
    labeled('宽度', select({
      options: LINE_WIDTH_LIST.map((n) => ({ name: String(n), value: n })),
      value: tc.lineWidth === undefined ? 1 : tc.lineWidth,
      'aria-label': '连线宽度',
      onChange: (v) => applyTheme({ lineWidth: v }),
    }).el),
    labeled('风格', select({
      options: LINE_STYLE_LIST,
      value: tc.lineStyle || 'curve',
      'aria-label': '连线风格',
      onItemRender: lineStylePreview,
      iconOnly: true,
      onChange: (v) => applyTheme({ lineStyle: v }),
    }).el),
  ));
  lineBody.push(rowFields(
    labeled('虚线', select({
      options: DASHARRAY_LIST,
      value: tc.lineDasharray || 'none',
      'aria-label': '连线虚线',
      onItemRender: dashPreview,
      iconOnly: true,
      onChange: (v) => applyTheme({ lineDasharray: v }),
    }).el),
    labeled('圆角', select({
      options: LINE_RADIUS_LIST.map((n) => ({ name: String(n), value: n })),
      value: tc.lineRadius === undefined ? 5 : tc.lineRadius,
      'aria-label': '连线圆角',
      onChange: (v) => applyTheme({ lineRadius: v }),
    }).el),
  ));
  lineBody.push(rowFields(
    labeled('箭头', toggleSwitch({
      on: tc.showLineMarker !== false,
      label: '显示箭头',
      onChange: (on) => applyTheme({ showLineMarker: on }),
    })),
    labeled('根节点一致', toggleSwitch({
      on: !!tc.rootLineKeepSameInCurve,
      label: '曲线风格下根节点连线与其他节点一致',
      onChange: (on) => applyTheme({ rootLineKeepSameInCurve: on }),
    })),
  ));
  lineBody.push(rowFields(
    labeled('起始位置', segmented({
      options: ROOT_LINE_START_POS_LIST,
      value: !!tc.rootLineStartPositionKeepSameInCurve,
      'aria-label': '根节点连线起始位置',
      onChange: (v) => applyTheme({ rootLineStartPositionKeepSameInCurve: v === true }),
    }).el),
  ));
  // 起始位置的分段控件在竖排标签内需铺满宽度，否则两个选项挤在一起，
  // 且与同组其它下拉控件宽度不一致。
  const startPosSeg = lineBody[lineBody.length - 1].querySelector('.mindmap-segmented');
  if (startPosSeg) startPosSeg.classList.add('is-full-width');  container.appendChild(section('连线', lineBody));

  // ---- 彩虹线条（配色覆盖 lineColor，互斥提示已由库处理）----
  const rainbowBody = [];
  const rainbowSel = select({
    options: RAINBOW_OPTIONS.map((o) => ({ name: o.name, value: o.value })),
    value: rainbowCurValue(),
    'aria-label': '彩虹线条配色',
    onChange: (v) => {
      const cur = mm.opt.rainbowLinesConfig || {};
      if (v === 'close') {
        mm.updateConfig({ rainbowLinesConfig: { ...cur, open: false } });
      } else {
        const opt = RAINBOW_OPTIONS.find((o) => o.value === v);
        mm.updateConfig({
          rainbowLinesConfig: { ...cur, open: true, colorsList: opt ? opt.list : cur.colorsList },
        });
      }
      // 彩虹线条配置变更后需重绘画布
      mm.render();
      ctx.markDirty();
    },
  });
  rainbowBody.push(row('配色方案', rainbowSel.el));
  container.appendChild(section('彩虹线条', rainbowBody));

  function rainbowCurValue() {
    const cfg = mm.opt.rainbowLinesConfig || {};
    if (!cfg.open) return 'close';
    const cur = cfg.colorsList;
    const hit = RAINBOW_OPTIONS.find((o) => o.list && cur && JSON.stringify(o.list) === JSON.stringify(cur));
    return hit ? hit.value : 'close';
  }

  // ---- 概要 ----
  container.appendChild(section('概要', [
    rowFields(
      labeled('线宽', select({
        options: LINE_WIDTH_LIST.map((n) => ({ name: String(n), value: n })),
        value: tc.generalizationLineWidth === undefined ? 1 : tc.generalizationLineWidth,
        'aria-label': '概要线宽',
        onChange: (v) => applyTheme({ generalizationLineWidth: v }),
      }).el),
      labeled('线色', colorPicker({
        value: tc.generalizationLineColor || '#000000',
        'aria-label': '概要线颜色',
        onChange: (v) => applyTheme({ generalizationLineColor: v }),
      }).el),
    ),
  ]));

  // ---- 关联线 ----
  const assocBody = [];
  assocBody.push(rowFields(
    labeled('颜色', colorPicker({
      value: tc.associativeLineColor || 'rgb(51, 51, 51)',
      'aria-label': '关联线颜色',
      onChange: (v) => applyTheme({ associativeLineColor: v }),
    }).el),
    labeled('宽度', select({
      options: LINE_WIDTH_LIST.map((n) => ({ name: String(n), value: n })),
      value: tc.associativeLineWidth === undefined ? 2 : tc.associativeLineWidth,
      'aria-label': '关联线宽度',
      onChange: (v) => applyTheme({ associativeLineWidth: v }),
    }).el),
  ));
  assocBody.push(rowFields(
    labeled('激活宽', select({
      options: LINE_WIDTH_LIST.map((n) => ({ name: String(n), value: n })),
      value: tc.associativeLineActiveWidth === undefined ? 8 : tc.associativeLineActiveWidth,
      'aria-label': '关联线激活宽度',
      onChange: (v) => applyTheme({ associativeLineActiveWidth: v }),
    }).el),
    labeled('激活色', colorPicker({
      value: tc.associativeLineActiveColor || 'rgba(2, 167, 240, 1)',
      'aria-label': '关联线激活颜色',
      onChange: (v) => applyTheme({ associativeLineActiveColor: v }),
    }).el),
  ));
  assocBody.push(row(
    '虚线',
    select({
      options: DASHARRAY_LIST,
      value: tc.associativeLineDasharray || '6,4',
      'aria-label': '关联线虚线',
      onItemRender: dashPreview,
      iconOnly: true,
      onChange: (v) => applyTheme({ associativeLineDasharray: v }),
    }).el,
  ));
  assocBody.push(rowFields(
    labeled('文字字号', select({
      options: FONT_SIZE_LIST.map((n) => ({ name: String(n), value: n })),
      value: tc.associativeLineTextFontSize === undefined ? 14 : tc.associativeLineTextFontSize,
      'aria-label': '关联线文字字号',
      onChange: (v) => applyTheme({ associativeLineTextFontSize: v }),
    }).el),
    labeled('文字颜色', colorPicker({
      value: tc.associativeLineTextColor || 'rgb(51, 51, 51)',
      'aria-label': '关联线文字颜色',
      onChange: (v) => applyTheme({ associativeLineTextColor: v }),
    }).el),
  ));
  assocBody.push(row(
    '文字字体',
    select({
      options: FONT_FAMILY_LIST,
      value: tc.associativeLineTextFontFamily || FONT_FAMILY_LIST[1].value,
      'aria-label': '关联线文字字体',
      onChange: (v) => applyTheme({ associativeLineTextFontFamily: v }),
    }).el,
  ));
  container.appendChild(section('关联线', assocBody));

  // ---- 节点连线样式（nodeUseLineStyle：子节点用横线连接）----
  container.appendChild(section('节点连线样式', [
    row('横线样式', toggleSwitch({
      on: !!tc.nodeUseLineStyle,
      label: '子节点使用横线样式',
      onChange: (on) => applyTheme({ nodeUseLineStyle: on }),
    })),
  ]));

  // ---- 节点内边距 ----
  container.appendChild(section('节点内边距', [
    row('水平', slider({
      min: 0, max: 100, step: 1,
      value: tc.paddingX === undefined ? 15 : tc.paddingX,
      'aria-label': '全局水平内边距',
      onChange: (v) => applyTheme({ paddingX: v }),
    }).el),
    row('垂直', slider({
      min: 0, max: 100, step: 1,
      value: tc.paddingY === undefined ? 5 : tc.paddingY,
      'aria-label': '全局垂直内边距',
      onChange: (v) => applyTheme({ paddingY: v }),
    }).el),
  ]));

  // ---- 图片限制 ----
  container.appendChild(section('图片', [
    rowFields(
      labeled('最大宽', slider({
        min: 0, max: 500, step: 10,
        value: tc.imgMaxWidth === undefined ? 200 : tc.imgMaxWidth,
        'aria-label': '图片最大宽度',
        onChange: (v) => applyTheme({ imgMaxWidth: v }),
      }).el),
      labeled('最大高', slider({
        min: 0, max: 500, step: 10,
        value: tc.imgMaxHeight === undefined ? 100 : tc.imgMaxHeight,
        'aria-label': '图片最大高度',
        onChange: (v) => applyTheme({ imgMaxHeight: v }),
      }).el),
    ),
  ]));

  // ---- 图标大小 ----
  container.appendChild(section('节点图标', [
    row('大小', slider({
      min: 12, max: 40, step: 1,
      value: tc.iconSize === undefined ? 20 : tc.iconSize,
      'aria-label': '节点图标大小',
      onChange: (v) => applyTheme({ iconSize: v }),
    }).el),
  ]));

  // ---- 外框内边距（实例级配置，走 updateConfig）----
  container.appendChild(section('外框内边距', [
    rowFields(
      labeled('水平', slider({
        min: 0, max: 50, step: 1,
        value: mm.getConfig('outerFramePaddingX') || 0,
        'aria-label': '外框水平内边距',
        onChange: (v) => applyOuterFrame('outerFramePaddingX', v),
      }).el),
      labeled('垂直', slider({
        min: 0, max: 50, step: 1,
        value: mm.getConfig('outerFramePaddingY') || 0,
        'aria-label': '外框垂直内边距',
        onChange: (v) => applyOuterFrame('outerFramePaddingY', v),
      }).el),
    ),
  ]));

  // ---- 节点外边距（second / node 两层）----
  const marginTab = { value: 'second' };
  const marginBody = [];
  const marginTabs = segmented({
    options: [{ name: '二级节点', value: 'second' }, { name: '三级及以下', value: 'node' }],
    value: marginTab.value,
    'aria-label': '外边距层级',
    onChange: (v) => {
      marginTab.value = v;
      refreshMarginSliders();
    },
  });
  const marginXSlider = slider({
    min: 0, max: 200, step: 5,
    value: layerCfg(marginTab.value).marginX === undefined ? (marginTab.value === 'second' ? 100 : 50) : layerCfg(marginTab.value).marginX,
    'aria-label': '水平外边距',
    onChange: (v) => applyMargin('marginX', v),
  });
  const marginYSlider = slider({
    min: 0, max: 200, step: 5,
    value: layerCfg(marginTab.value).marginY === undefined ? (marginTab.value === 'second' ? 40 : 0) : layerCfg(marginTab.value).marginY,
    'aria-label': '垂直外边距',
    onChange: (v) => applyMargin('marginY', v),
  });
  marginBody.push(row('层级', marginTabs.el));
  marginBody.push(row('水平', marginXSlider.el));
  marginBody.push(row('垂直', marginYSlider.el));
  container.appendChild(section('节点外边距', marginBody));

  // 层级配置取值：themeConfig.second / themeConfig.node 不存在时退到空对象
  function layerCfg(layer) {
    return tc[layer] || {};
  }

  // 切换 margin 层级时刷新两个滑块的值
  function refreshMarginSliders() {
    const cfg = layerCfg(marginTab.value);
    const x = cfg.marginX === undefined ? (marginTab.value === 'second' ? 100 : 50) : cfg.marginX;
    const y = cfg.marginY === undefined ? (marginTab.value === 'second' ? 40 : 0) : cfg.marginY;
    marginXSlider.setValue(x);
    marginYSlider.setValue(y);
  }

  // 层级键写入：合并进对应层后一次 setThemeConfig
  function applyMargin(type, value) {
    const layer = marginTab.value;
    // 每次重新读取最新 themeConfig，避免闭包快照导致适配色被写入 userThemeConfig
    const currentTc = mm.themeConfig || {};
    const base = { ...(currentTc[layer] || {}) };
    base[type] = value;
    applyTheme({ [layer]: base });
  }

  // 外框内边距：实例级配置，改完主动重渲染
  function applyOuterFrame(prop, value) {
    mm.updateConfig({ [prop]: value });
    mm.render();
    ctx.markDirty();
  }

  // 重渲染当前面板（控件可见性/可用性随值变化时用，如背景图上传后启用平铺等下拉）
  function remount(host, ctx) {
    while (host.firstChild) host.removeChild(host.firstChild);
    renderGlobalPanel(host, ctx);
  }

  // 主题配置写入：合并全量 themeConfig，同时登记 userThemeConfig 防止被外观适配色覆盖
  function applyTheme(patch) {    // 每次重新读取最新 themeConfig，避免闭包快照导致连续改动互相覆盖
    const currentTc = mm.themeConfig || {};
    const merged = { ...currentTc, ...patch };
    // 层级对象整包替换（margin 走的是整层 patch）
    if (typeof ctx.setUserThemeConfig === 'function') ctx.setUserThemeConfig(patch);
    mm.setThemeConfig(merged, false);
    ctx.markDirty();
    if (typeof ctx.syncAppearance === 'function') ctx.syncAppearance();
  }

  host.appendChild(container);
}

// ---------- 本文件私有的小组件 ----------

// 分组卡片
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

// 一行放多个「标签 + 控件」字段
function rowFields(...items) {
  const wrap = el('div', { class: 'mindmap-settings-row' });
  items.forEach((c) => { if (c) wrap.appendChild(c); });
  return wrap;
}

// 带标签的字段
function labeled(text, control) {
  if (!control) return null;
  return el('label', { class: 'mindmap-style-field' }, [
    el('span', { class: 'mindmap-style-field-label', text }),
    control,
  ]);
}

// 开关（布尔项）
function toggleSwitch(opts) {
  return switchBtn({ label: opts.label, on: opts.on, onChange: opts.onChange });
}

// 连线风格预览（straight / curve / direct，三条小路径示意父子连线）
function lineStylePreview(opt) {
  const paths = {
    straight: [
      'M 4 20 L 18 20 L 18 8 L 32 8',
      'M 4 20 L 18 20 L 18 24 L 32 24',
    ],
    curve: [
      'M 4 20 L 18 20 A 12 -12 0 0 1 30 8',
      'M 4 20 L 18 20 A 12 12 0 0 0 30 24',
    ],
    direct: [
      'M 4 20 L 18 20 L 30 8',
      'M 4 20 L 18 20 L 30 24',
    ],
  };
  const list = paths[opt.value] || paths.curve;
  return svgNode({
    viewBox: '0 0 36 32',
    children: list.map((d) => ({ tag: 'path', attrs: { d, fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5' } })),
  });
}

// 虚线预览
function dashPreview(opt) {
  const attrs = {
    x1: '4', y1: '13', x2: '56', y2: '13',
    stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round',
  };
  if (opt.value !== 'none') attrs['stroke-dasharray'] = opt.value;
  return svgNode({ viewBox: '0 0 60 26', children: [{ tag: 'line', attrs }] });
}
