// TinyMCE 7 富文本封装：完整 Web 工具、上传占位/重试、目录与销毁生命周期

// TinyMCE 运行时直接纳入 bundle，避免 WebView 动态脚本加载被 CSP 拦截
// @ts-ignore -  vendored UMD 资源无类型声明
import '../vendor/tinymce.js';

import { el } from '../core/dom';
import type { FileMetadata } from '../ipc/files';
import {
  buildRichToolbarString,
  clampRichToolbarIconSize,
  normalizeRichToolbarItems,
} from './rich-text-tools';

interface TinyEditorEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  target?: HTMLElement;
  clipboardData?: DataTransfer;
  dataTransfer?: DataTransfer;
  preventDefault(): void;
}

interface TinyButtonApi {
  setEnabled(enabled: boolean): void;
}

interface TinyEditor {
  on(events: string, callback: (event: TinyEditorEvent) => void): void;
  off(events: string): void;
  remove(): void;
  getContent(): string;
  setContent(content: string): void;
  insertContent(content: string): void;
  setDirty(dirty: boolean): void;
  getBody(): HTMLElement;
  /** 返回 TinyMCE 绑定的原始元素（textarea）。 */
  getElement(): HTMLElement;
  /** 初始化是否已完成；用于判断正文是否已按主题上色。 */
  readonly initialized: boolean;
  execCommand(command: string, ui: boolean, value?: string): void;
  nodeChanged(): void;
  focus(): void;
  undoManager: { clear(): void };
  ui: {
    registry: {
      addButton(name: string, config: {
        icon: string;
        tooltip: string;
        onAction(): void;
        onSetup?(api: TinyButtonApi): (() => void) | void;
      }): void;
      addSplitButton(name: string, config: {
        icon: string;
        tooltip: string;
        fetch(callback: (items: Array<Record<string, string>>) => void): void;
        onAction(): void;
        onItemAction(api: TinyButtonApi, value: string): void;
      }): void;
    };
  };
}

interface TinyMCEOptions {
  target: HTMLTextAreaElement;
  base_url: string;
  suffix: string;
  license_key: string;
  language: string;
  language_url: string;
  height: string;
  menubar: boolean;
  statusbar: boolean;
  branding: boolean;
  promotion: boolean;
  resize: boolean;
  plugins: string;
  toolbar: string | false;
  toolbar_mode: string;
  browser_spellcheck: boolean;
  convert_urls: boolean;
  allow_script_urls: boolean;
  allow_html_data_urls: boolean;
  allow_svg_data_urls: boolean;
  link_rel: string;
  block_formats: string;
  font_size_formats: string;
  font_family_formats: string;
  quickbars_selection_toolbar: string;
  quickbars_insert_toolbar: false;
  quickbars_image_toolbar: false;
  table_toolbar: string;
  table_grid: boolean;
  insertdatetime_formats: string[];
  insertdatetime_element: false;
  help_tabs: string[];
  skin: string;
  content_css: false;
  content_style: string;
  body_class: string;
  relative_urls: boolean;
  remove_script_host: boolean;
  paste_data_images: boolean;
  valid_elements: string;
  valid_styles: Record<string, string>;
  valid_classes: Record<string, string>;
  table_default_attributes: Record<string, string>;
  link_assume_external_targets: boolean;
  link_context_toolbar: boolean;
  setup(editor: TinyEditor): void;
}

interface TinyMCEStatic {
  init(options: TinyMCEOptions): Promise<TinyEditor[]>;
  IconManager?: { get(name: string): { icons?: Record<string, string> } | null };
}

declare global {
  interface Window {
    tinymce?: TinyMCEStatic;
  }
}

export interface EditorHeading {
  level: number;
  text: string;
}

export interface RichTextEditorOptions {
  initialContent: string;
  onChange(content: string): void;
  onSaveShortcut(): void;
  /** TinyMCE iframe 内触发的工作台写作模式快捷键。 */
  onToggleWritingMode?(): void;
  /** TinyMCE iframe 内触发的全局搜索快捷键。 */
  onFocusSearch?(): void;
  onUploadImage?(file: File): Promise<string>;
  onUploadAttachment?(file: File): Promise<FileMetadata>;
  onUploadError?(error: unknown): void;
  toolbarItems?: string[];
  toolbarIconSize?: number;
}

