// appearance.js：思维导图画布外观适配。
// 把选中主题的原色按站点深浅色外观做明暗调整（保留品牌色相），并合并用户
// 显式改过的主题配置。只覆写画布底色/连线/各层填充与边框，保留主题品牌色。

import { readCssVar } from './helpers.js';

// 外观适配表（底色/连线/悬停框直接取固定值，不走主题原色）
export const APPEARANCE_ADAPT = {
  light: {
    backgroundColor: '#ffffff',
    lineColor: '#94a3b8',
    lineColorArrow: '#64748b',
    hoverRectColor: '#2563eb',
  },
  dark: {
    backgroundColor: '#0f172a',
    lineColor: '#334155',
    lineColorArrow: '#94a3b8',
    hoverRectColor: '#3b82f6',
  },
};

// ---------- 颜色工具：把主题原色按站点外观做明暗调整，保留品牌色相 ----------

function parseColor(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  let m = /^#([0-9a-f]{3})$/i.exec(s);
  if (m) {
    const h = m[1];
    return [
      parseInt(h[0] + h[0], 16),
      parseInt(h[1] + h[1], 16),
      parseInt(h[2] + h[2], 16),
    ];
  }
  m = /^#([0-9a-f]{6})$/i.exec(s);
  if (m) {
    const h = m[1];
    return [
      parseInt(h.slice(0, 2), 16),
      parseInt(h.slice(2, 4), 16),
      parseInt(h.slice(4, 6), 16),
    ];
  }
  m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(s);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  return null;
}

function toHex(rgb) {
  return '#' + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v)))
    .toString(16).padStart(2, '0')).join('');
}

function luminance(rgb) {
  return (rgb[0] * 299 + rgb[1] * 587 + rgb[2] * 114) / 1000;
}

// 站点深色外观下把浅色主题的填充压暗；浅色外观下把深色主题的填充提亮。
// 保持色相，只调亮度，避免丢掉主题品牌色。
function adaptFill(themeColor, dark) {
  if (!themeColor || themeColor === 'transparent' || themeColor === 'none') {
    return themeColor;
  }
  const rgb = parseColor(themeColor);
  if (!rgb) return themeColor;
  const lum = luminance(rgb);
  if (dark) {
    // 浅色主题在深色站点上：压暗到与深色画布协调
    if (lum > 200) return toHex(rgb.map((v) => v * 0.32));
    if (lum > 120) return toHex(rgb.map((v) => v * 0.55));
    return themeColor;
  }
  // 深色主题在浅色站点上：提亮
  if (lum < 60) return toHex(rgb.map((v) => v + (255 - v) * 0.72));
  if (lum < 130) return toHex(rgb.map((v) => v + (255 - v) * 0.45));
  return themeColor;
}

// 文字色：填充被压暗/提亮后，按对比度决定是否改用站点文字色
function adaptText(themeColor, fillColor, dark) {
  const text = readCssVar('--text') || (dark ? '#e2e8f0' : '#1e293b');
  const fg = parseColor(themeColor);
  const bg = parseColor(fillColor);
  if (!fg) return text;
  if (!bg) return themeColor;
  const lumOf = (rgb) => {
    const norm = rgb.map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * norm[0] + 0.7152 * norm[1] + 0.0722 * norm[2];
  };
  const l1 = lumOf(fg);
  const l2 = lumOf(bg);
  const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  if (ratio >= 3) return themeColor;
  return text;
}

function adaptBorder(themeColor, dark) {
  if (!themeColor || themeColor === 'transparent' || themeColor === 'none') {
    return dark ? '#475569' : '#cbd5e1';
  }
  const rgb = parseColor(themeColor);
  if (!rgb) return themeColor;
  const lum = luminance(rgb);
  if (dark && lum > 110) return toHex(rgb.map((v) => v * 0.5));
  if (!dark && lum < 120) return toHex(rgb.map((v) => v + (255 - v) * 0.45));
  return themeColor;
}

// 画布底色：跟随主题自身的底色，并按站点深浅色外观做明暗调整。
// 与节点填充同一套规则（adaptFill），保证深色站点下浅色主题不会刺眼、
// 浅色站点下深色主题不会糊成一片；主题未定义底色时返回 null 交由调用方回退。
function adaptBackground(themeColor, dark) {
  if (!themeColor || themeColor === 'transparent' || themeColor === 'none') {
    return null;
  }
  const rgb = parseColor(themeColor);
  if (!rgb) return null;
  const lum = luminance(rgb);
  if (dark) {
    // 浅色主题底色在深色站点上：压暗
    if (lum > 200) return toHex(rgb.map((v) => v * 0.32));
    if (lum > 120) return toHex(rgb.map((v) => v * 0.55));
    return themeColor;
  }
  // 深色主题底色在浅色站点上：提亮
  if (lum < 60) return toHex(rgb.map((v) => v + (255 - v) * 0.72));
  if (lum < 130) return toHex(rgb.map((v) => v + (255 - v) * 0.45));
  return themeColor;
}

// 合并外观适配表 + 主题模板原色适配 + 用户显式配置（优先级最高）
export function buildAdaptConfig(dark, userConfig, themeConfig) {
  const adapt = APPEARANCE_ADAPT[dark ? 'dark' : 'light'];
  const src = themeConfig || {};
  const merged = {
    // 画布底色跟随主题：主题模板自身定义了底色（各主题深浅不一），
    // 只在主题未定义时才回退到站点外观底色。
    backgroundColor: adaptBackground(src.backgroundColor, dark) || adapt.backgroundColor,
    lineColor: adapt.lineColor,
    lineColorArrow: adapt.lineColorArrow,
    hoverRectColor: adapt.hoverRectColor,
  };
  // 各层 fillColor / borderColor 基于主题原色适配，保留品牌色相
  ['root', 'second', 'node', 'generalization'].forEach((layer) => {
    const layerCfg = src[layer] || {};
    const fill = adaptFill(layerCfg.fillColor, dark);
    const out = {};
    if (fill !== undefined) out.fillColor = fill;
    const border = adaptBorder(layerCfg.borderColor, dark);
    if (border !== undefined) out.borderColor = border;
    const color = adaptText(layerCfg.color, fill, dark);
    if (color) out.color = color;
    merged[layer] = out;
  });
  // 用户显式改过的样式优先级最高：覆盖适配结果
  if (userConfig) {
    Object.keys(userConfig).forEach((k) => {
      if (userConfig[k] && typeof userConfig[k] === 'object' && !Array.isArray(userConfig[k])) {
        merged[k] = { ...(merged[k] || {}), ...userConfig[k] };
      } else {
        merged[k] = userConfig[k];
      }
    });
  }
  return merged;
}
