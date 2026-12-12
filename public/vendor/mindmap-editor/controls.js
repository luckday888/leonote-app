// controls.js：节点/全局样式面板复用的轻量控件（分段按钮组、滑块、SVG 预览下拉）。
// 不引入框架，全部基于 core/dom.js 的 el 工具自绘。

import { el } from '../core/dom.js';

// 分段按钮组：options:[{name, value}]，当前值高亮，点击回调。
export function segmented(opts) {
  const { options = [], value, 'aria-label': ariaLabel, onChange } = opts;
  const wrap = el('div', { class: 'mindmap-segmented', role: 'radiogroup', 'aria-label': ariaLabel });
  options.forEach((o) => {
    const b = el('button', {
      type: 'button',
      class: 'mindmap-segmented-btn' + (String(o.value) === String(value) ? ' is-on' : ''),
      role: 'radio',
      'aria-checked': String(o.value) === String(value) ? 'true' : 'false',
      text: o.name,
    });
    b.addEventListener('click', () => {
      wrap.querySelectorAll('.mindmap-segmented-btn').forEach((x) => {
        const on = x === b;
        x.classList.toggle('is-on', on);
        x.setAttribute('aria-checked', on ? 'true' : 'false');
      });
      onChange && onChange(o.value);
    });
    wrap.appendChild(b);
  });
  return { el: wrap };
}

// 滑块：min/max/step/value，右侧显示当前值，input 时实时、change 时提交。
export function slider(opts) {
  const { min = 0, max = 100, step = 1, value = 0, 'aria-label': ariaLabel, onInput, onChange, suffix = '' } = opts;
  const cur = el('span', { class: 'mindmap-slider-value', text: String(value) + suffix });
  const input = el('input', {
    class: 'mindmap-slider',
    type: 'range', min: String(min), max: String(max), step: String(step),
    value: String(value), 'aria-label': ariaLabel,
  });
  input.addEventListener('input', () => {
    cur.textContent = input.value + suffix;
    if (onInput) onInput(Number(input.value));
  });
  input.addEventListener('change', () => {
    if (onChange) onChange(Number(input.value));
  });
  const wrap = el('div', { class: 'mindmap-slider-row' }, [input, cur]);
  return {
    el: wrap,
    input,
    setValue: (v) => { input.value = String(v); cur.textContent = String(v) + suffix; },
  };
}

// 滑动开关：轨道 + 滑块 + 开/关文本。
// 保留 aria-pressed（既有测试断言依赖）并补 role=switch / aria-checked。
export function switchBtn(opts) {
  const { label, on = false, onChange } = opts || {};
  const btn = el('button', {
    class: 'mindmap-switch' + (on ? ' is-on' : ''),
    type: 'button',
    role: 'switch',
    'aria-label': label,
    'aria-checked': on ? 'true' : 'false',
    'aria-pressed': on ? 'true' : 'false',
  }, [
    el('span', { class: 'mindmap-switch-track' }, [el('span', { class: 'mindmap-switch-thumb' })]),
    el('span', { class: 'mindmap-switch-text', text: on ? '开' : '关' }),
  ]);
  btn.addEventListener('click', () => {
    const next = btn.getAttribute('aria-pressed') !== 'true';
    btn.classList.toggle('is-on', next);
    btn.setAttribute('aria-pressed', next ? 'true' : 'false');
    btn.setAttribute('aria-checked', next ? 'true' : 'false');
    btn.querySelector('.mindmap-switch-text').textContent = next ? '开' : '关';
    if (onChange) onChange(next);
  });
  return btn;
}

// 创建 SVG 元素（用于形状/线型预览）
export function svgNode(o) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'mindmap-opt-preview');
  svg.setAttribute('width', '60');
  svg.setAttribute('height', '26');
  svg.setAttribute('viewBox', o.viewBox || '0 0 60 26');
  o.children.forEach((c) => {
    const node = document.createElementNS(NS, c.tag);
    Object.keys(c.attrs || {}).forEach((k) => node.setAttribute(k, c.attrs[k]));
    if (c.text) node.textContent = c.text;
    svg.appendChild(node);
  });
  return svg;
}