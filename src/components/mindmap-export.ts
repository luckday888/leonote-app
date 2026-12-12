// 导图导出：复用 simple-mind-map 库离屏实例，把导图数据导出为各格式
// 与 Web 端 mindmapList.js 的 exportDataURL 保持一致

import { el } from '../core/dom';
import { mindmapGet } from '../ipc/mindmaps';

const DEFAULT_VENDOR_URL = '/vendor/simple-mind-map/0.14.0/simpleMindMap.umd.min.js';

declare global {
  interface Window {
    simpleMindMap?: unknown;
  }
}

let vendorPromise: Promise<void> | null = null;

/** simple-mind-map 实例的最小接口 */
interface MindmapInstance {
  render?: () => unknown;
  export(...args: unknown[]): unknown;
  destroy?: () => void;
}

/** 导图导出格式：与 Web 端 MINDMAP_EXPORT_FORMATS 对齐 */
export interface MindmapExportFormat {
  /** 传给库 export() 的类型名 */
  type: string;
  /** 菜单显示名 */
  label: string;
  /** 文件扩展名 */
  extension: string;
}

export const MINDMAP_EXPORT_FORMATS: MindmapExportFormat[] = [
  { type: 'png', label: 'PNG 图片', extension: 'png' },
  { type: 'jpg', label: 'JPG 图片', extension: 'jpg' },
  { type: 'svg', label: 'SVG 矢量图', extension: 'svg' },
  { type: 'pdf', label: 'PDF 文档', extension: 'pdf' },
  { type: 'json', label: 'JSON', extension: 'json' },
  { type: 'smm', label: 'SMM 专有格式', extension: 'smm' },
  { type: 'md', label: 'Markdown', extension: 'md' },
  { type: 'txt', label: '纯文本', extension: 'txt' },
  { type: 'xmind', label: 'XMind', extension: 'xmind' },
];

/** 加载 simple-mind-map 库（与编辑器共用同一全局单例） */
function loadVendor(resourceUrl: string = DEFAULT_VENDOR_URL): Promise<void> {
  if (window.simpleMindMap) return Promise.resolve();
  if (vendorPromise) return vendorPromise;
  vendorPromise = new Promise<void>((resolve, reject) => {
    const url = new URL(resourceUrl, document.baseURI);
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

/**
 * 导出单张导图为 dataURL。
 * json 格式直接返回原始数据（内容即整包，省去实例化），其余格式走库实例化导出。
 */
export async function exportMindmapDataUrl(
  pid: string,
  format: MindmapExportFormat,
): Promise<string | null> {
  const detail = await mindmapGet(pid);
  const title = detail.title || '导图';
  const doc = detail.data ?? {};
  if (format.type === 'json') {
    const data = typeof doc === 'string' ? doc : JSON.stringify(doc);
    return `data:application/json;charset=utf-8,${encodeURIComponent(data)}`;
  }

  await loadVendor();
  const raw = window.simpleMindMap;
  const MindMap = raw ? (typeof raw === 'function' ? raw : (raw as { default?: unknown }).default) : null;
  if (typeof MindMap !== 'function') return null;

  // 库要求容器有实际宽高（宽高为 0 会抛错），故放在视口外但保留尺寸
  const holder = el('div', {
    style: 'position:absolute;left:-10000px;top:0;width:1200px;height:800px;overflow:hidden;',
  });
  document.body.appendChild(holder);

  let instance: MindmapInstance | null = null;
  try {
    // 库需要根节点（data.root）而非整包；整包直接传入会渲染成空图
    const parsed = typeof doc === 'string' ? JSON.parse(doc || '{}') : doc;
    const rootNode = (parsed as { root?: unknown }).root ?? parsed;
    instance = new (MindMap as unknown as new (options: unknown) => MindmapInstance)({
      el: holder,
      data: rootNode,
      layout: (parsed as { layout?: string }).layout || 'logicalStructure',
      theme: (parsed as { theme?: { template?: string } }).theme?.template || 'default',
      readOnly: true,
      fit: false,
      initRootNodePosition: ['center', 'center'],
    });
    // 必须先 render：未渲染的实例导图节点未挂载，库导出取 SVG 尺寸会抛错
    if (typeof instance.render === 'function') {
      await Promise.resolve(instance.render()).catch(() => undefined);
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  } catch {
    holder.remove();
    return null;
  }

  const editor = instance;
  try {
    // 参数语义与编辑器一致：位图/pdf 传 false（不透明底），
    // smm 传 true（带配置整包），其余用默认参数
    let pending: unknown;
    if (format.type === 'jpg' || format.type === 'png' || format.type === 'pdf') {
      pending = editor.export(format.type, false, title, false);
    } else if (format.type === 'smm') {
      pending = editor.export(format.type, false, title, true);
    } else {
      pending = editor.export(format.type, false, title);
    }
    const dataUrl = await Promise.resolve(pending as Promise<string> | string);
    return dataUrl || null;
  } catch {
    return null;
  } finally {
    try {
      editor.destroy?.();
    } catch {
      // 忽略销毁异常
    }
    holder.remove();
  }
}
