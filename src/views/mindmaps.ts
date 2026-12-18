// 思维导图独立视图：文件夹树、导图列表与编辑器均直接消费本地优先 IPC
// 供工作台或独立路由挂载；返回的清理函数负责退订事件并销毁当前编辑器。

import { openUrl } from '@tauri-apps/plugin-opener';
import { clear, el } from '../core/dom';
import { onSyncEvent } from '../core/events';
import { errorText } from '../core/messages';
import { TreeSelection } from '../core/selection';
import type { ClientError } from '../ipc/client';
import {
  mindmapAttachmentDownload,
  mindmapAttachmentUpload,
  mindmapCreate,
  mindmapDelete,
  mindmapExportWrite,
  mindmapExportWriteZip,
  mindmapFolderCreate,
  mindmapFolderCopy,
  mindmapFolderDelete,
  mindmapFolderGet,
  mindmapFolderMove,
  mindmapFolderTree,
  mindmapFolderUpdate,
  mindmapGet,
  mindmapSave,
  mindmapsList,
  defaultMindmapData,
  type Mindmap,
  type MindmapDetail,
  type MindmapFolder,
} from '../ipc/mindmaps';
import { MindmapEditor, preloadMindmapStyles, releaseMindmapStyles } from '../components/mindmap-editor';
import {
  exportMindmapDataUrl,
  MINDMAP_EXPORT_FORMATS,
  type MindmapExportFormat,
} from '../components/mindmap-export';
import { buildZip, dataUrlToBytes } from '../core/zip';
import { openShareForTarget } from '../components/share-dialog';
import { openShareLinkDialog } from '../components/share-link';
import { openConfirm, openModal, openTextPrompt } from '../components/modal';
import { toast } from '../components/toast';
import { icon, iconButton } from '../components/icons';
import { createAppShell, sharedUserMenuItems } from '../components/app-shell';
import { createTopbarCommon } from '../components/topbar-common';
import { attachPaneResizer } from '../components/pane-resizer';
import { attachDropdown, type Dropdown, type MenuItem } from '../components/dropdown';
import { openContextMenu } from '../components/context-menu';
import { navigate } from '../router';

/** 导图中栏最小宽度 */
const MINDMAP_LIST_MIN_W = 240;
/** 导图编辑区保底宽度 */
const MINDMAP_EDITOR_MIN_W = 360;

export interface MindmapsViewOptions {
  onError?(error: ClientError): void;
  onExit?(): void;
  vendorUrl?: string;
  katexFontPath?: string;
}

