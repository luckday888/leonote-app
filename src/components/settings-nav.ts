// 设置页二级导航：个人偏好（通用 / 编辑器 / 桌面与同步）与账号分组
// 三个偏好页与账号页共用同一套导航结构，激活项带右箭头标识

import { el } from '../core/dom';
import { icon } from './icons';
import { navigate } from '../router';
import { logout } from '../ipc/auth';
import { setSession } from '../router';
import { toast } from './toast';

export type SettingsNavId = 'preferences' | 'preferences-editor' | 'desktop' | 'account-profile' | 'account-security';

/** 构建设置二级导航；active 为当前页标识 */
export function createSettingsNav(active: SettingsNavId): HTMLElement {
  const nav = el('aside', { class: 'app-secondary-nav', 'aria-label': '设置导航' });

  const prefSection = el('section', { class: 'nav-section' });
  const prefHead = el('div', { class: 'nav-section-head' });
  prefHead.appendChild(el('span', { class: 'nav-section-title' }, '个人偏好'));
  prefSection.appendChild(prefHead);
  prefSection.append(
    navItem('preferences', '/preferences', '通用偏好', 'settings', active),
    navItem('preferences-editor', '/preferences-editor', '编辑器偏好', 'edit', active),
    navItem('desktop', '/desktop', '桌面与同步', 'monitor', active),
  );
  nav.appendChild(prefSection);

  const accountSection = el('section', { class: 'nav-section' });
  const accountHead = el('div', { class: 'nav-section-head' });
  accountHead.appendChild(el('span', { class: 'nav-section-title' }, '账号与安全'));
  accountSection.appendChild(accountHead);
  accountSection.append(
    navItem('account-profile', '/account', '个人资料', 'user', active),
    navItem('account-security', '/account-security', '安全', 'shield', active),
  );
  const logoutItem = el('button', { class: 'nav-item', type: 'button' });
  logoutItem.append(icon('logout', 17), el('span', { class: 'nav-item-label' }, '退出登录'));
  logoutItem.addEventListener('click', () => {
    void logout().then((next) => {
      setSession(next);
      toast('已退出登录', 'success');
    });
  });
  accountSection.appendChild(logoutItem);
  nav.appendChild(accountSection);

  return nav;
}

function navItem(
  id: SettingsNavId,
  path: string,
  label: string,
  iconName: string,
  active: SettingsNavId,
): HTMLElement {
  const isActive = id === active;
  const item = el('a', {
    class: `nav-item${isActive ? ' active' : ''}`,
    href: `#${path}`,
  });
  if (isActive) item.setAttribute('aria-current', 'page');
  item.append(icon(iconName, 17), el('span', { class: 'nav-item-label' }, label));
  if (isActive) item.appendChild(icon('chevronRight', 14));
  item.addEventListener('click', (event) => {
    event.preventDefault();
    navigate(path);
  });
  return item;
}
