// 笔记编辑会话：双类型转换、完整工具、标题/标签、上传等待与串行版本保存

import { el, clear } from '../core/dom';
import type { ClientError } from '../ipc/client';
import type { Note, NoteContent, NoteContentType } from '../ipc/notes';
import type { Notebook } from '../ipc/notebooks';
import type { Tag } from '../ipc/tags';
import type { FileMetadata } from '../ipc/files';
import type { ExportFormat } from '../ipc/export';
import { TagPicker } from './tag-picker';
import { attachDropdown, type Dropdown, type MenuItem } from './dropdown';
import { RichTextEditor, type EditorHeading, type RichTextEditorOptions } from './editor-rich';
import { MarkdownEditor } from './editor-markdown';
import { htmlToMarkdown, markdownToHtml } from './editor-conversion';
import { SaveStatus } from './save-status';
import { openConfirm } from './modal';
import { openContextMenu } from './context-menu';
import { markMenuClosed, markMenuOpened } from './menu-open-state';
import { icon, iconButton } from './icons';

interface TextEditor {
  getContent(): string;
  setContent(content: string): void;
  insertImage(url: string): void;
  insertAttachment(file: FileMetadata): void;
  pickImage(): void;
  pickAttachment(): void;
  getHeadings(): EditorHeading[];
  scrollToHeading(index: number): void;
  focus(): void;
  waitForUploads(): Promise<boolean>;
  setLivePreview?(enabled: boolean): void;
  destroy(): void;
}

/** Web 端布局下由工作台提供的编辑区外壳宿主 */
export interface NoteEditorChrome {
  titleHost: HTMLElement;
  tagHost: HTMLElement;
  statusHost: HTMLElement;
  typeHost: HTMLElement;
  toolbarHost: HTMLElement;
  actionHost: HTMLElement;
  tocHost: HTMLElement;
}

export interface NoteEditorCallbacks {
  onSave(input: {
    pid: string;
    baseVersion: number;
    title: string;
    content: string;
    contentType: NoteContentType;
    /** 用户主动点击保存为真；自动保存为假，不写入版本历史 */
    manual?: boolean;
  }): Promise<Note>;
  onError(error: ClientError): void;
  onToggleWritingMode?(): void;
  onFocusSearch?(): void;
  onConflict?(local: { title: string; content: string; baseVersion: number }): void;
  onUploadImage?(file: File): Promise<string>;
  onUploadAttachment?(file: File): Promise<FileMetadata>;
  onDownloadAttachment?(file: FileMetadata): void;
  onHistory?(): void;
  onShare?(): void;
  onExport?(format: ExportFormat): void;
  attachments?: FileMetadata[];
  tags?: Tag[];
  selectedTagPids?: string[];
  onCreateTag?(name: string): Promise<Tag>;
  onSetTags?(pids: string[]): Promise<void>;
  onMove?(): void;
  /** 可移动到的笔记本；用于构建 Web 端同款级联子菜单 */
  moveTargets?: Notebook[];
  onMoveTo?(notebookPid: string): void;
  onPin?(): void;
  onTrash?(): void;
  isPinned?: boolean | (() => boolean);
  markdownLivePreview?: boolean;
  richTextToolbarItems?: string[];
  richTextToolbarIconSize?: number;
  createdAt?: string;
  notebookName?: string;
}

interface EditorPreferences {
  markdownLivePreview?: boolean;
  richTextToolbarItems?: string[];
  richTextToolbarIconSize?: number;
}

/** 一篇笔记的完整编辑会话 */
export class NoteEditor {
  private version: number;
  private activeRevision = 0;
  private savedRevision = 0;
  private saveTimer: number | undefined;
  private savePromise: Promise<void> | null = null;
  /** 待消费的手动保存标记；自动保存飞行期间用户点了保存时置位 */
  private pendingManual = false;
  private conflicted = false;
  private saveFailed = false;
  private destroyed = false;
  private suspendEditorEvents = false;
  private switching = false;
  private switchSequence = 0;
  private status!: SaveStatus;
  private titleInput!: HTMLInputElement;
  private infoButton!: HTMLButtonElement;
  private page!: HTMLElement;
  private tagPicker: TagPicker | null = null;
  private actionsDropdown: Dropdown | null = null;
  private attachments: FileMetadata[] = [];
  private attachmentList: HTMLElement | null = null;
  private typeButtons = new Map<NoteContentType, HTMLButtonElement>();
  private toolbarItems?: string[];
  private toolbarIconSize?: number;
  private markdownLivePreview?: boolean;
  private tocObserver?: ResizeObserver;
  private tocButton?: HTMLButtonElement;
  private tocPanel: HTMLElement | null = null;
  private tocCleanup?: () => void;

