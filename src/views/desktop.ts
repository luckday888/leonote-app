// 桌面与同步设置：严格按客户端重设计原型模板
// 布局：.page-container.narrow + .page-heading + 桌面行为 / 同步状态 / 检查更新三张卡片

import { clear, el } from '../core/dom';
import { toast } from '../components/toast';
import { createAppShell, sharedUserMenuItems } from '../components/app-shell';
import { createSettingsNav } from '../components/settings-nav';
import { helpTip } from '../components/help-tip';
import { openConflictDialog } from '../components/conflict-dialog';
import { icon } from '../components/icons';
import { navigate } from '../router';
import { conflictsList, syncNow, syncStatus, type Conflict } from '../ipc/sync';
import { noteContentGet, noteCreate, noteSaveContent, notesList } from '../ipc/notes';
import {
  desktopGetSettings,
  desktopSetCloseToTray,
  desktopSetAutostart,
  desktopSetGlobalShortcut,
  desktopSetGlobalShortcutEnabled,
  desktopCheckUpdates,
  type DesktopSettings,
} from '../ipc/desktop';

export interface DesktopViewOptions {
  onError?(error: unknown): void;
}

export function renderDesktop(root: HTMLElement, options: DesktopViewOptions = {}): () => void {
  clear(root);
  let destroyed = false;

  const page = el('div', { class: 'settings-page desktop-page' });
  const content = el('div', { class: 'page-container narrow' });

  // 页头：标题 + 说明 + 云端同步徽章 + 手动保存按钮
  const heading = el('div', { class: 'page-heading' });
  const headingText = el('div', { class: 'page-heading-text' });
  headingText.append(
    el('h2', {}, '桌面与同步'),
    el('p', {}, '管理窗口行为、快速记录入口和本机数据同步。'),
  );
  const syncBadge = el('span', { class: 'badge badge-success' });
  const syncBadgeText = el('span', {}, '云端已同步');
  syncBadge.append(icon('cloud', 12), syncBadgeText);
  const saveButton = el('button', { class: 'button button-primary', type: 'button' }, '保存');
  const headingActions = el('div', { class: 'page-actions' });
  headingActions.append(syncBadge, saveButton);
  heading.append(headingText, headingActions);
  content.appendChild(heading);

  // 桌面行为卡片
  const desktopCard = el('section', { class: 'content-card' });
  const desktopHead = el('div', { class: 'card-head' });
  const desktopHeadText = el('div', { class: 'card-head-text' });
  const desktopTitle = el('h3', {}, '桌面行为');
  desktopTitle.appendChild(helpTip('设置立即生效，仅影响当前设备。'));
  desktopHeadText.appendChild(desktopTitle);
  desktopHead.appendChild(desktopHeadText);
  const desktopBody = el('div', { class: 'card-body' });
  desktopCard.append(desktopHead, desktopBody);
  content.appendChild(desktopCard);

  // 同步状态卡片
  const syncCard = el('section', { class: 'content-card' });
  const syncHead = el('div', { class: 'card-head' });
  const syncHeadText = el('div', { class: 'card-head-text' });
  const syncTitle = el('h3', {}, '同步状态');
  syncTitle.appendChild(helpTip('本地保存与云端同步分别反馈，离线时不会阻断编辑。'));
  syncHeadText.appendChild(syncTitle);
  const syncButton = el('button', { class: 'button button-small button-secondary', type: 'button' });
  syncButton.append(icon('sync', 14), document.createTextNode('立即同步'));
  syncHead.append(syncHeadText, syncButton);
  const syncBody = el('div', { class: 'card-body' });
  const syncList = el('div', { class: 'data-list' });
  syncList.style.border = '0';

  const localRow = el('div', { class: 'data-list-row' });
  localRow.style.paddingLeft = '0';
  localRow.style.paddingRight = '0';
  const localMain = el('div', { class: 'data-list-main' });
  const localTitle = el('strong', {}, '本地数据库正常');
  const localDesc = el('p', {}, '正在读取待上传队列…');
  localMain.append(localTitle, localDesc);
  const localBadge = el('span', { class: 'badge badge-success' }, '可用');
  const localIcon = el('div', { class: 'data-list-icon' });
  localIcon.appendChild(icon('database', 18));
  localRow.append(localIcon, localMain, localBadge);

  const cloudRow = el('div', { class: 'data-list-row' });
  cloudRow.style.paddingLeft = '0';
  cloudRow.style.paddingRight = '0';
  const cloudMain = el('div', { class: 'data-list-main' });
  const cloudTitle = el('strong', {}, '上次同步：读取中…');
  const cloudDesc = el('p', {}, '正在检查冲突…');
  cloudMain.append(cloudTitle, cloudDesc);
  const conflictButton = el('button', { class: 'button button-small', type: 'button' }, '查看冲突');
  conflictButton.hidden = true;
  const cloudIcon = el('div', { class: 'data-list-icon' });
  cloudIcon.appendChild(icon('cloud', 18));
  cloudRow.append(cloudIcon, cloudMain, conflictButton);

  syncList.append(localRow, cloudRow);
  syncBody.appendChild(syncList);
  syncCard.append(syncHead, syncBody);
  content.appendChild(syncCard);

  // 检查更新卡片
  const updateCard = el('section', { class: 'content-card' });
  const updateBody = el('div', { class: 'card-body' });
  const updateRow = el('div', { class: 'setting-row' });
  const updateMain = el('div', { class: 'setting-row-main' });
  const updateLabel = el('strong', {}, '检查更新');
  updateLabel.appendChild(helpTip('当前版本 0.1.0 · 一期不执行静默自动更新。'));
  updateMain.appendChild(updateLabel);
  const updateButton = el('button', { class: 'button button-secondary', type: 'button' });
  updateButton.append(icon('external', 16), document.createTextNode('检查更新'));
  updateRow.append(updateMain, updateButton);
  updateBody.appendChild(updateRow);
  updateCard.appendChild(updateBody);
  content.appendChild(updateCard);

  const shell = createAppShell({
    active: 'preferences',
    title: '设置',
    subtitle: '桌面行为与同步',
    nav: createSettingsNav('desktop'),
    mainClass: 'app-main-subtle',
    onNavigate: (path) => navigate(path),
    userMenuItems: sharedUserMenuItems(),
  });
  shell.main.appendChild(content);
  page.appendChild(shell.element);
  root.appendChild(page);

  const showError = (error: unknown): void => {
    options.onError?.(error);
    toast(error instanceof Error ? error.message : '操作失败，请稍后重试', 'error');
  };

  let openConflicts: Conflict[] = [];

  const renderSyncStatus = (status: {
    last_sync_at?: string | null;
    pending_outbound: number;
    last_error?: string | null;
    state: string;
  }): void => {
    localDesc.textContent = `${status.pending_outbound} 项等待上传`;
    cloudTitle.textContent = status.last_sync_at
      ? `上次同步：${new Date(status.last_sync_at).toLocaleString('zh-CN')}`
      : '尚未完成首次同步';
    if (status.last_error) {
      syncBadgeText.textContent = '同步异常';
      syncBadge.classList.remove('badge-success');
      syncBadge.classList.add('badge-warning');
      cloudDesc.textContent = `上次同步出错：${status.last_error}`;
    } else {
      syncBadgeText.textContent = status.state === 'offline' ? '当前离线' : '云端已同步';
      cloudDesc.textContent = `${openConflicts.length} 个冲突待处理`;
    }
    conflictButton.hidden = openConflicts.length === 0;
  };

  const loadSyncStatus = async (): Promise<void> => {
    try {
      const [status, conflicts] = await Promise.all([syncStatus(), conflictsList()]);
      if (destroyed) return;
      openConflicts = conflicts.filter((conflict) => conflict.state === 'open');
      renderSyncStatus(status);
    } catch (error) {
      if (destroyed) return;
      cloudTitle.textContent = '同步状态读取失败';
      showError(error);
    }
  };

  syncButton.addEventListener('click', () => {
    syncButton.disabled = true;
    cloudTitle.textContent = '正在同步…';
    void syncNow()
      .then(async (result) => {
        if (destroyed) return;
        const conflicts = await conflictsList().catch(() => [] as Conflict[]);
        openConflicts = conflicts.filter((conflict) => conflict.state === 'open');
        renderSyncStatus(result);
        if (result.state === 'error' || result.state === 'offline') {
          toast(result.last_error || '同步未完成，请稍后重试', 'error');
        } else {
          toast('同步完成', 'success');
        }
      })
      .catch((error: unknown) => {
        cloudTitle.textContent = '同步失败，请稍后重试。';
        showError(error);
      })
      .finally(() => {
        syncButton.disabled = false;
      });
  });

  conflictButton.addEventListener('click', () => {
    const conflict = openConflicts[0];
    if (!conflict) return;
    void openConflict(conflict);
  });

  /** 打开首个待处理冲突：拉取服务端正文后复用全局冲突对话框 */
  const openConflict = async (conflict: Conflict): Promise<void> => {
    try {
      const server = await noteContentGet(conflict.note_pid);
      openConflictDialog({
        localTitle: conflict.note_title || server.title,
        serverTitle: server.title,
        localContent: conflict.local_content,
        serverContent: conflict.server_content ?? server.content,
        onDiscard: () => undefined,
        onSaveCopy: async () => {
          // NoteContent 不含笔记本字段，另存副本前先从笔记列表定位原笔记所在笔记本
          const list = await notesList({ limit: 100, sort: 'updated_desc' });
          const source = list.notes.find((note) => note.pid === conflict.note_pid);
          if (!source) throw new Error('未找到冲突笔记所在笔记本，请在工作台处理该冲突');
          const created = await noteCreate(source.notebook_pid, server.content_type);
          await noteSaveContent({
            pid: created.pid,
            baseVersion: created.version,
            title: `${conflict.note_title || '无标题'} 的冲突副本 ${new Date().toLocaleString('zh-CN')}`,
            content: conflict.local_content,
            contentType: server.content_type,
          });
          toast('本地内容已另存为冲突副本', 'success');
        },
        onCopyText: async () => {
          await navigator.clipboard.writeText(conflict.local_content);
          toast('本地内容已复制', 'success');
        },
        onError: showError,
      });
    } catch (error) {
      showError(error);
    }
  };

  updateButton.addEventListener('click', () => {
    updateButton.disabled = true;
    void desktopCheckUpdates()
      .catch(showError)
      .finally(() => {
        updateButton.disabled = false;
      });
  });

  void loadSyncStatus();

  // 手动保存：控件渲染完成后接管保存按钮
  let saveAll: (() => Promise<void>) | null = null;
  saveButton.addEventListener('click', () => {
    if (!saveAll) return;
    saveButton.disabled = true;
    void saveAll()
      .catch(showError)
      .finally(() => {
        saveButton.disabled = false;
      });
  });

  void desktopGetSettings()
    .then((settings) => {
      if (destroyed) return;
      const controls = renderDesktopSettings(desktopBody, settings, showError);
      saveAll = controls.saveAll;
    })
    .catch(showError);

  return () => {
    destroyed = true;
  };
}

