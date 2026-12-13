// 应用内匿名分享只读视图：三态门页、密码验证、笔记本目录与打印
// 服务端 HTML 不信任直接挂载，统一经 DOMParser 解析后按标签/属性/URL 白名单重建。

import { clear, el } from '../core/dom';
import { markTaskItems } from '../core/markdown';
import { icon } from '../components/icons';
import { renderShareMindmap } from '../components/share-mindmap';
import type { ClientError } from '../ipc/client';
import { getSession, navigate } from '../router';
import {
  shareTokenFromInput,
  shareViewServerUrl,
  shareViewLinkedNoteContent,
  shareViewMeta,
  shareViewMindmapContent,
  shareViewMindmapFolderTree,
  shareViewNoteContent,
  shareViewNotebookTree,
  shareViewTodoContent,
  shareViewTodoFolderList,
  shareViewVerify,
  type ShareViewMeta,
  type ShareViewNoteContent,
} from '../ipc/share-view';

export interface ShareViewOptions {
  /** 仅用于把正文中的站内相对资源 URL 转为绝对地址；匿名 API 目标始终由 Rust 配置决定。 */
  serverUrl?: string;
}

const ALLOWED_TAGS = new Set([
  'a', 'b', 'blockquote', 'br', 'code', 'dd', 'del', 'details', 'div', 'dl', 'dt',
  'em', 'figcaption', 'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i',
  'img', 'input', 'kbd', 'li', 'mark', 'ol', 'p', 'pre', 's', 'small', 'span', 'strong',
  'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul',
]);
const DROP_SUBTREE = new Set([
  'applet', 'audio', 'base', 'canvas', 'embed', 'form', 'frame', 'frameset', 'iframe',
  'link', 'math', 'meta', 'noscript', 'object', 'script', 'style', 'svg', 'template', 'video',
]);