  private constructor(
    private readonly container: HTMLElement,
    private content: NoteContent,
    private rich: TextEditor,
    private readonly richHost: HTMLElement,
    private readonly callbacks: NoteEditorCallbacks,
    private readonly chrome?: NoteEditorChrome,
  ) {
    this.version = content.version;
    this.toolbarItems = callbacks.richTextToolbarItems ? [...callbacks.richTextToolbarItems] : undefined;
    this.toolbarIconSize = callbacks.richTextToolbarIconSize;
    this.markdownLivePreview = callbacks.markdownLivePreview;
  }

  static async create(
    container: HTMLElement,
    content: NoteContent,
    callbacks: NoteEditorCallbacks,
    chrome?: NoteEditorChrome,
  ): Promise<NoteEditor> {
    clear(container);
    if (chrome) {
      for (const host of Object.values(chrome)) clear(host);
    }
    const page = el('div', { class: `note-editor${chrome ? ' has-web-chrome' : ''}` });
    page.dataset.editorType = content.content_type;
    const bar = el('div', { class: 'editor-bar' });
    const status = new SaveStatus();
    const more = iconButton('more', '笔记更多操作', { className: 'icon-button small editor-more' });
    const uploadButton = iconButton('image', '上传图片（支持粘贴/拖拽）', { className: 'icon-button small editor-upload', size: 15 });
    uploadButton.disabled = !callbacks.onUploadImage;
    const attachmentButton = iconButton('paperclip', '上传附件', { className: 'icon-button small editor-upload', size: 15 });
    attachmentButton.disabled = !callbacks.onUploadAttachment;
    const tocButton = iconButton('toc', '笔记目录', { className: 'icon-button small editor-toc', size: 15 });
    tocButton.setAttribute('aria-expanded', 'false');
    const infoButton = iconButton('info', '笔记信息', { className: 'icon-button small editor-upload', size: 15 });
    const saveButton = iconButton('save', '保存（Ctrl/⌘+S）', { className: 'icon-button small editor-upload', size: 15 });
    const historyButton = iconButton('history', '历史版本', { className: 'icon-button small editor-upload', size: 15 });
    historyButton.disabled = !callbacks.onHistory;
    const typeGroup = el('div', { class: 'editor-type-group', role: 'group', 'aria-label': '编辑器类型' });
    const typeButtons = new Map<NoteContentType, HTMLButtonElement>();
    for (const [type, label, iconName] of [
      ['html', '富文本', 'type'],
      ['markdown', 'Markdown', 'markdown'],
    ] as const) {
      const button = el('button', {
        class: 'editor-type-button',
        type: 'button',
        'data-note-type': type,
        'aria-pressed': 'false',
        title: label,
        'aria-label': label,
      });
      button.appendChild(icon(iconName, 15));
      typeButtons.set(type, button);
      typeGroup.appendChild(button);
    }
    const title = el('input', {
      class: 'note-title-input',
      type: 'text',
      placeholder: '无标题',
      'aria-label': '笔记标题',
    });
    title.value = content.title;
    const tags = el('div', { class: 'note-meta-row' });
    const attachmentList = el('div', { class: 'attachment-list' });
    const richHost = el('div', { class: 'editor-rich-host' });
    if (chrome) {
      chrome.statusHost.appendChild(status.element);
      chrome.typeHost.appendChild(typeGroup);
      chrome.toolbarHost.append(uploadButton, attachmentButton);
      chrome.tocHost.appendChild(tocButton);
      chrome.actionHost.append(infoButton, saveButton, historyButton, more);
      chrome.titleHost.appendChild(title);
      chrome.tagHost.appendChild(tags);
      page.append(attachmentList, richHost, chrome.tocHost);
    } else {
      bar.append(
        status.element, typeGroup, uploadButton, attachmentButton, tocButton,
        infoButton, saveButton, historyButton, more,
      );
      page.append(bar, title, tags, attachmentList, richHost);
    }
    container.appendChild(page);

    let rich: TextEditor;
    let instance: NoteEditor;
    const options = editorOptions(content.content, callbacks, () => instance.markDirty(), () => {
      void instance.flush(true);
    });
    options.toolbarHost = chrome?.toolbarHost;
    options.onUploadImage = callbacks.onUploadImage ? (file) => instance.uploadImage(file) : undefined;
    options.onUploadAttachment = callbacks.onUploadAttachment ? (file) => instance.uploadAttachment(file) : undefined;
    try {
      rich = content.content_type === 'markdown'
        ? await MarkdownEditor.create(richHost, options)
        : await RichTextEditor.create(richHost, options);
    } catch (error) {
      clear(container);
      throw error;
    }

    instance = new NoteEditor(container, content, rich, richHost, callbacks, chrome);
    instance.titleInput = title;
    instance.page = page;
    instance.tocButton = tocButton;
    instance.infoButton = infoButton;
    instance.status = status;
    instance.typeButtons = typeButtons;
    instance.attachments = [...(callbacks.attachments ?? [])];
    instance.attachmentList = attachmentList;
    instance.renderAttachments();
    instance.syncTypeButtons();
    instance.observeTocAnchor();
    // 与 Web 端 #more-menu 完全一致：置顶 → 移动（级联） → 分享 → 分隔线 → 移入回收站
    const moveChildren = buildNotebookMenu(callbacks.moveTargets ?? [], (pid) => callbacks.onMoveTo?.(pid));
    instance.actionsDropdown = attachDropdown(more, () => [
      {
        key: 'pin',
        icon: 'pin',
        label: (typeof callbacks.isPinned === 'function' ? callbacks.isPinned() : callbacks.isPinned) ? '取消置顶' : '置顶',
        disabled: !callbacks.onPin,
        onSelect: () => callbacks.onPin?.(),
      },
      {
        key: 'move',
        icon: 'move',
        label: '移动到笔记本',
        disabled: moveChildren.length === 0,
        children: moveChildren,
      },
      { key: 'share', icon: 'share', label: '分享…', disabled: !callbacks.onShare, onSelect: () => callbacks.onShare?.() },
      { key: 'divider', label: '', divider: true },
      { key: 'trash', icon: 'trash', label: '移入回收站', danger: true, disabled: !callbacks.onTrash, onSelect: () => callbacks.onTrash?.() },
    ]);
    if (callbacks.onSetTags && callbacks.onCreateTag) {
      instance.tagPicker = new TagPicker(tags, {
        tags: callbacks.tags ?? [],
        selectedPids: callbacks.selectedTagPids ?? [],
        onCreate: callbacks.onCreateTag,
        onChange: callbacks.onSetTags,
        onError: callbacks.onError,
      });
    } else {
      tags.textContent = '标签不可用';
    }
    uploadButton.addEventListener('click', () => instance.rich.pickImage());
    attachmentButton.addEventListener('click', () => instance.rich.pickAttachment());
    tocButton.addEventListener('click', () => instance.toggleToc());
    infoButton.addEventListener('click', () => instance.openInfo());
    saveButton.addEventListener('click', () => void instance.flush(true));
    historyButton.addEventListener('click', () => callbacks.onHistory?.());
    title.addEventListener('input', () => instance.markDirty());
    for (const [type, button] of typeButtons) {
      button.addEventListener('click', () => instance.requestSwitchType(type));
    }
    return instance;
  }

