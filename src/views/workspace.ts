// 联网工作台：C2-1 接入笔记本树、层级管理和共享权限展示

import { storageGet, storageSet } from '../core/storage';
import type { SessionInfo } from '../ipc/session';
import { logout } from '../ipc/auth';
import {
  notebookTree,
  notebookCreate,
  notebookRename,
  notebookMove,
  notebookDelete,
  notebookCopy,
  type Notebook,
} from '../ipc/notebooks';
import type { ClientError } from '../ipc/client';
import type { SearchType, GlobalSearchResult } from '../ipc/search';
import { tagsList, tagCreate, tagRename, tagDelete, type Tag } from '../ipc/tags';
import { uploadImage, uploadAttachment, downloadFile, fileUrl } from '../ipc/files';
import { historyList, historyGet, historyRollback } from '../ipc/history';
import { openHistoryPanel } from '../components/history-panel';
import { shareCreate, type ShareTargetType } from '../ipc/shares';
import { openShareForTarget } from '../components/share-dialog';
import { openShareLinkDialog } from '../components/share-link';
import {
  exportNote,
  exportBatch,
  exportTaskGet,
  exportTaskDownload,
  type ExportFormat,
} from '../ipc/export';
import {
  notesList,
  noteCreate,
  noteContentGet,
  noteSaveContent,
  noteMove,
  notePin,
  noteTrash,
  noteSetTags,
  type Note,
  type NoteContentType,
  type NotesSort,
} from '../ipc/notes';
import { setSession, navigate } from '../router';
import { el, clear } from '../core/dom';
import { toRelativeTime } from '../core/time';
import { errorText, WORKSPACE_TEXT } from '../core/messages';
import { type Dropdown, type MenuItem } from '../components/dropdown';
import { openContextMenu } from '../components/context-menu';
import { openModal, openConfirm, openTextPrompt } from '../components/modal';
import { createAppShell, sharedUserMenuItems } from '../components/app-shell';
import { icon, iconButton } from '../components/icons';
import { NotebookTreeView } from '../components/tree';
import { NoteListView, appendSafeSnippet } from '../components/note-list';
import { NoteEditor, type NoteEditorChrome } from '../components/note-editor';
import { openConflictDialog } from '../components/conflict-dialog';
import { openDesktopSettings } from '../components/desktop-settings';
import { desktopLaunchArgs, desktopOpenShare } from '../ipc/desktop';
import { registerWorkspaceDesktopActions } from '../core/workspace-actions';
import { createTopbarCommon, type WritingToggleSource } from '../components/topbar-common';
import { syncNow, searchLocal } from '../ipc/sync';
import { onSyncEvent } from '../core/events';
import { attachPaneResizer } from '../components/pane-resizer';
import { attachNavSplitResizer } from '../components/nav-split-resizer';
import { toast } from '../components/toast';
import { setTheme, getStoredTheme, applyTheme } from '../core/theme';
import { saveThemePreference } from '../core/theme-preference';
import {
  preferencesGet,
  preferencesRefresh,
  preferencesSave,
  type Preferences,
  type SavePreferencesInput,
} from '../ipc/preferences';

/** 中栏最小宽度，保证头部工具条（排序、视图切换）不与标题重叠 */
const LIST_MIN_W = 240;
/** 右栏编辑区保底宽度，保证正文可读 */
const EDITOR_MIN_W = 320;