/** 渲染公开分享；shareLink 可以是原始令牌或完整分享 URL。 */
export function renderShareView(
  root: HTMLElement,
  shareLink: string,
  options: ShareViewOptions = {},
): () => void {
  const token = shareTokenFromInput(shareLink);
  let generation = 0;
  // 导图画布实例需在视图销毁时释放，避免 simple-mind-map 事件残留。
  const mindmapDisposers: (() => void)[] = [];
  const configuredServer = safeServerBase(options.serverUrl ?? '');
  let resolvedServerBase = configuredServer;
  const serverReady = configuredServer
    ? Promise.resolve(configuredServer)
    : shareViewServerUrl()
      .then((serverUrl) => safeServerBase(serverUrl))
      .catch(() => '');

  const mount = (node: HTMLElement): void => {
    clear(root);
    root.appendChild(node);
  };

  const renderInvalid = (): void => {
    generation += 1;
    mount(gate('链接已失效', '该分享可能已过期、被收回或不存在。'));
  };

  const renderPassword = (): void => {
    const input = el('input', {
      class: 'share-password-input',
      type: 'password',
      placeholder: '请输入访问密码',
      autocomplete: 'current-password',
      'aria-label': '访问密码',
    });
    const error = el('p', { class: 'field-error', role: 'alert' });
    const submit = el('button', { class: 'primary', type: 'submit' }, '验证并查看');
    const form = el('form', { class: 'share-password-form' });
    form.append(
      el('h2', {}, '访问受保护的内容'),
      el('p', { class: 'muted' }, '分享者为该链接设置了访问密码。'),
      input,
      error,
      submit,
    );
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!input.value) {
        error.textContent = '请输入访问密码';
        return;
      }
      const current = ++generation;
      submit.disabled = true;
      error.textContent = '';
      void shareViewVerify(token, input.value)
        .then((meta) => {
          if (current !== generation) return;
          if (meta.status === 'ok') openMeta(meta);
          else if (meta.status === 'invalid') renderInvalid();
          else {
            error.textContent = '链接仍需访问密码，请重试';
            submit.disabled = false;
          }
        })
        .catch((reason: unknown) => {
          if (current !== generation) return;
          if (isInvalidShareError(reason)) {
            renderInvalid();
            return;
          }
          const clientError = asClientError(reason);
          error.textContent = clientError.code === 'SHARE_PASSWORD_WRONG'
            ? '密码错误，请重试'
            : clientError.message || '验证失败，请稍后重试';
          submit.disabled = false;
          input.focus();
          input.select();
        });
    });
    mount(gateNode(form));
    input.focus();
  };

  const renderNote = (meta: ShareViewMeta, current: number): void => {
    const page = el('div', { class: 'share-view share-note-page' });
    const article = el('article', { class: 'share-view-article' });
    article.appendChild(el('p', { class: 'muted' }, '内容加载中…'));
    page.append(topbar(), article);
    mount(page);
    void shareViewNoteContent(token)
      .then((content) => {
        if (current !== generation) return;
        clear(article);
        article.appendChild(contentArticle(content, meta.title || '无标题'));
      })
      .catch((reason: unknown) => {
        if (current !== generation) return;
        handleContentError(reason, article, current);
      });
  };

  const renderNotebook = (meta: ShareViewMeta, current: number): void => {
    const page = el('div', { class: 'share-view share-notebook-page' });
    const layout = el('div', { class: 'share-notebook-layout' });
    const navigation = el('nav', { class: 'share-notebook-tree', 'aria-label': '共享笔记本目录' });
    const reading = el('div', { class: 'share-notebook-reading' });
    navigation.append(
      el('h2', {}, meta.title || '共享笔记本'),
      el('p', { class: 'muted' }, '目录加载中…'),
    );
    reading.appendChild(el('p', { class: 'muted' }, '从目录选择一篇笔记开始阅读'));
    layout.append(navigation, reading);
    page.append(topbar(), layout);
    mount(page);
    void shareViewNotebookTree(token)
      .then((tree) => {
        if (current !== generation) return;
        clear(navigation);
        navigation.appendChild(el('h2', {}, meta.title || '共享笔记本'));
        const details = el('details', { class: 'share-tree-root' });
        details.open = true;
        details.appendChild(el('summary', {}, meta.title || '共享笔记本'));
        const list = el('ul', { class: 'share-tree-notes' });
        let noteRequest = 0;
        let selectedButton: HTMLButtonElement | null = null;
        const selectNote = (notePid: string, fallbackTitle: string, button: HTMLButtonElement): void => {
          const request = ++noteRequest;
          selectedButton?.classList.remove('active');
          selectedButton?.removeAttribute('aria-current');
          selectedButton = button;
          button.classList.add('active');
          button.setAttribute('aria-current', 'page');
          clear(reading);
          reading.appendChild(el('p', { class: 'muted' }, '内容加载中…'));
          void shareViewLinkedNoteContent(token, notePid)
            .then((content) => {
              if (current !== generation || request !== noteRequest) return;
              clear(reading);
              reading.appendChild(contentArticle(content, fallbackTitle));
              reading.scrollTop = 0;
            })
            .catch((reason: unknown) => {
              if (current !== generation || request !== noteRequest) return;
              handleContentError(reason, reading, current);
            });
        };
        for (const note of tree.notes) {
          const item = el('li');
          const button = el('button', { type: 'button', class: 'share-tree-note' }, note.title || '无标题');
          button.addEventListener('click', () => selectNote(note.pid, note.title || '无标题', button));
          item.appendChild(button);
          list.appendChild(item);
        }
        if (tree.notes.length === 0) {
          list.appendChild(el('li', { class: 'muted' }, '该笔记本中暂无笔记'));
        }
        details.appendChild(list);
        navigation.appendChild(details);
        const firstButton = list.querySelector<HTMLButtonElement>('button.share-tree-note');
        firstButton?.click();
      })
      .catch((reason: unknown) => {
        if (current !== generation) return;
        handleContentError(reason, navigation, current);
      });
  };

  /** 单张导图的只读视图。 */
  const renderMindmap = (meta: ShareViewMeta, current: number): void => {
    const page = el('div', { class: 'share-view share-mindmap-page' });
    const heading = el('h2', { class: 'share-mindmap-title' }, meta.title || '共享思维导图');
    const canvas = el('div', { class: 'share-mindmap-host' });
    canvas.appendChild(el('p', { class: 'muted' }, '导图加载中…'));
    page.append(topbar(), heading, canvas);
    mount(page);
    let dispose: (() => void) | null = null;
    void shareViewMindmapContent(token)
      .then((content) => {
        if (current !== generation) return;
        clear(canvas);
        return renderShareMindmap(canvas, { data: content.data })
          .then((cleanup) => {
            if (current !== generation) {
              cleanup();
              return;
            }
            dispose = cleanup;
          });
      })
      .catch((reason: unknown) => {
        if (current !== generation) return;
        handleContentError(reason, canvas, current);
      });
    mindmapDisposers.push(() => dispose?.());
  };

  /** 导图文件夹的只读目录：左侧导图列表，右侧选中导图内容。 */
  const renderMindmapFolder = (meta: ShareViewMeta, current: number): void => {
    const page = el('div', { class: 'share-view share-notebook-page' });
    const layout = el('div', { class: 'share-notebook-layout' });
    const navigation = el('nav', { class: 'share-notebook-tree', 'aria-label': '共享导图目录' });
    const reading = el('div', { class: 'share-notebook-reading' });
    navigation.append(
      el('h2', {}, meta.title || '共享导图文件夹'),
      el('p', { class: 'muted' }, '目录加载中…'),
    );
    reading.appendChild(el('p', { class: 'muted' }, '从目录选择一张导图开始查看'));
    layout.append(navigation, reading);
    page.append(topbar(), layout);
    mount(page);
    void shareViewMindmapFolderTree(token)
      .then((tree) => {
        if (current !== generation) return;
        clear(navigation);
        navigation.appendChild(el('h2', {}, meta.title || '共享导图文件夹'));
        const list = el('ul', { class: 'share-tree-notes' });
        if (tree.mindmaps.length === 0) {
          list.appendChild(el('li', { class: 'muted' }, '该文件夹中暂无导图'));
        }
        let request = 0;
        // 切换导图时释放上一个画布实例，避免连续浏览累积 simple-mind-map 实例。
        let activeCleanup: (() => void) | null = null;
        for (const mindmap of tree.mindmaps) {
          const item = el('li');
          const button = el('button', { type: 'button', class: 'share-tree-note' }, mindmap.title || '无标题');
          button.addEventListener('click', () => {
            const currentRequest = ++request;
            activeCleanup?.();
            activeCleanup = null;
            clear(reading);
            reading.appendChild(el('p', { class: 'muted' }, '导图加载中…'));
            void shareViewMindmapContent(token, mindmap.pid)
              .then((content) => {
                if (current !== generation || currentRequest !== request) return;
                clear(reading);
                const title = el('h3', { class: 'share-mindmap-title' }, content.title || mindmap.title);
                const host = el('div', { class: 'share-mindmap-host' });
                reading.append(title, host);
                void renderShareMindmap(host, { data: content.data })
                  .then((cleanup) => {
                    if (current !== generation || currentRequest !== request) {
                      cleanup();
                      return;
                    }
                    activeCleanup = cleanup;
                  })
                  .catch((reason: unknown) => {
                    if (current !== generation || currentRequest !== request) return;
                    handleContentError(reason, host, current);
                  });
              })
              .catch((reason: unknown) => {
                if (current !== generation || currentRequest !== request) return;
                handleContentError(reason, reading, current);
              });
          });
          item.appendChild(button);
          list.appendChild(item);
        }
        mindmapDisposers.push(() => activeCleanup?.());
        navigation.appendChild(list);
        list.querySelector<HTMLButtonElement>('button.share-tree-note')?.click();
      })
      .catch((reason: unknown) => {
        if (current !== generation) return;
        handleContentError(reason, navigation, current);
      });
  };

  /** 单个 Todo 事项的只读视图。 */
  const renderTodo = (current: number): void => {
    const page = el('div', { class: 'share-view share-todo-page' });
    const article = el('article', { class: 'share-view-article' });
    article.appendChild(el('p', { class: 'muted' }, '内容加载中…'));
    page.append(topbar(), article);
    mount(page);
    void shareViewTodoContent(token)
      .then((item) => {
        if (current !== generation) return;
        clear(article);
        article.appendChild(todoArticle(item));
      })
      .catch((reason: unknown) => {
        if (current !== generation) return;
        handleContentError(reason, article, current);
      });
  };

  /** Todo 文件夹的只读清单。 */
  const renderTodoFolder = (meta: ShareViewMeta, current: number): void => {
    const page = el('div', { class: 'share-view share-todo-page' });
    const article = el('article', { class: 'share-view-article' });
    article.appendChild(el('p', { class: 'muted' }, '清单加载中…'));
    page.append(topbar(), el('h2', {}, meta.title || '共享 Todo 文件夹'), article);
    mount(page);
    void shareViewTodoFolderList(token)
      .then((list) => {
        if (current !== generation) return;
        clear(article);
        if (list.todos.length === 0) {
          article.appendChild(el('p', { class: 'muted' }, '该文件夹中暂无事项'));
          return;
        }
        for (const item of list.todos) article.appendChild(todoArticle(item));
      })
      .catch((reason: unknown) => {
        if (current !== generation) return;
        handleContentError(reason, article, current);
      });
  };

  const openMeta = (meta: ShareViewMeta): void => {
    const current = ++generation;
    switch (meta.target_type) {
      case 'notebook':
        renderNotebook(meta, current);
        break;
      case 'note':
        renderNote(meta, current);
        break;
      case 'mindmap':
        renderMindmap(meta, current);
        break;
      case 'mindmap_folder':
        renderMindmapFolder(meta, current);
        break;
      case 'todo':
        renderTodo(current);
        break;
      case 'todo_folder':
        renderTodoFolder(meta, current);
        break;
      default:
        renderInvalid();
    }
  };

  const handleContentError = (reason: unknown, container: HTMLElement, current: number): void => {
    if (isInvalidShareError(reason)) {
      renderInvalid();
      return;
    }
    if (asClientError(reason).code === 'SHARE_PASSWORD_REQUIRED') {
      generation += 1;
      renderPassword();
      return;
    }
    clear(container);
    const message = el('p', { class: 'field-error', role: 'alert' }, '内容加载失败，请稍后重试。');
    const retry = el('button', { type: 'button' }, '重新加载');
    retry.addEventListener('click', () => void boot());
    container.append(message, retry);
    if (current !== generation) return;
  };

  const boot = async (): Promise<void> => {
    const current = ++generation;
    if (!token) {
      renderInvalid();
      return;
    }
    mount(gate('正在验证分享链接…', '请稍候'));
    try {
      const [meta, serverBase] = await Promise.all([shareViewMeta(token), serverReady]);
      if (current !== generation) return;
      // 后续正文渲染读取同一规范化基址；不使用分享 URL 中可能伪造的主机。
      if (serverBase) resolvedServerBase = serverBase;
      if (meta.status === 'invalid') {
        renderInvalid();
      } else if (meta.status === 'password_required' || meta.requires_password) {
        renderPassword();
      } else if (meta.status === 'ok') {
        openMeta(meta);
      } else {
        renderInvalid();
      }
    } catch (reason: unknown) {
      if (current !== generation) return;
      if (isInvalidShareError(reason)) {
        renderInvalid();
        return;
      }
      const box = el('div');
      box.append(
        el('h2', {}, '内容暂时无法访问'),
        el('p', { class: 'muted' }, '网络异常或服务暂时不可用，请稍后重试。'),
      );
      const retry = el('button', { type: 'button', class: 'primary' }, '重试');
      retry.addEventListener('click', () => void boot());
      box.appendChild(retry);
      mount(gateNode(box));
    }
  };

  // contentArticle 通过此函数读取最新的已验证配置基址，而不是分享链接提供的来源。
  const contentArticle = (content: ShareViewNoteContent, fallbackTitle: string): HTMLElement => {
    const article = el('article', { class: 'share-content-article' });
    article.append(
      el('h1', { class: 'share-content-title' }, content.title || fallbackTitle || '无标题'),
      el('p', { class: 'share-content-updated muted' }, `更新于 ${formatUpdated(content.updated_at)}`),
    );
    const body = el('div', { class: 'share-note-content' });
    appendSanitizedHtml(body, content.rendered_html, resolvedServerBase);
    markTaskItems(body);
    article.appendChild(body);
    return article;
  };

  /** Todo 事项的只读条目；正文按纯文本输出，不做 HTML 注入。 */
  const todoArticle = (item: {
    pid: string;
    title: string;
    note?: string | null;
    done: boolean;
    priority: number;
    due_at?: string | null;
    updated_at: string;
  }): HTMLElement => {
    const article = el('article', { class: 'share-todo-item' });
    article.append(
      el('h3', { class: 'share-content-title' }, item.title || '无标题'),
      el('p', { class: 'share-content-updated muted' }, `更新于 ${formatUpdated(item.updated_at)}`),
    );
    const meta = el('p', { class: 'share-todo-meta muted' });
    meta.appendChild(el('span', {}, item.done ? '已完成' : '待完成'));
    if (item.priority !== 0) {
      meta.appendChild(el('span', {}, `优先级 ${item.priority}`));
    }
    if (item.due_at) {
      meta.appendChild(el('span', {}, `截止 ${formatUpdated(item.due_at)}`));
    }
    article.appendChild(meta);
    if (item.note) {
      const note = el('p', { class: 'share-todo-note' });
      note.textContent = item.note;
      article.appendChild(note);
    }
    return article;
  };

  void boot();
  return () => {
    generation += 1;
    for (const dispose of mindmapDisposers.splice(0)) dispose();
    clear(root);
  };
}

