// 安全 DOM 辅助：createElement + 属性赋值，默认安全渲染
// 用户数据入 DOM 一律用 textContent / 本模块属性赋值，禁止直接拼 innerHTML

/** 创建元素并设置属性与文本子节点（安全：textContent） */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string>,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, v);
    }
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

/** 清空容器所有子节点 */
export function clear(node: HTMLElement): void {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}