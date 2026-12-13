// 顶栏通用内容：搜索框（含类型过滤）、同步冲突、写作模式、同步状态徽标、主题切换
// 笔记 / 导图 / Todo 三个模块共用，避免各页面重复构建顶栏操作区
// 搜索框仅负责 DOM 构建与类型过滤，搜索逻辑（防抖、结果展示）由各页面自行绑定

import { el } from '../core/dom';
import { icon, iconButton } from './icons';
import { attachDropdown } from './dropdown';
import { ConflictCenter } from './conflict-center';
import { SyncStatusBadge } from './sync-status';
import { openModal } from './modal';
import { toast } from './toast';
import { conflictsList, conflictResolve, syncNow, syncStatus } from '../ipc/sync';
import { setTheme, type Theme } from '../core/theme';
import { saveThemePreference } from '../core/theme-preference';
import { storageGet, storageSet } from '../core/storage';
import type { SearchType } from '../ipc/search';

/** 写作模式本地存储键前缀；各模块用独立后缀记忆，避免跨页面串台 */
const WRITING_MODE_KEY_PREFIX = 'leonote.writing.mode';

/** 写作模式切换来源：用户手动切换 / 恢复上次记住的状态 */
export type WritingToggleSource = 'user' | 'restore';

/** 搜索类型过滤选项 */
const SEARCH_TYPE_OPTIONS: { value: SearchType; label: string }[] = [
  { value: 'all', label: '全部类型' },
  { value: 'note', label: '笔记' },
  { value: 'mindmap', label: '导图' },
  { value: 'todo', label: 'Todo' },
  { value: 'tag', label: '标签' },
];

/** 顶栏通用内容构建选项 */
export interface TopbarCommonOptions {
  /** 搜索框占位文案 */
  searchPlaceholder?: string;
  /** 搜索类型切换回调 */
  onSearchTypeChange?(type: SearchType): void;
  /** 写作模式所属模块标识，用于按模块隔离本地状态 */
  writingScope?: string;
  /** 写作模式切换回调；返回 false 表示拒绝本次切换，顶栏会回退状态 */
  onToggleWriting?(enabled: boolean, source: WritingToggleSource): boolean | void;
  /** 同步完成后刷新当前模块数据的回调 */
  onSyncDone?(): void | Promise<void>;
  /** 主题切换回调（用于保存偏好） */
  onThemeChange?(theme: Theme): void;
  /** 错误提示回调 */
  onError?(error: unknown): void;
}

/** 顶栏通用内容实例 */
export interface TopbarCommon {
  /** 搜索框输入节点（搜索逻辑由各页面自行绑定） */
  search: HTMLInputElement;
  /** 搜索框 + 类型过滤的容器节点，直接挂到顶栏 */
  searchHost: HTMLElement;
  /** 当前搜索类型 */
  searchType: SearchType;
  /** 设置搜索类型（同步漏斗按钮状态，不触发回调） */
  setSearchType(type: SearchType): void;
  /** 顶栏操作区节点（同步冲突、写作模式、同步状态、主题切换） */
  actions: HTMLElement[];
  /** 同步状态徽标实例 */
  syncBadge: SyncStatusBadge;
  /** 写作模式按钮 */
  writingButton: HTMLButtonElement;
  /** 当前写作模式状态 */
  readonly writingMode: boolean;
  /** 切换写作模式 */
  toggleWritingMode(): void;
  /** 直接设置写作模式状态并持久化，不触发 onToggleWriting 回调 */
  setWritingMode(enabled: boolean): void;
  /** 恢复本模块上次记住的写作模式状态，视图可在回调中拒绝 */
  restoreWritingMode(): void;
  /** 销毁：退订事件、移除节点 */
  destroy(): void;
}

