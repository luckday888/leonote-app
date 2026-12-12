// helpers.js：思维导图编辑器工具函数（无状态纯函数）。
// 供 index.js / toolbar.js / appearance.js 复用。

// 读取站点 CSS 变量（需在 DOM 已就绪后调用，走 computed style）
export function readCssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || null;
}

// 判断站点当前是否深色外观
export function isDark() {
  return document.documentElement.dataset.theme === 'dark';
}

// 主题包元数据挂在库的构造器上（UMD 导出为 {default: 构造器}）
export function themeMeta() {
  const SM = window.simpleMindMap;
  const ctor = SM && (typeof SM === 'function' ? SM : SM.default);
  return (ctor && ctor.leonoteThemes) || { light: [], dark: [] };
}

// UMD 产物导出为 {default: 构造器}，取 default 才是真正的类
export function getMindMapCtor() {
  const SM = window.simpleMindMap;
  if (!SM) return null;
  return typeof SM === 'function' ? SM : SM.default;
}

// 节点文本取纯文本：导图节点文本可能是富文本 HTML（RichText 插件产出），
// 也可能是普通文本。节点数据来自本地编辑与文件导入，不是服务端净化字段，
// 因此不能直接赋给 innerHTML 解析。
// 用 DOMParser 解析为惰性文档：不执行脚本、不触发资源加载；
// 再剔除 script/style 元素内容后取 body 的 textContent，得到干净纯文本。
export function plainTextFromHTML(html) {
  if (!html) return '';
  const text = String(html);
  // 快速判断：不含 '<' 时没有标签，直接返回原文（避免为纯文本建文档）。
  if (!text.includes('<')) return text;
  try {
    const doc = new DOMParser().parseFromString(text, 'text/html');
    const body = doc.body;
    if (!body) return '';
    // script/style 的文本内容不是可见文本，剔除后避免把脚本文本带进导出结果。
    body.querySelectorAll('script, style').forEach((el) => el.remove());
    return body.textContent || '';
  } catch (e) {
    // 解析失败时退化为去标签的保守处理，不把原文交给 innerHTML。
    return text.replace(/<[^>]*>/g, '');
  }
}