function topbar(): HTMLElement {
  const header = el('header', { class: 'share-view-topbar' });
  header.appendChild(backLink());
  const brand = el('div', { class: 'share-brand' });
  brand.appendChild(el('span', { class: 'brand-mark', 'aria-hidden': 'true' }, 'L'));
  brand.appendChild(el('span', {}, 'Leonote'));
  header.append(brand, el('span', { class: 'badge badge-accent share-readonly-badge' }, '链接分享 · 只读'));
  const print = el('button', { type: 'button', class: 'button button-secondary share-print-button' }, '打印 / 另存 PDF');
  print.addEventListener('click', () => window.print());
  header.appendChild(print);
  return header;
}

/** 返回入口：登录态回工作台，未登录态回登录页，避免应用内打开分享后无法离开 */
function backLink(): HTMLElement {
  const loggedIn = getSession().logged_in;
  const back = el('button', {
    type: 'button',
    class: 'button button-ghost share-back-button',
    'aria-label': loggedIn ? '返回工作台' : '返回登录',
  });
  back.appendChild(icon('arrowLeft', 16));
  back.appendChild(el('span', {}, loggedIn ? '返回工作台' : '返回登录'));
  back.addEventListener('click', () => navigate('/'));
  return back;
}

function gate(title: string, description: string): HTMLElement {
  const body = el('div');
  body.append(el('h2', {}, title), el('p', { class: 'muted' }, description));
  return gateNode(body);
}

