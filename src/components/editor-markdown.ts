// Markdown 编辑器：编写/分栏/预览、可调分隔条、目录、上传重试与安全预览

import { el } from '../core/dom';
import { markTaskItems } from '../core/markdown';
import { storageGet, storageSet } from '../core/storage';
import type { FileMetadata } from '../ipc/files';
import type { EditorHeading } from './editor-rich';
import { sanitizeNoteHtml, type NotePurify } from './html-sanitize';

interface MarkedStatic {
  parse(content: string, options: { async: false; gfm: boolean }): string;
}

declare global {
  interface Window {
    marked?: MarkedStatic;
    DOMPurify?: NotePurify;
  }
}

export type MarkdownViewMode = 'edit' | 'split' | 'preview';

export interface MarkdownEditorOptions {
  initialContent: string;
  onChange(content: string): void;
  onSaveShortcut(): void;
  onUploadImage?(file: File): Promise<string>;
  onUploadAttachment?(file: File): Promise<FileMetadata>;
  onUploadError?(error: unknown): void;
  previewEnabled?: boolean;
  /** Web 端布局下由编辑会话提供的顶栏工具条宿主 */
  toolbarHost?: HTMLElement;
}

let markdownVendor: Promise<void> | null = null;

/** Markdown 三态编辑器实例 */
export class MarkdownEditor {
  private previewEnabled: boolean;
  private viewMode: MarkdownViewMode;
  private splitPercent = 50;
  private previewTimer: number | undefined;
  private destroyed = false;
  private uploadSequence = 0;
  private readonly pending = new Set<Promise<void>>();
  private readonly failed = new Set<string>();
  private syncingScroll = false;

  private constructor(
    private readonly container: HTMLElement,
    private readonly textarea: HTMLTextAreaElement,
    private readonly preview: HTMLElement,
    private readonly split: HTMLElement,
    private readonly divider: HTMLElement,
    private readonly uploadBar: HTMLElement,
    private readonly toolbar: HTMLElement,
    private readonly modeButtons: Map<MarkdownViewMode, HTMLButtonElement>,
    private readonly options: MarkdownEditorOptions,
  ) {
    this.previewEnabled = options.previewEnabled
      ?? storageGet('leonote.markdown.preview') !== 'false';
    const savedMode = storageGet('leonote.markdown.view-mode');
    this.viewMode = savedMode === 'edit' || savedMode === 'preview' ? savedMode : 'split';
    const savedSplit = Number(storageGet('leonote.markdown.split'));
    if (Number.isFinite(savedSplit) && savedSplit >= 20 && savedSplit <= 80) this.splitPercent = savedSplit;
    this.applyLayout();
    this.updatePreview(true);
  }

  static async create(container: HTMLElement, options: MarkdownEditorOptions): Promise<MarkdownEditor> {
    await loadMarkdownVendor();
    const page = el('div', { class: 'markdown-editor' });
    const toolbar = el('div', { class: 'markdown-toolbar', role: 'toolbar', 'aria-label': 'Markdown 视图' });
    const modeButtons = new Map<MarkdownViewMode, HTMLButtonElement>();
    for (const [mode, label] of [['edit', '编写'], ['split', '分栏'], ['preview', '预览']] as const) {
      const button = el('button', { type: 'button', 'data-view-mode': mode, 'aria-pressed': 'false' }, label);
      modeButtons.set(mode, button);
      toolbar.appendChild(button);
    }
    const uploadBar = el('div', { class: 'markdown-upload-bar', hidden: 'true' });
    const split = el('div', { class: 'markdown-split' });
    const textarea = el('textarea', {
      class: 'markdown-input',
      'aria-label': 'Markdown 编辑区',
      spellcheck: 'false',
    });
    textarea.value = options.initialContent;
    const divider = el('div', {
      class: 'markdown-divider',
      role: 'separator',
      'aria-orientation': 'vertical',
      'aria-label': '调整编辑与预览宽度',
      'aria-valuenow': '50',
      tabindex: '0',
    });
    const preview = el('div', { class: 'markdown-preview note-content', 'aria-label': 'Markdown 预览', 'aria-live': 'polite' });
    split.append(textarea, divider, preview);
    if (options.toolbarHost) options.toolbarHost.appendChild(toolbar);
    else page.appendChild(toolbar);
    page.append(uploadBar, split);
    container.replaceChildren(page);

    const instance = new MarkdownEditor(
      container, textarea, preview, split, divider, uploadBar, toolbar, modeButtons, options,
    );
    textarea.addEventListener('input', instance.onInput);
    textarea.addEventListener('keydown', instance.onKeyDown);
    textarea.addEventListener('paste', instance.onPaste);
    textarea.addEventListener('drop', instance.onDrop);
    textarea.addEventListener('dragover', instance.onDragOver);
    textarea.addEventListener('scroll', instance.onEditorScroll);
    preview.addEventListener('scroll', instance.onPreviewScroll);
    divider.addEventListener('pointerdown', instance.onDividerDown);
    divider.addEventListener('keydown', instance.onDividerKeydown);
    for (const [mode, button] of modeButtons) {
      button.addEventListener('click', () => instance.setViewMode(mode));
    }
    return instance;
  }

