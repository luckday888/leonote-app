// 完整思维导图编辑器：复用同源 Web 模块，桌面层只负责资源、Tauri 附件与保存生命周期

import { clear, el } from '../core/dom';
import type { ClientError } from '../ipc/client';
import { mindmapClientConfig, type MindmapClientConfig, type MindmapDetail } from '../ipc/mindmaps';

const DEFAULT_VENDOR_URL = '/vendor/simple-mind-map/0.14.0/simpleMindMap.umd.min.js';
const DEFAULT_KATEX_PATH = '/vendor/katex/0.16.11/dist/';
const FULL_EDITOR_URL = '/vendor/mindmap-editor/index.js';

export interface MindmapEditorOptions {
  onSave(input: {
    pid: string;
    title: string;
    folderPid?: string;
    data: string;
    thumbnail: string;
  }): Promise<MindmapDetail>;
  onError(error: ClientError): void;
  onBack?(): void;
  onDelete?(): void;
  onUploadAttachment?(file: File): Promise<{ pid: string; name: string; size: number; mime: string; url: string }>;
  onDownloadAttachment?(pid: string, name: string): void;
  onOpenExternal?(url: string): void;
  onExport?(dataUrl: string, fileName: string): Promise<{ bytes: number; destination: string } | null>;
  vendorUrl?: string;
  katexFontPath?: string;
  /** 导图运行期配置；缺省时由组件自行向服务端读取。 */
  clientConfig?: MindmapClientConfig;
}

interface FullEditor {
  ready(): Promise<void>;
  save(): Promise<boolean>;
  hasUnsavedChanges(): boolean;
  setFolderPid(pid?: string): void;
  destroy(): void;
}

interface FullEditorModule {
  createMindmapEditor(options: {
    container: HTMLElement;
    initialData: unknown;
    initialTitle: string;
    katexFontPath?: string;
    clientConfig?: MindmapClientConfig;
    onSave(input: { title: string; folderPid?: string; data: string; thumbnail: string }): Promise<unknown>;
    onBack?(): void;
    onDestroy?(): void;
  }): FullEditor;
}

declare global {
  interface Window {
    simpleMindMap?: unknown;
    __leonoteMindmapUpload?: (file: File) => Promise<unknown>;
    __leonoteMindmapDownload?: (url: string, name: string) => void;
    __leonoteMindmapExport?: (dataUrl: string, fileName: string) => Promise<unknown>;
    __leonoteMindmapOpenExternal?: (url: string) => void;
  }
}

let vendorPromise: Promise<void> | null = null;
let modulePromise: Promise<FullEditorModule> | null = null;
let styleUsers = 0;

/** 完整编辑器实例；不再提供简化 SVG 回退。 */
export class MindmapEditor {
  readonly element: HTMLElement;
  private destroyed = false;

  private constructor(
    private readonly container: HTMLElement,
    private readonly full: FullEditor,
    private readonly uploadBridge: (file: File) => Promise<unknown>,
    private readonly downloadBridge: (url: string, name: string) => void,
    private readonly exportBridge: (dataUrl: string, fileName: string) => Promise<unknown>,
    private readonly externalBridge: (url: string) => void,
  ) {
    this.element = fullContainer(full);
  }