  hasUnsavedChanges(): boolean {
    return this.switching || this.activeRevision !== this.savedRevision || this.conflicted || this.saveFailed;
  }

  focus(): void {
    this.rich.focus();
  }

  /** 偏好保存后立即应用；富文本工具变化时保留当前正文并重建编辑器 */
  async applyPreferences(preferences: EditorPreferences): Promise<void> {
    if (this.destroyed) return;
    if (preferences.markdownLivePreview !== undefined) {
      this.markdownLivePreview = preferences.markdownLivePreview;
      this.rich.setLivePreview?.(preferences.markdownLivePreview);
    }
    const nextItems = preferences.richTextToolbarItems ?? this.toolbarItems;
    const nextSize = preferences.richTextToolbarIconSize ?? this.toolbarIconSize;
    if (this.content.content_type === 'markdown') {
      this.toolbarItems = nextItems ? [...nextItems] : undefined;
      this.toolbarIconSize = nextSize;
      return;
    }
    const itemsChanged = JSON.stringify(nextItems ?? null) !== JSON.stringify(this.toolbarItems ?? null);
    const sizeChanged = nextSize !== this.toolbarIconSize;
    if (!itemsChanged && !sizeChanged) return;
    const previousItems = this.toolbarItems;
    const previousSize = this.toolbarIconSize;
    if (!(await this.rich.waitForUploads())) {
      throw new Error('请先完成或重试失败的上传，再更新工具栏');
    }
    const body = this.rich.getContent();
    this.suspendEditorEvents = true;
    try {
      this.rich.destroy();
      this.toolbarItems = nextItems ? [...nextItems] : undefined;
      this.toolbarIconSize = nextSize;
      this.rich = await this.createEditor('html', body);
    } catch (error) {
      this.toolbarItems = previousItems;
      this.toolbarIconSize = previousSize;
      this.rich = await this.createEditor('html', body);
      this.callbacks.onError(asClientError(error, '工具栏更新失败，已恢复原编辑器'));
    } finally {
      this.suspendEditorEvents = false;
      this.observeTocAnchor();
    }
  }

