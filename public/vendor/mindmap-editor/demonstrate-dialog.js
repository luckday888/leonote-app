// demonstrate-dialog.js：演示模式选择弹框（替代浏览器原生 window.confirm）。
// 进入演示前让用户在「填空模式 / 普通演示」两种模式间选择，复用 mindmap-dialog 设计体系。
//
// 返回 Promise<boolean>：true=开启填空模式（带下划线文本按回车依次揭示），
// false=普通演示；× / Esc / 取消均按普通演示处理（不阻断进入演示）。
//
// 可访问性：选项用 radiogroup/radio 语义，支持方向键与 Tab 切换、Enter 确认；
// 主按钮与选项均有可见焦点环；动效尊重 prefers-reduced-motion。

import { el } from '../core/dom.js';
import { createDialog, addDialogActions } from './dialog.js';

// 两个模式选项；default 决定初始高亮与默认按钮语义。
const MODES = [
  {
    value: true,
    icon: 'bi-ui-checks-grid',
    title: '填空模式',
    desc: '隐藏带下划线的内容，按回车依次揭示，适合课堂提问与记忆演练。',
    badge: '互动',
  },
  {
    value: false,
    icon: 'bi-easel',
    title: '普通演示',
    desc: '完整展示全部节点，按方向键或点击画布逐页浏览，适合常规讲解。',
    badge: '常用',
  },
];

// 打开演示模式选择弹框，resolve 用户选择的模式（true=填空）。
export function openDemonstrateModeDialog() {
  return new Promise((resolve) => {
    const dlg = createDialog({
      title: '选择演示模式',
      subtitle: '进入后可随时按 Esc 退出演示',
      size: 'sm',
    });

    let chosen = false; // 默认普通演示
    const optionEls = [];

    const group = el('div', {
      class: 'mindmap-demo-mode-group', role: 'radiogroup',
      'aria-label': '演示模式',
    });

    MODES.forEach((mode) => {
      const card = el('button', {
        class: 'mindmap-demo-mode-card',
        type: 'button',
        role: 'radio',
        'aria-checked': String(mode.value === chosen),
        'data-value': String(mode.value),
      }, [
        el('span', { class: 'mindmap-demo-mode-icon' }, [el('i', { class: mode.icon })]),
        el('span', { class: 'mindmap-demo-mode-text' }, [
          el('span', { class: 'mindmap-demo-mode-head' }, [
            el('span', { class: 'mindmap-demo-mode-title', text: mode.title }),
            el('span', { class: 'mindmap-demo-mode-badge', text: mode.badge }),
          ]),
          el('span', { class: 'mindmap-demo-mode-desc', text: mode.desc }),
        ]),
        el('span', { class: 'mindmap-demo-mode-radio', 'aria-hidden': 'true' }),
      ]);

      const select = () => {
        chosen = mode.value;
        optionEls.forEach((o) => {
          o.classList.toggle('is-selected', o === card);
          o.setAttribute('aria-checked', String(o === card));
        });
      };
      card.addEventListener('click', select);
      // 双击卡片直接确认该模式，减少一次按钮点击
      card.addEventListener('dblclick', () => { select(); finish(mode.value); });
      optionEls.push(card);
      group.appendChild(card);
    });

    // 初始选中普通演示
    optionEls[1].classList.add('is-selected');
    optionEls[1].setAttribute('aria-checked', 'true');

    // 键盘：radiogroup 内上下/左右方向键移动选择
    group.addEventListener('keydown', (e) => {
      if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      e.preventDefault();
      const idx = optionEls.findIndex((o) => o.classList.contains('is-selected'));
      const next = (idx + (e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : MODES.length - 1)) % MODES.length;
      optionEls[next].click();
      optionEls[next].focus();
    });

    dlg.content.appendChild(group);

    let settled = false;
    const finish = (withBlank) => {
      if (settled) return;
      settled = true;
      dlg.close();
      resolve(withBlank);
    };

    addDialogActions(dlg, [
      el('button', {
        class: 'btn btn-outline-secondary btn-sm', type: 'button',
        text: '取消', onclick: () => finish(false),
      }),
      el('button', {
        class: 'btn btn-primary btn-sm', type: 'button',
        text: '开始演示', onclick: () => finish(chosen),
      }),
    ]);

    // 默认焦点落在当前选中卡片，键盘用户可直接 Enter 开始
    requestAnimationFrame(() => optionEls[1].focus());
  });
}
