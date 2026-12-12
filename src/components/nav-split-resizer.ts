// 横向分隔条：拖拽调整上下两个分区的高度，宽度写入容器 CSS 变量
// 与 pane-resizer（竖向、分栏宽度）配套，用于同一栏内的纵向分区

import { storageGet, storageSet } from '../core/storage';

export interface NavSplitResizerOptions {
  /** 上方分区的最小高度 */
  min: number;
  /** 上方分区的默认高度；缺省时读取容器当前的 CSS 变量值 */
  def?: number;
  /** 高度写入的 CSS 变量名 */
  cssVar: string;
  /** 高度写入的容器 */
  container: HTMLElement;
  /** 上方分区的动态上限：随容器可用高度变化 */
  maxOf(containerHeight: number): number;
  storageKey: string;
  ariaLabel: string;
}

export interface NavSplitResizer {
  /** 当前生效高度 */
  get(): number;
  destroy(): void;
}

/** 将横向分隔条绑定到上下分区的分界 */
export function attachNavSplitResizer(
  separator: HTMLElement,
  options: NavSplitResizerOptions,
): NavSplitResizer {
  const container = options.container;
  separator.tabIndex = 0;
  separator.setAttribute('role', 'separator');
  separator.setAttribute('aria-orientation', 'horizontal');
  separator.setAttribute('aria-label', options.ariaLabel);
  separator.setAttribute('aria-valuemin', String(options.min));

  const maxHeight = (): number =>
    Math.max(options.min, options.maxOf(container.clientHeight || window.innerHeight));
  const bounded = (value: number): number => Math.min(Math.max(value, options.min), maxHeight());

  let height = bounded(readHeight(options));

  const apply = (next: number): void => {
    height = bounded(next);
    container.style.setProperty(options.cssVar, `${height}px`);
    separator.setAttribute('aria-valuenow', String(height));
    separator.setAttribute('aria-valuemax', String(maxHeight()));
  };
  apply(height);

  let dragging = false;
  let startY = 0;
  let startHeight = height;

  const onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    dragging = true;
    startY = event.clientY;
    startHeight = height;
    separator.classList.add('is-dragging');
    document.body.classList.add('is-pane-resizing');
    separator.setPointerCapture(event.pointerId);
    event.preventDefault();
  };
  const onPointerMove = (event: PointerEvent): void => {
    if (!dragging) return;
    apply(startHeight + event.clientY - startY);
  };
  const onPointerUp = (event: PointerEvent): void => {
    if (!dragging) return;
    dragging = false;
    separator.classList.remove('is-dragging');
    document.body.classList.remove('is-pane-resizing');
    if (separator.hasPointerCapture(event.pointerId)) {
      separator.releasePointerCapture(event.pointerId);
    }
    storageSet(options.storageKey, String(height));
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    let target: number | null = null;
    if (event.key === 'ArrowUp') target = height - (event.shiftKey ? 48 : 16);
    if (event.key === 'ArrowDown') target = height + (event.shiftKey ? 48 : 16);
    if (event.key === 'Home') target = options.min;
    if (event.key === 'End') target = maxHeight();
    if (target === null) return;
    event.preventDefault();
    apply(target);
    storageSet(options.storageKey, String(height));
  };

  separator.addEventListener('pointerdown', onPointerDown);
  separator.addEventListener('pointermove', onPointerMove);
  separator.addEventListener('pointerup', onPointerUp);
  separator.addEventListener('pointercancel', onPointerUp);
  separator.addEventListener('keydown', onKeyDown);

  return {
    get: () => height,
    destroy: () => {
      separator.removeEventListener('pointerdown', onPointerDown);
      separator.removeEventListener('pointermove', onPointerMove);
      separator.removeEventListener('pointerup', onPointerUp);
      separator.removeEventListener('pointercancel', onPointerUp);
      separator.removeEventListener('keydown', onKeyDown);
    },
  };
}

/** 读取初始高度：本地记忆优先，其次容器当前 CSS 变量值，最后兜底默认值 */
function readHeight(options: NavSplitResizerOptions): number {
  const stored = Number(storageGet(options.storageKey));
  if (Number.isFinite(stored) && stored > 0) return stored;
  const computed = getComputedStyle(options.container)
    .getPropertyValue(options.cssVar)
    .trim();
  const parsed = Number.parseFloat(computed);
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  return options.def ?? 240;
}