/** 渲染工作台并接入笔记本树；initialQuery/initialType 用于从其他模块跳转时带入搜索词与类型 */
export function renderWorkspace(
  root: HTMLElement,
  session: SessionInfo,
  initialQuery?: string,
  initialType?: SearchType,
): () => void {
  clear(root);

  const page = el('div', { class: 'workspace' });

  const smallNewNoteButton = iconButton('plus', '新建笔记', { className: 'icon-button small', size: 16 });

  // 顶栏通用内容：搜索框、同步冲突、写作模式、同步状态、主题切换
  const topbar = createTopbarCommon({
    writingScope: 'notes',
    onSearchTypeChange: (type) => {
      searchType = type;
      if (searchQuery) void runSearch();
    },
    // 与导图页一致：须先选中一篇笔记才可进入写作模式
    onToggleWriting: (enabled, source) => applyWritingMode(enabled, source),
    onSyncDone: async () => {
      await Promise.all([refreshTree(), loadTags()]);
    },
    onThemeChange: (theme) => {
      // 统一走主题偏好同步，避免只写本地导致回本页被服务端旧偏好覆盖
      saveThemePreference(theme);
    },
    onError: showError,
  });
  const search = topbar.search;

  // 二级导航：全局入口 + 笔记本树 + 标签（两区之间可拖拽调整高度）
  const secondaryNav = el('aside', { class: 'app-secondary-nav', 'aria-label': '笔记导航' });
  const globalNav = el('section', { class: 'nav-section' });
  const navLink = (
    label: string,
    iconName: string,
    path: string,
    active: boolean,
    onActivate?: () => void,
  ): HTMLElement => {
    const link = el('a', { class: `nav-item${active ? ' active' : ''}`, href: `#${path}` });
    if (active) link.setAttribute('aria-current', 'page');
    link.appendChild(icon(iconName, 17));
    link.appendChild(el('span', { class: 'nav-item-label' }, label));
    link.addEventListener('click', (event) => {
      event.preventDefault();
      if (onActivate) onActivate();
      else navigate(path);
    });
    return link;
  };
  const setNavLinkActive = (link: HTMLElement, active: boolean): void => {
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  };
  const allNotesCount = el('span', { class: 'nav-item-count' }, '0');
  const uncategorizedCount = el('span', { class: 'nav-item-count' }, '0');
  const sharedCount = el('span', { class: 'nav-item-count' }, '0');
  const allNotesLink = navLink('全部笔记', 'notes', '/', false, () => selectNotebook(null));
  const uncategorizedLink = navLink('未分类', 'folder', '/', true, () => selectNotebook(''));
  allNotesLink.appendChild(allNotesCount);
  uncategorizedLink.appendChild(uncategorizedCount);
  const sharedLink = navLink('共享给我', 'users', '/shared', false);
  sharedLink.appendChild(sharedCount);
  globalNav.append(allNotesLink, uncategorizedLink, sharedLink);
  const openShareLinkNav = el('button', { class: 'nav-item', type: 'button' });
  openShareLinkNav.appendChild(icon('external', 17));
  openShareLinkNav.appendChild(el('span', { class: 'nav-item-label' }, '打开分享链接'));
  openShareLinkNav.addEventListener('click', () => openShareLinkDialog());
  globalNav.appendChild(openShareLinkNav);
  secondaryNav.appendChild(globalNav);

  const newNotebookButton = iconButton('plus', WORKSPACE_TEXT.newNotebook, { className: 'icon-button small', size: 15 });
  // 左栏多选开关：进入多选模式后笔记本行显示复选框
  const leftMultiSelectButton = iconButton('checks', '多选', { className: 'icon-button small', size: 15 });
  leftMultiSelectButton.setAttribute('aria-pressed', 'false');
  const treeBody = el('div', { class: 'tree-body' });
  // 左栏选区操作条：显示已选数量并可一键取消选择
  const leftSelectionBar = el('div', { class: 'selection-bar', hidden: 'true' });
  const leftSelectionText = el('span', { class: 'selection-count', role: 'status', 'aria-atomic': 'true' }, '已选 0 项');
  const leftSelectAllButton = el('button', { class: 'button button-secondary button-small', type: 'button' }, '全选');
  const leftInvertButton = el('button', { class: 'button button-secondary button-small', type: 'button' }, '反选');
  leftSelectionBar.append(leftSelectionText, leftSelectAllButton, leftInvertButton);
  const tagsSection = el('section', { class: 'workspace-tags' });
  const navTop = el('section', { class: 'nav-section nav-section-split' });
  navTop.appendChild(treeBody);
  // 笔记本区与标签区之间的横向分隔条：拖拽调整两区高度
  const splitBar = el('div', {
    class: 'nav-split-bar',
    role: 'separator',
    'aria-orientation': 'horizontal',
    'aria-label': '拖动调整笔记本与标签区域高度',
    tabindex: '0',
  });
  navTop.append(splitBar, tagsSection);
  secondaryNav.appendChild(navTop);

  // 拖拽分隔条：调整笔记本区高度，标签区占据剩余空间
  const splitResizer = attachNavSplitResizer(splitBar, {
    min: 120,
    def: 320,
    cssVar: '--tree-h',
    container: secondaryNav,
    maxOf: (containerHeight) => Math.max(120, containerHeight - 160),
    storageKey: 'leonote.nav.tree-height',
    ariaLabel: '拖动调整笔记本与标签区域高度',
  });

  const shell = createAppShell({
    active: 'notes',
    title: '笔记',
    subtitle: '本地优先，自动同步',
    isAdmin: Boolean(session.user?.is_admin),
    search: topbar.searchHost,
    nav: secondaryNav,
    actions: topbar.actions,
    onNavigate: (path) => navigate(path),
    onLogout: () => void logoutFromWorkspace(),
    userMenuItems: [
      ...sharedUserMenuItems(),
      { key: 'desktop', label: '桌面设置与更新', onSelect: () => void openDesktopSettings().catch(showError) },
    ],
  });

  // 未接管的空白区域禁用 WebView 原生右键菜单；已接管行仍走各自的自定义菜单
  shell.element.addEventListener('contextmenu', (event) => {
    const target = event.target as HTMLElement;
    const handled = target.closest('.notebook-row, .workspace-tag-row, [data-note-pid], input, textarea, [contenteditable="true"]');
    if (!handled) event.preventDefault();
  });

  const main = shell.main;
  main.classList.add('app-main-subtle', 'full-bleed');

  const workspaceLayout = el('div', { class: 'workspace-layout', 'data-workspace': '' });
  const listPane = el('section', { class: 'note-list-panel' });
  const listHead = el('div', { class: 'note-list-head' });
  const listTitleRow = el('div', { class: 'note-list-title-row' });
  const listTitle = el('h2', {}, WORKSPACE_TEXT.allNotes);
  const listCount = el('span', {}, '0 篇');
  // 中栏多选开关放在新建按钮左侧，保持原有键盘/右键多选能力
  const listMultiSelectButton = iconButton('checks', '多选', { className: 'icon-button small', size: 15 });
  listMultiSelectButton.setAttribute('aria-pressed', 'false');
  listTitleRow.append(listTitle, listCount, listMultiSelectButton, smallNewNoteButton);
  const sortSelect = el('select', { class: 'select', 'aria-label': '笔记排序' });
  for (const [value, label] of [
    ['updated_desc', '最近更新（降序）'],
    ['updated_asc', '最早更新（升序）'],
    ['created_desc', '最近创建（降序）'],
    ['created_asc', '最早创建（升序）'],
    ['title_asc', '标题 A→Z'],
    ['title_desc', '标题 Z→A'],
  ] as const) {
    sortSelect.appendChild(el('option', { value }, label));
  }
  const viewSegmented = el('div', { class: 'segmented', 'aria-label': '笔记列表视图' });
  const summaryViewButton = el('button', { type: 'button', title: '摘要视图', 'aria-pressed': 'true' });
  summaryViewButton.appendChild(icon('list', 14));
  const compactViewButton = el('button', { type: 'button', title: '紧凑列表视图', 'aria-pressed': 'false' });
  compactViewButton.appendChild(icon('grid', 14));
  viewSegmented.append(summaryViewButton, compactViewButton);
  const listToolbar = el('div', { class: 'note-list-toolbar' });
  listToolbar.append(sortSelect, viewSegmented);
  // 中栏选区操作条：显示已选数量并可一键取消选择
  const listSelectionBar = el('div', { class: 'selection-bar note-list-selection-bar', hidden: 'true' });
  const listSelectionText = el('span', { class: 'selection-count', role: 'status', 'aria-atomic': 'true' }, '已选 0 项');
  const listSelectAllButton = el('button', { class: 'button button-secondary button-small', type: 'button' }, '全选');
  const listInvertButton = el('button', { class: 'button button-secondary button-small', type: 'button' }, '反选');
  listSelectionBar.append(listSelectionText, listSelectAllButton, listInvertButton);
  listHead.append(listTitleRow, listToolbar);
  const listBody = el('div', { class: 'note-list-scroll', role: 'listbox', 'aria-label': WORKSPACE_TEXT.allNotes });
  const listFooter = el('div', { class: 'note-list-footer' }, '本地缓存可用 · 滚动加载更多');
  listPane.append(listHead, listSelectionBar, listBody, listFooter);
  // 分隔条保留拖拽调整列表宽度的能力，样式中绝对定位且透明，不占用原型两列网格
  const listSeparator = el('div', { class: 'pane-separator' });

  const editorPane = el('section', { class: 'editor-panel pane-editor' });
  const editorWelcome = el('div', { class: 'editor-welcome' });
  const welcomeInner = el('div', { class: 'welcome-inner' });
  welcomeInner.append(
    icon('notes', 44),
    el('h2', {}, '选择或新建一篇笔记'),
    el('p', {}, '左侧选择笔记本浏览笔记，或点击左上角“新建笔记”开始记录。'),
  );
  editorWelcome.appendChild(welcomeInner);

  const editorPaneBody = el('div', { class: 'editor-pane-body' });
  editorPaneBody.hidden = true;
  const editorTop = el('div', { class: 'editor-top editor-head' });
  const listBack = iconButton('arrowLeft', '返回笔记列表', { className: 'icon-button small pane-back compact-list-back' });
  const titleHost = el('div', { class: 'editor-title-host' });
  const tagHost = el('div', { class: 'editor-tag-host editor-tags' });
  const headSpacer = el('span', { class: 'editor-head-spacer' });
  const statusHost = el('div', { class: 'editor-save-host' });
  const typeHost = el('div', { class: 'editor-type-host editor-tabs' });
  const headSepStart = el('span', { class: 'editor-tools-sep' });
  const toolbarHost = el('div', { class: 'editor-toolbar-host editor-tools-host' });
  const headSepEnd = el('span', { class: 'editor-tools-sep' });
  const actionHost = el('div', { class: 'editor-action-host' });
  const editorMain = el('div', { class: 'editor-main' });
  const editorHost = el('div', { class: 'editor-host' });
  const tocHost = el('div', { class: 'editor-toc-host' });
  editorMain.appendChild(editorHost);
  editorTop.append(
    listBack, titleHost, tagHost, headSpacer, statusHost, typeHost,
    headSepStart, toolbarHost, headSepEnd, actionHost,
  );
  editorPaneBody.append(editorTop, editorMain);
  editorPane.append(editorWelcome, editorPaneBody);
  const syncEditorNarrow = (): void => {
    const width = editorPane.clientWidth;
    editorPane.classList.toggle('is-narrow', width < 900);
    editorPane.classList.toggle('is-very-narrow', width < 650);
  };
  syncEditorNarrow();
  new ResizeObserver(syncEditorNarrow).observe(editorPane);
  const editorChrome: NoteEditorChrome = {
    titleHost, tagHost, statusHost, typeHost, toolbarHost, actionHost, tocHost,
  };

  workspaceLayout.append(listPane, listSeparator, editorPane);
  main.appendChild(workspaceLayout);
  page.appendChild(shell.element);
  root.appendChild(page);

  // 窄窗口下列表与编辑器互斥显示
  listBack.addEventListener('click', () => {
    workspaceLayout.classList.add('show-list');
  });

  let notebooks: Notebook[] = [];
  let tags: Tag[] = [];
  let selectedPid: string | null = '';
  let selectedTagPid: string | null = null;
  let searchQuery = '';
  let searchType: SearchType = 'all';
  let exportPoll: number | undefined;
  let refreshSequence = 0;
  let listSequence = 0;
  let editorSequence = 0;
  let activeEditor: NoteEditor | null = null;
  let activeNotePid: string | null = null;
  let syncRefreshTimer: number | undefined;
  let searchTimer: number | undefined;
  let nextCursor: string | undefined;
  let notesSort = readNotesSort();
  sortSelect.value = notesSort;
  let pageSize = readPageSize();
  let workspacePreferences: Preferences | null = null;

  const logoutFromWorkspace = async (): Promise<void> => {
    if (activeEditor && !(await activeEditor.flush())) {
      toast('当前笔记尚未安全保存，已取消退出', 'error');
      return;
    }
    const next = await logout();
    setSession(next);
    toast('已退出登录', 'success');
  };

  const tagDropdowns: Dropdown[] = [];
  /**
   * 笔记「移动到/复制到笔记本」级联子菜单：按笔记本层级展开，
   * 共享笔记本不可作为落点。
   */
  const notebookMoveSubmenu = (onPick: (targetPid: string) => void): MenuItem[] => {
    const items: MenuItem[] = [];
    const walk = (parentPid: string | null, depth: number): void => {
      for (const item of notebooks) {
        if ((item.parent_pid ?? null) !== parentPid) continue;
        if (item.shared_role !== 'none') continue;
        items.push({
          key: item.pid,
          label: `${'　'.repeat(depth)}${item.title}`,
          icon: 'folder',
          onSelect: () => onPick(item.pid),
        });
        walk(item.pid, depth + 1);
      }
    };
    walk(null, 0);
    return items;
  };

  let toggleListMultiSelect: () => void = () => undefined;
  const noteList = new NoteListView(listBody, {
    onSelect: (note) => selectNote(note),
    onCreate: () => createNote(),
    onLoadMore: () => loadNextPage(),
    onMove: (note) => moveNote(note),
    onDuplicate: (note) => duplicateNote(note),
    onExport: (note) => openNoteExport(note),
    onShare: (note) => openShare('note', note.pid, note.title || '无标题'),
    onDelete: (note) => trashNote(note),
    onPin: (note) => pinNote(note),
    canManage: (note) => notebooks.find((item) => item.pid === note.notebook_pid)?.shared_role === 'none',
    menuItems: (note) => {
      const manageable = notebooks.find((item) => item.pid === note.notebook_pid)?.shared_role === 'none';
      const moveSubmenu = notebookMoveSubmenu((targetPid) => {
        void (async () => {
          if (activeEditor && !(await activeEditor.destroy())) {
            toast('请先处理当前笔记的保存状态', 'error');
            return;
          }
          try {
            await noteMove(note.pid, targetPid);
            activeEditor = null;
            activeNotePid = null;
            note.notebook_pid = targetPid;
            await refreshTree(targetPid);
            toast('笔记已移动', 'success');
          } catch (err) {
            showError(err);
          }
        })();
      });
      const copySubmenu = notebookMoveSubmenu((targetPid) => {
        void (async () => {
          try {
            const source = await noteContentGet(note.pid);
            const created = await noteCreate(targetPid, source.content_type);
            await noteSaveContent({
              pid: created.pid,
              baseVersion: created.version,
              title: `${source.title.trim() || '无标题'} 副本`,
              content: source.content,
              contentType: source.content_type,
            });
            if (note.tag_pids.length > 0) await noteSetTags(created.pid, note.tag_pids);
            await Promise.all([loadNotes(), refreshTree()]);
            toast('笔记已复制', 'success');
          } catch (err) {
            showError(err);
          }
        })();
      });
      return [
        { key: 'rename', label: '重命名', icon: 'edit', disabled: !manageable, onSelect: () => renameNote(note) },
        ...(moveSubmenu.length
          ? [{ key: 'move', label: '移动到笔记本', icon: 'arrowRight' as const, children: moveSubmenu }]
          : []),
        ...(copySubmenu.length
          ? [{ key: 'copy', label: '复制到笔记本', icon: 'copy' as const, children: copySubmenu }]
          : []),
        { key: 'share', label: '分享…', icon: 'share', disabled: !manageable, onSelect: () => openShare('note', note.pid, note.title || '无标题') },
        {
          key: 'export',
          label: '导出…',
          icon: 'download',
          disabled: !manageable,
          children: [
            { key: 'export-md', label: 'Markdown', icon: 'fileText', onSelect: () => void exportNoteAs(note, 'markdown') },
            { key: 'export-html', label: 'HTML', icon: 'fileText', onSelect: () => void exportNoteAs(note, 'html') },
            { key: 'export-pdf', label: 'PDF', icon: 'fileText', onSelect: () => void exportNoteAs(note, 'pdf') },
          ],
        },
        { key: 'divider', label: '', divider: true },
        { key: 'delete', label: '移入回收站', icon: 'trash', danger: true, disabled: !manageable, onSelect: () => trashNote(note) },
      ];
    },
    onSelectionChange: (count) => syncListSelectionBar(count),
    onBatchMenu: (notes) => buildNoteBatchMenu(notes),
    tagNames: (note) => note.tag_pids
      .map((pid) => tags.find((tag) => tag.pid === pid)?.name)
      .filter((name): name is string => Boolean(name)),
  });
  noteList.setViewMode(storageGet('leonote.notes.view-mode') === 'list' ? 'list' : 'summary');

  /** 同步中栏选区操作条：仅手动开启多选模式时显示 */
  const syncListSelectionBar = (count: number): void => {
    listSelectionText.textContent = `已选 ${count} 项`;
    listSelectionBar.hidden = !noteList.isMultiSelect();
  };

  /** 切换中栏多选模式 */
  const setListMultiSelect = (on: boolean): void => {
    noteList.setMultiSelect(on);
    document.body.classList.toggle('list-multi-select', on);
    listMultiSelectButton.setAttribute('aria-pressed', String(on));
    listMultiSelectButton.setAttribute('aria-label', on ? '退出多选' : '多选');
    listMultiSelectButton.classList.toggle('active', on);
    syncListSelectionBar(on ? noteList.selectedNotes().length : 0);
  };
  toggleListMultiSelect = () => setListMultiSelect(!noteList.isMultiSelect());
  listMultiSelectButton.addEventListener('click', () => toggleListMultiSelect());
  listSelectAllButton.addEventListener('click', () => noteList.selectAllVisible());
  listInvertButton.addEventListener('click', () => noteList.invertSelection());

  /** 多选笔记的批量操作菜单：与 Web 端批量右键菜单一致 */
  const buildNoteBatchMenu = (notes: Note[]): MenuItem[] => {
    const manageable = notes.filter((note) => notebooks.find(
      (item) => item.pid === note.notebook_pid,
    )?.shared_role === 'none');
    const moveSubmenu = notebookMoveSubmenu((targetPid) => void batchMoveNotes(notes, targetPid));
    const copySubmenu = notebookMoveSubmenu((targetPid) => void batchCopyNotes(notes, targetPid));
    return [
      { key: 'rename', label: '重命名', icon: 'edit', onSelect: () => void batchRenameNotes(notes) },
      ...(moveSubmenu.length
        ? [{ key: 'move', label: '移动到笔记本', icon: 'arrowRight' as const, children: moveSubmenu }]
        : []),
      ...(copySubmenu.length
        ? [{ key: 'copy', label: '复制到笔记本', icon: 'copy' as const, children: copySubmenu }]
        : []),
      { key: 'export', label: '导出…', icon: 'download', children: [
        { key: 'export-md', label: 'Markdown', icon: 'fileText', onSelect: () => void batchExportNotes(notes, 'markdown') },
        { key: 'export-html', label: 'HTML', icon: 'fileText', onSelect: () => void batchExportNotes(notes, 'html') },
        { key: 'export-pdf', label: 'PDF', icon: 'fileText', onSelect: () => void batchExportNotes(notes, 'pdf') },
      ] },
      { key: 'divider', label: '', divider: true },
      {
        key: 'delete',
        label: '移到回收站',
        icon: 'trash',
        danger: true,
        disabled: manageable.length !== notes.length,
        onSelect: () => void batchTrashNotes(notes),
      },
    ];
  };

  const syncViewModeButton = (): void => {
    const compact = noteList.getViewMode() === 'list';
    summaryViewButton.classList.toggle('active', !compact);
    compactViewButton.classList.toggle('active', compact);
    summaryViewButton.setAttribute('aria-pressed', String(!compact));
    compactViewButton.setAttribute('aria-pressed', String(compact));
  };
  syncViewModeButton();
  const setViewMode = (mode: 'summary' | 'list'): void => {
    noteList.setViewMode(mode);
    storageSet('leonote.notes.view-mode', mode);
    syncViewModeButton();
  };
  summaryViewButton.addEventListener('click', () => setViewMode('summary'));
  compactViewButton.addEventListener('click', () => setViewMode('list'));

  // 写作模式：仅隐藏左栏与笔记列表，编辑区占满；再点一次写作按钮退出
  // 与导图页一致：须先选中一篇笔记才可进入写作模式，条件不满足则拒绝
  const applyWritingMode = (enabled: boolean, source: WritingToggleSource): boolean => {
    if (enabled && !activeEditor) {
      // 恢复上次状态时静默关闭，避免刷新页面就弹提示
      if (source === 'user') toast('请先选择一篇笔记后再进入写作模式', 'info');
      return false;
    }
    page.classList.toggle('is-writing-mode', enabled);
    return true;
  };
  const toggleWritingMode = (): void => {
    topbar.toggleWritingMode();
  };
  /** 关闭当前笔记时同步退出写作模式，避免停留在没有内容的编辑区 */
  const exitWritingMode = (): void => {
    if (!topbar.writingMode) return;
    topbar.setWritingMode(false);
    page.classList.remove('is-writing-mode');
  };

  function clearSearchMode(): void {
    searchQuery = '';
    search.value = '';
    searchType = 'all';
    topbar.setSearchType('all');
    sortSelect.disabled = false;
  }

  const updateListTitle = (): void => {
    const selected = notebooks.find((item) => item.pid === selectedPid);
    const tag = tags.find((item) => item.pid === selectedTagPid);
    const title = tag
      ? `# ${tag.name}`
      : selectedPid === ''
        ? '未分类'
        : (selected?.title ?? WORKSPACE_TEXT.allNotes);
    listTitle.textContent = title;
    listBody.setAttribute('aria-label', title);
    listCount.textContent = `${noteList.count} 篇`;
    allNotesCount.textContent = String(noteList.count);
    uncategorizedCount.textContent = String(selectedPid === ''
      ? noteList.count
      : noteList.items.filter((note) => !note.notebook_pid).length);
    setNavLinkActive(allNotesLink, selectedPid === null);
    setNavLinkActive(uncategorizedLink, selectedPid === '');
    sharedCount.textContent = String(notebooks
      .filter((item) => item.shared_role !== 'none')
      .reduce((sum, item) => sum + (item.note_count ?? 0), 0));
  };

  /** 与 Web 端 bindTree.onSelect 一致：点选笔记本即记忆为最近笔记本 */
  const rememberLastNotebook = (pid: string | null): void => {
    if (!pid || workspacePreferences?.last_notebook_pid === pid) return;
    if (!workspacePreferences) return;
    workspacePreferences.last_notebook_pid = pid;
    void saveWorkspacePreferences().catch(() => undefined);
  };

  const selectNotebook = (pid: string | null): void => {
    rememberLastNotebook(pid);
    void switchNotebook(pid);
  };

  const switchNotebook = async (pid: string | null): Promise<void> => {
    // 回收站也使用 null 作为树选中值，但不能因此拦截“全部笔记”的退出操作。
    if (pid === selectedPid) return;
    editorSequence += 1;
    if (activeEditor) {
      const destroyed = await activeEditor.destroy();
      if (!destroyed) {
        tree.setSelected(selectedPid);
        noteList.setSelected(activeNotePid);
        toast('当前笔记尚未安全保存，请先处理保存状态', 'error');
        return;
      }
      activeEditor = null;
      activeNotePid = null;
      exitWritingMode();
    }
    selectedPid = pid;
    selectedTagPid = null;
    clearSearchMode();
    renderTags();
    tree.setSelected(pid);
    updateListTitle();
    void loadNotes();
  };

  const refreshTree = async (preferredPid?: string | null): Promise<void> => {
    const sequence = ++refreshSequence;
    try {
      const result = await notebookTree();
      if (sequence !== refreshSequence) return;
      notebooks = result.notebooks;
      if (preferredPid !== undefined) {
        selectedPid = preferredPid;
        selectedTagPid = null;
        clearSearchMode();
        renderTags();
      }
      if (selectedPid && !notebooks.some((item) => item.pid === selectedPid)) {
        selectedPid = null;
      }
      tree.setNotebooks(notebooks);
      tree.setSelected(selectedPid);
      updateListTitle();
      void loadNotes();
    } catch (err) {
      showError(err);
    }
  };

  function renderTags(): void {
    for (const dropdown of tagDropdowns) dropdown.destroy();
    tagDropdowns.length = 0;
    clear(tagsSection);
    const tagsHead = el('div', { class: 'nav-section-head' });
    tagsHead.appendChild(el('span', { class: 'nav-section-title' }, '标签'));
    const addTagButton = el('button', {
      class: 'icon-button small',
      type: 'button',
      title: '新建标签',
      'aria-label': '新建标签',
      style: 'display:inline-flex;width:30px;min-width:30px;height:30px;color:var(--text-secondary)',
    }, '+');
    addTagButton.addEventListener('click', () => {
      openTagNameDialog('', (name) => {
        void (async () => {
          try {
            const created = await tagCreate(name);
            // 命中同名标签时后端返回的是现有标签，如实提示而不是谎称新建
            const existed = tags.some((tag) => tag.pid === created.pid);
            await loadTags();
            toast(existed ? '标签已存在，已选用现有标签' : '标签已创建', existed ? 'info' : 'success');
          } catch (err) {
            showError(err);
          }
        })();
      }, '新建标签');
    });
    tagsHead.appendChild(addTagButton);
    tagsSection.appendChild(tagsHead);
    const tagsList = el('div', { class: 'nav-tags' });
    if (tags.length === 0) {
      tagsList.appendChild(el('span', { class: 'tag-empty' }, '暂无标签'));
      tagsSection.appendChild(tagsList);
      return;
    }
    for (const tag of tags) {
      // 原型标签区为可换行的 chip，不再使用整行列表
      const chip = el('button', {
        class: `tag-chip${selectedTagPid === tag.pid ? ' active' : ''}`,
        type: 'button',
        title: '右键管理标签',
      }, tag.name);
      chip.appendChild(el('span', {}, String(tag.usage_count)));
      chip.addEventListener('click', () => {
        void selectTag(tag.pid);
      });
      const tagMenuItems: MenuItem[] = [
        { key: 'rename', label: '重命名', icon: 'edit', onSelect: () => renameTag(tag) },
        { key: 'divider', label: '', divider: true },
        { key: 'delete', label: '删除', icon: 'trash', danger: true, onSelect: () => deleteTag(tag) },
      ];
      chip.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        openContextMenu(event, tagMenuItems);
      });
      tagsList.appendChild(chip);
    }
    tagsSection.appendChild(tagsList);
  }

  const selectTag = async (pid: string): Promise<void> => {
    // 再次点击已选标签时取消筛选，回到全部笔记
    const nextTagPid = pid === selectedTagPid ? null : pid;
    if (activeEditor && !(await activeEditor.destroy())) {
      toast('请先处理当前笔记的保存状态', 'error');
      return;
    }
    activeEditor = null;
    activeNotePid = null;
    exitWritingMode();
    clearSearchMode();
    selectedPid = null;
    selectedTagPid = nextTagPid;
    tree.setSelected(null);
    renderTags();
    updateListTitle();
    await loadNotes();
  };

  const renameTag = (tag: Tag): void => {
    openTagNameDialog(tag.name, (name) => {
      void (async () => {
        try {
          await tagRename(tag.pid, name);
          await loadTags();
          toast('标签已重命名', 'success');
        } catch (err) {
          showError(err);
        }
      })();
    });
  };

  const deleteTag = (tag: Tag): void => {
    openConfirm({
      title: '删除标签',
      message: `删除“${tag.name}”只会解除笔记关联，不会删除笔记。`,
      confirmText: '删除标签',
      danger: true,
      onConfirm: () => {
        void (async () => {
          try {
            await tagDelete(tag.pid);
            if (selectedTagPid === tag.pid) selectedTagPid = null;
            await loadTags();
            await loadNotes();
            toast('标签已删除', 'success');
          } catch (err) {
            showError(err);
          }
        })();
      },
    });
  };

  const loadTags = async (): Promise<void> => {
    try {
      tags = await tagsList();
      renderTags();
      updateListTitle();
    } catch (err) {
      showError(err);
    }
  };

  const applyWorkspacePreferences = (preferences: Preferences): void => {
    workspacePreferences = preferences;
    notesSort = preferences.notes_sort;
    sortSelect.value = notesSort;
    pageSize = preferences.page_size;
    // 本地优先：本地主题才是用户刚切过的值，偏好可能是后台尚未同步的旧快照。
    // 仅当本地从未选择（system）时才采用服务端偏好。
    const localTheme = getStoredTheme();
    if (localTheme === 'system') {
      // 本地未显式选择过时跟随服务端偏好，只应用不改写本地存储
      applyTheme(preferences.theme);
    } else if (localTheme !== preferences.theme) {
      setTheme(localTheme);
      saveThemePreference(localTheme);
    } else {
      setTheme(localTheme);
    }
    // 后续保存其它偏好时会整份回写，主题必须带当前生效值，否则旧值会覆盖回去
    workspacePreferences = { ...preferences, theme: getStoredTheme() };
    storageSet('leonote.notes.sort', notesSort);
    storageSet('leonote.notes.page-size', String(pageSize));
    storageSet('leonote.editor.default', preferences.default_editor);
    void activeEditor?.applyPreferences({
      markdownLivePreview: preferences.markdown_live_preview,
      richTextToolbarItems: preferences.richtext_toolbar_items,
      richTextToolbarIconSize: preferences.richtext_toolbar_icon_size,
    }).catch(showError);
    void loadNotes();
  };

  const saveWorkspacePreferences = async (): Promise<void> => {
    if (!workspacePreferences) return;
    const input: SavePreferencesInput = {
      default_editor: workspacePreferences.default_editor,
      theme: workspacePreferences.theme,
      notes_sort: notesSort,
      page_size: pageSize,
      default_notebook_pid: workspacePreferences.default_notebook_pid,
      markdown_live_preview: workspacePreferences.markdown_live_preview,
      richtext_toolbar_icon_size: workspacePreferences.richtext_toolbar_icon_size,
      richtext_toolbar_items: workspacePreferences.richtext_toolbar_items,
      last_notebook_pid: workspacePreferences.last_notebook_pid,
    };
    workspacePreferences = await preferencesSave(input);
  };

  const runSearch = async (): Promise<void> => {
    const query = search.value.trim();
    if (!query) {
      clearSearchMode();
      await loadNotes();
      return;
    }
    searchQuery = query;
    sortSelect.disabled = true;
    listTitle.textContent = `搜索：${query}`;
    await loadSearchResults();
  };

  const loadSearchResults = async (): Promise<void> => {
    const sequence = ++listSequence;
    nextCursor = undefined;
    renderSearchLoading();
    try {
      const result = await searchWithOfflineFallback({
        query: searchQuery,
        searchType,
      });
      if (sequence !== listSequence) return;
      renderSearchGroups(result);
    } catch (err) {
      if (sequence === listSequence) {
        // 本地搜索失败属本地库异常，保留已有结果不清空用户可见数据
        showError(err);
      }
    }
  };

  const loadNotes = async (): Promise<void> => {
    if (searchQuery) {
      await loadSearchResults();
      return;
    }
    const sequence = ++listSequence;
    nextCursor = undefined;
    noteList.setLoading();
    try {
      const result = await notesList({
        notebookPid: selectedPid ?? undefined,
        tagPid: selectedTagPid ?? undefined,
        limit: pageSize,
        sort: notesSort,
        includeSub: true,
      });
      if (sequence !== listSequence) return;
      nextCursor = result.next_cursor || undefined;
      noteList.reset(result.notes, result.has_more);
      noteList.setSelected(activeNotePid);
      updateListTitle();
    } catch (err) {
      if (sequence === listSequence) {
        // 笔记列表来自本地 SQLite；读取失败时保留已有列表，不清空用户数据
        showError(err);
      }
    }
  };

  const loadNextPage = async (): Promise<void> => {
    if (!nextCursor || searchQuery) return;
    const sequence = listSequence;
    const cursor = nextCursor;
    try {
      const result = await notesList({
        notebookPid: selectedPid ?? undefined,
        tagPid: selectedTagPid ?? undefined,
        cursor,
        limit: pageSize,
        sort: notesSort,
        includeSub: true,
      });
      if (sequence !== listSequence) return;
      nextCursor = result.next_cursor || undefined;
      noteList.append(result.notes, result.has_more);
    } catch (err) {
      showError(err);
    }
  };

  /** 搜索结果加载中：清空列表栏并显示占位 */
  const renderSearchLoading = (): void => {
    clear(listBody);
    listBody.appendChild(el('div', { class: 'note-list-loading' }, '搜索中…'));
  };

  /** 由搜索结果构造最小笔记对象，用于打开编辑器 */
  const noteFromSearchHit = (hit: { pid: string; title: string; notebook_pid: string; updated_at: string }): Note => ({
    pid: hit.pid,
    notebook_pid: hit.notebook_pid,
    title: hit.title,
    summary: '',
    content_type: 'html',
    version: 0,
    is_pinned: false,
    tag_pids: [],
    created_at: hit.updated_at,
    updated_at: hit.updated_at,
  });

  /** 渲染全局搜索分组结果：笔记组→导图组→Todo组→标签组，组可折叠 */
  const renderSearchGroups = (result: GlobalSearchResult): void => {
    clear(listBody);
    const groups: {
      key: string;
      label: string;
      icon: string;
      items: unknown[];
      render: (item: any) => HTMLElement;
    }[] = [
      { key: 'notes', label: '笔记', icon: 'notes', items: result.notes, render: renderNoteHit },
      { key: 'mindmaps', label: '导图', icon: 'mindmap', items: result.mindmaps, render: renderMindmapHit },
      { key: 'todos', label: 'Todo', icon: 'todo', items: result.todos, render: renderTodoHit },
      { key: 'tags', label: '标签', icon: 'tag', items: result.tags, render: renderTagHit },
    ];
    let hasAny = false;
    for (const group of groups) {
      if (group.items.length === 0) continue;
      hasAny = true;
      const section = el('div', { class: 'search-group' });
      const head = el('div', { class: 'search-group-head', role: 'button', tabindex: '0' });
      head.appendChild(icon(group.icon, 15));
      head.appendChild(el('span', { class: 'search-group-title' }, group.label));
      head.appendChild(el('span', { class: 'search-group-count' }, String(group.items.length)));
      const caret = el('span', { class: 'search-group-caret', 'aria-hidden': 'true' }, '▾');
      head.appendChild(caret);
      const body = el('div', { class: 'search-group-body' });
      const toggle = (): void => {
        body.classList.toggle('is-collapsed');
        caret.classList.toggle('is-collapsed');
      };
      head.addEventListener('click', toggle);
      head.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          toggle();
        }
      });
      for (const item of group.items) body.appendChild(group.render(item));
      section.append(head, body);
      listBody.appendChild(section);
    }
    if (!hasAny) {
      const empty = el('div', { class: 'note-list-empty' });
      empty.appendChild(el('p', {}, `未找到与“${searchQuery}”相关的内容`));
      listBody.appendChild(empty);
    }
  };

  /** 渲染笔记搜索命中卡片 */
  const renderNoteHit = (hit: GlobalSearchResult['notes'][number]): HTMLElement => {
    const card = el('article', { class: 'note-card search-hit', role: 'button', tabindex: '0' });
    const head = el('div', { class: 'note-card-head' });
    head.appendChild(el('span', { class: 'note-card-title' }, hit.title || '无标题'));
    card.appendChild(head);
    const summary = el('span', { class: 'note-card-summary' });
    appendSafeSnippet(summary, hit.snippet || '');
    card.appendChild(summary);
    const meta = el('span', { class: 'note-card-meta' });
    meta.appendChild(el('time', { datetime: hit.updated_at }, toRelativeTime(hit.updated_at)));
    card.appendChild(meta);
    const open = (): void => void openNote(noteFromSearchHit(hit));
    card.addEventListener('click', open);
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        open();
      }
    });
    return card;
  };

  /** 渲染导图搜索命中卡片 */
  const renderMindmapHit = (hit: GlobalSearchResult['mindmaps'][number]): HTMLElement => {
    const card = el('article', { class: 'note-card search-hit', role: 'button', tabindex: '0' });
    const head = el('div', { class: 'note-card-head' });
    head.appendChild(icon('mindmap', 15));
    head.appendChild(el('span', { class: 'note-card-title' }, hit.title || '无标题'));
    card.appendChild(head);
    const summary = el('span', { class: 'note-card-summary' });
    appendSafeSnippet(summary, hit.snippet || '');
    card.appendChild(summary);
    const meta = el('span', { class: 'note-card-meta' });
    meta.appendChild(el('time', { datetime: hit.updated_at }, toRelativeTime(hit.updated_at)));
    card.appendChild(meta);
    const open = (): void => navigate('/mindmaps');
    card.addEventListener('click', open);
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        open();
      }
    });
    return card;
  };

  /** 渲染 Todo 搜索命中卡片 */
  const renderTodoHit = (hit: GlobalSearchResult['todos'][number]): HTMLElement => {
    const card = el('article', { class: 'note-card search-hit', role: 'button', tabindex: '0' });
    const head = el('div', { class: 'note-card-head' });
    head.appendChild(icon('todo', 15));
    head.appendChild(el('span', { class: `note-card-title${hit.done ? ' is-done' : ''}` }, hit.title || '无标题'));
    card.appendChild(head);
    if (hit.snippet) {
      const summary = el('span', { class: 'note-card-summary' });
      appendSafeSnippet(summary, hit.snippet);
      card.appendChild(summary);
    }
    const meta = el('span', { class: 'note-card-meta' });
    meta.appendChild(el('time', { datetime: hit.updated_at }, toRelativeTime(hit.updated_at)));
    card.appendChild(meta);
    const open = (): void => navigate('/todos');
    card.addEventListener('click', open);
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        open();
      }
    });
    return card;
  };

  /** 渲染标签搜索命中卡片 */
  const renderTagHit = (hit: GlobalSearchResult['tags'][number]): HTMLElement => {
    const card = el('article', { class: 'note-card search-hit', role: 'button', tabindex: '0' });
    const head = el('div', { class: 'note-card-head' });
    head.appendChild(icon('tag', 15));
    head.appendChild(el('span', { class: 'note-card-title' }, `#${hit.name}`));
    head.appendChild(el('span', { class: 'search-tag-count' }, `${hit.usage_count} 篇笔记`));
    card.appendChild(head);
    const open = (): void => void selectTag(hit.pid);
    card.addEventListener('click', open);
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        open();
      }
    });
    return card;
  };

  const selectNote = (note: Note): void => {
    void openNote(note);
  };

  const openNote = async (note: Note): Promise<void> => {
    if (activeNotePid === note.pid && activeEditor) return;
    const sequence = ++editorSequence;
    if (activeEditor) {
      const destroyed = await activeEditor.destroy();
      if (sequence !== editorSequence) return;
      if (!destroyed) {
        noteList.setSelected(activeNotePid);
        toast('当前笔记尚未安全保存，请先处理保存状态', 'error');
        return;
      }
      activeEditor = null;
      activeNotePid = null;
    }

    clear(editorHost);
    for (const host of Object.values(editorChrome)) clear(host);
    editorWelcome.hidden = true;
    editorPaneBody.hidden = false;
    workspaceLayout.classList.remove('show-list');
    try {
      const content = await noteContentGet(note.pid);
      if (sequence !== editorSequence) return;
      await loadTags();
      if (sequence !== editorSequence) return;
      const canManage = notebooks.find((item) => item.pid === note.notebook_pid)?.shared_role !== 'read'
        && notebooks.find((item) => item.pid === note.notebook_pid)?.shared_role === 'none';
      const editor = await NoteEditor.create(editorHost, content, {
        onSave: (input) => noteSaveContent(input),
        onConflict: (local) => handleConflict(note, local),
        onToggleWritingMode: toggleWritingMode,
        onFocusSearch: () => {
          search.focus();
          search.select();
        },
        onUploadImage: canManage ? async (file) => {
          const uploaded = await uploadImage(file, note.pid);
          return fileUrl(uploaded.pid);
        } : undefined,
        onUploadAttachment: canManage ? async (file) => uploadAttachment(file, note.pid) : undefined,
        onDownloadAttachment: (file) => {
          void downloadFile(file.pid, file.original_name).then((result) => {
            if (result) toast('附件已下载', 'success');
          }).catch(showError);
        },
        onHistory: () => openHistory(note),
        onShare: canManage ? () => openShare('note', note.pid, note.title) : undefined,
        onExport: canManage ? (format) => {
          void exportNote(note.pid, note.title, format).then((result) => {
            if (result) toast('导出文件已保存', 'success');
          }).catch(showError);
        } : undefined,
        tags: canManage ? tags : [],
        selectedTagPids: note.tag_pids,
        onCreateTag: async (name) => {
          const created = await tagCreate(name);
          // 后端命中同名标签时会直接返回现有标签，不能再塞一遍造成重复项
          if (!tags.some((tag) => tag.pid === created.pid)) tags.push(created);
          return created;
        },
        onSetTags: canManage ? async (pids) => {
          await noteSetTags(note.pid, pids);
          note.tag_pids = pids;
          await loadNotes();
        } : undefined,
        onMove: canManage ? () => moveNote(note) : undefined,
        moveTargets: canManage
          ? notebooks.filter((item) => item.shared_role === 'none' && item.pid !== note.notebook_pid)
          : [],
        onMoveTo: canManage ? (targetPid) => moveNoteTo(note, targetPid) : undefined,
        onPin: canManage ? () => {
          void pinNote(note);
        } : undefined,
        onTrash: canManage ? () => trashNote(note) : undefined,
        isPinned: () => note.is_pinned,
        createdAt: note.created_at,
        notebookName: notebooks.find((item) => item.pid === note.notebook_pid)?.title,
        markdownLivePreview: workspacePreferences?.markdown_live_preview,
        richTextToolbarItems: workspacePreferences?.richtext_toolbar_items,
        richTextToolbarIconSize: workspacePreferences?.richtext_toolbar_icon_size,
        onError: (err) => {
          if (err.code === 'CONFLICT_VERSION') {
            toast('内容已被其他设备修改，当前草稿已保留', 'error');
          } else {
            showError(err);
          }
        },
      }, editorChrome);
      if (sequence !== editorSequence) {
        await editor.destroy();
        return;
      }
      activeEditor = editor;
      activeNotePid = note.pid;
      // 打开的笔记纳入选区：单选高亮由选区决定，Ctrl 取消勾选才能把高亮一起去掉。
      noteList.selectInSelection(note.pid);
    } catch (err) {
      if (sequence === editorSequence) {
        renderEditorPlaceholder();
        showError(err);
      }
    }
  };

  /**
   * 打开共享给我的笔记：先在共享笔记本中定位该笔记，再切到对应笔记本并打开。
   * 共享笔记只暴露 pid，元信息需要从笔记本列表中反查。
   */
  const openSharedNote = async (pid: string): Promise<void> => {
    try {
      const result = await notebookTree();
      notebooks = result.notebooks;
      tree.setNotebooks(notebooks);
      const shared = notebooks.filter((item) => item.shared_role !== 'none');
      for (const notebook of shared) {
        const list = await notesList({
          notebookPid: notebook.pid,
          limit: 100,
          sort: notesSort,
          includeSub: true,
        });
        const note = list.notes.find((item) => item.pid === pid);
        if (!note) continue;
        await switchNotebook(notebook.pid);
        await openNote(note);
        return;
      }
      toast('未找到该共享笔记，可能已被删除或收回授权', 'error');
    } catch (err) {
      showError(err);
    }
  };

  /** 多选笔记批量移入回收站 */
  const batchTrashNotes = async (notes: Note[]): Promise<void> => {
    openConfirm({
      title: '移到回收站',
      message: `确定将选中的 ${notes.length} 篇笔记移入回收站吗？`,
      confirmText: '移到回收站',
      danger: true,
      onConfirm: () => {
        void (async () => {
          if (activeEditor && !(await activeEditor.destroy())) {
            toast('请先处理当前笔记的保存状态', 'error');
            return;
          }
          try {
            for (const note of notes) await noteTrash(note.pid);
            activeEditor = null;
            activeNotePid = null;
            exitWritingMode();
            noteList.clearSelection();
            renderEditorPlaceholder();
            await Promise.all([loadNotes(), refreshTree()]);
            toast(`已将 ${notes.length} 篇笔记移入回收站`, 'success');
          } catch (err) {
            showError(err);
          }
        })();
      },
    });
  };

  /** 多选笔记批量移动到目标笔记本 */
  const batchMoveNotes = async (notes: Note[], targetPid: string): Promise<void> => {
    try {
      if (activeEditor && !(await activeEditor.destroy())) {
        toast('请先处理当前笔记的保存状态', 'error');
        return;
      }
      for (const note of notes) await noteMove(note.pid, targetPid);
      activeEditor = null;
      activeNotePid = null;
      noteList.clearSelection();
      await Promise.all([loadNotes(), refreshTree(targetPid)]);
      toast(`已移动 ${notes.length} 篇笔记`, 'success');
    } catch (err) {
      showError(err);
    }
  };

  /** 多选笔记批量复制到目标笔记本 */
  const batchCopyNotes = async (notes: Note[], targetPid: string): Promise<void> => {
    try {
      for (const note of notes) {
        const source = await noteContentGet(note.pid);
        const created = await noteCreate(targetPid, source.content_type);
        await noteSaveContent({
          pid: created.pid,
          baseVersion: created.version,
          title: `${source.title.trim() || '无标题'} 副本`,
          content: source.content,
          contentType: source.content_type,
        });
        if (note.tag_pids.length > 0) await noteSetTags(created.pid, note.tag_pids);
      }
      noteList.clearSelection();
      await Promise.all([loadNotes(), refreshTree()]);
      toast(`已复制 ${notes.length} 篇笔记`, 'success');
    } catch (err) {
      showError(err);
    }
  };

  /** 多选笔记批量重命名：逐条打开重命名对话框 */
  const batchRenameNotes = async (notes: Note[]): Promise<void> => {
    let renamed = 0;
    for (const note of notes) {
      const title = await openTextPrompt({
        title: '重命名笔记',
        label: '笔记标题',
        value: note.title || '',
        confirmText: '保存',
      });
      if (title === null) continue;
      const next = title.trim();
      if (!next || next === note.title) continue;
      try {
        const source = await noteContentGet(note.pid);
        await noteSaveContent({
          pid: note.pid,
          baseVersion: source.version,
          title: next,
          content: source.content,
          contentType: source.content_type,
        });
        renamed += 1;
      } catch (err) {
        showError(err);
      }
    }
    noteList.clearSelection();
    await loadNotes();
    if (renamed > 0) toast(`已重命名 ${renamed} 篇笔记`, 'success');
  };

  /** 多选笔记批量导出 */
  const batchExportNotes = async (notes: Note[], format: ExportFormat): Promise<void> => {
    try {
      const started = await exportBatch({
        notePids: notes.map((note) => note.pid),
        format,
      });
      if (!started) return;
      if (started.result.kind === 'file') {
        toast('批量导出已保存', 'success');
        return;
      }
      const task = started.result.task;
      if (!task) return;
      toast('PDF 批量导出任务已创建', 'success');
      let attempts = 0;
      window.clearInterval(exportPoll);
      exportPoll = window.setInterval(() => {
        void (async () => {
          try {
            const current = await exportTaskGet(task.task_id);
            if (current.status === 'completed') {
              window.clearInterval(exportPoll);
              await exportTaskDownload(task.task_id, started.destination);
              toast('PDF 批量导出已保存', 'success');
            } else if (current.status === 'failed') {
              window.clearInterval(exportPoll);
              toast(current.error_msg || 'PDF 导出失败', 'error');
            } else if (++attempts > 450) {
              window.clearInterval(exportPoll);
              toast('导出任务等待超时，请稍后重试', 'error');
            }
          } catch (err) {
            window.clearInterval(exportPoll);
            showError(err);
          }
        })();
      }, 2000);
    } catch (err) {
      showError(err);
    }
  };

  const startBatchExport = async (format: ExportFormat, notebookPid?: string): Promise<void> => {
    const targetPid = notebookPid ?? selectedPid;
    if (!targetPid) {
      toast('请先选择要导出的笔记本', 'error');
      return;
    }
    try {
      const started = await exportBatch({ notebookPid: targetPid, format });
      if (!started) return;
      if (started.result.kind === 'file') {
        toast('批量导出已保存', 'success');
        return;
      }
      const task = started.result.task;
      if (!task) return;
      toast('PDF 批量导出任务已创建', 'success');
      let attempts = 0;
      window.clearInterval(exportPoll);
      exportPoll = window.setInterval(() => {
        void (async () => {
          try {
            const current = await exportTaskGet(task.task_id);
            if (current.status === 'completed') {
              window.clearInterval(exportPoll);
              await exportTaskDownload(task.task_id, started.destination);
              toast('PDF 批量导出已保存', 'success');
            } else if (current.status === 'failed') {
              window.clearInterval(exportPoll);
              toast(current.error_msg || 'PDF 导出失败', 'error');
            } else if (++attempts > 450) {
              window.clearInterval(exportPoll);
              toast('导出任务等待超时，请稍后重试', 'error');
            }
          } catch (err) {
            window.clearInterval(exportPoll);
            showError(err);
          }
        })();
      }, 2000);
    } catch (err) {
      showError(err);
    }
  };

  const openShare = (targetType: ShareTargetType, targetPid: string, targetTitle: string): void => {
    // 复用统一入口：分享列表失败不阻断弹窗打开
    openShareForTarget(targetType, targetPid, targetTitle, showError);
  };

  const openHistory = (note: Note): void => {
    void (async () => {
      try {
        const summaries = await historyList(note.pid);
        openHistoryPanel({
          summaries,
          onGet: (version) => historyGet(note.pid, version),
          onRollback: async (version) => {
            if (activeEditor && !(await activeEditor.flush())) {
              throw { code: 'CONFLICT', message: '请先处理当前笔记的保存状态' } as ClientError;
            }
            await historyRollback(note.pid, version);
            const content = await noteContentGet(note.pid);
            activeEditor?.replaceWithServer(content);
            await loadNotes();
            toast('已回滚并生成新版本', 'success');
          },
          onError: showError,
        });
      } catch (err) {
        showError(err);
      }
    })();
  };

  const handleConflict = (
    note: Note,
    local: { title: string; content: string; baseVersion: number },
  ): void => {
    void (async () => {
      try {
        const server = await noteContentGet(note.pid);
        openConflictDialog({
          localTitle: local.title,
          serverTitle: server.title,
          localContent: local.content,
          serverContent: server.content,
          onDiscard: () => activeEditor?.replaceWithServer(server),
          onSaveCopy: async () => {
            const created = await noteCreate(note.notebook_pid, server.content_type);
            await noteSaveContent({
              pid: created.pid,
              baseVersion: created.version,
              title: `${local.title || '无标题'} 的冲突副本 ${new Date().toLocaleString('zh-CN')}`,
              content: local.content,
              contentType: server.content_type,
            });
            activeEditor?.replaceWithServer(server);
            await loadNotes();
            toast('本地内容已另存为冲突副本', 'success');
          },
          onCopyText: async () => {
            await navigator.clipboard.writeText(local.content);
            toast('本地内容已复制', 'success');
          },
          onError: showError,
        });
      } catch (err) {
        showError(err);
      }
    })();
  };

  /** 重命名笔记：读取正文后只改标题写回（与服务端标题+正文一并保存的接口一致） */
  const renameNote = (note: Note): void => {
    openNoteTitleDialog(note.title || '无标题', (title) => {
      void (async () => {
        try {
          const source = await noteContentGet(note.pid);
          await noteSaveContent({
            pid: note.pid,
            baseVersion: source.version,
            title,
            content: source.content,
            contentType: source.content_type,
          });
          note.title = title;
          await loadNotes();
          toast('笔记已重命名', 'success');
        } catch (err) {
          showError(err);
        }
      })();
    });
  };

  const moveNoteTo = (note: Note, targetPid: string): void => {
    void (async () => {
      if (activeNotePid === note.pid && activeEditor && !(await activeEditor.flush())) {
        toast('请先处理当前笔记的保存状态', 'error');
        return;
      }
      try {
        await noteMove(note.pid, targetPid);
        note.notebook_pid = targetPid;
        await refreshTree(targetPid);
        await loadNotes();
        toast('笔记已移动', 'success');
      } catch (err) {
        showError(err);
      }
    })();
  };

  const moveNote = (note: Note): void => {
    const targets = notebooks.filter(
      (item) => item.shared_role === 'none' && item.pid !== note.notebook_pid,
    );
    openTargetNotebookDialog(note.title || '无标题', targets, (targetPid) => {
      void (async () => {
        if (activeEditor && !(await activeEditor.destroy())) {
          toast('请先处理当前笔记的保存状态', 'error');
          return;
        }
        try {
          await noteMove(note.pid, targetPid);
          activeEditor = null;
          activeNotePid = null;
          note.notebook_pid = targetPid;
          await refreshTree(targetPid);
          toast('笔记已移动', 'success');
        } catch (err) {
          showError(err);
        }
      })();
    });
  };

  const duplicateNote = (note: Note): void => {
    const targets = notebooks.filter((item) => item.shared_role === 'none');
    openTargetNotebookDialog(note.title || '无标题', targets, (targetPid) => {
      void (async () => {
        try {
          const source = await noteContentGet(note.pid);
          const created = await noteCreate(targetPid, source.content_type);
          await noteSaveContent({
            pid: created.pid,
            baseVersion: created.version,
            title: `${source.title.trim() || '无标题'} 副本`,
            content: source.content,
            contentType: source.content_type,
          });
          if (note.tag_pids.length > 0) await noteSetTags(created.pid, note.tag_pids);
          await Promise.all([loadNotes(), refreshTree()]);
          toast('笔记已复制', 'success');
        } catch (err) {
          showError(err);
        }
      })();
    }, '复制');
  };

  /** 按指定格式直接导出笔记（供菜单级联项调用） */
  const exportNoteAs = async (note: Note, format: ExportFormat): Promise<void> => {
    try {
      const result = await exportNote(note.pid, note.title, format);
      if (result) toast('导出文件已保存', 'success');
    } catch (err) {
      showError(err);
    }
  };

  const openNoteExport = (note: Note): void => {
    const content = el('div', { class: 'export-format-list' });
    const close = openModal({ title: `导出笔记：${note.title || '无标题'}`, content });
    for (const [format, label] of [['markdown', 'Markdown'], ['html', 'HTML'], ['pdf', 'PDF']] as const) {
      const button = el('button', { class: 'secondary', type: 'button' }, label);
      button.addEventListener('click', () => {
        close();
        void exportNote(note.pid, note.title, format).then((result) => {
          if (result) toast('导出文件已保存', 'success');
        }).catch(showError);
      });
      content.appendChild(button);
    }
  };

  const pinNote = async (note: Note): Promise<void> => {
    try {
      const result = await notePin(note.pid, !note.is_pinned);
      note.is_pinned = result.pinned;
      await loadNotes();
      toast(result.pinned ? '笔记已置顶' : '已取消置顶', 'success');
    } catch (err) {
      showError(err);
    }
  };

  const trashNote = (note: Note): void => {
    openConfirm({
      title: '移入回收站',
      message: `确定将“${note.title || '无标题'}”移入回收站吗？`,
      confirmText: '移入回收站',
      danger: true,
      onConfirm: () => {
        void (async () => {
          if (activeEditor && !(await activeEditor.destroy())) {
            toast('请先处理当前笔记的保存状态', 'error');
            return;
          }
          try {
            await noteTrash(note.pid);
            activeEditor = null;
            activeNotePid = null;
            exitWritingMode();
            // 笔记已不存在，从选区移除，避免选区操作条一直显示旧数量
            noteList.removeFromSelection(note.pid);
            renderEditorPlaceholder();
            await Promise.all([loadNotes(), refreshTree()]);
            toast('笔记已移入回收站', 'success');
          } catch (err) {
            showError(err);
          }
        })();
      },
    });
  };

  /** 与 Web 端一致：多个笔记本且没有可用默认落点时，让用户明确选择 */
  const pickNotebookForNewNote = (): Promise<string | null> => new Promise((resolve) => {
    const form = el('form', { class: 'modal-form' });
    const field = el('label', { class: 'field' });
    field.appendChild(el('span', { class: 'field-label' }, '新建到'));
    const select = el('select', { class: 'select' });
    for (const notebook of notebooks.filter((item) => item.shared_role !== 'read')) {
      select.appendChild(el('option', { value: notebook.pid }, notebook.title));
    }
    field.appendChild(select);
    const actions = el('div', { class: 'modal-actions' });
    const cancel = el('button', { type: 'button' }, '取消');
    const submit = el('button', { class: 'primary', type: 'submit' }, '新建');
    actions.append(cancel, submit);
    form.append(field, actions);

    let settled = false;
    const finish = (pid: string | null): void => {
      if (settled) return;
      settled = true;
      close();
      resolve(pid);
    };
    const close = openModal({
      title: '选择笔记本',
      content: form,
      onClose: () => finish(null),
    });
    cancel.addEventListener('click', () => finish(null));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      finish(select.value || null);
    });
  });

  const createNote = async (): Promise<void> => {
    // 解析顺序与 Web 端 resolveNewNoteNotebook 一致：
    // 当前笔记本 → 上次使用 → 偏好默认 → 唯一可写笔记本 → 选择弹窗。
    const exists = (pid?: string | null): boolean => Boolean(pid && notebooks.some((item) => item.pid === pid));
    const writable = notebooks.filter((item) => item.shared_role !== 'read');
    let targetNotebookPid = exists(selectedPid) ? selectedPid : null;
    if (!targetNotebookPid && exists(workspacePreferences?.last_notebook_pid)) {
      targetNotebookPid = workspacePreferences!.last_notebook_pid;
    }
    if (!targetNotebookPid && exists(workspacePreferences?.default_notebook_pid)) {
      targetNotebookPid = workspacePreferences!.default_notebook_pid;
    }
    if (!targetNotebookPid && writable.length === 1) targetNotebookPid = writable[0].pid;
    if (!targetNotebookPid) targetNotebookPid = await pickNotebookForNewNote();
    if (!targetNotebookPid) return;

    const notebook = notebooks.find((item) => item.pid === targetNotebookPid);
    if (notebook?.shared_role === 'read') {
      toast('只读共享笔记本不能新建笔记', 'error');
      return;
    }
    try {
      const contentType = workspacePreferences?.default_editor ?? readDefaultEditor();
      const created = await noteCreate(targetNotebookPid, contentType);
      if (workspacePreferences) {
        workspacePreferences.last_notebook_pid = targetNotebookPid;
        await saveWorkspacePreferences().catch(() => undefined);
      }
      await Promise.all([loadNotes(), refreshTree()]);
      selectNote(created);
      toast('笔记已创建', 'success');
    } catch (err) {
      showError(err);
    }
  };

  function renderEditorPlaceholder(note?: Note): void {
    clear(editorHost);
    for (const host of Object.values(editorChrome)) clear(host);
    const inner = editorWelcome.querySelector<HTMLElement>('.welcome-inner');
    if (inner) {
      clear(inner);
      inner.append(
        icon('notes', 44),
        el('h2', {}, note ? (note.title.trim() || '无标题') : '选择或新建一篇笔记'),
        el('p', {}, note
          ? (note.content_type === 'markdown' ? 'Markdown 笔记' : '富文本笔记')
          : '左侧选择笔记本浏览笔记，或点击左上角“新建笔记”开始记录。'),
      );
    }
    editorWelcome.hidden = false;
    editorPaneBody.hidden = true;
  }

  const createNotebook = (parent: Notebook | null): void => {
    openNotebookNameDialog({
      title: parent ? WORKSPACE_TEXT.newChildNotebook : WORKSPACE_TEXT.newNotebook,
      confirmText: WORKSPACE_TEXT.save,
      onSubmit: (title) => {
        void (async () => {
          try {
            const created = await notebookCreate(title, parent?.pid);
            await refreshTree(created.pid);
            toast(WORKSPACE_TEXT.notebookCreated, 'success');
          } catch (err) {
            showError(err);
          }
        })();
      },
    });
  };

  const renameNotebook = (notebook: Notebook): void => {
    openNotebookNameDialog({
      title: WORKSPACE_TEXT.renameNotebook,
      initialValue: notebook.title,
      confirmText: WORKSPACE_TEXT.save,
      onSubmit: (title) => {
        void (async () => {
          try {
            await notebookRename(notebook.pid, title);
            await refreshTree(notebook.pid);
            toast(WORKSPACE_TEXT.notebookRenamed, 'success');
          } catch (err) {
            showError(err);
          }
        })();
      },
    });
  };

  const moveNotebook = (notebook: Notebook): void => {
    const excluded = new Set<string>([notebook.pid]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const item of notebooks) {
        if (item.parent_pid && excluded.has(item.parent_pid) && !excluded.has(item.pid)) {
          excluded.add(item.pid);
          changed = true;
        }
      }
    }
    const targets = notebooks.filter(
      (item) => item.shared_role === 'none' && !excluded.has(item.pid),
    );
    openNotebookMoveDialog(notebook, targets, (parentPid) => {
      void (async () => {
        try {
          await notebookMove(notebook.pid, parentPid);
          await refreshTree(notebook.pid);
          toast(WORKSPACE_TEXT.notebookMoved, 'success');
        } catch (err) {
          showError(err);
        }
      })();
    });
  };

  const copyNotebook = (notebook: Notebook): void => {
    // 服务端复制只接受本人笔记本作目标：共享笔记本不能作为落点，
    // 自身与子孙也不能作为落点（否则会复制出循环层级）。
    const excluded = new Set<string>([notebook.pid]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const item of notebooks) {
        if (item.parent_pid && excluded.has(item.parent_pid) && !excluded.has(item.pid)) {
          excluded.add(item.pid);
          changed = true;
        }
      }
    }
    const targets = notebooks.filter(
      (item) => item.shared_role === 'none' && !excluded.has(item.pid),
    );
    openNotebookCopyDialog(notebook, targets, (targetPid) => {
      void (async () => {
        try {
          await notebookCopy(notebook.pid, targetPid);
          await refreshTree(notebook.pid);
          toast('笔记本已复制', 'success');
        } catch (err) {
          showError(err);
        }
      })();
    });
  };

  const migrateNotebookContents = (notebook: Notebook): void => {    const excluded = new Set<string>([notebook.pid]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const item of notebooks) {
        if (item.parent_pid && excluded.has(item.parent_pid) && !excluded.has(item.pid)) {
          excluded.add(item.pid);
          changed = true;
        }
      }
    }
    const targets = notebooks.filter(
      (item) => item.shared_role === 'none' && !excluded.has(item.pid),
    );
    if (targets.length === 0) {
      toast('没有可接收内容的笔记本', 'error');
      return;
    }
    openNotebookContentMigrationDialog(notebook, targets, (targetPid) => {
      void (async () => {
        try {
          if (selectedPid === notebook.pid && activeEditor) {
            if (!(await activeEditor.destroy())) {
              toast('请先处理当前笔记的保存状态', 'error');
              return;
            }
            activeEditor = null;
            activeNotePid = null;
            exitWritingMode();
            renderEditorPlaceholder();
          }
          await notebookDelete(notebook.pid, targetPid);
          await refreshTree(selectedPid === notebook.pid ? targetPid : selectedPid);
          toast('内容已迁移，原笔记本已移入回收站', 'success');
        } catch (err) {
          showError(err);
        }
      })();
    });
  };

  const deleteNotebook = (notebook: Notebook): void => {
    openConfirm({
      title: WORKSPACE_TEXT.deleteNotebook,
      message: `${notebook.title}\n${WORKSPACE_TEXT.confirmDeleteNotebook}`,
      confirmText: WORKSPACE_TEXT.deleteNotebook,
      danger: true,
      onConfirm: () => {
        void (async () => {
          try {
            await notebookDelete(notebook.pid);
            // 笔记本已不存在，从选区移除，避免选区操作条一直显示旧数量
            tree.removeFromSelection(notebook.pid);
            await refreshTree(selectedPid === notebook.pid ? null : selectedPid);
            toast(WORKSPACE_TEXT.notebookDeleted, 'success');
          } catch (err) {
            if ((err as ClientError).code === 'NOTEBOOK_NOT_EMPTY') {
              migrateNotebookContents(notebook);
            } else {
              showError(err);
            }
          }
        })();
      },
    });
  };

  /**
   * 笔记本树「移动到/复制到」级联子菜单：含「顶级」目标，
   * 排除源笔记本自身及其全部子孙（避免移动/复制到自己或自己的子树）。
   */
  const notebookTreeSubmenu = (
    notebook: Notebook,
    onPick: (targetPid?: string) => void,
  ): MenuItem[] => {
    const excluded = new Set<string>([notebook.pid]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const item of notebooks) {
        if (item.parent_pid && excluded.has(item.parent_pid) && !excluded.has(item.pid)) {
          excluded.add(item.pid);
          changed = true;
        }
      }
    }
    const items: MenuItem[] = [
      { key: 'top', label: '顶级', icon: 'arrowRight', onSelect: () => onPick(undefined) },
    ];
    const walk = (parentPid: string | null, depth: number): void => {
      for (const item of notebooks) {
        if ((item.parent_pid ?? null) !== parentPid) continue;
        if (item.shared_role !== 'none' || excluded.has(item.pid)) continue;
        items.push({
          key: item.pid,
          label: `${'　'.repeat(depth)}${item.title}`,
          icon: 'folder',
          onSelect: () => onPick(item.pid),
        });
        walk(item.pid, depth + 1);
      }
    };
    walk(null, 0);
    return items;
  };

  /**
   * 批量移动/复制的目标子菜单：排除全部选中笔记本及其所有子孙，
   * 避免把笔记本移动到自己的子树里。
   */
  const notebookTreeSubmenuBatch = (
    items: Notebook[],
    onPick: (targetPid?: string) => void,
  ): MenuItem[] => {
    const excluded = new Set<string>(items.map((item) => item.pid));
    let changed = true;
    while (changed) {
      changed = false;
      for (const item of notebooks) {
        if (item.parent_pid && excluded.has(item.parent_pid) && !excluded.has(item.pid)) {
          excluded.add(item.pid);
          changed = true;
        }
      }
    }
    const menu: MenuItem[] = [
      { key: 'top', label: '顶级', icon: 'arrowRight', onSelect: () => onPick(undefined) },
    ];
    const walk = (parentPid: string | null, depth: number): void => {
      for (const item of notebooks) {
        if ((item.parent_pid ?? null) !== parentPid) continue;
        if (item.shared_role !== 'none' || excluded.has(item.pid)) continue;
        menu.push({
          key: item.pid,
          label: `${'　'.repeat(depth)}${item.title}`,
          icon: 'folder',
          onSelect: () => onPick(item.pid),
        });
        walk(item.pid, depth + 1);
      }
    };
    walk(null, 0);
    return menu;
  };

  const tree = new NotebookTreeView(treeBody, {
    headerActions: [leftMultiSelectButton, newNotebookButton],
    selectionBar: leftSelectionBar,
    showShared: false,
    onSelect: selectNotebook,
    onCreate: createNotebook,
    onRename: renameNotebook,
    onMove: moveNotebook,
    onCopy: copyNotebook,
    onDelete: deleteNotebook,
    onShare: (notebook) => openShare('notebook', notebook.pid, notebook.title),
    onImport: (notebook) => {
      navigate(`/import?notebook=${encodeURIComponent(notebook.pid)}`);
    },
    onMoveSubmenu: (notebook) => notebookTreeSubmenu(notebook, (targetPid) => {
      void (async () => {
        try {
          await notebookMove(notebook.pid, targetPid);
          await refreshTree(notebook.pid);
          toast('笔记本已移动', 'success');
        } catch (err) {
          showError(err);
        }
      })();
    }),
    onCopySubmenu: (notebook) => notebookTreeSubmenu(notebook, (targetPid) => {
      void (async () => {
        try {
          await notebookCopy(notebook.pid, targetPid);
          await refreshTree(notebook.pid);
          toast('笔记本已复制', 'success');
        } catch (err) {
          showError(err);
        }
      })();
    }),
    onExportSubmenu: (notebook) => [
      { key: 'export-md', label: '导出为 Markdown', icon: 'fileText', onSelect: () => void startBatchExport('markdown', notebook.pid) },
      { key: 'export-html', label: '导出为 HTML', icon: 'fileText', onSelect: () => void startBatchExport('html', notebook.pid) },
      { key: 'export-pdf', label: '导出为 PDF', icon: 'fileText', onSelect: () => void startBatchExport('pdf', notebook.pid) },
    ],
    onSelectionChange: (count) => syncLeftSelectionBar(count),
    onBatchMenu: (items) => buildNotebookBatchMenu(items),
  });

  /** 同步左栏选区操作条：仅手动开启多选模式时显示 */
  const syncLeftSelectionBar = (count: number): void => {
    leftSelectionText.textContent = `已选 ${count} 项`;
    leftSelectionBar.hidden = !tree.isMultiSelect();
  };

  /** 切换左栏多选模式 */
  const setLeftMultiSelect = (on: boolean): void => {
    tree.setMultiSelect(on);
    document.body.classList.toggle('left-multi-select', on);
    leftMultiSelectButton.setAttribute('aria-pressed', String(on));
    leftMultiSelectButton.setAttribute('aria-label', on ? '退出多选' : '多选');
    leftMultiSelectButton.classList.toggle('active', on);
    syncLeftSelectionBar(tree.isMultiSelect() ? tree.selectedNotebooks().length : 0);
  };
  leftMultiSelectButton.addEventListener('click', () => setLeftMultiSelect(!tree.isMultiSelect()));
  leftSelectAllButton.addEventListener('click', () => tree.selectAllVisible());
  leftInvertButton.addEventListener('click', () => tree.invertSelection());

  /** 多选笔记本的批量操作菜单：与 Web 端批量右键菜单一致 */
  const buildNotebookBatchMenu = (items: Notebook[]): MenuItem[] => [
    { key: 'rename', label: '重命名', icon: 'edit', onSelect: () => void batchRenameNotebooks(items) },
    {
      key: 'move',
      label: '移动到…',
      icon: 'arrowRight',
      children: notebookTreeSubmenuBatch(items, (targetPid) => void batchMoveNotebooks(items, targetPid)),
    },
    {
      key: 'copy',
      label: '复制到…',
      icon: 'copy',
      children: notebookTreeSubmenuBatch(items, (targetPid) => void batchCopyNotebooks(items, targetPid)),
    },
    {
      key: 'share',
      label: '分享…',
      icon: 'share',
      onSelect: () => void batchShareNotebooks(items),
    },
    {
      key: 'export',
      label: '批量导出',
      icon: 'download',
      children: [
        { key: 'export-md', label: '导出为 Markdown', icon: 'fileText', onSelect: () => void startBatchExport('markdown', items[0]?.pid) },
        { key: 'export-html', label: '导出为 HTML', icon: 'fileText', onSelect: () => void startBatchExport('html', items[0]?.pid) },
        { key: 'export-pdf', label: '导出为 PDF', icon: 'fileText', onSelect: () => void startBatchExport('pdf', items[0]?.pid) },
      ],
    },
    { key: 'divider', label: '', divider: true },
    { key: 'delete', label: '移到回收站', icon: 'trash', danger: true, onSelect: () => void batchDeleteNotebooks(items) },
  ];

  /** 批量重命名笔记本：逐条打开重命名对话框 */
  const batchRenameNotebooks = async (items: Notebook[]): Promise<void> => {
    let renamed = 0;
    for (const notebook of items) {
      const title = await openTextPrompt({
        title: '重命名笔记本',
        label: '笔记本名称',
        value: notebook.title,
        confirmText: '保存',
      });
      if (title === null) continue;
      const next = title.trim();
      if (!next || next === notebook.title) continue;
      try {
        await notebookRename(notebook.pid, next);
        renamed += 1;
      } catch (err) {
        showError(err);
      }
    }
    tree.clearSelection();
    await refreshTree();
    if (renamed > 0) toast(`已重命名 ${renamed} 个笔记本`, 'success');
  };

  /** 批量移动笔记本到目标位置；targetPid 为空表示移到顶级 */
  const batchMoveNotebooks = async (items: Notebook[], targetPid?: string): Promise<void> => {
    try {
      for (const notebook of items) await notebookMove(notebook.pid, targetPid);
      tree.clearSelection();
      await refreshTree();
      toast(`已移动 ${items.length} 个笔记本`, 'success');
    } catch (err) {
      showError(err);
    }
  };

  /** 批量复制笔记本到目标位置；targetPid 为空表示复制到顶级 */
  const batchCopyNotebooks = async (items: Notebook[], targetPid?: string): Promise<void> => {
    try {
      for (const notebook of items) await notebookCopy(notebook.pid, targetPid);
      tree.clearSelection();
      await refreshTree();
      toast(`已复制 ${items.length} 个笔记本`, 'success');
    } catch (err) {
      showError(err);
    }
  };

  /** 批量分享笔记本：为每个笔记本生成一个只读分享链接 */
  const batchShareNotebooks = async (items: Notebook[]): Promise<void> => {
    let shared = 0;
    for (const notebook of items) {
      try {
        await shareCreate({
          targetType: 'notebook',
          targetPid: notebook.pid,
          shareType: 'link',
          permission: 'read',
        });
        shared += 1;
      } catch (err) {
        showError(err);
        break;
      }
    }
    tree.clearSelection();
    if (shared > 0) toast(`已为 ${shared} 个笔记本生成分享链接`, 'success');
  };

  /** 批量删除笔记本 */
  const batchDeleteNotebooks = async (items: Notebook[]): Promise<void> => {
    openConfirm({
      title: '移到回收站',
      message: `确定将选中的 ${items.length} 个笔记本移入回收站吗？`,
      confirmText: '移到回收站',
      danger: true,
      onConfirm: () => {
        void (async () => {
          try {
            for (const notebook of items) await notebookDelete(notebook.pid);
            tree.clearSelection();
            await refreshTree();
            toast(`已将 ${items.length} 个笔记本移入回收站`, 'success');
          } catch (err) {
            showError(err);
          }
        })();
      },
    });
  };
  newNotebookButton.addEventListener('click', () => createNotebook(null));
  smallNewNoteButton.addEventListener('click', () => {
    void createNote();
  });
  search.addEventListener('input', () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      void runSearch();
    }, 300);
  });
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      window.clearTimeout(searchTimer);
      void runSearch();
    }
  });
  page.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      search.focus();
      search.select();
    }
  });
  sortSelect.addEventListener('change', () => {
    notesSort = sortSelect.value as NotesSort;
    storageSet('leonote.notes.sort', notesSort);
    void saveWorkspacePreferences().catch(showError);
    void loadNotes();
  });
  const listResizer = attachPaneResizer(listSeparator, {
    min: LIST_MIN_W,
    def: 312,
    cssVar: '--list-w',
    container: workspaceLayout,
    maxOf: (containerWidth) => Math.max(LIST_MIN_W, containerWidth - EDITOR_MIN_W),
    storageKey: 'leonote.pane.list-width',
    ariaLabel: '调整笔记列表栏宽度',
  });
  const unsubscribeSync = onSyncEvent((event) => {
    if (event.object_type === 'preference') {
      void preferencesGet().then(applyWorkspacePreferences).catch(showError);
    }
    window.clearTimeout(syncRefreshTimer);
    syncRefreshTimer = window.setTimeout(() => {
      void Promise.all([refreshTree(), loadTags()]);
    }, 300);
  }, showError);

  let unregisterWorkspaceActions: () => void = () => undefined;
  // 恢复本模块上次记住的写作模式；页面未选中笔记时会静默关闭
  topbar.restoreWritingMode();
  const initialPreferences = preferencesGet()
    .then((preferences) => applyWorkspacePreferences(preferences))
    .catch(() => undefined);
  void initialPreferences
    .then(() => preferencesRefresh())
    .then(applyWorkspacePreferences)
    .catch(() => undefined);
  void loadTags();
  if (initialQuery) {
    if (initialType) {
      searchType = initialType;
      topbar.setSearchType(initialType);
    }
    search.value = initialQuery;
    void runSearch();
  }
  const initialTree = refreshTree();
  void Promise.all([initialPreferences, initialTree]).then(() => {
    if (!page.isConnected) return;
    unregisterWorkspaceActions = registerWorkspaceDesktopActions({
      createNote: () => {
        void createNote();
      },
      openNote: (pid) => {
        void openSharedNote(pid);
      },
      openNotebook: (pid) => {
        navigate('/');
        void switchNotebook(pid);
      },
    });
  });
  void syncNow().then(() => refreshTree()).catch(showError);

  const openDesktopShare = (value: string): void => {
    void desktopOpenShare(value)
      .then((token) => navigate(`/share?token=${encodeURIComponent(token)}`))
      .catch(showError);
  };
  void desktopLaunchArgs().then((args) => {
    const share = args.find((arg) => arg.includes('/s/'));
    if (share) openDesktopShare(share);
  }).catch(showError);
  const interceptShareLinks = (event: MouseEvent): void => {
    const anchor = (event.target as Element).closest<HTMLAnchorElement>('a[href]');
    const href = anchor?.getAttribute('href') ?? '';
    if (!href.includes('/s/')) return;
    try {
      const base = new URL(session.server_url);
      const target = new URL(href, base);
      if (target.origin !== base.origin || !target.pathname.includes('/s/')) return;
      event.preventDefault();
      openDesktopShare(target.toString());
    } catch {
      // 非有效 URL 或尚未配置服务器时不拦截原链接。
    }
  };
  page.addEventListener('click', interceptShareLinks);

  const beforeUnload = (event: BeforeUnloadEvent): void => {
    if (activeEditor?.hasUnsavedChanges()) {
      event.preventDefault();
      event.returnValue = '';
    }
  };
  window.addEventListener('beforeunload', beforeUnload);
  const handleOnline = (): void => {
    void syncNow().then(() => refreshTree()).catch(showError);
  };
  const handleOffline = (): void => topbar.syncBadge.markOffline();
  window.addEventListener('online', handleOnline);
  window.addEventListener('offline', handleOffline);

  return () => {
    window.removeEventListener('beforeunload', beforeUnload);
    window.removeEventListener('online', handleOnline);
    window.removeEventListener('offline', handleOffline);
    editorSequence += 1;
    listSequence += 1;
    tree.destroy();
    noteList.destroy();
    for (const dropdown of tagDropdowns) dropdown.destroy();
    listResizer.destroy();
    splitResizer.destroy();
    shell.navResizer?.destroy();
    unsubscribeSync();
    unregisterWorkspaceActions();
    page.removeEventListener('click', interceptShareLinks);
    topbar.destroy();
    window.clearTimeout(syncRefreshTimer);
    window.clearTimeout(searchTimer);
    window.clearInterval(exportPoll);
    if (activeEditor) void activeEditor.destroy();
  };
}