/** 渲染桌面行为控件：三个开关 + 快捷键组合输入；返回手动保存入口 */
function renderDesktopSettings(
  container: HTMLElement,
  settings: DesktopSettings,
  showError: (error: unknown) => void,
): { saveAll(): Promise<void> } {
  const closeTray = switchRow(
    '关闭窗口时最小化到托盘',
    '关闭后保持后台同步，可从托盘重新打开。',
    settings.close_to_tray,
  );
  const autostart = switchRow(
    '开机自动启动',
    '默认关闭，启动后最小化到系统托盘。',
    settings.autostart,
  );
  const shortcutEnabled = switchRow(
    '全局快速新建快捷键',
    '在其他应用中也能唤起 Leonote 并创建笔记。',
    settings.global_shortcut_enabled,
  );

  const shortcut = el('input', {
    id: 'global-shortcut',
    class: 'input mono',
    type: 'text',
    placeholder: 'CommandOrControl+Shift+L',
    spellcheck: 'false',
  });
  shortcut.value = settings.global_shortcut;
  shortcut.disabled = !settings.global_shortcut_enabled;
  const shortcutRow = el('div', { class: 'setting-row' });
  const shortcutMain = el('div', { class: 'setting-row-main' });
  const shortcutLabel = el('label', { for: 'global-shortcut' }, '快捷键组合');
  shortcutLabel.appendChild(helpTip('使用 + 连接修饰键，修改后立即注册。'));
  shortcutMain.appendChild(shortcutLabel);
  const shortcutControl = el('div', { class: 'setting-row-control' });
  shortcutControl.appendChild(shortcut);
  shortcutRow.append(shortcutMain, shortcutControl);

  container.append(closeTray.row, autostart.row, shortcutEnabled.row, shortcutRow);

  const save = (operation: () => Promise<DesktopSettings>, applied: (next: DesktopSettings) => void): void => {
    void operation()
      .then((next) => {
        applied(next);
        toast('已保存', 'success');
      })
      .catch(showError);
  };

  closeTray.input.addEventListener('change', () => {
    save(() => desktopSetCloseToTray(closeTray.input.checked), () => undefined);
  });
  autostart.input.addEventListener('change', () => {
    save(() => desktopSetAutostart(autostart.input.checked), () => undefined);
  });
  shortcutEnabled.input.addEventListener('change', () => {
    save(
      () => desktopSetGlobalShortcutEnabled(shortcutEnabled.input.checked),
      (next) => {
        shortcutEnabled.input.checked = next.global_shortcut_enabled;
        shortcut.disabled = !next.global_shortcut_enabled;
      },
    );
  });
  shortcut.addEventListener('change', () => {
    save(
      () => desktopSetGlobalShortcut(shortcut.value.trim()),
      (next) => {
        shortcut.value = next.global_shortcut;
      },
    );
  });

  // 手动保存：把当前全部桌面设置重新提交一次（自动保存之外的手动入口）
  const saveAll = async (): Promise<void> => {
    await desktopSetCloseToTray(closeTray.input.checked);
    await desktopSetAutostart(autostart.input.checked);
    const next = await desktopSetGlobalShortcutEnabled(shortcutEnabled.input.checked);
    shortcut.disabled = !next.global_shortcut_enabled;
    await desktopSetGlobalShortcut(shortcut.value.trim());
    toast('已保存', 'success');
  };
  return { saveAll };
}

/** 带说明文字的开关行（说明收敛为 label 右侧 ? 提示） */
function switchRow(label: string, description: string, checked: boolean): {
  row: HTMLElement;
  input: HTMLInputElement;
} {
  const row = el('div', { class: 'setting-row' });
  const main = el('div', { class: 'setting-row-main' });
  const labelEl = el('strong', {}, label);
  if (description) labelEl.appendChild(helpTip(description));
  main.appendChild(labelEl);
  const wrapper = el('label', { class: 'switch' });
  const input = el('input', { type: 'checkbox', 'aria-label': label }) as HTMLInputElement;
  input.checked = checked;
  wrapper.append(input, el('span', { class: 'switch-track' }));
  row.append(main, wrapper);
  return { row, input };
}