/** 渲染思维导图模块；folderPid 的 undefined/空串分别对应全部/未分类。 */
export function renderMindmaps(root: HTMLElement, options: MindmapsViewOptions = {}): () => void {
  clear(root);
  let destroyed = false;
  let folders: MindmapFolder[] = [];
  let allMindmaps: Mindmap[] = [];
  let mindmaps: Mindmap[] = [];
  let selectedFolderPid: string | undefined;
  let activeEditor: MindmapEditor | null = null;
  let activeDetail: MindmapDetail | null = null;
  let activePid: string | null = null;
  let listSequence = 0;
  let editorSequence = 0;
  let syncTimer: number | undefined;
  const moreDropdowns: Dropdown[] = [];
  const page = el('section', { class: 'mindmaps-page' });
  const style = el('style');
  style.textContent = VIEW_STYLE;

  // 左栏快捷区：全部导图 / 未分类 / 共享入口，下方接文件夹导航
  const folderPane = el('aside', {
    class: 'app-secondary-nav mindmaps-folder-pane',
    'aria-label': '思维导图文件夹导航',
  });
  const quickSection = el('section', { class: 'nav-section' });
  const allEntry = el('a', { class: 'nav-item active', href: '#/mindmaps' });
  const allLabel = el('span', { class: 'nav-item-label' }, '全部导图');
  const allCount = el('span', { class: 'nav-item-count' }, '0');
  allEntry.append(icon('grid', 17), allLabel, allCount);
  allEntry.addEventListener('click', (event) => {
    event.preventDefault();
    selectedFolderPid = undefined;
    renderFolderTree();
    void refreshMindmaps();
  });
  const uncategorizedEntry = el('button', { class: 'nav-item', type: 'button' });
  const uncategorizedLabel = el('span', { class: 'nav-item-label' }, '未分类');
  const uncategorizedCount = el('span', { class: 'nav-item-count' }, '0');
  uncategorizedEntry.append(icon('folder', 16), uncategorizedLabel, uncategorizedCount);
  uncategorizedEntry.addEventListener('click', () => {
    selectedFolderPid = '';
    renderFolderTree();
    void refreshMindmaps();
  });
  const sharedEntry = el('a', { class: 'nav-item', href: '#/shared' });
  sharedEntry.append(icon('users', 17), el('span', { class: 'nav-item-label' }, '共享给我'));
  sharedEntry.addEventListener('click', (event) => {
    event.preventDefault();
    navigate('/shared');
  });
  const shareLinkEntry = el('button', { class: 'nav-item', type: 'button' });
  shareLinkEntry.append(icon('external', 17), el('span', { class: 'nav-item-label' }, '打开共享链接'));
  shareLinkEntry.addEventListener('click', () => openShareLinkDialog());
  quickSection.append(allEntry, uncategorizedEntry, sharedEntry, shareLinkEntry);

  const folderSection = el('section', { class: 'nav-section' });
  const folderHead = el('div', { class: 'nav-section-head' });
  folderHead.append(el('span', { class: 'nav-section-title' }, '文件夹'));
  const folderMultiSelectButton = iconButton('checks', '多选', { className: 'icon-button small', size: 15 });
  folderMultiSelectButton.setAttribute('aria-pressed', 'false');
  const newFolderButton = iconButton('plus', '新建导图文件夹', { className: 'icon-button small', size: 15 });
  newFolderButton.addEventListener('click', () => {
    void (async () => {
      const titleValue = await openTextPrompt({
        title: '新建文件夹', label: '文件夹名称', confirmText: '创建',
      });
      if (titleValue !== null) await createFolder(titleValue.trim() || '未命名文件夹');
    })();
  });
  folderHead.append(folderMultiSelectButton, newFolderButton);
  const folderSelectionBar = el('div', { class: 'selection-bar', hidden: 'true' });
  const folderSelectionText = el('span', { class: 'selection-count', role: 'status', 'aria-atomic': 'true' }, '已选 0 项');
  const folderSelectAllButton = el('button', { class: 'button button-secondary button-small', type: 'button' }, '全选');
  const folderInvertButton = el('button', { class: 'button button-secondary button-small', type: 'button' }, '反选');
  folderSelectionBar.append(folderSelectionText, folderSelectAllButton, folderInvertButton);
  const folderTree = el('div', { class: 'mindmap-folder-tree' });
  folderSection.append(folderHead, folderSelectionBar, folderTree);
  folderPane.append(quickSection, folderSection);

  /** 左栏文件夹选区：与笔记 / Todo 左栏共用 TreeSelection 行为 */
  const folderSelection = new TreeSelection(folderTree, {
    pidAttribute: 'data-mindmap-folder-pid',
    onChange: (count) => {
      folderSelectionText.textContent = `已选 ${count} 项`;
      folderSelectionBar.hidden = !folderSelection.isMultiSelect();
    },
  });

  function setFolderMultiSelect(on: boolean): void {
    folderSelection.setMultiSelect(on);
    document.body.classList.toggle('left-multi-select', on);
    folderMultiSelectButton.setAttribute('aria-pressed', String(on));
    folderMultiSelectButton.setAttribute('aria-label', on ? '退出多选' : '多选');
    folderMultiSelectButton.classList.toggle('active', on);
    folderSelectionBar.hidden = !on;
    folderSelectionText.textContent = `已选 ${folderSelection.selection.size()} 项`;
    renderFolderTree();
  }
  folderMultiSelectButton.addEventListener('click', () => setFolderMultiSelect(!folderSelection.isMultiSelect()));
  folderSelectAllButton.addEventListener('click', () => {
    const pids = folders.map((folder) => folder.pid);
    if (!pids.length) return;
    folderSelection.selection.selectOnly(pids[0]);
    for (const pid of pids.slice(1)) folderSelection.selection.selectRange(pids, pid);
    folderSelectionText.textContent = `已选 ${folderSelection.selection.size()} 项`;
  });
  folderInvertButton.addEventListener('click', () => {
    const selected = new Set(folderSelection.pids());
    const next = folders.map((folder) => folder.pid).filter((pid) => !selected.has(pid));
    folderSelection.selection.clear();
    if (next.length) {
      folderSelection.selection.selectOnly(next[0]);
      for (const pid of next.slice(1)) folderSelection.selection.toggle(pid);
    }
    folderSelectionText.textContent = `已选 ${folderSelection.selection.size()} 项`;
  });

  // 中栏：返回 + 标题 + 多选 + 新建导图（原视图切换位置）
  const listPane = el('section', { class: 'mindmaps-list-pane pane pane-list', 'aria-label': '思维导图列表' });
  const listHead = el('div', { class: 'pane-head pane-head-list' });
  const listBackButton = iconButton('chevronLeft', '返回笔记本', { className: 'icon-btn pane-back', size: 16 });
  listBackButton.addEventListener('click', () => navigate('/'));
  const listTitle = el('span', { class: 'pane-title' }, '思维导图');
  const listTools = el('span', { class: 'pane-head-tools' });
  const listMultiSelectButton = iconButton('checks', '多选', { className: 'icon-btn', size: 15 });
  listMultiSelectButton.setAttribute('aria-pressed', 'false');
  const createMindmapIconButton = iconButton('plus', '新建思维导图', {
    className: 'icon-btn mindmap-create-icon', size: 16,
  });
  createMindmapIconButton.addEventListener('click', () => void createMindmap());
  listTools.append(listMultiSelectButton, createMindmapIconButton);
  listHead.append(listBackButton, listTitle, listTools);
  const listSelectionBar = el('div', { class: 'selection-bar', hidden: 'true' });
  const listSelectionText = el('span', { class: 'selection-count', role: 'status', 'aria-atomic': 'true' }, '已选 0 项');
  const listClearSelectionButton = el('button', { class: 'btn btn-sm btn-ghost', type: 'button' }, '取消选择');
  listSelectionBar.append(listSelectionText, listClearSelectionButton);
  const listBody = el('div', { class: 'list-body' });
  listPane.append(listHead, listSelectionBar, listBody);
  const listSelection = new TreeSelection(listBody, {
    pidAttribute: 'data-mindmap-pid',
    onChange: (count) => {
      listSelectionText.textContent = `已选 ${count} 项`;
      listSelectionBar.hidden = !listSelection.isMultiSelect();
    },
  });
  listMultiSelectButton.addEventListener('click', () => {
    const on = !listSelection.isMultiSelect();
    listSelection.setMultiSelect(on);
    document.body.classList.toggle('list-multi-select', on);
    listMultiSelectButton.setAttribute('aria-pressed', String(on));
    listMultiSelectButton.setAttribute('aria-label', on ? '退出多选' : '多选');
    listMultiSelectButton.classList.toggle('active', on);
    listSelectionBar.hidden = !on;
    listSelectionText.textContent = `已选 ${listSelection.selection.size()} 项`;
    renderMindmapList();
  });
  listClearSelectionButton.addEventListener('click', () => listSelection.clear());
  const listSeparator = el('div', {
    class: 'pane-separator',
    'aria-label': '拖动调整导图列表栏宽度',
  });
  const editorPane = el('section', { class: 'mindmaps-editor-pane pane pane-editor', 'aria-label': '思维导图编辑区' });

  // 顶栏通用内容：搜索框、同步冲突、写作模式、同步状态、主题切换
  // 导图页搜索跳转到笔记页展示全局搜索结果
  const topbar = createTopbarCommon({
    writingScope: 'mindmaps',
    searchPlaceholder: '搜索笔记、导图、Todo、标签…',
    // 与 Web 端一致：先选中导图才可进入写作模式，隐藏树栏与列表、编辑器占满
    onToggleWriting: (enabled, source) => {
      if (enabled && !activeEditor) {
        // 恢复上次状态时静默关闭，避免刷新页面就弹提示
        if (source === 'user') toast('请先选择一张思维导图后再进入写作模式', 'info');
        return false;
      }
      page.classList.toggle('is-writing-mode', enabled);
      return true;
    },
    onSyncDone: async () => {
      await Promise.all([refreshFolders(), refreshMindmaps()]);
    },
    onError: showError,
  });
  // 搜索框输入后跳转到笔记页展示全局搜索结果
  const jumpToSearch = (): void => {
    const query = topbar.search.value.trim();
    if (!query) return;
    const type = topbar.searchType !== 'all' ? `&type=${topbar.searchType}` : '';
    navigate(`/?q=${encodeURIComponent(query)}${type}`);
  };
  topbar.search.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      jumpToSearch();
    }
  });

  const shell = createAppShell({
    active: 'mindmaps',
    title: '思维导图',
    subtitle: '从中心主题展开思路',
    search: topbar.searchHost,
    nav: folderPane,
    mainClass: 'app-main-subtle full-bleed',
    actions: topbar.actions,
    onNavigate: (path) => navigate(path),
    userMenuItems: sharedUserMenuItems(),
  });
  // 导图库在主区内横向铺开，二级导航承载文件夹树
  shell.main.appendChild(listPane);
  shell.main.appendChild(listSeparator);
  shell.main.appendChild(editorPane);
  shell.element.classList.add('mindmaps-shell');
  // 中栏宽度写入 .mindmaps-shell 的 --mindmaps-list-w，由主区 grid 轨道消费
  const listResizer = attachPaneResizer(listSeparator, {
    min: MINDMAP_LIST_MIN_W,
    def: 300,
    cssVar: '--mindmaps-list-w',
    container: shell.main,
    maxOf: (containerWidth) => Math.max(MINDMAP_LIST_MIN_W, containerWidth - MINDMAP_EDITOR_MIN_W - 5),
    storageKey: 'leonote.pane.mindmaps-list-width',
    ariaLabel: '拖动调整导图列表栏宽度',
  });
  page.append(style, shell.element);
  root.appendChild(page);

  function showError(error: unknown): void {
    const clientError = asClientError(error);
    options.onError?.(clientError);
    toast(errorText(clientError), 'error');
  }

  function renderPlaceholder(error?: unknown): void {
    clear(editorPane);
    if (error) {
      const failed = el('div', { class: 'mindmaps-placeholder' });
      failed.append(
        el('h2', {}, `思维导图加载失败：${asClientError(error).message}`),
        el('p', {}, errorText(asClientError(error))),
      );
      editorPane.appendChild(failed);
      return;
    }
    const welcome = el('div', { class: 'editor-welcome' });
    const inner = el('div', { class: 'welcome-inner' });
    inner.append(
      icon('mindmap', 44),
      el('h2', {}, '选择或新建一张思维导图'),
      el('p', {}, '在左侧选择文件夹浏览思维导图，或点击中间列表上方的“新建思维导图”开始记录。'),
    );
    welcome.appendChild(inner);
    editorPane.appendChild(welcome);
  }

  async function refreshFolders(): Promise<void> {
    try {
      const [result, all] = await Promise.all([mindmapFolderTree(), mindmapsList(undefined, true)]);
      if (destroyed) return;
      folders = result.folders;
      allMindmaps = all.mindmaps;
      if (selectedFolderPid && !folders.some((folder) => folder.pid === selectedFolderPid)) {
        try {
          // 创建换绑后仍沿旧 temp pid 找回同一文件夹，保持当前筛选条件。
          const resolved = await mindmapFolderGet(selectedFolderPid);
          if (destroyed) return;
          selectedFolderPid = resolved.pid;
        } catch {
          selectedFolderPid = undefined;
        }
      }
      renderFolderTree();
    } catch (error) {
      showError(error);
    }
  }

  async function refreshMindmaps(): Promise<void> {
    const sequence = ++listSequence;
    clear(listBody);
    listBody.appendChild(el('p', { class: 'mindmaps-muted' }, '加载中…'));
    try {
      const result = await mindmapsList(selectedFolderPid, true);
      if (destroyed || sequence !== listSequence) return;
      if (activePid?.startsWith('t_') && activeDetail) {
        try {
          const resolved = await mindmapGet(activePid);
          if (destroyed || sequence !== listSequence) return;
          activeDetail.pid = resolved.pid;
          activeDetail.folder_pid = resolved.folder_pid;
          activePid = resolved.pid;
        } catch {
          // 创建尚未换绑时继续使用 temp pid，保存命令会负责解析。
        }
      }
      mindmaps = result.mindmaps;
      renderMindmapList();
    } catch (error) {
      if (sequence === listSequence) showError(error);
    }
  }

  function renderFolderTree(): void {
    clear(folderTree);
    folderSelection.reset();
    allEntry.classList.toggle('active', selectedFolderPid === undefined);
    uncategorizedEntry.classList.toggle('active', selectedFolderPid === '');
    allCount.textContent = String(allMindmaps.length);
    uncategorizedCount.textContent = String(allMindmaps.filter((mindmap) => !mindmap.folder_pid).length);
    const children = new Map<string, MindmapFolder[]>();
    const roots: MindmapFolder[] = [];
    const known = new Set(folders.map((folder) => folder.pid));
    for (const folder of folders) {
      if (folder.parent_pid && known.has(folder.parent_pid)) {
        const siblings = children.get(folder.parent_pid) ?? [];
        siblings.push(folder);
        children.set(folder.parent_pid, siblings);
      } else {
        roots.push(folder);
      }
    }
    const visited = new Set<string>();
    const appendBranch = (container: HTMLElement, folder: MindmapFolder, depth: number): void => {
      if (visited.has(folder.pid)) return;
      visited.add(folder.pid);
      const row = el('div', { class: `nav-tree-row${depth > 0 ? ' nested' : ''}` });
      row.style.setProperty('--tree-depth', String(depth));
      const item = el('button', {
        class: `nav-item${selectedFolderPid === folder.pid ? ' active' : ''}`,
        type: 'button',
      });
      if (folderSelection.isMultiSelect()) {
        row.appendChild(folderSelection.createCheckbox(folder.pid, `文件夹 ${folder.title || '未命名文件夹'}`));
      }
      item.append(
        icon('folder', 16),
        el('span', { class: 'nav-item-label' }, folder.title || '未命名文件夹'),
        el('span', { class: 'nav-item-count' }, String(folderTotalCount(folder.pid))),
      );
      item.addEventListener('click', (event) => {
        const plain = folderSelection.handleClick(folder.pid, {
          ctrl: event.ctrlKey, meta: event.metaKey, shift: event.shiftKey,
        });
        if (!plain) return;
        selectedFolderPid = folder.pid;
        renderFolderTree();
        void refreshMindmaps();
      });
      const more = iconButton('more', `${folder.title || '未命名文件夹'}文件夹操作`, {
        className: 'icon-button small nav-item-more', size: 14,
      });
      more.setAttribute('aria-expanded', 'false');
      moreDropdowns.push(attachDropdown(more, () => folderMenuItems(folder)));
      row.append(item, more);
      row.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        const picked = selectedFolders();
        openContextMenu(event, picked.length > 1 ? folderBatchMenu(picked) : folderMenuItems(folder));
      });
      folderSelection.registerRow(row, folder.pid);
      container.appendChild(row);
      const childRows = children.get(folder.pid) ?? [];
      if (!childRows.length) return;
      const childWrap = el('div', { class: 'nav-tree-children' });
      for (const child of childRows) appendBranch(childWrap, child, depth + 1);
      container.appendChild(childWrap);
    };
    for (const folder of roots) appendBranch(folderTree, folder, 0);
    for (const folder of folders) appendBranch(folderTree, folder, 0);
  }

  function folderTotalCount(pid: string): number {
    const descendants = new Set<string>([pid]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const folder of folders) {
        if (folder.parent_pid && descendants.has(folder.parent_pid) && !descendants.has(folder.pid)) {
          descendants.add(folder.pid);
          changed = true;
        }
      }
    }
    return allMindmaps.filter((mindmap) => mindmap.folder_pid !== null && descendants.has(mindmap.folder_pid)).length;
  }

  /** 导图文件夹行菜单：与 Web 端一致（新建、重命名、移动、复制、分享、导出、回收站） */
  function folderMenuItems(folder: MindmapFolder): MenuItem[] {
    return [
      {
        key: 'create',
        label: '新建子文件夹',
        icon: 'folderPlus',
        onSelect: () => openFolderNameDialog('新建子文件夹', '', (name) => {
          void createFolder(name, folder.pid);
        }),
      },
      {
        key: 'rename',
        label: '重命名',
        icon: 'edit',
        onSelect: () => openFolderNameDialog('重命名文件夹', folder.title, (name) => {
          void (async () => {
            try {
              await mindmapFolderUpdate(folder.pid, { title: name });
              await refreshFolders();
              toast('文件夹已重命名', 'success');
            } catch (error) {
              showError(error);
            }
          })();
        }),
      },
      {
        key: 'move',
        label: '移动到…',
        icon: 'arrowRight',
        children: folderTargetSubmenu(folder, (targetPid) => {
          void (async () => {
            try {
              await mindmapFolderMove(folder.pid, targetPid ?? undefined);
              await refreshFolders();
              toast('文件夹已移动', 'success');
            } catch (error) {
              showError(error);
            }
          })();
        }),
      },
      {
        key: 'copy',
        label: '复制到…',
        icon: 'copy',
        children: folderTargetSubmenu(folder, (targetPid) => {
          void (async () => {
            try {
              await mindmapFolderCopy(folder.pid, targetPid ?? undefined);
              await refreshFolders();
              toast('文件夹已复制', 'success');
            } catch (error) {
              showError(error);
            }
          })();
        }),
      },
      {
        key: 'share',
        label: '分享…',
        icon: 'share',
        onSelect: () => openShareForTarget('mindmap_folder', folder.pid, folder.title, showError),
      },
      { key: 'divider', label: '', divider: true },
      {
        key: 'import',
        label: '导入到此文件夹',
        icon: 'upload',
        onSelect: () => importMindmapsToFolder(folder),
      },
      {
        key: 'export',
        label: '批量导出',
        icon: 'download',
        children: MINDMAP_EXPORT_FORMATS.map((format) => ({
          key: `export-${format.type}`,
          label: `导出为 ${format.label}`,
          icon: 'fileText' as const,
          onSelect: () => exportFolderMindmaps(folder, format),
        })),
      },
      { key: 'divider', label: '', divider: true },
      {
        key: 'delete',
        label: '移入回收站',
        icon: 'trash',
        danger: true,
        onSelect: () => confirmDeleteFolder(folder),
      },
    ];
  }

  /** 当前选中的文件夹 */
  function selectedFolders(): MindmapFolder[] {
    const pids = new Set(folderSelection.pids());
    return folders.filter((item) => pids.has(item.pid));
  }

  /** 多选文件夹的批量操作菜单：与 Web 端批量右键菜单一致 */
  function folderBatchMenu(items: MindmapFolder[]): MenuItem[] {
    const moveSubmenu = folderBatchTargetSubmenu(items, (targetPid) => void batchMoveFolders(items, targetPid));
    const copySubmenu = folderBatchTargetSubmenu(items, (targetPid) => void batchCopyFolders(items, targetPid));
    return [
      { key: 'rename', label: '重命名', icon: 'edit', onSelect: () => void batchRenameFolders(items) },
      { key: 'move', label: '移动到…', icon: 'arrowRight', children: moveSubmenu },
      { key: 'copy', label: '复制到…', icon: 'copy', children: copySubmenu },
      { key: 'divider', label: '', divider: true },
      {
        key: 'export',
        label: '批量导出',
        icon: 'download',
        children: MINDMAP_EXPORT_FORMATS.map((format) => ({
          key: `export-${format.type}`,
          label: `导出为 ${format.label}`,
          icon: 'fileText' as const,
          onSelect: () => void batchExportFolders(items, format),
        })),
      },
      { key: 'divider', label: '', divider: true },
      { key: 'delete', label: '移到回收站', icon: 'trash', danger: true, onSelect: () => void batchDeleteFolders(items) },
    ];
  }

  /**
   * 批量移动/复制的目标子菜单：排除全部选中文件夹及其所有子孙，
   * 避免把文件夹移动到自己的子树里。
   */
  function folderBatchTargetSubmenu(
    items: MindmapFolder[],
    onPick: (targetPid: string | null) => void,
  ): MenuItem[] {
    const excluded = new Set<string>(items.map((item) => item.pid));
    let changed = true;
    while (changed) {
      changed = false;
      for (const item of folders) {
        if (item.parent_pid && excluded.has(item.parent_pid) && !excluded.has(item.pid)) {
          excluded.add(item.pid);
          changed = true;
        }
      }
    }
    const menu: MenuItem[] = [
      { key: 'top', label: '顶级', icon: 'arrowRight', onSelect: () => onPick(null) },
    ];
    const walk = (parentPid: string | null, depth: number): void => {
      for (const item of folders) {
        if ((item.parent_pid ?? null) !== parentPid) continue;
        if (excluded.has(item.pid)) continue;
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
  }

  /** 批量重命名文件夹：逐条打开重命名对话框 */
  async function batchRenameFolders(items: MindmapFolder[]): Promise<void> {
    let renamed = 0;
    for (const folder of items) {
      const title = await openTextPrompt({
        title: '重命名文件夹',
        label: '文件夹名称',
        value: folder.title,
        confirmText: '保存',
      });
      if (title === null) continue;
      const next = title.trim();
      if (!next || next === folder.title) continue;
      try {
        await mindmapFolderUpdate(folder.pid, { title: next });
        renamed += 1;
      } catch (error) {
        showError(error);
      }
    }
    folderSelection.clear();
    await refreshFolders();
    if (renamed > 0) toast(`已重命名 ${renamed} 个文件夹`, 'success');
  }

  /** 批量移动文件夹到目标位置 */
  async function batchMoveFolders(items: MindmapFolder[], targetPid: string | null): Promise<void> {
    try {
      for (const folder of items) await mindmapFolderMove(folder.pid, targetPid ?? undefined);
      folderSelection.clear();
      await refreshFolders();
      toast(`已移动 ${items.length} 个文件夹`, 'success');
    } catch (error) {
      showError(error);
    }
  }

  /** 批量复制文件夹到目标位置 */
  async function batchCopyFolders(items: MindmapFolder[], targetPid: string | null): Promise<void> {
    try {
      for (const folder of items) await mindmapFolderCopy(folder.pid, targetPid ?? undefined);
      folderSelection.clear();
      await refreshFolders();
      toast(`已复制 ${items.length} 个文件夹`, 'success');
    } catch (error) {
      showError(error);
    }
  }

  /** 批量导出文件夹内的导图 */
  async function batchExportFolders(items: MindmapFolder[], format: MindmapExportFormat): Promise<void> {
    try {
      for (const folder of items) {
        await exportFolderMindmaps(folder, format);
      }
      folderSelection.clear();
      toast(`已导出 ${items.length} 个文件夹`, 'success');
    } catch (error) {
      showError(error);
    }
  }

  /** 批量删除文件夹 */
  function batchDeleteFolders(items: MindmapFolder[]): void {
    openConfirm({
      title: '移到回收站',
      message: `确定将选中的 ${items.length} 个文件夹移入回收站吗？文件夹必须为空。`,
      confirmText: '移到回收站',
      danger: true,
      onConfirm: () => {
        void (async () => {
          try {
            for (const folder of items) await mindmapFolderDelete(folder.pid);
            folderSelection.clear();
            await refreshFolders();
            await refreshMindmaps();
            toast(`已将 ${items.length} 个文件夹移入回收站`, 'success');
          } catch (error) {
            showError(error);
          }
        })();
      },
    });
  }

  /**
   * 导图文件夹「移动到/复制到」级联子菜单：含「顶级」目标，
   * 排除源文件夹自身及其全部子孙。
   */
  function folderTargetSubmenu(
    folder: MindmapFolder,
    onPick: (targetPid: string | null) => void,
  ): MenuItem[] {
    const excluded = new Set<string>([folder.pid]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const item of folders) {
        if (item.parent_pid && excluded.has(item.parent_pid) && !excluded.has(item.pid)) {
          excluded.add(item.pid);
          changed = true;
        }
      }
    }
    const items: MenuItem[] = [
      { key: 'top', label: '顶级', icon: 'arrowRight', onSelect: () => onPick(null) },
    ];
    const walk = (parentPid: string | null, depth: number): void => {
      for (const item of folders) {
        if ((item.parent_pid ?? null) !== parentPid) continue;
        if (excluded.has(item.pid)) continue;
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
  }

  async function createMindmap(): Promise<void> {
    const titleValue = await openTextPrompt({
      title: '新建思维导图', label: '导图标题', confirmText: '创建',
    });
    if (titleValue === null) return;
    try {
      const created = await mindmapCreate({
        title: titleValue.trim() || '无标题',
        folderPid: selectedFolderPid ?? '',
        data: JSON.stringify(defaultMindmapData()),
      });
      await Promise.all([refreshFolders(), refreshMindmaps()]);
      toast('已创建思维导图', 'success');
      await openMindmap(created.pid);
    } catch (error) {
      showError(error);
    }
  }

  function renderMindmapList(): void {
    clear(listBody);
    listSelection.reset();
    // 当前打开的导图作为单项高亮；多选时改用多选高亮。
    listSelection.setActive(activePid);
    const view = el('section', { class: 'mindmap-view', 'aria-label': '思维导图列表' });
    const items = el('div', { class: 'mindmap-items', 'aria-live': 'polite' });
    if (mindmaps.length === 0) {
      const empty = el('div', { class: 'mindmap-empty' });
      empty.append(
        icon('mindmap', 26),
        el('h3', {}, selectedFolderPid === undefined ? '还没有思维导图' : '这个文件夹还没有思维导图'),
        el('p', {}, selectedFolderPid === undefined
          ? '新建第一张思维导图，开始记录'
          : '在当前文件夹中新建第一张思维导图'),
      );
      items.appendChild(empty);
    }
    for (const mindmap of mindmaps) {
      const card = el('article', {
        class: 'mindmap-card multi-selectable',
        role: 'button',
        tabindex: '0',
        title: '单击打开，Ctrl/Cmd 或 Shift 多选，右键批量操作',
        'aria-haspopup': 'menu',
      });
      listSelection.registerRow(card, mindmap.pid);
      const thumb = el('div', { class: 'mindmap-card-thumb' });
      const placeholder = el('div', { class: 'mindmap-card-thumb-empty' });
      placeholder.appendChild(icon('mindmap', 22));
      thumb.appendChild(placeholder);
      const top = el('div', { class: 'mindmap-card-top' });
      if (listSelection.isMultiSelect()) {
        top.appendChild(listSelection.createCheckbox(mindmap.pid, `思维导图 ${mindmap.title || '无标题'}`));
      }
      top.appendChild(el('span', { class: 'mindmap-card-title' }, mindmap.title || '无标题'));
      const menuItems = mindmapMenuItems(mindmap);
      const more = el('button', {
        class: 'mindmap-card-more', type: 'button',
        'aria-label': '思维导图操作', title: '更多操作',
      });
      more.appendChild(icon('more', 15));
      moreDropdowns.push(attachDropdown(more, () => menuItems));
      top.appendChild(more);
      const foot = el('div', { class: 'mindmap-card-foot' });
      foot.appendChild(el('span', { class: 'mindmap-time' }, formatTime(mindmap.updated_at)));
      card.append(thumb, top, foot);
      card.addEventListener('click', (event) => {
        event.stopPropagation();
        const plain = listSelection.handleClick(mindmap.pid, {
          ctrl: event.ctrlKey, meta: event.metaKey, shift: event.shiftKey,
        });
        if (plain) {
          // 普通点击即打开；打开后由 openMindmap 统一设置 active 高亮。
          void openMindmap(mindmap.pid);
        }
      });
      card.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          void openMindmap(mindmap.pid);
        }
      });
      card.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        const picked = selectedMindmaps();
        openContextMenu(event, picked.length > 1 ? mindmapBatchMenu(picked) : menuItems);
      });
      items.appendChild(card);
    }
    view.appendChild(items);
    listBody.appendChild(view);
    // DOM 重建后重新同步高亮，避免滚轮/重绘导致已选状态丢失。
    listSelection.sync();
  }

  /**
   * 局部更新中栏某张导图卡片的标题与时间。
   * 保存后只改这一张卡片，不整栏重建——整栏重建会让列表闪一下。
   */
  function updateMindmapCard(pid: string, title: string, updatedAt?: string): void {
    const card = listBody.querySelector<HTMLElement>(`[data-tree-pid="${pid}"]`);
    if (!card) return;
    const titleEl = card.querySelector('.mindmap-card-title');
    if (titleEl) titleEl.textContent = title || '无标题';
    if (updatedAt) {
      const timeEl = card.querySelector('.mindmap-time');
      if (timeEl) timeEl.textContent = formatTime(updatedAt);
    }
  }

  function selectedMindmaps(): Mindmap[] {
    const pids = new Set(listSelection.pids());
    return mindmaps.filter((mindmap) => pids.has(mindmap.pid));
  }

  function mindmapBatchMenu(items: Mindmap[]): MenuItem[] {
    return [
      { key: 'count', label: `已选 ${items.length} 张导图`, disabled: true },
      {
        key: 'rename', label: '重命名', icon: 'edit',
        onSelect: () => void batchRenameMindmaps(items),
      },
      {
        key: 'export', label: '批量导出', icon: 'download',
        children: MINDMAP_EXPORT_FORMATS.map((format) => ({
          key: `export-${format.type}`,
          label: `导出为 ${format.label}`,
          icon: 'fileText' as const,
          onSelect: () => void exportMindmapsAsZip(items, format, '思维导图'),
        })),
      },
      { key: 'divider', label: '', divider: true },
      {
        key: 'delete', label: '移入回收站', icon: 'trash', danger: true,
        onSelect: () => confirmBatchDeleteMindmaps(items),
      },
    ];
  }

  async function batchRenameMindmaps(items: Mindmap[]): Promise<void> {
    for (const mindmap of items) {
      const name = await openTextPrompt({
        title: '重命名思维导图', label: '导图标题', value: mindmap.title, confirmText: '保存',
      });
      if (name === null || !name.trim()) continue;
      try {
        const detail = await mindmapGet(mindmap.pid);
        await mindmapSave({
          pid: mindmap.pid,
          title: name.trim(),
          folderPid: detail.folder_pid ?? undefined,
          data: JSON.stringify(detail.data),
          thumbnail: detail.thumbnail,
        });
      } catch (error) {
        showError(error);
      }
    }
    listSelection.clear();
    await refreshMindmaps();
  }

  function confirmBatchDeleteMindmaps(items: Mindmap[]): void {
    openConfirm({
      title: '移入回收站',
      message: `确定将选中的 ${items.length} 张思维导图移入回收站吗？`,
      confirmText: '移入回收站',
      danger: true,
      onConfirm: () => {
        void (async () => {
          try {
            for (const mindmap of items) {
              if (activePid === mindmap.pid && !(await closeEditor())) return;
              await mindmapDelete(mindmap.pid);
            }
            listSelection.clear();
            await refreshMindmaps();
            toast(`已将 ${items.length} 张导图移入回收站`, 'success');
          } catch (error) {
            showError(error);
          }
        })();
      },
    });
  }

  /** 导图行菜单：与 Web 端一致（重命名、移动、复制、分享、导出、回收站） */
  function mindmapMenuItems(mindmap: Mindmap): MenuItem[] {
    const moveSubmenu = mindmapTargetSubmenu((targetPid) => {
      void (async () => {
        try {
          const detail = await mindmapGet(mindmap.pid);
          await mindmapSave({
            pid: mindmap.pid,
            title: detail.title,
            folderPid: targetPid ?? undefined,
            data: JSON.stringify(detail.data),
            thumbnail: detail.thumbnail,
          });
          await refreshMindmaps();
          toast('导图已移动', 'success');
        } catch (error) {
          showError(error);
        }
      })();
    });
    const copySubmenu = mindmapTargetSubmenu((targetPid) => {
      void (async () => {
        try {
          const detail = await mindmapGet(mindmap.pid);
          const created = await mindmapCreate({
            title: `${detail.title.trim() || '无标题'} 副本`,
            folderPid: targetPid ?? undefined,
            data: JSON.stringify(detail.data),
            thumbnail: detail.thumbnail,
          });
          await refreshMindmaps();
          toast('导图已复制', 'success');
          void created;
        } catch (error) {
          showError(error);
        }
      })();
    });
    return [
      {
        key: 'rename',
        label: '重命名',
        icon: 'edit',
        onSelect: () => openFolderNameDialog('重命名思维导图', mindmap.title, (name) => {
          void (async () => {
            try {
              const detail = await mindmapGet(mindmap.pid);
              await mindmapSave({
                pid: mindmap.pid,
                title: name,
                folderPid: detail.folder_pid ?? undefined,
                data: JSON.stringify(detail.data),
                thumbnail: detail.thumbnail,
              });
              await refreshMindmaps();
              toast('导图已重命名', 'success');
            } catch (error) {
              showError(error);
            }
          })();
        }),
      },
      ...(moveSubmenu.length
        ? [{ key: 'move', label: '移动到文件夹…', icon: 'arrowRight' as const, children: moveSubmenu }]
        : []),
      ...(copySubmenu.length
        ? [{ key: 'copy', label: '复制到文件夹…', icon: 'copy' as const, children: copySubmenu }]
        : []),
      {
        key: 'share',
        label: '分享…',
        icon: 'share',
        onSelect: () => openShareForTarget('mindmap', mindmap.pid, mindmap.title, showError),
      },
      {
        key: 'export',
        label: '导出…',
        icon: 'download',
        children: MINDMAP_EXPORT_FORMATS.map((format) => ({
          key: `export-${format.type}`,
          label: format.label,
          icon: 'fileText' as const,
          onSelect: () => void exportSingleMindmap(mindmap, format),
        })),
      },
      { key: 'divider', label: '', divider: true },
      {
        key: 'delete',
        label: '移入回收站',
        icon: 'trash',
        danger: true,
        onSelect: () => confirmDeleteMindmap(mindmap.pid, mindmap.title),
      },
    ];
  }

  /** 导图「移动到/复制到文件夹」级联子菜单：含「未分类」目标，按文件夹层级展开 */
  function mindmapTargetSubmenu(onPick: (targetPid: string | null) => void): MenuItem[] {
    const items: MenuItem[] = [
      { key: 'uncategorized', label: '未分类', icon: 'inbox', onSelect: () => onPick(null) },
    ];
    const walk = (parentPid: string | null, depth: number): void => {
      for (const item of folders) {
        if ((item.parent_pid ?? null) !== parentPid) continue;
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
  }

  /** 导出单张导图为指定格式文件 */
  async function exportSingleMindmap(mindmap: Mindmap, format: MindmapExportFormat): Promise<void> {
    try {
      const dataUrl = await exportMindmapDataUrl(mindmap.pid, format);
      if (!dataUrl) {
        toast('导图导出失败', 'error');
        return;
      }
      const name = safeExportName(mindmap.title || '导图');
      const written = await mindmapExportWrite(dataUrl, `${name}.${format.extension}`);
      if (written) toast(`导图已导出（${written.bytes} 字节）`, 'success');
    } catch (error) {
      showError(error);
    }
  }

  /**
   * 批量导出导图为 ZIP：把指定导图按所选格式打包成一个 zip 文件。
   * 与 Web 端一致，json 格式直接落原始数据，其余格式走离屏实例导出。
   */
  async function exportMindmapsAsZip(
    targets: Mindmap[],
    format: MindmapExportFormat,
    baseName: string,
  ): Promise<void> {
    if (targets.length === 0) {
      toast('没有可导出的思维导图', 'error');
      return;
    }
    const entries: Array<{ name: string; bytes: Uint8Array }> = [];
    for (const target of targets) {
      try {
        const dataUrl = await exportMindmapDataUrl(target.pid, format);
        if (!dataUrl) continue;
        entries.push({
          name: `${safeExportName(target.title || '导图')}.${format.extension}`,
          bytes: dataUrlToBytes(dataUrl),
        });
      } catch {
        // 单张失败不中断整批
      }
    }
    if (entries.length === 0) {
      toast('没有成功导出任何文件', 'error');
      return;
    }
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      const written = await mindmapExportWriteZip(
        buildZip(entries),
        `${safeExportName(baseName)}-${format.type}-${stamp}.zip`,
      );
      if (written) toast(`已导出 ${entries.length} 张思维导图`, 'success');
    } catch (error) {
      showError(error);
    }
  }

  /** 收集文件夹及其全部子孙的 pid */
  function collectFolderPids(rootPid: string): Set<string> {
    const collected = new Set<string>([rootPid]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const item of folders) {
        if (item.parent_pid && collected.has(item.parent_pid) && !collected.has(item.pid)) {
          collected.add(item.pid);
          changed = true;
        }
      }
    }
    return collected;
  }

  /** 导图文件夹「批量导出」：导出该文件夹（含子孙）内全部导图 */
  function exportFolderMindmaps(folder: MindmapFolder, format: MindmapExportFormat): void {
    void (async () => {
      try {
        // 当前列表只含所选文件夹的导图，批量导出需拉全量再按文件夹归属筛选
        const all = (await mindmapsList(undefined, false)).mindmaps;
        const pids = collectFolderPids(folder.pid);
        const targets = all.filter((item) => pids.has(item.folder_pid ?? ''));
        await exportMindmapsAsZip(targets, format, folder.title || '导图');
      } catch (error) {
        showError(error);
      }
    })();
  }

  /** 「导入到此文件夹」：选择 .smm/.json/.md 文件导入到指定文件夹 */
  function importMindmapsToFolder(folder: MindmapFolder): void {
    const picker = el('input', { type: 'file', accept: '.smm,.json,.xmind,.md', multiple: 'true', hidden: 'true' });
    picker.addEventListener('change', () => {
      const files = Array.from(picker.files ?? []);
      if (files.length === 0) return;
      void (async () => {
        let imported = 0;
        for (const file of files) {
          const ext = (file.name.split('.').pop() || '').toLowerCase();
          // 仅 smm/json/md 可直接解析；xmind 需经编辑器导入路径，此处按文本兜底
          if (ext !== 'smm' && ext !== 'json' && ext !== 'md') continue;
          try {
            const title = file.name.replace(/\.[^.]+$/, '');
            const text = await file.text();
            const data = ext === 'md'
              ? JSON.stringify({ root: { data: { text: title }, children: [] }, layout: 'logicalStructure' })
              : text;
            await mindmapCreate({ title, folderPid: folder.pid, data });
            imported += 1;
          } catch {
            // 单个文件失败继续下一个
          }
        }
        if (imported === 0) {
          toast('没有可导入的文件（支持 .smm/.json/.md）', 'error');
          return;
        }
        await refreshMindmaps();
        toast(`已导入 ${imported} 张思维导图`, 'success');
      })();
    });
    document.body.appendChild(picker);
    picker.click();
    picker.remove();
  }

  /** 关闭当前导图时同步退出写作模式，避免停留在没有内容的编辑区 */
  const exitWritingMode = (): void => {
    if (!topbar.writingMode) return;
    topbar.setWritingMode(false);
    page.classList.remove('is-writing-mode');
  };

  async function closeEditor(): Promise<boolean> {
    editorSequence += 1;
    if (!activeEditor) {
      activeDetail = null;
      activePid = null;
      renderPlaceholder();
      return true;
    }
    const editor = activeEditor;
    if (!(await editor.destroy())) {
      toast('当前导图尚未保存，请先处理保存失败', 'error');
      return false;
    }
    if (activeEditor === editor) {
      activeEditor = null;
      activeDetail = null;
      activePid = null;
      exitWritingMode();
      renderPlaceholder();
      renderMindmapList();
    }
    return true;
  }

  async function openMindmap(pid: string): Promise<void> {
    if (activePid === pid && activeEditor) return;
    const sequence = ++editorSequence;
    if (activeEditor && !(await activeEditor.destroy())) {
      toast('当前导图尚未保存，已取消切换', 'error');
      return;
    }
    if (sequence !== editorSequence || destroyed) return;
    activeEditor = null;
    activeDetail = null;
    // 中栏高亮延迟到编辑器成功创建后再重绘，加载失败时不改动中栏，
    // 避免「点击即高亮 → 失败后取消高亮」的两次重建导致中栏闪烁。
    clear(editorPane);
    editorPane.appendChild(el('p', { class: 'mindmaps-muted' }, '导图加载中…'));
    try {
      const detail = await mindmapGet(pid);
      if (destroyed || sequence !== editorSequence) return;
      const editor = await MindmapEditor.create(editorPane, detail, {
        vendorUrl: options.vendorUrl,
        katexFontPath: options.katexFontPath,
        onSave: async (input) => {
          const previousFolderPid = detail.folder_pid;
          const saved = await mindmapSave(input);
          // 服务端返回的 pid 为空时保留原 pid，避免选中态被清掉。
          if ((activePid === pid || activePid === detail.pid) && saved.pid) activePid = saved.pid;
          if (selectedFolderPid === previousFolderPid) selectedFolderPid = saved.folder_pid ?? '';
          // 只局部更新这张卡片的标题与时间，不整栏重建中栏（重建会让列表闪一下）。
          // 用点击时的 pid 定位卡片：刚创建尚未换绑的导图卡片上仍是临时 pid。
          updateMindmapCard(pid, input.title, saved.updated_at);
          return saved;
        },
        onError: showError,
        onBack: () => void closeEditor(),
        onDelete: () => confirmDeleteMindmap(detail.pid, detail.title),
        onExport: mindmapExportWrite,
        onOpenExternal: (url) => {
          void openUrl(url).catch(showError);
        },
        onUploadAttachment: mindmapAttachmentUpload,
        onDownloadAttachment: (attachmentPid, name) => {
          void mindmapAttachmentDownload(attachmentPid, name).then((result) => {
            if (result) toast('附件已下载', 'success');
          }).catch(showError);
        },
      });
      if (destroyed || sequence !== editorSequence) {
        await editor.destroy();
        return;
      }
      activeEditor = editor;
      activeDetail = detail;
      activePid = detail.pid;
      // 只更新中栏高亮，不重建列表 DOM，避免每次打开导图都整栏闪烁。
      // 用点击时的 pid 定位卡片：刚创建尚未换绑的导图卡片上仍是临时 pid，
      // 用换绑后的真实 pid 匹配不到会丢失高亮。
      listSelection.setActive(pid);
    } catch (error) {
      if (sequence === editorSequence) {
        // 加载失败：不重新渲染中栏（保持加载前的高亮状态），仅在编辑区展示错误，
        // 避免中栏闪烁重新加载。
        renderPlaceholder(error);
        showError(error);
      }
    }
  }

  async function createFolder(titleValue: string, parentPid?: string): Promise<void> {
    try {
      const created = await mindmapFolderCreate(titleValue, parentPid);
      selectedFolderPid = created.pid;
      await refreshFolders();
      await refreshMindmaps();
      toast('文件夹已创建', 'success');
    } catch (error) {
      showError(error);
    }
  }

  function confirmDeleteFolder(folder: MindmapFolder): void {
    openConfirm({
      title: '删除导图文件夹',
      message: `确定将“${folder.title}”移入回收站吗？文件夹必须为空。`,
      confirmText: '删除文件夹',
      danger: true,
      onConfirm: () => {
        void (async () => {
          try {
            await mindmapFolderDelete(folder.pid);
            // 文件夹已不存在，从选区移除，避免选区操作条一直显示旧数量
            folderSelection.remove(folder.pid);
            if (selectedFolderPid === folder.pid) selectedFolderPid = undefined;
            await refreshFolders();
            await refreshMindmaps();
            toast('文件夹已移入回收站', 'success');
          } catch (error) {
            showError(error);
          }
        })();
      },
    });
  }

  function confirmDeleteMindmap(pid: string, titleValue: string): void {
    openConfirm({
      title: '删除思维导图',
      message: `确定将“${titleValue || '无标题'}”移入回收站吗？`,
      confirmText: '删除导图',
      danger: true,
      onConfirm: () => {
        void (async () => {
          try {
            if (activePid === pid && !(await closeEditor())) return;
            await mindmapDelete(pid);
            await refreshMindmaps();
            toast('导图已移入回收站', 'success');
          } catch (error) {
            showError(error);
          }
        })();
      },
    });
  }

  const beforeUnload = (event: BeforeUnloadEvent): void => {
    if (activeEditor?.hasUnsavedChanges()) {
      event.preventDefault();
      event.returnValue = '';
    }
  };
  window.addEventListener('beforeunload', beforeUnload);
  const unsubscribeSync = onSyncEvent(() => {
    window.clearTimeout(syncTimer);
    syncTimer = window.setTimeout(() => {
      void refreshFolders();
      void refreshMindmaps();
    }, 350);
  }, showError);

  renderPlaceholder();
  // 提前加载导图样式：样式 link 插入 <head> 会触发整页重排，
  // 等到用户点击导图才加载会让整窗闪一下，视图初始化时先备好。
  // 这些样式含全局规则，离开导图页时必须卸载，否则会污染笔记页显示。
  void preloadMindmapStyles();
  // 恢复本模块上次记住的写作模式；页面未选中导图时会静默关闭
  topbar.restoreWritingMode();
  void (async () => {
    await refreshFolders();
    await refreshMindmaps();
  })();

  return () => {
    destroyed = true;
    editorSequence += 1;
    listSequence += 1;
    window.clearTimeout(syncTimer);
    window.removeEventListener('beforeunload', beforeUnload);
    unsubscribeSync();
    // 导图样式含全局规则，离开导图页时卸载，避免污染笔记页等其它页面。
    releaseMindmapStyles();
    document.body.classList.remove('left-multi-select', 'list-multi-select');
    for (const dropdown of moreDropdowns) dropdown.destroy();
    moreDropdowns.length = 0;
    listResizer.destroy();
    shell.navResizer?.destroy();
    topbar.destroy();
    const editor = activeEditor;
    activeEditor = null;
    activeDetail = null;
    if (editor) {
      // 同步清理函数无法等待保存；无论结果如何都要解除已离屏编辑器的全局监听。
      void editor.destroy().then((saved) => {
        if (!saved) editor.dispose();
      });
    }
    clear(root);
  };
}