function gateNode(content: HTMLElement): HTMLElement {
  const outer = el('div', { class: 'share-view-gate' });
  const card = el('section', { class: 'share-view-gate-card' });
  card.appendChild(content);
  const foot = el('div', { class: 'share-view-gate-foot' });
  foot.appendChild(backLink());
  card.appendChild(foot);
  outer.appendChild(card);
  return outer;
}

function asClientError(reason: unknown): ClientError {
  if (reason && typeof reason === 'object' && 'code' in reason && 'message' in reason) {
    const candidate = reason as { code?: unknown; message?: unknown };
    return {
      code: typeof candidate.code === 'string' ? candidate.code : 'INTERNAL',
      message: typeof candidate.message === 'string' ? candidate.message : '未知错误',
    };
  }
  return { code: 'INTERNAL', message: '未知错误' };
}

function isInvalidShareError(reason: unknown): boolean {
  const error = asClientError(reason);
  return ['SHARE_EXPIRED', 'NOT_FOUND', 'FORBIDDEN', 'UNAUTHORIZED'].includes(error.code);
}

function formatUpdated(raw: string): string {
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return '未知时间';
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).format(date);
}

function appendSanitizedHtml(target: HTMLElement, html: string, serverBase: string): void {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  for (const child of Array.from(parsed.body.childNodes)) {
    appendSafeNode(child, target, serverBase);
  }
}

