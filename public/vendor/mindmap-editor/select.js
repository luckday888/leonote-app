// select.js：自绘下拉选择组件（替代原生 select，用于需要内嵌 SVG 预览的选项）。
// 原生 <option> 无法承载 SVG（形状、线型预览），故用按钮 + 弹出列表实现。
// 支持 options:[{ name, value, node? }]，node 为自定义渲染的选项内容（如 SVG）。

import { el, icon } from '../core/dom.js';

// 创建下拉；opts：{ options, value, 'aria-label', onChange(v), onItemRender(item), iconOnly }
// 返回 { el }。onItemRender 可选，返回自定义节点用于选项列表展示。
// iconOnly=true 时（用于形状、线型等纯图形选项）只显示预览图，不显示中文名称；
// 名称仍写入 title 与 aria-label，保证悬停提示与无障碍可读。
export function select(opts) {
  const { options = [], value, onChange, iconOnly = false } = opts || {};
  let current = value;
  let open = false;

  const btn = el('button', {
    class: 'mindmap-select-btn' + (iconOnly ? ' is-icon-only' : ''),
    type: 'button',
    'aria-label': opts['aria-label'] || '选择',
    'aria-haspopup': 'listbox',
    'aria-expanded': 'false',
  });
  const btnLabel = el('span', { class: 'mindmap-select-btn-label' });
  const btnPreview = el('span', { class: 'mindmap-select-btn-preview', hidden: !iconOnly });
  const btnIcon = icon('caret-down-fill', 'mindmap-select-btn-caret');
  btn.appendChild(btnPreview);
  btn.appendChild(btnLabel);
  btn.appendChild(btnIcon);

  const listbox = el('div', {
    class: 'mindmap-select-pop' + (iconOnly ? ' is-icon-only' : ''),
    role: 'listbox', hidden: true,
  });

  function findOption(v) {
    return options.find((o) => String(o.value) === String(v));
  }

  function renderBtnLabel() {
    const cur = findOption(current);
    if (iconOnly) {
      // 图形模式：按钮上只放当前项的预览图，文字进 title/aria-label
      btnLabel.textContent = '';
      btnLabel.hidden = true;
      btnPreview.hidden = false;
      while (btnPreview.firstChild) btnPreview.removeChild(btnPreview.firstChild);
      const node = cur && opts.onItemRender ? opts.onItemRender(cur) : null;
      if (node) btnPreview.appendChild(node);
      btn.title = cur ? cur.name : '';
      btn.setAttribute('aria-label', (opts['aria-label'] || '选择') + (cur ? '：' + cur.name : ''));
    } else {
      btnLabel.hidden = false;
      btnLabel.textContent = cur ? cur.name : '';
    }
  }

  function renderOptions() {
    while (listbox.firstChild) listbox.removeChild(listbox.firstChild);
    options.forEach((o) => {
      const item = el('button', {
        type: 'button',
        class: 'mindmap-select-item' + (String(o.value) === String(current) ? ' is-on' : ''),
        role: 'option',
        'aria-selected': String(o.value) === String(current) ? 'true' : 'false',
        'aria-label': o.name,
        title: o.name,
      });
      // 自定义渲染（带 SVG 预览）：图形模式下只显示预览，名称走 title/aria-label；
      // 普通模式保留「预览 + 文字」，便于识别。
      if (opts.onItemRender) {
        const custom = opts.onItemRender(o);
        if (custom) item.appendChild(custom);
      }
      if (!iconOnly) item.appendChild(document.createTextNode(o.name));
      item.addEventListener('click', () => {
        current = o.value;
        renderBtnLabel();
        renderOptions();
        close();
        onChange && onChange(o.value);
      });
      listbox.appendChild(item);
    });
  }

  function toggle() {
    open = !open;
    listbox.hidden = !open;
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) correctPopPosition();
  }

  // 弹层位置修正：避免被侧栏 overflow 裁切
  function correctPopPosition() {
    const sbContent = wrapper.closest('.mindmap-sidebar-content');
    if (!sbContent) return;
    const sc = sbContent.getBoundingClientRect();
    const br = btn.getBoundingClientRect();
    const pr = listbox.getBoundingClientRect();

    // 垂直方向：若下方空间不足，向上展开
    const spaceBelow = sc.bottom - br.bottom;
    const spaceAbove = br.top - sc.top;
    if (spaceBelow < pr.height && spaceAbove > spaceBelow) {
      listbox.style.bottom = '100%';
      listbox.style.top = 'auto';
    } else {
      listbox.style.top = '100%';
      listbox.style.bottom = 'auto';
    }

    // 水平方向：若右侧超出，向左夹紧
    const wantRight = Math.min(br.right, sc.right - 4);
    const leftOnWrapper = wantRight - pr.width - wrapper.getBoundingClientRect().left;
    listbox.style.left = leftOnWrapper + 'px';
    listbox.style.right = 'auto';

    // 夹紧左边界
    const pr2 = listbox.getBoundingClientRect();
    if (pr2.left < sc.left) {
      listbox.style.left = (sc.left - wrapper.getBoundingClientRect().left + 4) + 'px';
    }
  }
  function close() {
    if (!open) return;
    open = false;
    listbox.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
  }
  btn.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });

  const wrapper = el('div', { class: 'mindmap-select' }, [btn, listbox]);

  // 捕获阶段监听：触发按钮 stopPropagation，冒泡阶段收不到外部点击
  const onDocumentClick = (e) => {
    if (open && !wrapper.contains(e.target)) close();
  };
  document.addEventListener('click', onDocumentClick, true);
  // 焦点移出同样关闭（Tab 键等无点击场景）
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

  listbox.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
      btn.focus();
    }
  }, true);

  renderBtnLabel();
  renderOptions();

  return {
    el: wrapper,
    getValue: () => current,
    setValue: (v) => { current = v; renderBtnLabel(); renderOptions(); },
  };
}