function openFolderNameDialog(
  title: string,
  initialValue: string,
  onSubmit: (value: string) => void,
): void {
  const form = el('form', { class: 'mindmaps-form' });
  const input = el('input', {
    class: 'input',
    type: 'text',
    maxlength: '200',
    required: 'true',
    autocomplete: 'off',
    'aria-label': title,
  });
  input.value = initialValue;
  const actions = el('div', { class: 'modal-actions' });
  const cancel = el('button', { type: 'button' }, '取消');
  const submit = el('button', { type: 'submit', class: 'primary' }, '确定');
  actions.append(cancel, submit);
  form.append(input, actions);
  const close = openModal({ title, content: form });
  cancel.addEventListener('click', close);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const value = input.value.trim();
    if (!value) return;
    close();
    onSubmit(value);
  });
  input.focus();
  input.select();
}

function formatTime(value: string): string {
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toLocaleString('zh-CN') : value;
}

/** 导出文件名净化：去掉路径分隔符与系统保留字符 */
function safeExportName(value: string): string {
  return value.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) || '导图';
}

function asClientError(error: unknown): ClientError {
  if (error && typeof error === 'object' && 'code' in error && 'message' in error) {
    return error as ClientError;
  }
  return { code: 'INTERNAL', message: error instanceof Error ? error.message : '操作失败' };
}

