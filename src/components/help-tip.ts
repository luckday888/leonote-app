// 字段说明提示：label 右侧的 ? 图标，悬停或键盘聚焦时显示说明气泡
// 说明文字从 label 下方的灰色段落收敛为图标提示，保持设置行紧凑

import { el } from '../core/dom';
import { icon } from './icons';

/**
 * 生成一个 ? 提示图标，附带说明气泡。
 * 悬停与 focus 均可见，气泡通过 aria-label 同步给读屏。
 */
export function helpTip(text: string): HTMLElement {
  const wrap = el('span', { class: 'help-tip', tabindex: '0', role: 'note', 'aria-label': text });
  wrap.appendChild(icon('help', 13));
  const bubble = el('span', { class: 'help-tip-bubble', role: 'tooltip' }, text);
  wrap.appendChild(bubble);
  return wrap;
}
