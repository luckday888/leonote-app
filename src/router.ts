// 极简 hash 路由：根据 hash 切换视图
// 工作台按一级模块组织：笔记（/）、Todo、导图、导入、管理；分享与回收站从笔记二级导航进入

import type { SessionInfo } from './ipc/session';
import { renderLogin } from './views/login';
import { renderWorkspace } from './views/workspace';
import { renderAccount } from './views/account';
import { renderPreferences } from './views/preferences';
import { renderTodos } from './views/todos';
import { renderMindmaps } from './views/mindmaps';
import { renderAdmin, type AdminTab } from './views/admin';
import { renderShareView } from './views/share-view';
import { renderImport } from './views/import';
import { renderShared } from './views/shared';
import { renderTrash } from './views/trash';
import { renderDesktop } from './views/desktop';
import { notebookTree } from './ipc/notebooks';
import { desktopOpenShare } from './ipc/desktop';
import { syncNow } from './ipc/sync';
import { onDesktopEvent } from './core/desktop-events';
import type { NotifyPayload } from './core/desktop-events';
import { requestDesktopNewNote } from './core/workspace-actions';
import { toast } from './components/toast';
import { errorText } from './core/messages';
import type { ClientError } from './ipc/client';
import { setTheme } from './core/theme';
import { clear, el } from './core/dom';
import { createAdminStyles } from './components/admin-ui';

/** 路由表：hash 路径 → 渲染函数 */
type RouteHandler = () => void | (() => void);

const routes = new Map<string, RouteHandler>();
let viewCleanup: (() => void) | undefined;

/** 挂载根节点 */
const root = document.getElementById('app')!;

/** 当前会话（登录态） */
let currentSession: SessionInfo = { logged_in: false, server_url: '', user: null };

/** 注册路由 */
function register(path: string, handler: RouteHandler): void {
  routes.set(path, handler);
}

/** 解析当前 hash，返回路径与 query */
function parseHash(): { path: string; query: URLSearchParams } {
  const raw = window.location.hash.slice(1) || '/';
  const [pathPart, queryPart = ''] = raw.split('?');
  return { path: pathPart || '/', query: new URLSearchParams(queryPart) };
}

/** 渲染当前 hash 对应视图 */
function render(): void {
  const { path } = parseHash();
  const handler = routes.get(path)
    ?? (path.startsWith('/s/') ? routes.get('/share') : undefined)
    ?? routes.get('/');
  viewCleanup?.();
  viewCleanup = undefined;
  try {
    viewCleanup = handler ? (handler() ?? undefined) : undefined;
  } catch (error) {
    // 视图渲染失败时保留错误信息，避免白屏且无提示
    clear(root);
    const message = el('p', { class: 'error settings-error' },
      error instanceof Error ? `页面加载失败：${error.message}` : '页面加载失败');
    root.appendChild(message);
    console.error('路由渲染失败', error);
  }
}