const CONTENT_STYLE = `
body.le-body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;font-size:16px;line-height:1.85;color:#1f211e;background:#fff;padding:26px 56px 60px;max-width:780px;min-height:420px;margin:0}
body.le-body.le-dark{color:#f0f1eb;background:#20231f}body.le-body p{margin:.65em 0}body.le-body h1{font-size:1.75em}body.le-body h2{font-size:1.45em}body.le-body h3{font-size:1.2em}
body.le-body blockquote{margin:1em 0;padding:12px 18px;border-left:3px solid #855807;background:#f8eed8;color:#555b52}body.le-body.le-dark blockquote{background:#3c321f;color:#c5cabe;border-left-color:#e3b85f}
body.le-body code{font-family:ui-monospace,Consolas,monospace;background:#efefe9;padding:2px 5px;border-radius:4px}body.le-body pre{padding:16px;background:#efefe9;border-radius:8px;overflow:auto}body.le-body pre code{background:transparent}body.le-body.le-dark code,body.le-body.le-dark pre{background:#292c27}
body.le-body table{border-collapse:collapse;width:100%;margin:1em 0}body.le-body th,body.le-body td{border:1px solid #dddfd7;padding:8px 11px;text-align:left}body.le-body.le-dark th,body.le-body.le-dark td{border-color:#3b4038}body.le-body img{max-width:100%;border-radius:8px}
.le-up{margin:.5em 0;padding:10px 12px;border:1px dashed #855807;border-radius:7px;background:#f8eed8;color:#855807;cursor:default;user-select:none}.le-up.le-up-fail{cursor:pointer;color:#ad2b22;background:#fbeae7;border-color:#ad2b22}`;

/** 当前是否深色主题 */
function isDarkTheme(): boolean {
  return document.documentElement.dataset.theme === 'dark';
}

/**
 * 生成 iframe 正文样式：html/body 根底色随主题写死。
 * content_style 与 iframe 文档一同写入，iframe 诞生起即为深色，无白闪窗口。
 * 底色用 html body 提高特指性，覆盖 CONTENT_STYLE 里 body.le-body 的默认白底。
 */
function contentStyleForTheme(): string {
  const dark = isDarkTheme();
  const root = dark
    ? 'html{background:#20231f;color-scheme:dark}html body{background:#20231f;color:#f0f1eb}'
    : 'html{background:#fff;color-scheme:light}html body{background:#fff;color:#1f211e}';
  return `${root}\n${CONTENT_STYLE}`;
}

/** 富文本编辑器实例 */
export class RichTextEditor {
  private readonly pending = new Set<Promise<void>>();
  private readonly failed = new Set<string>();
  private readonly jobs = new Map<string, { retry: () => void }>();
  private uploadSequence = 0;
  private destroyed = false;

  private constructor(
    private readonly editor: TinyEditor,
    private readonly options: RichTextEditorOptions,
  ) {}

