// 公开分享用的只读思维导图渲染：复用同源 simple-mind-map UMD，构造后切只读模式
// 与完整编辑器不同，此处不接管保存、附件与外部链接跳转，只做只读展示。

import { el } from '../core/dom';

const DEFAULT_VENDOR_URL = '/vendor/simple-mind-map/0.14.0/simpleMindMap.umd.min.js';
const DEFAULT_KATEX_PATH = '/vendor/katex/0.16.11/dist/';

declare global {
  interface Window {
    simpleMindMap?: unknown;
  }
}

interface MindMapInstance {
  render(): void;
  setMode(mode: string): void;
  destroy?(): void;
}

let vendorPromise: Promise<void> | null = null;

/** 载入同源 simple-mind-map UMD；只加载一次，失败时清空缓存以便重试。 */
function loadVendor(vendorUrl: string): Promise<void> {
  if (window.simpleMindMap) return Promise.resolve();
  if (vendorPromise) return vendorPromise;
  vendorPromise = new Promise<void>((resolve, reject) => {
    const url = new URL(vendorUrl, document.baseURI);
    if (url.origin !== window.location.origin || !url.pathname.startsWith('/vendor/')) {
      reject(new Error('思维导图资源必须来自同源 vendor 目录'));
      return;
    }
    const script = document.createElement('script');
    script.src = url.href;
    script.async = true;
    script.addEventListener('load', () => {
      if (window.simpleMindMap) resolve();
      else reject(new Error('simple-mind-map 未完成初始化'));
    }, { once: true });
    script.addEventListener('error', () => reject(new Error('simple-mind-map 资源加载失败')), { once: true });
    document.head.appendChild(script);
  }).catch((error: unknown) => {
    vendorPromise = null;
    throw error;
  });
  return vendorPromise;
}

/** 取 simple-mind-map 构造函数；UMD 导出可能是构造函数本身或 {default}。 */
function mindMapCtor(): (new (options: Record<string, unknown>) => MindMapInstance) | null {
  const vendor = window.simpleMindMap;
  if (!vendor) return null;
  const ctor = typeof vendor === 'function' ? vendor : (vendor as { default?: unknown }).default;
  return typeof ctor === 'function'
    ? (ctor as new (options: Record<string, unknown>) => MindMapInstance)
    : null;
}

async function acquireStyles(katexFontPath: string): Promise<void> {
  const resources = [
    '/vendor/mindmap-styles/app.css',
    '/vendor/mindmap-styles/workspace.css',
    // 富文本与公式渲染所需样式：quill 提供节点编辑框样式，katex 提供公式排版
    '/vendor/quill/2.0.3/quill.snow.min.css',
  ];
  await Promise.all(resources.map((href) => addStyleOnce(href)));
  await addStyleOnce(`${katexFontPath}katex.min.css`);
}

function addStyleOnce(href: string): Promise<void> {
  const existing = document.querySelector<HTMLLinkElement>(`link[data-share-mindmap-style="${href}"]`);
  if (existing) {
    // 已存在的 link 可能是上一轮加载失败的残留，sheet 非空才代表样式可用
    if (existing.sheet) return Promise.resolve();
    existing.remove();
  }
  return new Promise<void>((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.dataset.shareMindmapStyle = href;
    link.addEventListener('load', () => resolve(), { once: true });
    link.addEventListener('error', () => {
      link.remove();
      reject(new Error(`导图样式加载失败：${href}`));
    }, { once: true });
    document.head.appendChild(link);
  });
}

export interface ShareMindmapOptions {
  /** 服务端返回的导图 JSON 字符串。 */
  data: string;
  vendorUrl?: string;
  katexFontPath?: string;
}

/** 渲染只读导图；返回的清理函数会销毁画布实例。 */
export async function renderShareMindmap(
  container: HTMLElement,
  options: ShareMindmapOptions,
): Promise<() => void> {
  const vendorUrl = options.vendorUrl ?? DEFAULT_VENDOR_URL;
  const katexFontPath = options.katexFontPath ?? DEFAULT_KATEX_PATH;
  await Promise.all([loadVendor(vendorUrl), acquireStyles(katexFontPath)]);

  const Ctor = mindMapCtor();
  if (!Ctor) throw new Error('simple-mind-map 未正确初始化');

  let doc: { root?: unknown; layout?: string; theme?: { template?: string } };
  try {
    doc = JSON.parse(options.data) as typeof doc;
  } catch {
    throw new Error('导图数据格式无效');
  }
  if (!doc.root) throw new Error('导图数据缺少根节点');

  const canvas = el('div', { class: 'share-mindmap-canvas' });
  container.appendChild(canvas);

  const instance = new Ctor({
    el: canvas,
    // 库的 data 选项接收根节点对象本身（包装层由 getData(true) 产出）。
    data: doc.root,
    layout: doc.layout || 'logicalStructure',
    theme: doc.theme?.template || 'default',
    readOnly: true,
    fit: false,
    initRootNodePosition: ['center', 'center'],
    openPerformance: true,
    katexFontPath,
  });
  instance.render();
  instance.setMode('readonly');

  return () => {
    try {
      instance.destroy?.();
    } catch {
      // 画布已被宿主移除时忽略销毁异常。
    }
    canvas.remove();
    // 这些样式含全局规则（app.css 的全局重置、workspace.css 的 .workspace 网格等），
    // 离开分享页必须卸载，否则会污染笔记页等其它页面。
    document.querySelectorAll('[data-share-mindmap-style]').forEach((node) => node.remove());
  };
}
