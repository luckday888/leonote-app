// Markdown 渲染结果的公共处理
//
// 客户端用 marked 渲染、服务端用自带渲染器输出 HTML，两者都不会给任务列表条目加类名，
// 样式表无法据此去掉项目符号（会变成「圆点 + 方框」双标记）。这里统一补一个标记。

/** 给任务列表条目补 .md-task 标记：首个子元素是 checkbox 的条目即为任务项 */
export function markTaskItems(root: HTMLElement): void {
  const items = Array.from(root.querySelectorAll('li'));
  for (const item of items) {
    const first = item.firstElementChild;
    if (first instanceof HTMLInputElement && first.type === 'checkbox') {
      item.classList.add('md-task');
    }
  }
}