  static async create(
    container: HTMLElement,
    options: RichTextEditorOptions,
  ): Promise<RichTextEditor> {
    const tinymce = await loadTinyMCE();
    const textarea = el('textarea', { 'aria-label': '笔记正文编辑区' });
    textarea.value = options.initialContent;
    container.replaceChildren(textarea);
    const iconSize = clampRichToolbarIconSize(options.toolbarIconSize);
    // 与 Web 端 editor.js 一致：图标尺寸驱动按钮、下拉文字/箭头和间距。
    container.style.setProperty('--rich-icon-size', `${iconSize}px`);
    container.style.setProperty('--le-tb-icon', `${iconSize}px`);
    container.style.setProperty('--le-tb-gap', `clamp(1px, calc(${iconSize}px * .25 - 2px), 4px)`);
    container.style.setProperty('--le-tb-pad', `clamp(4px, calc(${iconSize}px * .25 + 1px), 7px)`);
    let instance: RichTextEditor | null = null;
    // content_style 随 iframe 文档一同写入，iframe 诞生起就是当前主题底色，
    // 不存在「文档已创建、样式未注入」的白闪窗口。主题在 init 那一刻实时读取，
    // 保证切换笔记/类型/工具栏引起的编辑器重建也拿到当前主题。
    const contentStyle = contentStyleForTheme();
    const editors = await tinymce.init({
      target: textarea,
      base_url: tinyMCEBaseUrl(),
      suffix: '.min',
      license_key: 'gpl',
      language: 'zh_CN',
      language_url: `${tinyMCEBaseUrl()}/langs/zh_CN.js`,
      height: '100%',
      menubar: false,
      statusbar: false,
      branding: false,
      promotion: false,
      resize: true,
      plugins: 'link table lists autolink quickbars searchreplace preview '
        + 'visualblocks charmap insertdatetime nonbreaking fullscreen help',
      toolbar: buildRichToolbarString(options.toolbarItems) || false,
      toolbar_mode: 'wrap',
      browser_spellcheck: true,
      convert_urls: false,
      allow_script_urls: false,
      allow_html_data_urls: false,
      allow_svg_data_urls: false,
      link_rel: 'noopener noreferrer',
      block_formats: '正文=p;标题1=h1;标题2=h2;标题3=h3;标题4=h4',
      font_size_formats: '10px 12px 14px 16px 18px 24px 32px 48px',
      font_family_formats: '默认=-apple-system,BlinkMacSystemFont,Segoe UI,PingFang SC,Microsoft YaHei,sans-serif;'
        + '宋体=SimSun;黑体=SimHei;微软雅黑=Microsoft YaHei;苹方=PingFang SC;楷体=KaiTi;仿宋=FangSong;隶书=LiSu;幼圆=YouYuan;'
        + 'Arial=Arial;Georgia=Georgia;Times New Roman=Times New Roman;Courier New=Courier New;Verdana=Verdana;Tahoma=Tahoma;Consolas=Consolas;Menlo=Menlo;Monaco=Monaco',
      quickbars_selection_toolbar: 'bold italic underline | quicklink h2 h3 blockquote',
      quickbars_insert_toolbar: false,
      quickbars_image_toolbar: false,
      table_toolbar: 'tableprops tabledelete | tableinsertrowbefore tableinsertrowafter tabledeleterow '
        + '| tableinsertcolbefore tableinsertcolafter tabledeletecol',
      table_grid: true,
      insertdatetime_formats: ['%Y-%m-%d', '%H:%M', '%Y-%m-%d %H:%M'],
      insertdatetime_element: false,
      help_tabs: ['shortcuts', 'keyboardnav'],
      skin: 'oxide',
      content_css: false,
      content_style: contentStyle,
      body_class: isDarkTheme() ? 'le-body le-dark' : 'le-body',
      relative_urls: false,
      remove_script_host: false,
      paste_data_images: false,
      valid_elements: [
        'p[style],br,hr,h1[style],h2[style],h3[style],h4[style],strong/b,em/i,u,s,sup,sub',
        'span[style],mark[style],div[style]',
        'ul,ol,li,blockquote,pre,code',
        'a[href|title|target|rel],img[src|alt]',
        'table,thead,tbody,tr,th[colspan|rowspan],td[colspan|rowspan]',
      ].join(','),
      valid_styles: {
        span: 'color,background-color,font-size,font-family', mark: 'color,background-color,font-size,font-family',
        p: 'text-align', h1: 'text-align', h2: 'text-align', h3: 'text-align', h4: 'text-align', div: 'text-align',
      },
      valid_classes: { '*': '' },
      table_default_attributes: {},
      link_assume_external_targets: false,
      link_context_toolbar: true,
      setup: (editor) => {
        instance = new RichTextEditor(editor, options);
        instance.setupEditor();
      },
    });
    const editor = editors[0];
    if (!editor) throw new Error('TinyMCE 初始化失败');
    // setup 必定同步执行；保留显式防御，避免第三方初始化行为变化导致空实例。
    if (!instance) throw new Error('TinyMCE 实例注册失败');
    return instance;
  }