/** 初始化路由并渲染初始视图 */
export function initRouter(session: SessionInfo): void {
  currentSession = session;

  // 首页按登录态分流：已登录工作台，未登录登录页
  register('/', () => {
    if (currentSession.logged_in) {
      const { query } = parseHash();
      const type = query.get('type');
      const initialType = type === 'note' || type === 'mindmap' || type === 'todo' || type === 'tag'
        ? type
        : undefined;
      return renderWorkspace(root, currentSession, query.get('q') || undefined, initialType);
    } else {
      renderLogin(root, currentSession);
    }
  });

  register('/account', () => registerAccount('profile'));
  register('/account-security', () => registerAccount('security'));

  function registerAccount(section: 'profile' | 'security'): (() => void) | undefined {
    if (!currentSession.logged_in) {
      renderLogin(root, currentSession);
      return;
    }
    return renderAccount(root, {
      onBack: () => navigate('/'),
      onSessionInvalid: () => {
        window.location.hash = '/';
        setSession({
          logged_in: false,
          server_url: currentSession.server_url,
          user: null,
        });
      },
      onProfileUpdated: (profile) => {
        if (!currentSession.user) return;
        setSession({
          ...currentSession,
          user: {
            ...currentSession.user,
            username: profile.username,
            email: profile.email,
            is_admin: profile.is_admin,
          },
        });
      },
      onError: () => undefined,
    }, section);
  }

  register('/preferences', () => registerPreferences('general'));
  register('/preferences-editor', () => registerPreferences('editor'));

  function registerPreferences(section: 'general' | 'editor'): (() => void) | undefined {
    if (!currentSession.logged_in) {
      renderLogin(root, currentSession);
      return;
    }
    let cancelled = false;
    let cleanup: (() => void) | undefined;
    const viewRoot = el('div', { class: 'preferences-route-view' });
    // 立即同步渲染 shell，避免等待 notebookTree 导致切换时白屏闪烁
    clear(root);
    root.appendChild(viewRoot);
    void renderPreferences(viewRoot, {
      refreshOnline: true,
      section,
      onChange: (preferences) => setTheme(preferences.theme),
      onError: () => undefined,
    }).then((view) => {
      if (cancelled) {
        view.destroy();
        return;
      }
      cleanup = () => {
        view.destroy();
        viewRoot.remove();
      };
      // 默认笔记本候选异步填充，不阻塞 shell 渲染
      void notebookTree()
        .then((tree) => {
          if (cancelled) return;
          view.setNotebooks(
            tree.notebooks
              .filter((notebook) => notebook.shared_role === 'none' && !notebook.deleted_at)
              .map((notebook) => ({ pid: notebook.pid, title: notebook.title })),
          );
        })
        .catch(() => undefined);
    }).catch((error: unknown) => {
      if (cancelled) return;
      clear(viewRoot);
      const message = el('p', { class: 'error settings-error' },
        error instanceof Error ? error.message : '个人偏好加载失败');
      viewRoot.appendChild(message);
    });
    return () => {
      cancelled = true;
      cleanup?.();
      viewRoot.remove();
    };
  }

  register('/desktop', () => {
    if (!currentSession.logged_in) {
      renderLogin(root, currentSession);
      return;
    }
    return renderDesktop(root, { onError: () => undefined });
  });

  register('/todos', () => {
    if (!currentSession.logged_in) {
      renderLogin(root, currentSession);
      return;
    }
    const cleanup = renderTodos(root, { onError: () => undefined });
    return cleanup;
  });

  register('/mindmaps', () => {
    if (!currentSession.logged_in) {
      renderLogin(root, currentSession);
      return;
    }
    return renderMindmaps(root, {
      onError: () => undefined,
    });
  });

  // 管理后台：对齐原型 adminNav 的分区路径，统一复用登录态与管理员门禁
  function registerAdminRoute(path: string, initialTab?: AdminTab): void {
    register(path, () => {
      if (!currentSession.logged_in) {
        renderLogin(root, currentSession);
        return;
      }
      if (!currentSession.user?.is_admin) {
        clear(root);
        const holder = el('div', { class: 'admin-app' });
        const card = el('section', { class: 'admin-card' });
        card.append(
          el('h1', {}, '无权访问管理后台'),
          el('p', { class: 'admin-danger-note' }, '当前账号没有管理后台权限，请切换为管理员账号后重试。'),
        );
        const back = el('button', { type: 'button', class: 'primary' }, '返回工作台');
        back.addEventListener('click', () => navigate('/'));
        card.appendChild(back);
        holder.append(createAdminStyles(), card);
        root.appendChild(holder);
        return;
      }
      return renderAdmin(root, {
        initialTab,
        onReloginRequired: () => {
          window.location.hash = '/';
          setSession({ logged_in: false, server_url: currentSession.server_url, user: null });
        },
      });
    });
  }
  registerAdminRoute('/admin');
  registerAdminRoute('/admin/users', 'users');
  registerAdminRoute('/admin/settings', 'settings');
  registerAdminRoute('/admin/audit', 'audit');
  registerAdminRoute('/admin/logs', 'logs');

  register('/share', () => {
    const { path, query } = parseHash();
    const share = query.get('token') || (path.startsWith('/s/') ? path.slice(3) : '');
    return renderShareView(root, share, { serverUrl: currentSession.server_url });
  });

  register('/import', () => {
    if (!currentSession.logged_in) {
      renderLogin(root, currentSession);
      return;
    }
    const { query } = parseHash();
    renderImport(root, { notebookPid: query.get('notebook') || undefined, onComplete: () => undefined });
  });

  const showDesktopError = (error: unknown): void => {
    toast(errorText(error as ClientError), 'error');
  };

  register('/shared', () => {
    if (!currentSession.logged_in) {
      renderLogin(root, currentSession);
      return;
    }
    return renderShared(root, { onError: showDesktopError });
  });

  register('/trash', () => {
    if (!currentSession.logged_in) {
      renderLogin(root, currentSession);
      return;
    }
    return renderTrash(root, { onError: showDesktopError });
  });

  const openNewNote = (): void => {
    if (!currentSession.logged_in) {
      toast('请先登录后再新建笔记', 'error');
      return;
    }
    if (parseHash().path !== '/') navigate('/');
    requestDesktopNewNote();
  };
  onDesktopEvent('app://new-note', openNewNote, showDesktopError);
  onDesktopEvent('app://shortcut', openNewNote, showDesktopError);
  onDesktopEvent('app://sync-now', () => {
    void syncNow().catch(showDesktopError);
  }, showDesktopError);
  // 后端同步通知改为右下角 toast（自动消失，不再走系统原生通知、不再挡顶栏）。
  onDesktopEvent('app://notify', (payload) => {
    const note = payload as NotifyPayload;
    const kind: 'success' | 'error' | 'info' =
      note.kind === 'error' ? 'error' : note.kind === 'success' ? 'success' : 'info';
    toast(`${note.title}：${note.body}`, kind);
  }, showDesktopError);
  onDesktopEvent('app://deep-link', (payload) => {
    if (typeof payload !== 'string') return;
    void desktopOpenShare(payload)
      .then((token) => navigate(`/share?token=${encodeURIComponent(token)}`))
      .catch(showDesktopError);
  }, showDesktopError);

  // 监听 hash 变化
  window.addEventListener('hashchange', render);
  render();
}

