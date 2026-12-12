// 分栏分隔条：指针拖拽、键盘微调与本地宽度记忆
// 宽度写入容器的 CSS 变量，由 grid/flex 轨道消费；直接写面板 inline width 会溢出轨道压到相邻栏

import { storageGet, storageSet } from '../core/storage';

export interface PaneResizerOptions {
  /** 最小宽度 */
  min: number;
  /** 默认宽度；缺省时读取容器当前的 CSS 变量值 */
  def?: number;
  /** 宽度写入的 CSS 变量名 */
  cssVar: string;
  /** 宽度写入的容器 */
  container: HTMLElement;
  /** 动态上限：随容器可用宽度变化，防止把相邻栏挤没 */
  maxOf(containerWidth: number): number;
  storageKey: string;
  ariaLabel: string;
  /** 宽度变化回调（联动其它栏重新收敛） */
  onChange?(width: number): void;
}

export interface PaneResizer {
  /** 当前生效宽度 */
  get(): number;
  /** 把当前宽度收敛到给定上限 */
  clampTo(max: number): number;
  destroy(): void;
}

/** 将一个分隔条绑定到目标栏宽 */
export function attachPaneResizer(
  separator: HTMLElement,
  options: PaneResizerOptions,
): PaneResizer {
  const container = options.container;
  separator.tabIndex = 0;
  separator.setAttribute('role', 'separator');
  separator.setAttribute('aria-orientation', 'vertical');
  separator.setAttribute('aria-label', options.ariaLabel);
  separator.setAttribute('aria-valuemin', String(options.min));

  const maxWidth = (): number =>
    Math.max(options.min, options.maxOf(container.clientWidth || window.innerWidth));
  const bounded = (value: number): number => Math.min(Math.max(value, options.min), maxWidth());

  let width = bounded(readWidth(options));

  const apply = (next: number): void => {
    width = bounded(next);
    container.style.setProperty(options.cssVar, `${width}px`);
    separator.setAttribute('aria-valuenow', String(width));
    separator.setAttribute('aria-valuemax', String(maxWidth()));
  };
  apply(width);

  const notify = (): void => options.onChange?.(width);

  let dragging = false;
  let startX = 0;
  let startWidth = width;

  const onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    dragging = true;
    startX = event.clientX;
    startWidth = width;
    separator.classList.add('is-dragging');
    document.body.classList.add('is-pane-resizing');
    separator.setPointerCapture(event.pointerId);
    event.preventDefault();
  };
  const onPointerMove = (event: PointerEvent): void => {
    if (!dragging) return;
    apply(startWidth + event.clientX - startX);
    notify();
  };
  const onPointerUp = (event: PointerEvent): void => {
    if (!dragging) return;
    dragging = false;
    separator.classList.remove('is-dragging');
    document.body.classList.remove('is-pane-resizing');
    if (separator.hasPointerCapture(event.pointerId)) {
      separator.releasePointerCapture(event.pointerId);
    }
    storageSet(options.storageKey, String(width));
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    let target: number | null = null;
    if (event.key === 'ArrowLeft') target = width - (event.shiftKey ? 48 : 16);
    if (event.key === 'ArrowRight') target = width + (event.shiftKey ? 48 : 16);
    if (event.key === 'Home') target = options.min;
    if (event.key === 'End') target = maxWidth();
    if (target === null) return;
    event.preventDefault();
    apply(target);
    storageSet(options.storageKey, String(width));
    notify();
  };

  separator.addEventListener('pointerdown', onPointerDown);
  separator.addEventListener('pointermove', onPointerMove);
  separator.addEventListener('pointerup', onPointerUp);
  separator.addEventListener('pointercancel', onPointerUp);
  separator.addEventListener('keydown', onKeyDown);

  // 容器变窄（窗口缩放、其它栏变宽）时按新上限重新收敛
  let observer: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => {
      const next = bounded(width);
      if (next === width) return;
      apply(next);
      notify();
    });
    observer.observe(container);
  }

  return {
    get: () => width,
    clampTo: (max: number) => {
      const next = bounded(Math.min(width, max));
      if (next === width) return width;
      apply(next);
      notify();
      return width;
    },
    destroy: () => {
      observer?.disconnect();
      separator.removeEventListener('pointerdown', onPointerDown);
      separator.removeEventListener('pointermove', onPointerMove);
      separator.removeEventListener('pointerup', onPointerUp);
      separator.removeEventListener('pointercancel', onPointerUp);
      separator.removeEventListener('keydown', onKeyDown);
    },
  };
}

/** 读取初始宽度：本地记忆优先，其次容器当前 CSS 变量值，最后兜底默认值。 */
function readWidth(options: PaneResizerOptions): number {
  const stored = Number(storageGet(options.storageKey));
  if (Number.isFinite(stored) && stored > 0) return stored;
  const computed = getComputedStyle(options.container)
    .getPropertyValue(options.cssVar)
    .trim();
  const parsed = Number.parseFloat(computed);
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  return options.def ?? 300;
}