  /** 用服务器版本替换冲突现场，调用方需先保留需要的本地副本 */
  replaceWithServer(content: NoteContent): void {
    if (this.content.content_type === content.content_type) {
      this.content = content;
      this.version = content.version;
      this.titleInput.value = content.title;
      this.rich.setContent(content.content);
      this.resetRevisions();
      return;
    }
    void this.replaceEditorWithServer(content);
  }

  /** 仅在草稿安全保存后销毁；返回 false 时保留当前页面 */
  async destroy(): Promise<boolean> {
    const clean = await this.flush();
    if (!clean) return false;
    this.destroyed = true;
    this.switchSequence += 1;
    window.clearTimeout(this.saveTimer);
    this.closeToc();
    this.tagPicker?.destroy();
    this.actionsDropdown?.destroy();
    this.tocObserver?.disconnect();
    this.rich.destroy();
    clear(this.container);
    if (this.chrome) {
      for (const host of Object.values(this.chrome)) clear(host);
    }
    return true;
  }

  /** 保存当前草稿；manual 为真时写入版本历史并递增版本号（用户主动点击保存） */
  async flush(manual = false): Promise<boolean> {
    if (this.destroyed) return true;
    if (this.switching) return false;
    this.saveFailed = false;
    window.clearTimeout(this.saveTimer);
    if (manual) this.pendingManual = true;
    if (this.savePromise) await this.savePromise;
    const uploadsReady = await this.rich.waitForUploads();
    if (!uploadsReady) {
      this.saveFailed = true;
      this.status.update('error');
      this.callbacks.onError({ code: 'UPLOAD_PENDING', message: '请先完成或重试失败的上传，再保存笔记' });
      return false;
    }
    // 手动保存即使正文无改动也要发一次请求，才能在版本历史里留下一条记录。
    if (manual && !this.conflicted && !this.saveFailed) {
      await this.saveNow();
    }
    while (this.activeRevision !== this.savedRevision && !this.conflicted && !this.saveFailed) {
      await this.saveNow();
    }
    return this.activeRevision === this.savedRevision && !this.conflicted && !this.saveFailed;
  }

  private requestSwitchType(nextType: NoteContentType): void {
    if (nextType === this.content.content_type || this.switching || this.destroyed) return;
    const run = (): void => {
      void this.switchType(nextType).catch((error: unknown) => {
        this.callbacks.onError(asClientError(error, '格式转换失败，原内容已保留'));
      });
    };
    if (this.rich.getContent().trim()) {
      openConfirm({
        title: '切换编辑器类型',
        message: '富文本与 Markdown 的格式互不兼容，切换后当前内容的排版可能变化，确定切换吗？',
        confirmText: '切换并转换正文',
        onConfirm: run,
      });
    } else {
      run();
    }
  }