/**
 * 笔记本树「移动到/复制到」级联子菜单：含「顶级」目标，
 * 排除源笔记本自身及其全部子孙（避免移动/复制到自己或自己的子树）。
 */
/** 笔记标题输入对话框 */
function openNoteTitleDialog(initialValue: string, onSubmit: (title: string) => void): void {
  const form = el('form', { class: 'notebook-form' });
  const label = el('label', { class: 'form-label' }, '笔记标题');
  const input = el('input', {
    class: 'input',
    name: 'title',
    maxlength: '500',
    required: 'true',
    autocomplete: 'off',
  });
  input.value = initialValue;
  label.appendChild(input);
  const actions = el('div', { class: 'modal-actions' });
  const cancel = el('button', { type: 'button' }, WORKSPACE_TEXT.cancel);
  const submit = el('button', { class: 'primary', type: 'submit' }, WORKSPACE_TEXT.save);
  actions.append(cancel, submit);
  form.append(label, actions);

  const close = openModal({ title: '重命名笔记', content: form });
  cancel.addEventListener('click', close);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const title = input.value.trim();
    if (!title) {
      input.focus();
      return;
    }
    close();
    onSubmit(title);
  });
  input.focus();
  input.select();
}

function openNotebookNameDialog(options: {
  title: string;
  initialValue?: string;
  confirmText: string;
  onSubmit(title: string): void;
}): void {
  const form = el('form', { class: 'notebook-form' });
  const label = el('label', { class: 'form-label' }, WORKSPACE_TEXT.notebookName);
  const input = el('input', {
    class: 'input',
    name: 'title',
    maxlength: '200',
    required: 'true',
    autocomplete: 'off',
  });
  input.value = options.initialValue ?? '';
  label.appendChild(input);
  const actions = el('div', { class: 'modal-actions' });
  const cancel = el('button', { type: 'button' }, WORKSPACE_TEXT.cancel);
  const submit = el('button', { class: 'primary', type: 'submit' }, options.confirmText);
  actions.append(cancel, submit);
  form.append(label, actions);

  const close = openModal({ title: options.title, content: form });
  cancel.addEventListener('click', close);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const title = input.value.trim();
    if (!title) {
      input.focus();
      return;
    }
    close();
    options.onSubmit(title);
  });
  input.focus();
  input.select();
}