/** 会话内容是否等价：用于判断"这次会话更新是否真的改变了状态" */
function sameSession(a: SessionInfo, b: SessionInfo): boolean {
  if (a.logged_in !== b.logged_in) return false;
  if (a.server_url !== b.server_url) return false;
  if (!a.user || !b.user) return a.user === b.user;
  return a.user.pid === b.user.pid
    && a.user.username === b.user.username
    && a.user.email === b.user.email
    && a.user.is_admin === b.user.is_admin;
}

// 数据驱动的重建风暴保护：同一路径在短时间内被反复重建，说明存在
// 「视图回传数据 → setSession → 重建视图 → 再次加载 → 再回传」的反馈环。
// 命中时停止继续重建并保留当前画面，避免界面在空白与重建之间无限空转。
const SESSION_RENDER_WINDOW_MS = 1000;
const SESSION_RENDER_LIMIT = 3;
let sessionRenderPath = '';
let sessionRenderAt = 0;
let sessionRenderCount = 0;

/** 由会话变更触发的渲染（与用户主动导航区分开） */
function renderBySession(): void {
  const { path } = parseHash();
  const now = Date.now();
  if (path === sessionRenderPath && now - sessionRenderAt < SESSION_RENDER_WINDOW_MS) {
    sessionRenderCount += 1;
  } else {
    sessionRenderCount = 1;
  }
  sessionRenderPath = path;
  sessionRenderAt = now;
  if (sessionRenderCount > SESSION_RENDER_LIMIT) {
    console.error('[router] 检测到同一路径连续重建，已停止重建以避免界面空转：', path);
    return;
  }
  render();
}

/**
 * 更新会话状态（登录/登出后调用）。
 * 会话内容没有变化时不重建视图：账号页等视图会在资料加载完成后把资料回传会话，
 * 若此时无条件重建，会形成「回传 → 重建 → 再次加载 → 再回传」的无限循环，
 * 页面永远停在加载前的空白状态。需要强制重建时传 force。
 */
export function setSession(session: SessionInfo, options?: { force?: boolean }): void {
  const changed = !sameSession(currentSession, session);
  currentSession = session;
  if (!changed && !options?.force) return;
  renderBySession();
}

/** 页面导航；重复进入当前路径时也主动重渲染 */
export function navigate(path: string): void {
  const next = path.startsWith('/') ? path : `/${path}`;
  if (window.location.hash === `#${next}`) {
    render();
  } else {
    window.location.hash = next;
  }
}

/** 获取当前会话 */
export function getSession(): SessionInfo {
  return currentSession;
}