  private async switchType(nextType: NoteContentType): Promise<void> {
    if (this.savePromise) await this.savePromise;
    if (!(await this.rich.waitForUploads())) {
      throw new Error('请先完成或重试失败的上传，再切换编辑器类型');
    }
    const sequence = ++this.switchSequence;
    const revision = this.activeRevision;
    const originalType = this.content.content_type;
    const originalBody = this.rich.getContent();
    this.switching = true;
    this.status.update('saving');
    try {
      const converted = nextType === 'markdown'
        ? await htmlToMarkdown(originalBody)
        : await markdownToHtml(originalBody);
      if (this.destroyed || sequence !== this.switchSequence || revision !== this.activeRevision) {
        throw new Error('转换期间检测到新的输入，已取消转换并保留当前内容');
      }
      this.suspendEditorEvents = true;
      this.rich.destroy();
      try {
        this.rich = await this.createEditor(nextType, converted);
      } catch (error) {
        // 新编辑器创建失败时按原类型恢复，绝不让旧正文随失败一起丢失。
        this.rich = await this.createEditor(originalType, originalBody);
        throw error;
      } finally {
        this.suspendEditorEvents = false;
      }
      this.content = { ...this.content, content_type: nextType, content: converted };
      this.syncTypeButtons();
      this.observeTocAnchor();
      this.status.update('dirty');
      this.markDirty();
    } finally {
      this.switching = false;
    }
  }

  private async replaceEditorWithServer(content: NoteContent): Promise<void> {
    const sequence = ++this.switchSequence;
    const originalType = this.content.content_type;
    const originalBody = this.rich.getContent();
    this.suspendEditorEvents = true;
    try {
      this.rich.destroy();
      this.rich = await this.createEditor(content.content_type, content.content);
      if (sequence !== this.switchSequence || this.destroyed) return;
      this.content = content;
      this.version = content.version;
      this.titleInput.value = content.title;
      this.syncTypeButtons();
      this.resetRevisions();
    } catch (error) {
      this.rich = await this.createEditor(originalType, originalBody);
      this.callbacks.onError(asClientError(error, '服务器版本加载失败，已恢复当前编辑器'));
    } finally {
      this.suspendEditorEvents = false;
    }
  }

  private createEditor(type: NoteContentType, initialContent: string): Promise<TextEditor> {
    const options = editorOptions(initialContent, this.callbacks, () => this.markDirty(), () => {
      void this.flush(true);
    });
    options.toolbarItems = this.toolbarItems;
    options.toolbarIconSize = this.toolbarIconSize;
    options.previewEnabled = this.markdownLivePreview;
    options.toolbarHost = this.chrome?.toolbarHost;
    options.onUploadImage = this.callbacks.onUploadImage ? (file) => this.uploadImage(file) : undefined;
    options.onUploadAttachment = this.callbacks.onUploadAttachment ? (file) => this.uploadAttachment(file) : undefined;
    return type === 'markdown'
      ? MarkdownEditor.create(this.richHost, options)
      : RichTextEditor.create(this.richHost, options);
  }

  private observeTocAnchor(): void {
    this.tocObserver?.disconnect();
    this.syncTocTop();
    const header = this.richHost.querySelector<HTMLElement>('.tox-editor-header');
    if (!header || typeof ResizeObserver === 'undefined') return;
    this.tocObserver = new ResizeObserver(() => this.syncTocTop());
    this.tocObserver.observe(header);
  }

  private syncTocTop(): void {
    if (this.content.content_type !== 'html') {
      this.page.style.removeProperty('--toc-top');
      return;
    }
    const header = this.richHost.querySelector<HTMLElement>('.tox-editor-header');
    const height = header?.getBoundingClientRect().height ?? 0;
    this.page.style.setProperty('--toc-top', `${Math.round(height + 20)}px`);
  }