function openNotebookMoveDialog(
  notebook: Notebook,
  targets: Notebook[],
  onSubmit: (parentPid?: string) => void,
): void {
  const form = el('form', { class: 'notebook-form' });
  const label = el('label', { class: 'form-label' }, WORKSPACE_TEXT.parentNotebook);
  const select = el('select', { class: 'select', name: 'parent_pid' });
  select.appendChild(el('option', { value: '' }, WORKSPACE_TEXT.topLevel));
  for (const target of targets) {
    const option = el('option', { value: target.pid }, target.title);
    if (notebook.parent_pid === target.pid) option.selected = true;
    select.appendChild(option);
  }
  label.appendChild(select);
  const actions = el('div', { class: 'modal-actions' });
  const cancel = el('button', { type: 'button' }, WORKSPACE_TEXT.cancel);
  const submit = el('button', { class: 'primary', type: 'submit' }, WORKSPACE_TEXT.move);
  actions.append(cancel, submit);
  form.append(label, actions);

  const close = openModal({ title: `${WORKSPACE_TEXT.moveNotebook}：${notebook.title}`, content: form });
  cancel.addEventListener('click', close);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    close();
    onSubmit(select.value || undefined);
  });
}

/** 笔记本复制目标选择；空选表示复制到顶级。 */
function openNotebookCopyDialog(
  notebook: Notebook,
  targets: Notebook[],
  onSubmit: (targetPid?: string) => void,
): void {
  const form = el('form', { class: 'notebook-form' });
  const hint = el('p', { class: 'muted' }, '源笔记本中的笔记与直接子笔记本会一并复制为新副本。');
  const label = el('label', { class: 'form-label' }, '复制到');
  const select = el('select', { class: 'select', name: 'target_pid' });
  select.appendChild(el('option', { value: '' }, WORKSPACE_TEXT.topLevel));
  for (const target of targets) {
    select.appendChild(el('option', { value: target.pid }, target.title));
  }
  label.appendChild(select);
  const actions = el('div', { class: 'modal-actions' });
  const cancel = el('button', { type: 'button' }, WORKSPACE_TEXT.cancel);
  const submit = el('button', { class: 'primary', type: 'submit' }, '复制');
  actions.append(cancel, submit);
  form.append(hint, label, actions);

  const close = openModal({ title: `复制笔记本：${notebook.title}`, content: form });
  cancel.addEventListener('click', close);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    close();
    onSubmit(select.value || undefined);
  });
}