function appendSafeNode(source: Node, target: HTMLElement, serverBase: string): void {
  if (source.nodeType === Node.TEXT_NODE) {
    target.appendChild(document.createTextNode(source.textContent ?? ''));
    return;
  }
  if (source.nodeType !== Node.ELEMENT_NODE) return;
  const element = source as Element;
  const tag = element.localName.toLowerCase();
  if (DROP_SUBTREE.has(tag)) return;
  if (!ALLOWED_TAGS.has(tag)) {
    for (const child of Array.from(element.childNodes)) appendSafeNode(child, target, serverBase);
    return;
  }
  const safe = document.createElement(tag);
  if (!copySafeAttributes(element, safe, tag, serverBase)) return;
  for (const child of Array.from(element.childNodes)) appendSafeNode(child, safe, serverBase);
  target.appendChild(safe);
}

function copySafeAttributes(source: Element, target: HTMLElement, tag: string, serverBase: string): boolean {
  if (tag === 'a') {
    const href = safeContentUrl(source.getAttribute('href'), 'link', serverBase);
    if (href) target.setAttribute('href', href);
    target.setAttribute('rel', 'noopener noreferrer nofollow');
    target.setAttribute('target', '_blank');
    target.setAttribute('referrerpolicy', 'no-referrer');
    copyTextAttribute(source, target, 'title', 300);
  } else if (tag === 'img') {
    const src = safeContentUrl(source.getAttribute('src'), 'image', serverBase);
    if (!src) return false;
    target.setAttribute('src', src);
    target.setAttribute('alt', (source.getAttribute('alt') ?? '').slice(0, 500));
    target.setAttribute('loading', 'lazy');
    target.setAttribute('decoding', 'async');
    target.setAttribute('referrerpolicy', 'no-referrer');
    copyDimension(source, target, 'width');
    copyDimension(source, target, 'height');
  } else if (tag === 'ol') {
    copyIntegerAttribute(source, target, 'start', -100000, 100000);
  } else if (tag === 'li') {
    copyIntegerAttribute(source, target, 'value', -100000, 100000);
  } else if (tag === 'td' || tag === 'th') {
    copyIntegerAttribute(source, target, 'colspan', 1, 100);
    copyIntegerAttribute(source, target, 'rowspan', 1, 100);
  } else if (tag === 'input') {
    // 只读分享页仅保留任务列表的勾选框，其它类型一律丢弃
    if ((source.getAttribute('type') ?? '').toLowerCase() !== 'checkbox') return false;
    target.setAttribute('type', 'checkbox');
    target.setAttribute('disabled', '');
    if (source.hasAttribute('checked')) target.setAttribute('checked', '');
  }
  return true;
}

