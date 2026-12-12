// 笔记正文双向转换：marked + DOMPurify 与 Turndown + GFM，全部使用项目内固定资源

import { sanitizeNoteHtml, type NotePurify } from './html-sanitize';

interface MarkedStatic {
  parse(content: string, options: { async: false; gfm: boolean }): string;
}

interface TurndownServiceInstance {
  use(plugin: unknown): void;
  turndown(html: string): string;
}

interface TurndownServiceConstructor {
  new(options: {
    headingStyle: string;
    codeBlockStyle: string;
    bulletListMarker: string;
    emDelimiter: string;
  }): TurndownServiceInstance;
}

declare global {
  interface Window {
    marked?: MarkedStatic;
    DOMPurify?: NotePurify;
    TurndownService?: TurndownServiceConstructor;
    turndownPluginGfm?: { gfm?: unknown };
  }
}

let conversionVendor: Promise<void> | null = null;

/** Markdown → 净化 HTML；资源缺失或解析失败时 reject，调用方必须保留源内容 */
export async function markdownToHtml(markdown: string): Promise<string> {
  await loadConversionVendor();
  if (!window.marked || !window.DOMPurify) throw new Error('Markdown 转换资源未完成初始化');
  try {
    const parsed = window.marked.parse(markdown, { async: false, gfm: true });
    return sanitizeNoteHtml(window.DOMPurify, parsed);
  } catch {
    throw new Error('Markdown 转换为富文本失败，原内容已保留');
  }
}

/** HTML → GFM Markdown；表格与删除线由 GFM 插件保留 */
export async function htmlToMarkdown(html: string): Promise<string> {
  await loadConversionVendor();
  if (!window.TurndownService) throw new Error('富文本转换资源未完成初始化');
  try {
    const service = new window.TurndownService({
      headingStyle: 'atx',
      codeBlockStyle: 'fenced',
      bulletListMarker: '-',
      emDelimiter: '*',
    });
    if (window.turndownPluginGfm?.gfm) service.use(window.turndownPluginGfm.gfm);
    return service.turndown(html);
  } catch {
    throw new Error('富文本转换为 Markdown 失败，原内容已保留');
  }
}

function loadConversionVendor(): Promise<void> {
  if (window.marked && window.DOMPurify && window.TurndownService && window.turndownPluginGfm?.gfm) {
    return Promise.resolve();
  }
  if (conversionVendor) return conversionVendor;
  conversionVendor = Promise.all([
    loadScript('/vendor/marked/marked.min.js'),
    loadScript('/vendor/dompurify/3.1.6/purify.min.js'),
    loadScript('/vendor/turndown/7.2.0/turndown.min.js'),
    loadScript('/vendor/turndown-plugin-gfm/1.0.2/turndown-plugin-gfm.min.js'),
  ]).then(() => undefined).catch((error: unknown) => {
    conversionVendor = null;
    throw error;
  });
  return conversionVendor;
}

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.dataset.conversionVendor = 'true';
    script.addEventListener('load', () => resolve(), { once: true });
    script.addEventListener('error', () => reject(new Error(`格式转换资源加载失败：${src}`)), { once: true });
    document.head.appendChild(script);
  });
}