function openTagNameDialog(initialValue: string, onSubmit: (name: string) => void, title = '重命名标签'): void {
  const form = el('form', { class: 'notebook-form' });
  const input = el('input', { class: 'input', maxlength: '64', required: 'true' });
  input.value = initialValue;
  const actions = el('div', { class: 'modal-actions' });
  const cancel = el('button', { type: 'button' }, '取消');
  const submit = el('button', { class: 'primary', type: 'submit' }, '保存');
  actions.append(cancel, submit);
  form.append(input, actions);
  const close = openModal({ title, content: form });
  cancel.addEventListener('click', close);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!input.value.trim()) return;
    close();
    onSubmit(input.value.trim());
  });
  input.focus();
  input.select();
}

function openNotebookContentMigrationDialog(
  notebook: Notebook,
  targets: Notebook[],
  onSubmit: (notebookPid: string) => void,
): void {
  const form = el('form', { class: 'notebook-form' });
  const hint = el('p', { class: 'muted' }, '原笔记本中的笔记和直接子笔记本将迁到目标位置，原笔记本随后移入回收站。');
  const label = el('label', { class: 'form-label' }, '目标笔记本');
  const select = el('select', { class: 'select', 'aria-label': '迁移目标笔记本' });
  for (const target of targets) select.appendChild(el('option', { value: target.pid }, target.title));
  label.appendChild(select);
  const actions = el('div', { class: 'modal-actions' });
  const cancel = el('button', { type: 'button' }, '取消');
  const submit = el('button', { class: 'danger-outline', type: 'submit' }, '迁移并删除');
  actions.append(cancel, submit);
  form.append(hint, label, actions);
  const close = openModal({ title: `迁移内容并删除：${notebook.title}`, content: form });
  cancel.addEventListener('click', close);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!select.value) return;
    close();
    onSubmit(select.value);
  });
}