const VIEW_STYLE = `
.mindmaps-page{display:flex;flex-direction:column;height:100%;min-height:0;color:var(--text-primary);background:var(--bg-app)}
.mindmaps-shell .app-main{display:grid;grid-template-columns:var(--mindmaps-list-w,320px) 5px minmax(0,1fr)}
.mindmaps-shell .mindmaps-folder-pane{display:block;width:var(--nav-w);flex:0 0 var(--nav-w);min-height:0;overflow-y:auto;padding:18px 12px;border-right:1px solid var(--border);background:var(--bg-subtle)}
.mindmaps-shell .nav-section{margin-bottom:22px}
.mindmaps-shell .nav-section-head{display:flex;align-items:center;min-height:30px;padding:0 7px;margin-bottom:5px}
.mindmaps-shell .nav-section-title{flex:1;color:var(--text-muted);font-size:11px;font-weight:650;letter-spacing:.08em;text-transform:uppercase}
.mindmaps-shell .nav-item{display:flex;align-items:center;gap:9px;width:100%;min-height:36px;padding:7px 9px;border:0;border-radius:7px;background:transparent;color:var(--text-secondary);text-align:left;transition:background var(--motion-fast),color var(--motion-fast)}
.mindmaps-shell .nav-item:hover{background:var(--bg-hover);color:var(--text-primary)}
.mindmaps-shell .nav-item.active{background:var(--bg-surface);color:var(--text-primary);box-shadow:var(--shadow-sm);font-weight:600}
.mindmaps-shell .nav-item svg{color:var(--text-muted)}
.mindmaps-shell .nav-item.active svg{color:var(--accent)}
.mindmaps-shell .nav-item-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mindmaps-shell .nav-item-count{color:var(--text-muted);font-size:11px;font-variant-numeric:tabular-nums}
.mindmaps-shell .nav-tree-row{display:flex;align-items:center;min-width:0}
.mindmaps-shell .nav-tree-row .nav-item{flex:1;min-width:0}
.mindmaps-shell .nav-item-more{width:26px;min-width:26px;min-height:28px;color:var(--text-muted)}
.mindmaps-shell .nav-tree-children{position:relative;margin-left:16px;padding-left:5px}
.mindmaps-shell .nav-tree-children::before{content:"";position:absolute;left:0;top:2px;bottom:8px;width:1px;background:var(--border)}
.mindmaps-shell .nav-tree-children .nav-item{min-height:33px;font-size:13px}
.mindmaps-shell .nav-tree-row.is-multi-selected{background:var(--accent-soft);color:var(--accent);box-shadow:inset 2px 0 0 var(--accent);margin-left:calc(var(--tree-depth,0) * -21px);padding-left:calc(var(--tree-depth,0) * 21px)}
.mindmaps-shell .nav-tree-row.is-multi-selected .nav-item,
.mindmaps-shell .nav-tree-row.is-multi-selected .nav-item:hover{background:transparent;color:inherit}
.mindmaps-shell .nav-tree-row.is-multi-selected .nav-item svg{color:var(--accent)}

.mindmaps-shell .pane-list{display:flex;flex-direction:column;overflow:hidden;background:var(--bg-app)}
.mindmaps-shell .pane-head{display:flex;align-items:center;gap:6px;padding:12px 12px 8px;flex:none}
.mindmaps-shell .pane-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px;font-weight:600;color:var(--text-muted)}
.mindmaps-shell .icon-btn{width:28px;min-width:28px;height:28px;min-height:28px;padding:0;border:1px solid transparent;border-radius:6px;background:transparent;color:var(--text-muted);display:inline-grid;place-items:center;cursor:pointer}
.mindmaps-shell .icon-btn:hover:not(:disabled){background:var(--bg-subtle);color:var(--text)}
.mindmaps-shell .icon-btn.active{background:var(--accent-soft);color:var(--accent)}
.mindmaps-shell .selection-bar{display:flex;align-items:center;gap:8px;flex:none;flex-wrap:wrap;margin:0 0 6px;padding:6px 9px;border:1px solid var(--accent-border);border-radius:7px;background:var(--accent-soft);font-size:12px;color:var(--accent)}
.mindmaps-shell .selection-bar[hidden]{display:none}
.mindmaps-shell .selection-count{flex:1;min-width:56px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}
.mindmaps-shell .btn.btn-sm,.mindmaps-shell .button.button-small{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:28px;padding:0 10px;border:1px solid var(--border);border-radius:6px;background:var(--bg-surface);color:var(--text);font-size:12px;white-space:nowrap;cursor:pointer}
.mindmaps-shell .btn.btn-ghost{background:transparent;border-color:transparent;color:var(--text-muted)}
body.left-multi-select .mindmaps-shell .app-secondary-nav .multi-select-checkbox,
body.list-multi-select .mindmaps-shell .mindmap-card .multi-select-checkbox{display:inline-block}

.mindmaps-shell .pane-head-list{padding:12px 12px 8px;border-bottom:1px solid var(--border)}
.mindmaps-shell .pane-head-tools{display:flex;align-items:center;gap:6px}
.mindmaps-shell .list-body{flex:1;min-height:0;overflow:auto;padding:12px}
.mindmaps-shell .mindmap-items{display:flex;flex-direction:column;gap:8px}
.mindmaps-shell .mindmap-card{display:block;width:100%;padding:10px 11px;border:1px solid var(--border);border-radius:var(--radius-sm);background:var(--bg-surface);color:inherit;cursor:pointer;transition:border-color .15s ease,box-shadow .15s ease,background .15s ease}
.mindmaps-shell .mindmap-card:hover{border-color:var(--border-strong);box-shadow:var(--shadow-xs)}
.mindmaps-shell .mindmap-card.is-selected{background:var(--accent-soft);border-color:var(--accent);box-shadow:inset 2px 0 0 var(--accent)}
.mindmaps-shell .mindmap-card.is-selected .mindmap-card-title{color:var(--accent)}
.mindmaps-shell .mindmap-card.is-multi-selected{background:var(--accent-soft);border-color:var(--accent);box-shadow:0 0 0 2px var(--accent-soft)}
.mindmaps-shell .mindmap-card.is-multi-selected .mindmap-card-title{color:var(--accent)}
.mindmaps-shell .mindmap-card-thumb{position:relative;width:100%;height:96px;margin-bottom:8px;border-radius:var(--radius-sm);overflow:hidden;background:var(--bg-subtle)}
.mindmaps-shell .mindmap-card-thumb-empty{position:absolute;inset:0;display:grid;place-items:center;color:var(--text-faint)}
.mindmaps-shell .mindmap-card-top{display:flex;align-items:center;gap:6px;min-width:0}
.mindmaps-shell .mindmap-card-title{font-size:14px;font-weight:600;color:var(--text);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mindmaps-shell .mindmap-card-more{display:grid;place-items:center;width:24px;height:24px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--text-muted);cursor:pointer;opacity:0;transition:opacity .15s ease}
.mindmaps-shell .mindmap-card:hover .mindmap-card-more,.mindmaps-shell .mindmap-card:focus-within .mindmap-card-more{opacity:1}
.mindmaps-shell .mindmap-card-more:hover{background:var(--bg-subtle);color:var(--text)}
.mindmaps-shell .mindmap-card-foot{display:flex;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap}
.mindmaps-shell .mindmap-time{font-size:11.5px;color:var(--text-faint)}
.mindmaps-shell .mindmap-empty{display:grid;place-items:center;gap:8px;padding:48px 16px;text-align:center;color:var(--text-faint)}
.mindmaps-shell .mindmap-empty h3{margin:0;color:var(--text-secondary);font-size:14px;font-weight:600}
.mindmaps-shell .mindmap-empty p{margin:0;font-size:12.5px}
.mindmaps-shell .mindmaps-muted{padding:18px;color:var(--text-muted)}
.mindmaps-shell .mindmaps-form{display:flex;flex-direction:column;gap:16px;min-width:280px}

.mindmaps-shell .pane-editor{display:flex;flex-direction:column;min-width:0;min-height:0;overflow:hidden;background:var(--bg-surface)}
.mindmaps-shell .editor-welcome{display:flex;flex:1;align-items:center;justify-content:center;height:100%;padding:32px;text-align:center;color:var(--text-muted)}
.mindmaps-shell .welcome-inner{display:grid;place-items:center;gap:12px;max-width:380px}
.mindmaps-shell .welcome-inner svg{color:var(--text-faint)}
.mindmaps-shell .welcome-inner h2{margin:0 0 8px;font-size:19px;font-weight:700;color:var(--text)}
.mindmaps-shell .welcome-inner p{margin:0;font-size:13.5px;line-height:1.7}
.mindmaps-shell .mindmaps-placeholder{display:grid;place-content:center;width:100%;height:100%;padding:30px;text-align:center;color:var(--text-muted)}
@media(max-width:1000px){.mindmaps-shell .app-main{grid-template-columns:var(--mindmaps-list-w,240px) 5px minmax(0,1fr)}}
`;