  getContent(): string {
    return this.textarea.value;
  }

  setContent(content: string): void {
    this.textarea.value = content;
    this.updatePreview(true);
  }

  setLivePreview(enabled: boolean): void {
    this.previewEnabled = enabled;
    storageSet('leonote.markdown.preview', String(enabled));
    if (enabled) this.updatePreview(true);
  }

  setViewMode(mode: MarkdownViewMode): void {
    if (this.viewMode === mode) return;
    this.viewMode = mode;
    storageSet('leonote.markdown.view-mode', mode);
    this.applyLayout();
    if (mode !== 'edit') this.updatePreview(true);
  }

  insertImage(url: string): void {
    this.insertAtCursor(`![图片](${url})`);
  }

  insertAttachment(file: FileMetadata): void {
    this.insertAtCursor(`[附件：${file.original_name}](leonote-file:///${file.pid})`);
  }

  pickImage(): void {
    if (!this.options.onUploadImage) return;
    const input = el('input', { type: 'file', accept: 'image/jpeg,image/png,image/gif,image/webp', multiple: 'true' });
    input.addEventListener('change', () => {
      for (const file of Array.from(input.files ?? [])) this.startUpload(file, 'image');
    }, { once: true });
    input.click();
  }

  pickAttachment(): void {
    if (!this.options.onUploadAttachment) return;
    const input = el('input', { type: 'file' });
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (file) this.startUpload(file, 'attachment');
    }, { once: true });
    input.click();
  }

  getHeadings(): EditorHeading[] {
    const headings: EditorHeading[] = [];
    let inFence = false;
    for (const line of this.textarea.value.split('\n')) {
      if (/^\s*```/.test(line)) inFence = !inFence;
      if (inFence) continue;
      const match = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
      if (match) headings.push({ level: match[1].length, text: match[2].trim() });
    }
    return headings;
  }

  scrollToHeading(index: number): void {
    if (this.viewMode !== 'edit') {
      const heading = this.preview.querySelectorAll('h1,h2,h3,h4,h5,h6')[index];
      if (heading) {
        heading.scrollIntoView({ behavior: preferredScrollBehavior(), block: 'start' });
        return;
      }
    }
    let ordinal = 0;
    let inFence = false;
    let lineStart = 0;
    const lines = this.textarea.value.split('\n');
    for (let indexLine = 0; indexLine < lines.length; indexLine += 1) {
      const line = lines[indexLine];
      if (/^\s*```/.test(line)) inFence = !inFence;
      if (!inFence && /^(#{1,6})\s+/.test(line)) {
        if (ordinal === index) {
          const lineHeight = Number.parseFloat(getComputedStyle(this.textarea).lineHeight) || 23;
          this.textarea.focus();
          this.textarea.setSelectionRange(lineStart, lineStart + line.length);
          this.textarea.scrollTop = Math.max(0, indexLine * lineHeight - this.textarea.clientHeight / 4);
          return;
        }
        ordinal += 1;
      }
      lineStart += line.length + 1;
    }
  }

  focus(): void {
    this.textarea.focus();
  }

  async waitForUploads(): Promise<boolean> {
    while (this.pending.size > 0) await Promise.all([...this.pending]);
    return this.failed.size === 0;
  }

  destroy(): void {
    this.destroyed = true;
    window.clearTimeout(this.previewTimer);
    this.pending.clear();
    this.textarea.removeEventListener('input', this.onInput);
    this.textarea.removeEventListener('keydown', this.onKeyDown);
    this.textarea.removeEventListener('paste', this.onPaste);
    this.textarea.removeEventListener('drop', this.onDrop);
    this.textarea.removeEventListener('dragover', this.onDragOver);
    this.textarea.removeEventListener('scroll', this.onEditorScroll);
    this.preview.removeEventListener('scroll', this.onPreviewScroll);
    this.divider.removeEventListener('pointerdown', this.onDividerDown);
    this.divider.removeEventListener('keydown', this.onDividerKeydown);
    this.toolbar.remove();
    this.container.replaceChildren();
  }

  private readonly onInput = (): void => {
    this.updatePreview(false);
    this.options.onChange(this.textarea.value);
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      this.options.onSaveShortcut();
    }
  };

  private readonly onDragOver = (event: DragEvent): void => event.preventDefault();

  private readonly onPaste = (event: ClipboardEvent): void => {
    this.uploadImages(event.clipboardData?.files ?? null, event);
  };

  private readonly onDrop = (event: DragEvent): void => {
    this.uploadImages(event.dataTransfer?.files ?? null, event);
  };

  private readonly onDividerDown = (event: PointerEvent): void => {
    event.preventDefault();
    this.divider.setPointerCapture(event.pointerId);
    const move = (moveEvent: PointerEvent): void => {
      const rect = this.split.getBoundingClientRect();
      this.setSplitPercent(((moveEvent.clientX - rect.left) / rect.width) * 100);
    };
    const up = (upEvent: PointerEvent): void => {
      move(upEvent);
      this.divider.removeEventListener('pointermove', move);
      this.divider.removeEventListener('pointerup', up);
      this.divider.removeEventListener('pointercancel', up);
    };
    this.divider.addEventListener('pointermove', move);
    this.divider.addEventListener('pointerup', up);
    this.divider.addEventListener('pointercancel', up);
  };

  private readonly onDividerKeydown = (event: KeyboardEvent): void => {
    let next = this.splitPercent;
    if (event.key === 'ArrowLeft') next -= 5;
    else if (event.key === 'ArrowRight') next += 5;
    else if (event.key === 'Home') next = 20;
    else if (event.key === 'End') next = 80;
    else return;
    event.preventDefault();
    this.setSplitPercent(next);
  };

  // 分栏模式下编辑区与预览区按滚动比例双向联动，避免一侧滚动另一侧静止
  private readonly onEditorScroll = (): void => {
    if (this.syncingScroll || this.viewMode !== 'split') return;
    const ratio = this.scrollRatio(this.textarea);
    if (ratio == null) return;
    this.syncingScroll = true;
    this.applyScrollRatio(this.preview, ratio);
    this.syncingScroll = false;
  };

  private readonly onPreviewScroll = (): void => {
    if (this.syncingScroll || this.viewMode !== 'split') return;
    const ratio = this.scrollRatio(this.preview);
    if (ratio == null) return;
    this.syncingScroll = true;
    this.applyScrollRatio(this.textarea, ratio);
    this.syncingScroll = false;
  };

  /** 元素当前滚动比例（0～1）；不可滚动时返回 null，避免无谓误差累积 */
  private scrollRatio(element: HTMLElement): number | null {
    const max = element.scrollHeight - element.clientHeight;
    if (max <= 0) return null;
    return element.scrollTop / max;
  }

  private applyScrollRatio(element: HTMLElement, ratio: number): void {
    const max = element.scrollHeight - element.clientHeight;
    element.scrollTop = Math.max(0, max * ratio);
  }

  private uploadImages(files: FileList | null, event: Event): void {
    if (!this.options.onUploadImage || !files) return;
    const images = Array.from(files).filter((file) => file.type.startsWith('image/'));
    if (images.length === 0) return;
    event.preventDefault();
    for (const file of images) this.startUpload(file, 'image');
  }

  private startUpload(file: File, kind: 'image' | 'attachment'): void {
    const id = `md-upload-${Date.now()}-${++this.uploadSequence}`;
    const row = el('div', { class: 'markdown-upload-row' });
    const name = el('span', { class: 'markdown-upload-name' }, file.name);
    const status = el('span', { class: 'markdown-upload-status' });
    const retry = el('button', { type: 'button', hidden: 'true' }, '重试');
    row.append(name, status, retry);
    this.uploadBar.appendChild(row);
    this.uploadBar.hidden = false;

    const run = (): void => {
      if (this.destroyed) return;
      this.failed.delete(id);
      retry.hidden = true;
      status.classList.remove('is-error');
      status.textContent = `${kind === 'image' ? '图片' : '附件'}上传中…`;
      const upload = kind === 'image' ? this.options.onUploadImage : this.options.onUploadAttachment;
      if (!upload) return;
      const promise = Promise.resolve(upload(file)).then((result) => {
        if (this.destroyed) return;
        this.failed.delete(id);
        if (kind === 'image') this.insertAtCursor(`![${file.name}](${String(result)})`);
        else {
          const metadata = result as FileMetadata;
          this.insertAtCursor(`[附件：${metadata.original_name || file.name}](leonote-file:///${metadata.pid})`);
        }
        status.textContent = '已插入';
        window.setTimeout(() => {
          row.remove();
          this.pruneUploadBar();
        }, 1200);
      }).catch((error: unknown) => {
        if (this.destroyed) return;
        this.failed.add(id);
        status.classList.add('is-error');
        status.textContent = `失败：${error instanceof Error ? error.message : '请重试'}`;
        retry.hidden = false;
        this.options.onUploadError?.(error);
      });
      this.pending.add(promise);
      void promise.finally(() => this.pending.delete(promise));
    };
    retry.addEventListener('click', run);
    run();
  }

  private pruneUploadBar(): void {
    if (!this.uploadBar.querySelector('.markdown-upload-row')) this.uploadBar.hidden = true;
  }

  private insertAtCursor(text: string): void {
    const start = this.textarea.selectionStart;
    const end = this.textarea.selectionEnd;
    this.textarea.setRangeText(text, start, end, 'end');
    this.textarea.focus();
    this.updatePreview(false);
    this.options.onChange(this.textarea.value);
  }

  private setSplitPercent(value: number): void {
    const percent = Math.max(20, Math.min(80, Math.round(value)));
    this.splitPercent = percent;
    this.split.style.setProperty('--markdown-split', `${percent}%`);
    this.divider.setAttribute('aria-valuenow', String(percent));
    storageSet('leonote.markdown.split', String(percent));
  }

  private applyLayout(): void {
    this.split.classList.toggle('is-edit', this.viewMode === 'edit');
    this.split.classList.toggle('is-split', this.viewMode === 'split');
    this.split.classList.toggle('is-preview', this.viewMode === 'preview');
    this.textarea.hidden = this.viewMode === 'preview';
    this.preview.hidden = this.viewMode === 'edit';
    this.divider.hidden = this.viewMode !== 'split';
    for (const [mode, button] of this.modeButtons) {
      const active = mode === this.viewMode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    this.setSplitPercent(this.splitPercent);
  }

  private updatePreview(immediate: boolean): void {
    window.clearTimeout(this.previewTimer);
    const draw = (): void => {
      if (this.destroyed) return;
      const marked = window.marked;
      const purify = window.DOMPurify;
      if (marked && purify) {
        // Markdown 预览唯一 innerHTML：marked 产物必须再经 DOMPurify 净化。
        this.preview.innerHTML = sanitizeNoteHtml(purify, marked.parse(this.textarea.value, { async: false, gfm: true }));
        markTaskItems(this.preview);
      } else {
        this.preview.textContent = this.textarea.value;
      }
    };
    if (immediate || !this.previewEnabled) {
      if (immediate) draw();
      return;
    }
    this.previewTimer = window.setTimeout(draw, 200);
  }
}

function preferredScrollBehavior(): ScrollBehavior {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}

function loadMarkdownVendor(): Promise<void> {
  if (window.marked && window.DOMPurify) return Promise.resolve();
  if (markdownVendor) return markdownVendor;
  markdownVendor = Promise.all([
    loadScript('/vendor/marked/marked.min.js'),
    loadScript('/vendor/dompurify/3.1.6/purify.min.js'),
  ]).then(() => undefined).catch((error: unknown) => {
    markdownVendor = null;
    throw error;
  });
  return markdownVendor;
}

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = el('script', { src, async: 'true' });
    script.addEventListener('load', () => resolve(), { once: true });
    script.addEventListener('error', () => reject(new Error(`编辑器资源加载失败：${src}`)), { once: true });
    document.head.appendChild(script);
  });
}
