// 管理后台视图：Rust 权限门后的四个管理面板
// 集成方只需在普通入口按 session.user.is_admin 辅助隐藏，并调用 renderAdmin

import { clear, el } from '../core/dom';
import { adminSession, type AdminActor } from '../ipc/admin';
import { renderAdminUsers } from '../components/admin-users';
import { renderAdminSettings } from '../components/admin-settings';
import { renderAdminAudit } from '../components/admin-audit';
import { renderAdminSystemLogs } from '../components/admin-system-logs';
import { createAdminStyles, describeAdminError } from '../components/admin-ui';
import { createAppShell, sharedUserMenuItems } from '../components/app-shell';
import { icon } from '../components/icons';
import { navigate } from '../router';

export type AdminTab = 'users' | 'settings' | 'audit' | 'logs';

export interface AdminViewOptions {
  /** 首次进入展示的页签，默认用户管理 */
  initialTab?: AdminTab;
  /** 返回工作台；缺省时跳转 hash 根路由 */
  onExit?: () => void;
  /** 管理员重置本人密码后的会话失效处理 */
  onReloginRequired?: () => void;
}

const ADMIN_TABS: Array<{ id: AdminTab; label: string; icon: string }> = [
  { id: 'users', label: '用户管理', icon: 'users' },
  { id: 'settings', label: '站点设置', icon: 'settings' },
  { id: 'audit', label: '审计日志', icon: 'history' },
  { id: 'logs', label: '系统日志', icon: 'server' },
];

export function renderAdmin(root: HTMLElement, options: AdminViewOptions = {}): () => void {
  clear(root);
  const style = createAdminStyles();
  const app = el('div', { class: 'admin-app' });
  const loading = el('div', { class: 'admin-empty' }, '正在校验管理员权限…');
  app.appendChild(loading);
  root.append(style, app);

  let disposed = false;
  let sequence = 0;
  let activeCleanup: (() => void) | undefined;
  let activeTab: AdminTab = options.initialTab ?? 'users';
  if (!ADMIN_TABS.some((tab) => tab.id === activeTab)) activeTab = 'users';

  const exit = (): void => {
    if (options.onExit) options.onExit();
    else window.location.hash = '/';
  };
  const relogin = (): void => {
    if (options.onReloginRequired) options.onReloginRequired();
    else exit();
  };

  async function initialize(): Promise<void> {
    const requestSequence = ++sequence;
    try {
      const actor = await adminSession();
      if (disposed || requestSequence !== sequence) return;
      renderConsole(actor);
    } catch (error) {
      if (disposed || requestSequence !== sequence) return;
      clear(app);
      const denied = el('section', { class: 'admin-card' });
      denied.append(
        el('h1', {}, '无法进入管理后台'),
        el('p', { class: 'admin-danger-note', role: 'alert' }, describeAdminError(error)),
      );
      const back = el('button', { type: 'button' }, '返回工作台');
      back.addEventListener('click', exit);
      denied.appendChild(back);
      app.appendChild(denied);
    }
  }

  function renderConsole(actor: AdminActor): void {
    clear(app);

    // 二级导航：后台四个分区固定顺序，与个人偏好共用同款导航
    const nav = el('aside', { class: 'app-secondary-nav', 'aria-label': '管理后台导航' });
    const navSection = el('section', { class: 'nav-section' });
    navSection.appendChild(el('div', { class: 'nav-section-head' }, '管理后台'));
    const navItems = new Map<AdminTab, HTMLElement>();
    for (const tab of ADMIN_TABS) {
      const item = el('button', { class: 'nav-item', type: 'button' });
      item.appendChild(icon(tab.icon, 17));
      item.appendChild(el('span', { class: 'nav-item-label' }, tab.label));
      item.addEventListener('click', () => activate(tab.id));
      navItems.set(tab.id, item);
      navSection.appendChild(item);
    }
    nav.appendChild(navSection);

    const content = el('div', { class: 'admin-content' });
    const shell = createAppShell({
      active: 'admin',
      title: '管理后台',
      subtitle: `${actor.username} · ${actor.email}`,
      nav,
      mainClass: 'app-main-subtle',
      onNavigate: (path) => navigate(path),
      userMenuItems: sharedUserMenuItems(),
    });
    shell.main.appendChild(content);
    app.appendChild(shell.element);

    function activate(tab: AdminTab): void {
      if (disposed) return;
      activeCleanup?.();
      activeCleanup = undefined;
      activeTab = tab;
      for (const [id, item] of navItems) {
        const selected = id === tab;
        item.classList.toggle('active', selected);
        if (selected) item.setAttribute('aria-current', 'page');
        else item.removeAttribute('aria-current');
      }
      clear(content);
      if (tab === 'users') {
        activeCleanup = renderAdminUsers(content, { actor, onReloginRequired: relogin });
      } else if (tab === 'settings') {
        activeCleanup = renderAdminSettings(content);
      } else if (tab === 'audit') {
        activeCleanup = renderAdminAudit(content);
      } else {
        activeCleanup = renderAdminSystemLogs(content);
      }
    }

    activate(activeTab);
  }

  void initialize();
  return () => {
    disposed = true;
    sequence += 1;
    activeCleanup?.();
    activeCleanup = undefined;
    clear(root);
  };
}