  private syncTypeButtons(): void {
    this.page.dataset.editorType = this.content.content_type;
    this.syncTocTop();
    for (const [type, button] of this.typeButtons) {
      const active = type === this.content.content_type;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    }
  }

  private toggleToc(): void {
    if (this.tocPanel) {
      this.closeToc();
      return;
    }

    // 与 Web 端 .le-toc-panel 一致：锚定目录按钮的轻量浮层，不占正文宽度。
    const panel = el('div', { class: 'le-toc-panel', role: 'menu', 'aria-label': '笔记标题目录' });
    const list = el('div', { class: 'le-toc-list', role: 'none' });
    const headings = this.rich.getHeadings();
    if (headings.length === 0) {
      list.appendChild(el('p', { class: 'le-toc-empty' }, '暂无标题'));
    } else {
      headings.forEach((heading, index) => {
        const button = el('button', {
          class: 'le-toc-item',
          type: 'button',
          role: 'menuitem',
          style: `padding-left:${10 + (heading.level - 1) * 12}px`,
          title: heading.text,
        }, heading.text);
        button.addEventListener('click', () => {
          this.closeToc();
          this.rich.scrollToHeading(index);
        });
        list.appendChild(button);
      });
    }
    panel.appendChild(list);

    const host = this.chrome?.tocHost ?? this.tocButton?.parentElement;
    if (!host) return;
    // 在浮层挂载前标记打开，避免把浮层自身滚动条计入底层滚动容器。
    markMenuOpened();
    host.appendChild(panel);
    this.tocPanel = panel;
    this.tocButton?.classList.add('is-active');
    this.tocButton?.setAttribute('aria-expanded', 'true');

    const onDocMousedown = (event: MouseEvent): void => {
      const target = event.target;
      if (target instanceof Node && (panel.contains(target) || this.tocButton?.contains(target))) return;
      this.closeToc();
    };
    const onKeydown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      this.closeToc();
      this.tocButton?.focus();
    };
    document.addEventListener('mousedown', onDocMousedown, true);
    document.addEventListener('keydown', onKeydown, true);
    this.tocCleanup = () => {
      document.removeEventListener('mousedown', onDocMousedown, true);
      document.removeEventListener('keydown', onKeydown, true);
    };
  }

  private closeToc(): void {
    if (!this.tocPanel) return;
    this.tocPanel.remove();
    this.tocPanel = null;
    this.tocCleanup?.();
    this.tocCleanup = undefined;
    this.tocButton?.classList.remove('is-active');
    this.tocButton?.setAttribute('aria-expanded', 'false');
    markMenuClosed();
  }

  private openInfo(): void {
    // 与 Web 端 openNoteInfo 一致：锚定信息按钮的只读浮层，只展示创建/更新时间。
    openContextMenu(this.infoButton, [
      { key: 'created', icon: 'plus', label: `创建时间：${formatFullTime(this.callbacks.createdAt)}` },
      { key: 'updated', icon: 'history', label: `更新时间：${formatFullTime(this.content.updated_at)}` },
    ]);
  }

  private resetRevisions(): void {
    this.activeRevision = 0;
    this.savedRevision = 0;
    this.conflicted = false;
    this.saveFailed = false;
    this.status.update('clean');
  }

  private renderAttachments(): void {
    if (!this.attachmentList) return;
    clear(this.attachmentList);
    for (const file of this.attachments) {
      const card = el('div', { class: 'attachment-card' });
      card.appendChild(el('span', {}, `附件：${file.original_name}`));
      const download = el('button', { type: 'button' }, '下载');
      download.addEventListener('click', () => this.callbacks.onDownloadAttachment?.(file));
      card.appendChild(download);
      this.attachmentList.appendChild(card);
    }
  }

  private async uploadAttachment(file: File): Promise<FileMetadata> {
    if (!this.callbacks.onUploadAttachment) throw new Error('附件上传不可用');
    this.status.update('uploading');
    try {
      const metadata = await this.callbacks.onUploadAttachment(file);
      this.attachments.push(metadata);
      this.renderAttachments();
      this.markDirty();
      return metadata;
    } catch (error) {
      this.status.update('error');
      this.callbacks.onError(error as ClientError);
      throw error;
    }
  }

  private async uploadImage(file: File): Promise<string> {
    if (!this.callbacks.onUploadImage) throw new Error('图片上传不可用');
    this.status.update('uploading');
    try {
      const url = await this.callbacks.onUploadImage(file);
      this.markDirty();
      return url;
    } catch (error) {
      this.status.update('error');
      this.callbacks.onError(error as ClientError);
      throw error;
    }
  }

  private markDirty(): void {
    if (this.destroyed || this.suspendEditorEvents) return;
    this.activeRevision += 1;
    this.conflicted = false;
    this.saveFailed = false;
    this.status.update('dirty');
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      void this.flush();
    }, 1500);
  }

  private async saveNow(): Promise<void> {
    if (this.savePromise) return this.savePromise;
    // 消费手动保存标记：用户在自动保存飞行期间点了保存，也要产生一条版本历史。
    const manual = this.pendingManual;
    this.pendingManual = false;
    const revision = this.activeRevision;
    const title = this.titleInput.value;
    const body = this.rich.getContent();
    const contentType = this.content.content_type;
    this.status.update('saving');
    this.savePromise = (async () => {
      try {
        const saved = await this.callbacks.onSave({
          pid: this.content.pid,
          baseVersion: this.version,
          title,
          content: body,
          contentType,
          manual,
        });
        this.version = saved.version;
        this.content = { ...this.content, ...saved, content: body, content_type: contentType };
        this.savedRevision = Math.max(this.savedRevision, revision);
        if (this.activeRevision === this.savedRevision) this.status.update('saved');
      } catch (error) {
        const clientError = error as ClientError;
        if (clientError.code === 'CONFLICT_VERSION') {
          this.conflicted = true;
          this.status.update('conflict');
          this.callbacks.onConflict?.({ title, content: body, baseVersion: this.version });
        } else {
          this.saveFailed = true;
          this.status.update(clientError.code === 'NETWORK_OFFLINE' ? 'offline' : 'error');
        }
        this.callbacks.onError(clientError);
      }
    })().finally(() => {
      this.savePromise = null;
    });
    return this.savePromise;
  }
}

