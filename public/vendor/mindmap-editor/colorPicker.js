// colorPicker.js：自研颜色选择器（替换原生 input[type=color] 的不可美化弹窗）。
// 结构：触发色块（swatch）+ 弹出面板（预设色板 / RGB 数值输入 / Hex 与实时预览）。
// 用途：节点样式与全局样式的所有取色项统一走本组件，保证视觉一致、可美化、可键盘操作。

import { el, icon } from '../core/dom.js';

// 预设色板（取参考项目 colorList 前两行 + 灰阶 + 透明）
const PRESET_COLORS = [
  '#4D4D4D', '#999999', '#FFFFFF', '#F44E3B', '#FE9200', '#FCDC00',
  '#DBDF00', '#A4DD00', '#68CCCA', '#73D8FF', '#AEA1FF', '#FDA1FF',
  '#333333', '#808080', '#cccccc', '#D33115', '#E27300', '#FCC400',
  '#B0BC00', '#68BC00', '#16A5A5', '#009CE0', '#7B64FF', '#FA28FF',
  '#000000', '#666666', '#B3B3B3', '#9F0500', '#C45100', '#FB9E00',
  '#808900', '#194D33', '#0C797D', '#0062B1', '#653294', 'transparent',
];

// hex <-> rgb
function hexToRgb(hex) {
  if (hex === 'transparent') return { r: 0, g: 0, b: 0 };
  const s = hex.replace('#', '');
  if (s.length === 3) {
    return { r: parseInt(s[0] + s[0], 16), g: parseInt(s[1] + s[1], 16), b: parseInt(s[2] + s[2], 16) };
  }
  return { r: parseInt(s.slice(0, 2), 16), g: parseInt(s.slice(2, 4), 16), b: parseInt(s.slice(4, 6), 16) };
}
function rgbToHex(r, g, b) {
  const c = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return '#' + c(r) + c(g) + c(b);
}
function clampByte(v) {
  const n = parseInt(v, 10);
  if (Number.isNaN(n)) return 0;
  return Math.max(0, Math.min(255, n));
}
function normalize(v) {
  if (v === 'transparent' || v === 'none') return 'transparent';
  if (typeof v === 'string' && /^#([0-9a-f]{3})$/i.test(v)) {
    const s = v.slice(1);
    return '#' + s.split('').map((c) => c + c).join('').toLowerCase();
  }
  if (typeof v === 'string' && /^#([0-9a-f]{6})$/i.test(v)) return v.toLowerCase();
  if (typeof v === 'string' && /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.test(v)) {
    return rgbToHex(parseInt(RegExp.$1), parseInt(RegExp.$2), parseInt(RegExp.$3));
  }
  return '#000000';
}

// 创建颜色选择器；opts：{ value, 'aria-label', onInput(v), onChange(v) }
// 返回 { el } 包装元素。
export function colorPicker(opts) {
  const { value = '#000000', onInput, onChange } = opts || {};
  let hex = normalize(value);
  let open = false;

  // 触发色块
  const swatch = el('button', {
    class: 'mindmap-color-swatch',
    type: 'button',
    'aria-label': opts['aria-label'] || '选择颜色',
    'aria-haspopup': 'dialog',
    'aria-expanded': 'false',
  });
  const fill = el('span', { class: 'mindmap-color-swatch-fill', style: 'background:' + hex });
  const arrow = icon('caret-down-fill', 'mindmap-color-swatch-caret');
  swatch.appendChild(fill);
  swatch.appendChild(arrow);

  // 弹出面板
  const pop = el('div', { class: 'mindmap-color-pop', role: 'dialog', 'aria-label': '颜色选择', hidden: true });

  // 预设色板
  const gridContainer = el('div', { class: 'mindmap-color-grid' });
  PRESET_COLORS.forEach((c) => {
    const cell = el('button', {
      type: 'button',
      class: 'mindmap-color-cell' + (c.toLowerCase() === hex ? ' is-on' : ''),
      'aria-label': '颜色 ' + (c === 'transparent' ? '透明' : c),
      style: c === 'transparent' ? '' : 'background:' + c,
    });
    if (c === 'transparent') {
      cell.appendChild(el('span', { class: 'mindmap-color-cell-transparent', text: '无' }));
    }
    cell.addEventListener('click', () => { hex = c; sync(); emit(true); close(); });
    gridContainer.appendChild(cell);
  });
  pop.appendChild(gridContainer);

  // RGB 输入 + Hex 预览
  const rgb0 = hexToRgb(hex);
  const rInp = el('input', { class: 'mindmap-color-rgb', type: 'number', min: '0', max: '255', step: '1', value: String(rgb0.r), 'aria-label': '红 R' });
  const gInp = el('input', { class: 'mindmap-color-rgb', type: 'number', min: '0', max: '255', step: '1', value: String(rgb0.g), 'aria-label': '绿 G' });
  const bInp = el('input', { class: 'mindmap-color-rgb', type: 'number', min: '0', max: '255', step: '1', value: String(rgb0.b), 'aria-label': '蓝 B' });

  const preview = el('span', { class: 'mindmap-color-preview', style: 'background:' + hex });
  const hexText = el('span', { class: 'mindmap-color-hex', text: hex });

  const rgbRow = el('div', { class: 'mindmap-color-rgb-row' }, [
    el('label', { class: 'mindmap-color-rgb-label' }, ['R', rInp]),
    el('label', { class: 'mindmap-color-rgb-label' }, ['G', gInp]),
    el('label', { class: 'mindmap-color-rgb-label' }, ['B', bInp]),
  ]);
  const hexRow = el('div', { class: 'mindmap-color-hex-row' }, [preview, hexText]);
  pop.appendChild(rgbRow);
  pop.appendChild(hexRow);

  function sync() {
    const { r, g, b } = hexToRgb(hex);
    fill.style.background = hex;
    preview.style.background = hex;
    hexText.textContent = hex;
    rInp.value = String(r);
    gInp.value = String(g);
    bInp.value = String(b);
    gridContainer.querySelectorAll('.mindmap-color-cell').forEach((cell) => {
      const cellColor = cell.getAttribute('aria-label').replace('颜色 ', '').toLowerCase();
      const currentColor = (hex === 'transparent' ? '透明' : hex).toLowerCase();
      cell.classList.toggle('is-on', cellColor === currentColor);
    });
  }
  function emit(commit) {
    if (commit) onChange && onChange(hex);
    else onInput && onInput(hex);
  }

  [rInp, gInp, bInp].forEach((inp) => {
    inp.addEventListener('input', () => {
      hex = rgbToHex(clampByte(rInp.value), clampByte(gInp.value), clampByte(bInp.value));
      fill.style.background = hex;
      preview.style.background = hex;
      hexText.textContent = hex;
      emit(false);
    });
    // 添加 change 事件监听，失焦时触发 onChange
    inp.addEventListener('change', () => {
      hex = rgbToHex(clampByte(rInp.value), clampByte(gInp.value), clampByte(bInp.value));
      fill.style.background = hex;
      preview.style.background = hex;
      hexText.textContent = hex;
      emit(true);
    });
  });

  function toggle() {
    open = !open;
    pop.hidden = !open;
    swatch.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      correctPopPosition();
      rInp.focus();
    }
  }

  // 弹层默认锚定触发色块右缘向下展开。若色块靠右导致弹层超出侧栏内容区，
  // 则向左夹紧，避免被 .mindmap-sidebar 的 overflow:hidden 裁切。
  // 注意：wrapper（.mindmap-color-picker）可能被 field 撑满宽，不能以其右缘为锚，
  // 必须用 swatch 自身的右缘作为基准。
  function correctPopPosition() {
    const sbContent = wrapper.closest('.mindmap-sidebar-content');
    if (!sbContent) return;
    const sc = sbContent.getBoundingClientRect();
    const sr = swatch.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    // 期望弹层右缘对齐 swatch 右缘；但不得超出内容区右边界
    const wantRight = Math.min(sr.right, sc.right - 4);
    const leftOnWrapper = wantRight - pr.width - wrapper.getBoundingClientRect().left;
    pop.style.left = leftOnWrapper + 'px';
    pop.style.right = 'auto';
    // 夹紧左边界：弹层不得超出内容区左缘
    const pr2 = pop.getBoundingClientRect();
    if (pr2.left < sc.left) {
      pop.style.left = (sc.left - wrapper.getBoundingClientRect().left + 4) + 'px';
    }
  }
  function close() {
    if (!open) return;
    open = false;
    pop.hidden = true;
    swatch.setAttribute('aria-expanded', 'false');
  }
  swatch.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });

  const wrapper = el('div', { class: 'mindmap-color-picker' }, [swatch, pop]);

  // 外部点击关闭。用捕获阶段：各触发按钮都 stopPropagation，
  // 冒泡阶段收不到，会导致「点开另一个控件时上一个弹层不消失」。
  const onDocumentClick = (e) => {
    if (open && !wrapper.contains(e.target)) close();
  };
  document.addEventListener('click', onDocumentClick, true);
  // 焦点移出同样关闭（键盘 Tab、程序化 focus 等不伴随点击的场景）
  const onFocusIn = (e) => {
    if (open && !wrapper.contains(e.target)) close();
  };
  document.addEventListener('focusin', onFocusIn, true);

  // 监听 wrapper 被移除时自动清理文档监听器
  const observer = new MutationObserver(() => {
    if (!document.body.contains(wrapper)) {
      document.removeEventListener('click', onDocumentClick, true);
      document.removeEventListener('focusin', onFocusIn, true);
      observer.disconnect();
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });

  // Esc 关闭（捕获阶段，阻止冒泡到侧栏）
  pop.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
      swatch.focus();
    }
  }, true);

  return {
    el: wrapper,
    getValue: () => hex,
    setValue: (v) => { hex = normalize(v); sync(); },
  };
}