function openTargetNotebookDialog(
  noteTitle: string,
  targets: Notebook[],
  onSubmit: (notebookPid: string) => void,
  action: '移动' | '复制' = '移动',
): void {
  const form = el('form', { class: 'notebook-form' });
  const label = el('label', { class: 'form-label' }, '目标笔记本');
  const select = el('select', { class: 'select' });
  if (targets.length === 0) {
    select.appendChild(el('option', { value: '' }, '暂无可用笔记本'));
    select.disabled = true;
  }
  for (const target of targets) {
    select.appendChild(el('option', { value: target.pid }, target.title));
  }
  label.appendChild(select);
  const actions = el('div', { class: 'modal-actions' });
  const cancel = el('button', { type: 'button' }, '取消');
  const submit = el('button', { class: 'primary', type: 'submit' }, action);
  submit.disabled = targets.length === 0;
  actions.append(cancel, submit);
  if (targets.length === 0) {
    form.appendChild(el('p', { class: 'muted' }, action === '移动'
      ? '没有其它笔记本可移动到。'
      : '暂无可用目标笔记本。'));
  }
  form.append(label, actions);
  const close = openModal({ title: `${action}笔记：${noteTitle}`, content: form });
  cancel.addEventListener('click', close);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!select.value) return;
    close();
    onSubmit(select.value);
  });
}