  static async create(
    container: HTMLElement,
    detail: MindmapDetail,
    options: MindmapEditorOptions,
  ): Promise<MindmapEditor> {
    await Promise.all([loadVendor(options.vendorUrl ?? DEFAULT_VENDOR_URL), acquireStyles()]);
    const { createMindmapEditor } = await loadFullEditor();
    // 运行期配置取不到时不让编辑器初始化失败，vendor 侧会回落到库默认值。
    let clientConfig = options.clientConfig;
    if (!clientConfig) {
      try {
        clientConfig = await mindmapClientConfig();
      } catch {
        clientConfig = undefined;
      }
    }
    const uploadBridge = async (file: File): Promise<unknown> => {
      if (!options.onUploadAttachment) throw new Error('当前导图不允许上传附件');
      return options.onUploadAttachment(file);
    };
    const externalBridge = (url: string): void => {
      if (!/^https?:\/\//i.test(url)) throw new Error('仅允许打开 HTTP(S) 外链');
      if (!options.onOpenExternal) throw new Error('当前导图不允许打开外链');
      options.onOpenExternal(url);
    };
    const downloadBridge = (url: string, name: string): void => {
      if (/^https?:\/\//i.test(url)) {
        externalBridge(url);
        return;
      }
      if (!options.onDownloadAttachment) throw new Error('当前导图不允许下载附件');
      const pid = attachmentPid(url);
      options.onDownloadAttachment(pid, name);
    };
    const exportBridge = async (dataUrl: string, fileName: string): Promise<unknown> => {
      if (!options.onExport) throw new Error('当前导图不允许导出');
      return options.onExport(dataUrl, fileName);
    };
    window.__leonoteMindmapUpload = uploadBridge;
    window.__leonoteMindmapDownload = downloadBridge;
    window.__leonoteMindmapExport = exportBridge;
    window.__leonoteMindmapOpenExternal = externalBridge;

    let full: FullEditor | null = null;
    try {
      full = createMindmapEditor({
        container,
        initialData: detail.data,
        initialTitle: detail.title,
        katexFontPath: options.katexFontPath ?? DEFAULT_KATEX_PATH,
        clientConfig,
        onSave: async (input) => {
          const saved = await options.onSave({
            pid: detail.pid,
            title: input.title,
            folderPid: input.folderPid,
            data: input.data,
            thumbnail: input.thumbnail || detail.thumbnail,
          });
          detail.pid = saved.pid;
          detail.folder_pid = saved.folder_pid;
          detail.thumbnail = saved.thumbnail;
          detail.updated_at = saved.updated_at;
          return saved;
        },
        onBack: options.onBack,
      });
      full.setFolderPid(detail.folder_pid ?? undefined);
      await full.ready();
      return new MindmapEditor(container, full, uploadBridge, downloadBridge, exportBridge, externalBridge);
    } catch (error) {
      full?.destroy();
      releaseStyles();
      if (window.__leonoteMindmapUpload === uploadBridge) delete window.__leonoteMindmapUpload;
      if (window.__leonoteMindmapDownload === downloadBridge) delete window.__leonoteMindmapDownload;
      if (window.__leonoteMindmapExport === exportBridge) delete window.__leonoteMindmapExport;
      if (window.__leonoteMindmapOpenExternal === externalBridge) delete window.__leonoteMindmapOpenExternal;
      throw error;
    }
  }

  hasUnsavedChanges(): boolean {
    return !this.destroyed && this.full.hasUnsavedChanges();
  }

  async flush(): Promise<boolean> {
    if (this.destroyed) return true;
    // 保存期间产生的新修改会继续冲刷，避免旧快照覆盖新输入。
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const saved = await this.full.save();
      if (!saved) return false;
      if (!this.full.hasUnsavedChanges()) return true;
    }
    return !this.full.hasUnsavedChanges();
  }

  async destroy(): Promise<boolean> {
    if (this.destroyed) return true;
    if (!(await this.flush())) return false;
    this.dispose();
    return true;
  }

  dispose(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.full.destroy();
    releaseStyles();
    if (window.__leonoteMindmapUpload === this.uploadBridge) delete window.__leonoteMindmapUpload;
    if (window.__leonoteMindmapDownload === this.downloadBridge) delete window.__leonoteMindmapDownload;
    if (window.__leonoteMindmapExport === this.exportBridge) delete window.__leonoteMindmapExport;
    if (window.__leonoteMindmapOpenExternal === this.externalBridge) delete window.__leonoteMindmapOpenExternal;
    clear(this.container);
  }
}

function fullContainer(full: FullEditor): HTMLElement {
  const candidate = (full as unknown as { container?: HTMLElement }).container;
  return candidate ?? el('section', { class: 'mindmap-editor' });
}

function attachmentPid(url: string): string {
  const value = url.split('/').filter(Boolean).pop() ?? '';
  let pid = value;
  try {
    pid = decodeURIComponent(value);
  } catch {
    // 保留原值，由 Rust 的 PID 校验拒绝非法输入。
  }
  if (!/^(?:[A-Za-z0-9]{26}|t_[A-Za-z0-9]{26})$/.test(pid)) throw new Error('附件地址无效');
  return pid;
}

function loadVendor(resourceUrl: string): Promise<void> {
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

function loadFullEditor(): Promise<FullEditorModule> {
  if (!modulePromise) {
    modulePromise = import(/* @vite-ignore */ FULL_EDITOR_URL) as Promise<FullEditorModule>;
    modulePromise.catch(() => {
      modulePromise = null;
    });
  }
  return modulePromise;
}

async function acquireStyles(): Promise<void> {
  const resources = [
    '/vendor/bootstrap-icons/1.11.3/font/bootstrap-icons.min.css',
    '/vendor/mindmap-styles/app.css',
    '/vendor/mindmap-styles/workspace.css',
    // 富文本与公式渲染所需样式：quill 提供节点编辑框样式，katex 提供公式排版
    '/vendor/quill/2.0.3/quill.snow.min.css',
    '/vendor/katex/0.16.11/dist/katex.min.css',
  ];
  await Promise.all(resources.map((href) => new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLLinkElement>(`link[href="${href}"]`);
    if (existing) {
      resolve();
      return;
    }
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.dataset.mindmapFull = 'true';
    link.addEventListener('load', () => resolve(), { once: true });
    link.addEventListener('error', () => reject(new Error(`导图样式加载失败：${href}`)), { once: true });
    document.head.appendChild(link);
  })));
  styleUsers += 1;
}

function releaseStyles(): void {
  styleUsers = Math.max(0, styleUsers - 1);
  if (styleUsers > 0) return;
  document.querySelectorAll('[data-mindmap-full]').forEach((node) => node.remove());
}