  private setupEditor(): void {
    const editor = this.editor;
    const options = this.options;
    // ---- 深色模式首帧防白闪 ----
    // TinyMCE 用 srcdoc 一次性创建 iframe 文档（iframeHTML 内只有 meta，没有 content_style），
    // content_style 要到 init 阶段才被 addStyle 注入，iframe 文档解析首帧因此是浏览器默认白底。
    // WebKitGTK 上 iframe 元素的 color-scheme 不决定嵌入文档画布底色，所以改用遮罩：
    // iframe 刚插入 DOM（文档尚未加载）时就在编辑区盖一层主题底色，
    // 等 TinyMCE 初始化完成、正文已按主题上色后再撤掉，整个白帧窗口用户都看不到。
    // 不改写 srcdoc：那会让 TinyMCE 的 load 回调因 unbind 不再执行，初始正文写不进去。
    let guarded = false;
    // 直接在容器里查编辑 iframe，不依赖 getBody()——iframe 刚插入 DOM 时文档尚未加载，
    // getBody() 可能取不到，遮罩就放不上，白帧仍会漏出来。
    const findFrame = (): HTMLIFrameElement | null => {
      const root = editor.getElement()?.parentElement ?? document.body;
      return root.querySelector<HTMLIFrameElement>('.tox-edit-area__iframe');
    };
    const placeGuard = (frame: HTMLIFrameElement): void => {
      const dark = isDarkTheme();
      frame.style.colorScheme = dark ? 'dark' : 'light';
      frame.style.background = dark ? '#20231f' : '#ffffff';
      if (guarded) return;
      const host = frame.parentElement;
      if (!host) return;
      guarded = true;
      const mask = document.createElement('div');
      mask.className = 'le-iframe-guard';
      mask.style.cssText = 'position:absolute;inset:0;background:var(--bg-surface);z-index:2;pointer-events:none';
      host.appendChild(mask);
      // 撤遮罩要等浏览器用最终样式完成一次绘制，否则撤除瞬间会闪出未上色的内容
      const drop = (): void => {
        requestAnimationFrame(() => requestAnimationFrame(() => mask.remove()));
      };
      if (editor.initialized) {
        // 初始化已完成，正文早已按主题上色，直接撤掉
        drop();
        return;
      }
      editor.on('init', drop);
      window.setTimeout(drop, 2000);
    };
    const guardFrame = (): void => {
      const frame = findFrame();
      if (!frame) return;
      placeGuard(frame);
    };
    const frameObserver = new MutationObserver(() => {
      if (guarded) {
        frameObserver.disconnect();
        return;
      }
      guardFrame();
    });
    frameObserver.observe(document.body, { childList: true, subtree: true });
    editor.on('remove', () => frameObserver.disconnect());
    editor.on('PreInit', () => {
      const body = editor.getBody();
      const root = body?.ownerDocument?.documentElement;
      const dark = isDarkTheme();
      if (root) {
        root.style.background = dark ? '#20231f' : '#ffffff';
        root.style.colorScheme = dark ? 'dark' : 'light';
      }
      // content_style 已随文档写入深色底色，这里再内联一次兜底：
      // 覆盖 content_style 注入前可能存在的默认白底，并挂上 le-dark 类，
      // 让正文区的深色规则（body.le-body.le-dark）立即生效。
      if (body) {
        body.style.background = dark ? '#20231f' : '#ffffff';
        body.style.color = dark ? '#f0f1eb' : '#1f211e';
        body.classList.toggle('le-dark', dark);
      }
      guardFrame();
    });
    const changed = (): void => {
      if (!this.destroyed) options.onChange(editor.getContent());
    };
    editor.on('input change undo redo', changed);
    editor.on('keydown', (event) => {
      if (!event.ctrlKey && !event.metaKey) return;
      const key = event.key.toLowerCase();
      if (key === 's') {
        event.preventDefault();
        options.onSaveShortcut();
      } else if (key === 'e' && options.onToggleWritingMode) {
        event.preventDefault();
        options.onToggleWritingMode();
      } else if (key === 'k' && options.onFocusSearch) {
        event.preventDefault();
        options.onFocusSearch();
      }
    });

    editor.ui.registry.addSplitButton('lealign', {
      icon: 'align-left', tooltip: '对齐方式',
      fetch: (callback) => callback([
        { type: 'choiceitem', icon: 'align-left', text: '左对齐', value: 'left' },
        { type: 'choiceitem', icon: 'align-center', text: '居中', value: 'center' },
        { type: 'choiceitem', icon: 'align-right', text: '右对齐', value: 'right' },
        { type: 'choiceitem', icon: 'align-justify', text: '两端对齐', value: 'justify' },
      ]),
      onAction: () => editor.execCommand('JustifyLeft', false),
      onItemAction: (_api, value) => {
        const command = { left: 'JustifyLeft', center: 'JustifyCenter', right: 'JustifyRight', justify: 'JustifyFull' }[value];
        if (command) editor.execCommand(command, false);
      },
    });
    editor.ui.registry.addButton('lequote', {
      icon: 'quote', tooltip: '引用块',
      onAction: () => editor.execCommand('FormatBlock', false, 'blockquote'),
    });
    editor.ui.registry.addButton('lecode', {
      icon: 'format-code', tooltip: '代码块',
      onAction: () => editor.execCommand('FormatBlock', false, 'pre'),
    });
    editor.ui.registry.addButton('leimage', {
      icon: 'image', tooltip: '上传图片（支持粘贴/拖拽）',
      onAction: () => this.pickImage(),
      onSetup: (api) => {
        api.setEnabled(Boolean(options.onUploadImage));
        return () => undefined;
      },
    });
    editor.ui.registry.addButton('leattachment', {
      icon: 'new-document', tooltip: '上传附件',
      onAction: () => this.pickAttachment(),
      onSetup: (api) => {
        api.setEnabled(Boolean(options.onUploadAttachment));
        return () => undefined;
      },
    });

    editor.on('paste', (event) => this.uploadClipboardImages(event.clipboardData?.files ?? null, event));
    editor.on('dragover', (event) => event.preventDefault());
    editor.on('drop', (event) => this.uploadClipboardImages(event.dataTransfer?.files ?? null, event));
    editor.on('click', (event) => {
      const target = event.target?.closest('[data-le-up]');
      if (target?.getAttribute('data-le-state') === 'fail') {
        this.jobs.get(target.getAttribute('data-le-up') || '')?.retry();
      }
    });

    // 与 Web 端一致：TinyMCE 内置 SVG 只有 width/height，没有 viewBox，
    // 缩放时需要补 viewBox 才能等比缩小，否则下拉箭头/图标会被裁切。
    const fixIcons = (): void => {
      document.querySelectorAll('.tox svg:not([viewBox])').forEach((svg) => {
        const width = svg.getAttribute('width');
        const height = svg.getAttribute('height');
        if (width && height) svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
      });
    };
    editor.on('init PreInit ToolbarRender AfterRender', fixIcons);
    if (typeof MutationObserver !== 'undefined') {
      const observer = new MutationObserver(fixIcons);
      observer.observe(document.body, { childList: true, subtree: true });
      editor.on('destroy', () => observer.disconnect());
    }
    const observer = new MutationObserver(fixIcons);
    const themeObserver = new MutationObserver(() => this.syncTheme());
    editor.on('init', () => {
      fixIcons();
      this.syncTheme();
      // 初始化期间不观察全局 DOM，避免工具渲染与图标修复相互触发。
      observer.observe(document.body, { childList: true, subtree: true });
      themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    });
    const originalRemove = editor.remove.bind(editor);
    editor.remove = () => {
      observer.disconnect();
      themeObserver.disconnect();
      originalRemove();
    };
  }