function editorOptions(
  initialContent: string,
  callbacks: NoteEditorCallbacks,
  onChange: () => void,
  onSaveShortcut: () => void,
): RichTextEditorOptions & { previewEnabled?: boolean; toolbarHost?: HTMLElement } {
  return {
    initialContent,
    onChange,
    onSaveShortcut,
    onToggleWritingMode: callbacks.onToggleWritingMode,
    onFocusSearch: callbacks.onFocusSearch,
    onUploadImage: callbacks.onUploadImage,
    onUploadAttachment: callbacks.onUploadAttachment,
    onUploadError: callbacks.onError,
    previewEnabled: callbacks.markdownLivePreview,
    toolbarItems: callbacks.richTextToolbarItems,
    toolbarIconSize: callbacks.richTextToolbarIconSize,
  };
}

function asClientError(error: unknown, fallback: string): ClientError {
  if (error && typeof error === 'object' && 'code' in error && 'message' in error) {
    return error as ClientError;
  }
  return { code: 'EDITOR_CONVERSION_FAILED', message: error instanceof Error ? error.message : fallback };
}

/** 递归构建 Web 端同款笔记本级联菜单；叶子点击直接移动 */
function buildNotebookMenu(
  notebooks: Notebook[],
  onPick: (notebookPid: string) => void,
): MenuItem[] {
  const childrenOf = (parentPid: string | null): Notebook[] =>
    notebooks.filter((notebook) => notebook.parent_pid === parentPid);
  const build = (parentPid: string | null): MenuItem[] =>
    childrenOf(parentPid).map((notebook) => {
      const children = build(notebook.pid);
      if (children.length > 0) {
        return { key: notebook.pid, label: notebook.title, icon: 'folder', children };
      }
      return { key: notebook.pid, label: notebook.title, icon: 'folder', onSelect: () => onPick(notebook.pid) };
    });
  return build(null);
}

/** YYYY-MM-DD HH:mm:ss，与 Web 端 formatFullTime 一致 */
function formatFullTime(value?: string): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (part: number): string => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
