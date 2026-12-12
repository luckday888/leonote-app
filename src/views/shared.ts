// 共享给我视图：展示他人通过邮箱授权给我的笔记与笔记本，对齐 Web 端 /shared

import { clear, el } from '../core/dom';
import { errorText } from '../core/messages';
import { createAppShell, sharedUserMenuItems } from '../components/app-shell';
import { icon } from '../components/icons';
import { navigate } from '../router';
import { requestOpenSharedNote, requestOpenSharedNotebook } from '../core/workspace-actions';
import { sharesReceived, type ReceivedShare } from '../ipc/shares';
import type { ClientError } from '../ipc/client';

export interface SharedViewOptions {
  onError?(error: ClientError): void;
}

/**
 * 收到的分享缓存：跨组件实例共享，保证路由重进该页时先渲染已有内容，
 * 离线时后端会回退本地缓存，这里不再因请求失败清空列表。
 */
let cachedShares: ReceivedShare[] = [];

/** 渲染共享给我页面；返回清理函数 */
export function renderShared(root: HTMLElement, options: SharedViewOptions = {}): () => void {
  clear(root);
  let destroyed = false;

  const page = el('section', { class: 'shared-view', 'aria-label': '共享给我' });
  const shell = createAppShell({
    active: 'shared',
    title: '分享',
    subtitle: '其他人共享给我的笔记与笔记本',
    mainClass: 'app-main-subtle',
    onNavigate: (path) => navigate(path),
    userMenuItems: sharedUserMenuItems(),
  });

  const container = el('div', { class: 'page-container' });
  const heading = el('div', { class: 'page-heading' });
  const headingText = el('div', { class: 'page-heading-text' });
  headingText.append(
    el('h2', {}, '分享'),
    el('p', {}, '其他人通过邮箱授权给你的笔记或笔记本会显示在这里。'),
  );
  heading.appendChild(headingText);
  container.appendChild(heading);

  const list = el('div', { class: 'shared-list' });
  container.appendChild(list);
  shell.main.appendChild(container);
  page.appendChild(shell.element);
  root.appendChild(page);

  const showError = (err: unknown): void => {
    if (err && typeof err === 'object' && 'code' in err) {
      options.onError?.(err as ClientError);
      return;
    }
    options.onError?.({ code: 'INTERNAL', message: errorText(err as ClientError) });
  };

  let cachedSharesLocal = cachedShares;

  async function renderList(): Promise<void> {
    // 有缓存先渲染缓存，不让远程刷新闪掉已有内容
    if (cachedSharesLocal.length > 0) {
      clear(list);
      for (const share of cachedSharesLocal) list.appendChild(renderShare(share));
    } else {
      clear(list);
      list.appendChild(el('div', { class: 'note-list-loading' }, '加载中…'));
    }
    try {
      const shares = await sharesReceived();
      if (destroyed) return;
      cachedSharesLocal = shares;
      cachedShares = shares;
      clear(list);
      if (shares.length === 0) {
        list.appendChild(emptyState());
        return;
      }
      for (const share of shares) list.appendChild(renderShare(share));
    } catch (err) {
      if (destroyed) return;
      // 远程失败时保留上次渲染结果；无缓存才显示不可用提示
      if (cachedSharesLocal.length === 0) {
        clear(list);
        list.appendChild(el('div', { class: 'note-list-empty' }, '暂时无法获取共享内容'));
      }
      showError(err);
    }
  }

  function renderShare(share: ReceivedShare): HTMLElement {
    const isNotebook = share.target_type === 'notebook';
    const writable = share.permission === 'write';
    const card = el('article', {
      class: 'shared-card',
      role: 'button',
      tabindex: '0',
    });
    const glyph = el('span', { class: 'shared-card-icon', 'aria-hidden': 'true' });
    glyph.appendChild(icon(isNotebook ? 'folder' : 'note', 17));
    const title = el('span', { class: 'shared-card-title' },
      share.target_title || (isNotebook ? '未命名笔记本' : '无标题'));
    card.append(glyph, title);
    card.appendChild(el('span', {
      class: `badge ${writable ? 'badge-accent' : ''}`.trim(),
    }, writable ? '可编辑' : '只读'));
    const foot = el('div', { class: 'shared-card-foot' });
    foot.appendChild(el('span', {},
      `${isNotebook ? '笔记本' : '笔记'} · ${share.owner_email || '未知用户'} 共享`));
    card.appendChild(foot);

    const open = (): void => {
      navigate('/');
      if (isNotebook) requestOpenSharedNotebook(share.target_pid);
      else requestOpenSharedNote(share.target_pid);
    };
    card.addEventListener('click', open);
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        open();
      }
    });
    return card;
  }

  function emptyState(): HTMLElement {
    const box = el('div', { class: 'shared-empty' });
    const glyph = el('div', { class: 'shared-empty-icon', 'aria-hidden': 'true' });
    glyph.appendChild(icon('users', 24));
    box.append(
      glyph,
      el('strong', {}, '还没有共享给你的内容'),
      el('p', { class: 'muted' }, '其他人通过邮箱授权给你的笔记或笔记本会显示在这里'),
    );
    return box;
  }

  void renderList();

  return () => {
    destroyed = true;
  };
}