  private syncTheme(): void {
    const body = this.editor.getBody();
    if (!body) return;
    const dark = isDarkTheme();
    body.classList.toggle('le-dark', dark);
    body.style.background = dark ? '#20231f' : '#ffffff';
    body.style.color = dark ? '#f0f1eb' : '#1f211e';
    const root = body.ownerDocument?.documentElement;
    if (root) {
      root.style.background = dark ? '#20231f' : '#ffffff';
      root.style.colorScheme = dark ? 'dark' : 'light';
    }
  }

  private uploadClipboardImages(files: FileList | null, event: TinyEditorEvent): void {
    if (!this.options.onUploadImage || !files) return;
    const images = Array.from(files).filter((file) => file.type.startsWith('image/'));
    if (images.length === 0) return;
    event.preventDefault();
    for (const file of images) this.startUpload(file, 'image');
  }

  private startUpload(file: File, kind: 'image' | 'attachment'): void {
    const id = `upload-${Date.now()}-${++this.uploadSequence}`;
    this.failed.delete(id);
    this.editor.insertContent(`<p data-le-up="${id}" contenteditable="false"></p>`);
    const placeholder = this.editor.getBody().querySelector(`[data-le-up="${id}"]`);
    if (placeholder) {
      placeholder.classList.add('le-up');
      placeholder.setAttribute('data-le-state', 'uploading');
      placeholder.textContent = `${kind === 'image' ? '图片' : '附件'}上传中…（${file.name}）`;
    }

    const run = (): void => {
      if (this.destroyed) return;
      this.failed.delete(id);
      if (placeholder) {
        placeholder.classList.remove('le-up-fail');
        placeholder.setAttribute('data-le-state', 'uploading');
        placeholder.textContent = `${kind === 'image' ? '图片' : '附件'}上传中…（${file.name}）`;
      }
      const upload = kind === 'image' ? this.options.onUploadImage : this.options.onUploadAttachment;
      if (!upload) return;
      const promise = Promise.resolve(upload(file)).then((result) => {
        if (this.destroyed) return;
        this.failed.delete(id);
        if (kind === 'image') {
          const image = document.createElement('img');
          image.src = result as string;
          image.alt = file.name;
          placeholder?.replaceWith(image);
        } else {
          const metadata = result as FileMetadata;
          const paragraph = document.createElement('p');
          const link = document.createElement('a');
          link.href = `leonote-file:///${metadata.pid}`;
          link.textContent = `附件：${metadata.original_name || file.name}`;
          paragraph.appendChild(link);
          placeholder?.replaceWith(paragraph);
        }
        this.editor.nodeChanged();
        this.options.onChange(this.editor.getContent());
      }).catch((error: unknown) => {
        if (this.destroyed) return;
        this.failed.add(id);
        if (placeholder) {
          placeholder.classList.add('le-up-fail');
          placeholder.setAttribute('data-le-state', 'fail');
          placeholder.textContent = `${kind === 'image' ? '图片' : '附件'}上传失败：${errorText(error)}（点击重试）`;
        }
        this.options.onUploadError?.(error);
      });
      this.pending.add(promise);
      void promise.finally(() => this.pending.delete(promise));
    };
    this.jobs.set(id, { retry: run });
    run();
  }

