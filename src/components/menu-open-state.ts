// 菜单浮层打开状态：打开期间隐藏底层滚动容器的滚动条，
// 避免左栏 overlay 滚动条与菜单自身滚动条相邻出现「两根滚动条」
//
// WebKitGTK 的 overlay 滚动条渲染在独立合成层，既无视页面 z-index，
// 也忽略 ::webkit-scrollbar 样式，CSS 手段无法隐藏。
// 因此改为临时把滚动容器的 overflow 置为 hidden：overlay 滚动条随之消失，
// 且 scrollTop 不会被重置，关闭菜单后恢复原样。

let openMenuCount = 0;
/** 被临时隐藏滚动条的容器及其原 overflow-y */
const hiddenScrollers: Array<{ element: HTMLElement; overflowY: string }> = [];

/** 找出应用外壳内真正会滚动的容器 */
function collectScrollers(): HTMLElement[] {
  const shell = document.querySelector('.app-shell');
  if (!shell) return [];
  const found: HTMLElement[] = [];
  const candidates: HTMLElement[] = [];
  if (shell instanceof HTMLElement) candidates.push(shell);
  for (const element of Array.from(shell.querySelectorAll('*'))) {
    if (element instanceof HTMLElement) candidates.push(element);
  }
  for (const element of candidates) {
    const style = getComputedStyle(element);
    const overflowY = style.overflowY;
    if (overflowY !== 'auto' && overflowY !== 'scroll') continue;
    if (element.scrollHeight <= element.clientHeight) continue;
    found.push(element);
  }
  return found;
}

function hideScrollers(): void {
  for (const element of collectScrollers()) {
    hiddenScrollers.push({ element, overflowY: element.style.overflowY });
    element.style.overflowY = 'hidden';
  }
}

function restoreScrollers(): void {
  while (hiddenScrollers.length) {
    const entry = hiddenScrollers.pop();
    if (!entry) continue;
    entry.element.style.overflowY = entry.overflowY;
  }
}

/** 标记一个菜单浮层已打开 */
export function markMenuOpened(): void {
  openMenuCount += 1;
  if (openMenuCount === 1) hideScrollers();
  document.body.classList.add('has-open-menu');
}

/** 标记一个菜单浮层已关闭；全部关闭后恢复底层滚动条 */
export function markMenuClosed(): void {
  openMenuCount = Math.max(0, openMenuCount - 1);
  if (openMenuCount === 0) {
    restoreScrollers();
    document.body.classList.remove('has-open-menu');
  }
}