async function searchWithOfflineFallback(
  input: { query: string; searchType: SearchType },
): Promise<GlobalSearchResult> {
  // 本地优先：始终先查本地 SQLite（离线可用、毫秒级）。
  // 在线搜索仅作增量提示，不参与渲染——远程内容由同步引擎拉回本地后自然可搜。
  return searchLocal({ ...input, limit: 50 });
}

function readNotesSort(): NotesSort {
  const value = storageGet('leonote.notes.sort');
  return value === 'updated_asc' || value === 'title_asc' || value === 'title_desc'
    || value === 'created_desc' || value === 'created_asc'
    ? value
    : 'updated_desc';
}

function readPageSize(): number {
  const value = Number(storageGet('leonote.notes.page-size'));
  return Number.isInteger(value) && value >= 10 && value <= 100 ? value : 50;
}

function readDefaultEditor(): NoteContentType {
  return storageGet('leonote.editor.default') === 'markdown' ? 'markdown' : 'html';
}

function showError(err: unknown): void {
  if (err && typeof err === 'object' && 'code' in err) {
    toast(errorText(err as ClientError), 'error');
    return;
  }
  // 非接口错误（如前端初始化失败）保留原始信息，避免吞掉真正的失败原因
  const detail = err instanceof Error && err.message ? err.message : '操作失败，请稍后重试';
  toast(detail, 'error');
}