/** 构建主题切换按钮：单击直接在浅色/深色之间切换，不弹菜单 */
function buildThemeButton(onChanged?: (theme: Theme) => void): HTMLElement {
  const isDark = (): boolean => document.documentElement.getAttribute('data-theme') === 'dark';
  const btn = iconButton(isDark() ? 'moon' : 'sun', '切换主题', { className: 'icon-button' });

  const syncButton = (dark: boolean): void => {
    btn.replaceChildren(icon(dark ? 'moon' : 'sun', 18));
    btn.setAttribute('aria-label', dark ? '切换到浅色主题' : '切换到深色主题');
    btn.title = dark ? '切换到浅色主题' : '切换到深色主题';
  };
  syncButton(isDark());

  btn.addEventListener('click', () => {
    const next: Theme = isDark() ? 'light' : 'dark';
    setTheme(next);
    syncButton(next === 'dark');
    // 同步服务端偏好，保证换页后主题不被旧偏好覆盖；onChanged 由各页面自行补充行为
    saveThemePreference(next);
    onChanged?.(next);
  });

  return btn;
}

/** 构建顶栏通用内容（搜索框 + 类型过滤 + 同步冲突 + 写作模式 + 同步状态 + 主题切换） */
export function createTopbarCommon(options: TopbarCommonOptions = {}): TopbarCommon {
  const search = el('input', {
    class: 'topbar-search-input',
    type: 'search',
    placeholder: options.searchPlaceholder ?? '搜索笔记、导图、Todo、标签…',
    'aria-label': '全局搜索',
  });

  // 搜索框 + 类型过滤漏斗按钮 + Ctrl K 提示，整体作为顶栏搜索区
  const searchHost = el('div', { class: 'global-search' });
  searchHost.appendChild(icon('search', 17));
  search.classList.add('global-search-input');
  searchHost.appendChild(search);

  let searchType: SearchType = 'all';
  const setSearchType = (type: SearchType): void => {
    searchType = type;
    filterButton.classList.toggle('active', searchType !== 'all');
  };
  const filterButton = iconButton('filter', '搜索类型过滤', { className: 'icon-button search-type-btn' });
  filterButton.setAttribute('aria-haspopup', 'menu');
  filterButton.setAttribute('aria-expanded', 'false');
  const filterDropdown = attachDropdown(filterButton, () => {
    const mark = (t: SearchType): string => (t === searchType ? ' ✓' : '');
    return SEARCH_TYPE_OPTIONS.map((option) => ({
      key: option.value,
      label: `${option.label}${mark(option.value)}`,
      onSelect: () => {
        if (searchType === option.value) return;
        setSearchType(option.value);
        options.onSearchTypeChange?.(searchType);
      },
    }));
  });
  searchHost.appendChild(filterButton);
  searchHost.appendChild(el('span', { class: 'kbd', 'aria-hidden': 'true' }, 'Ctrl K'));

  const conflictButton = iconButton('alert', '同步冲突', { className: 'icon-button conflict-entry' });
  // 冲突数量角标：冲突留档不代表同步失败，但必须让用户一眼看到有东西待处理并能点进去
  const conflictCount = el('span', { class: 'conflict-entry-count', 'aria-hidden': 'true' });
  conflictCount.hidden = true;
  conflictButton.appendChild(conflictCount);
  const applyConflictCount = (count: number): void => {
    conflictCount.textContent = count > 99 ? '99+' : String(count);
    conflictCount.hidden = count <= 0;
    conflictButton.classList.toggle('has-conflict', count > 0);
    conflictButton.title = count > 0 ? `同步冲突（${count} 条待处理）` : '同步冲突';
    conflictButton.setAttribute('aria-label', count > 0 ? `同步冲突，${count} 条待处理` : '同步冲突');
  };
  applyConflictCount(0);
  const writingButton = iconButton('writing', '写作模式', { className: 'icon-button writing-toggle' });
  writingButton.setAttribute('aria-pressed', 'false');
  writingButton.title = '写作模式（Ctrl/⌘+E）';
  const syncHost = el('div', { class: 'sync-host' });

  let writingMode = false;
  let activeConflictCenter: ConflictCenter | null = null;
  let syncBadge: SyncStatusBadge | null = null;

  // 写作模式按模块隔离记忆，避免在笔记 / 导图 / Todo 之间串台
  const writingScope = options.writingScope ?? 'default';
  const writingStorageKey = `${WRITING_MODE_KEY_PREFIX}.${writingScope}`;

  const applyWritingMode = (enabled: boolean): void => {
    writingMode = enabled;
    writingButton.setAttribute('aria-label', enabled ? '退出写作模式' : '写作模式');
    writingButton.setAttribute('aria-pressed', String(enabled));
    writingButton.classList.toggle('active', enabled);
  };

  const toggleWritingMode = (): void => {
    const next = !writingMode;
    applyWritingMode(next);
    storageSet(writingStorageKey, next ? '1' : '0');
    // 视图可拒绝本次切换（如尚未选中笔记/导图），拒绝时回退按钮与本地状态
    if (options.onToggleWriting?.(next, 'user') === false) {
      applyWritingMode(!next);
      storageSet(writingStorageKey, !next ? '1' : '0');
    }
  };

  // 点击写作模式按钮切换状态（此前漏绑 click，导致按钮无反应）
  writingButton.addEventListener('click', toggleWritingMode);

  const openConflictCenter = (): void => {
    if (activeConflictCenter) return;
    const host = el('div');
    let center: ConflictCenter | null = null;
    openModal({
      title: '同步冲突',
      content: host,
      // 冲突条目要并排展示本地与服务端两份正文，默认弹窗宽度不够
      size: 'conflict',
      onClose: () => {
        center?.destroy();
        activeConflictCenter = null;
      },
    });
    center = new ConflictCenter({
      onList: conflictsList,
      onResolve: async (id, resolution) => {
        await conflictResolve(id, resolution);
        await options.onSyncDone?.();
      },
      onError: options.onError ?? ((error) => toast(String(error), 'error')),
    });
    activeConflictCenter = center;
    host.appendChild(center.element);
  };

  conflictButton.addEventListener('click', openConflictCenter);

  syncBadge = new SyncStatusBadge({
    onSyncNow: async () => {
      const result = await syncNow();
      await options.onSyncDone?.();
      if (result.state === 'error' || result.state === 'offline') {
        toast(result.last_error || '同步未完成，请稍后重试', 'error');
      } else {
        toast('同步完成', 'success');
      }
      return result;
    },
    onConflictCountChange: applyConflictCount,
    onError: options.onError ?? ((error) => toast(String(error), 'error')),
  });
  syncHost.appendChild(syncBadge.host);
  void syncStatus().then((status) => syncBadge?.update(status)).catch(options.onError);

  // 写作模式快捷键（Ctrl/⌘+E）
  const handleWritingShortcut = (event: KeyboardEvent): void => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'e') {
      event.preventDefault();
      toggleWritingMode();
    }
  };
  document.addEventListener('keydown', handleWritingShortcut);

  // 恢复上次写作模式状态；视图可拒绝（如未选中笔记/导图），此时关闭并回退本地状态
  const restoreWritingMode = (): void => {
    const remembered = storageGet(writingStorageKey) === '1';
    applyWritingMode(remembered);
    if (remembered && options.onToggleWriting?.(true, 'restore') === false) {
      applyWritingMode(false);
      storageSet(writingStorageKey, '0');
    }
  };

  const setWritingMode = (enabled: boolean): void => {
    applyWritingMode(enabled);
    storageSet(writingStorageKey, enabled ? '1' : '0');
  };

  const actions = [
    syncHost,
    conflictButton,
    writingButton,
    buildThemeButton(options.onThemeChange),
  ];

  return {
    search,
    searchHost,
    get searchType() {
      return searchType;
    },
    setSearchType,
    actions,
    syncBadge: syncBadge!,
    writingButton,
    get writingMode() {
      return writingMode;
    },
    toggleWritingMode,
    setWritingMode,
    restoreWritingMode,
    destroy: () => {
      document.removeEventListener('keydown', handleWritingShortcut);
      filterDropdown.destroy();
      syncBadge?.destroy();
      activeConflictCenter?.destroy();
    },
  };
}