function copyTextAttribute(source: Element, target: HTMLElement, name: string, maxLength: number): void {
  const value = source.getAttribute(name);
  if (value) target.setAttribute(name, value.slice(0, maxLength));
}

function copyDimension(source: Element, target: HTMLElement, name: string): void {
  copyIntegerAttribute(source, target, name, 1, 8192);
}

function copyIntegerAttribute(
  source: Element,
  target: HTMLElement,
  name: string,
  minimum: number,
  maximum: number,
): void {
  const raw = source.getAttribute(name);
  if (!raw || !/^-?\d+$/.test(raw)) return;
  const value = Number(raw);
  if (Number.isSafeInteger(value) && value >= minimum && value <= maximum) {
    target.setAttribute(name, String(value));
  }
}

function safeContentUrl(raw: string | null, kind: 'link' | 'image', serverBase: string): string | null {
  if (!raw) return null;
  const value = raw.trim();
  if (!value || value.length > 4096 || /[\\\u0000-\u001F\u007F]/.test(value) || value.startsWith('//')) {
    return null;
  }
  if (kind === 'link' && value.startsWith('#')) return value;
  try {
    const hasScheme = /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value);
    if (!hasScheme && !serverBase) {
      // 无服务器基址时链接仍可保留相对形式；图片不猜测 Tauri 自身来源。
      return kind === 'link' ? value : null;
    }
    const parsed = hasScheme ? new URL(value) : new URL(value, `${serverBase}/`);
    if (parsed.username || parsed.password) return null;
    if (kind === 'image') {
      return ['http:', 'https:'].includes(parsed.protocol) ? parsed.toString() : null;
    }
    return ['http:', 'https:', 'mailto:'].includes(parsed.protocol) ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function safeServerBase(raw: string): string {
  try {
    const parsed = new URL(raw.trim());
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return '';
    parsed.hash = '';
    parsed.search = '';
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return '';
  }
}