  getContent(): string {
    return this.editor.getContent();
  }

  setContent(content: string): void {
    this.editor.setContent(content);
    this.editor.undoManager.clear();
    this.editor.setDirty(false);
    this.syncTheme();
  }

  insertImage(url: string): void {
    const image = document.createElement('img');
    image.src = url;
    image.alt = '图片';
    this.editor.insertContent(image.outerHTML);
  }

  insertAttachment(file: FileMetadata): void {
    const paragraph = document.createElement('p');
    const link = document.createElement('a');
    link.href = `leonote-file:///${file.pid}`;
    link.textContent = `附件：${file.original_name}`;
    paragraph.appendChild(link);
    this.editor.insertContent(paragraph.outerHTML);
  }

  pickImage(): void {
    if (!this.options.onUploadImage) return;
    pickFiles('image/jpeg,image/png,image/gif,image/webp', true, (files) => {
      for (const file of files) this.startUpload(file, 'image');
    });
  }

  pickAttachment(): void {
    if (!this.options.onUploadAttachment) return;
    pickFiles('', false, (files) => {
      if (files[0]) this.startUpload(files[0], 'attachment');
    });
  }

  getHeadings(): EditorHeading[] {
    return Array.from(this.editor.getBody().querySelectorAll('h1,h2,h3,h4,h5,h6'))
      .map((heading) => ({ level: Number(heading.tagName[1]), text: heading.textContent?.trim() || '' }))
      .filter((heading) => heading.text.length > 0);
  }

  scrollToHeading(index: number): void {
    const heading = this.editor.getBody().querySelectorAll('h1,h2,h3,h4,h5,h6')[index];
    if (heading) heading.scrollIntoView({ behavior: preferredScrollBehavior(), block: 'start' });
  }

  focus(): void {
    this.editor.focus();
  }

  async waitForUploads(): Promise<boolean> {
    while (this.pending.size > 0) await Promise.all([...this.pending]);
    return this.failed.size === 0;
  }

  destroy(): void {
    this.destroyed = true;
    this.pending.clear();
    this.jobs.clear();
    this.editor.off('input change undo redo');
    this.editor.remove();
  }
}

/** 兼容旧调用方；新实现直接保留全部 Web 工具名 */
export function mapRichToolbarItems(items?: string[]): string {
  return buildRichToolbarString(normalizeRichToolbarItems(items));
}

function pickFiles(accept: string, multiple: boolean, onSelect: (files: File[]) => void): void {
  const input = el('input', { type: 'file' });
  if (accept) input.accept = accept;
  input.multiple = multiple;
  input.addEventListener('change', () => onSelect(Array.from(input.files ?? [])), { once: true });
  input.click();
}

function preferredScrollBehavior(): ScrollBehavior {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : '请稍后重试';
}

function tinyMCEBaseUrl(): string {
  return '/vendor/tinymce';
}

function loadTinyMCE(): Promise<TinyMCEStatic> {
  if (window.tinymce) return Promise.resolve(window.tinymce);
  return Promise.reject(new Error('TinyMCE 资源加载失败'));
}
