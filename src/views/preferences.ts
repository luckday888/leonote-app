// 个人偏好视图：通用偏好与编辑器偏好两页，严格按客户端重设计原型模板
// 布局：.page-container.narrow + .page-heading + 多张 .content-card
// 控件变更后先写本地缓存和 FIFO，再等待 onChange 完成，避免主线程应用旧值

import { clear, el } from '../core/dom';
import { errorText } from '../core/messages';
import { createAppShell, sharedUserMenuItems } from '../components/app-shell';
import { createSettingsNav } from '../components/settings-nav';
import { helpTip } from '../components/help-tip';
import { icon } from '../components/icons';
import { navigate } from '../router';
import type { ClientError } from '../ipc/client';
import {
  preferencesGet,
  preferencesRefresh,
  preferencesSave,
  type DefaultEditor,
  type PreferenceNotesSort,
  type Preferences,
  type PreferenceTheme,
  type SavePreferencesInput,
} from '../ipc/preferences';

import {
  DEFAULT_RICHTEXT_TOOLBAR_ITEMS,
  normalizeRichToolbarItems,
  RICHTEXT_TOOL_NAMES,
  RICHTEXT_TOOL_SEPARATOR,
} from '../components/rich-text-tools';

export type PreferenceField = keyof SavePreferencesInput;
export type PreferenceChange = PreferenceField | 'refresh';

export interface PreferencesNotebookOption {
  pid: string;
  title: string;
}

export interface PreferencesOptions {
  /** 默认笔记本候选；可先传空，随后通过 view.setNotebooks 异步填充。 */
  notebooks?: readonly PreferencesNotebookOption[];
  /** 本地保存或在线刷新成功后调用；refresh 表示整份远端偏好需要重新应用。 */
  onChange(preferences: Preferences, changed: PreferenceChange): void | Promise<void>;
  /** 额外错误通知；无论是否提供，表单内都会显示错误。 */
  onError?(error: ClientError): void;
  /** 首次读取本地缓存后是否尝试在线刷新，默认 false。 */
  refreshOnline?: boolean;
  /** 展示的偏好分组，默认展示全部。 */
  section?: PreferenceSection;
}

/** 偏好分组：通用 / 编辑器 */
export type PreferenceSection = 'general' | 'editor';

export interface PreferencesView {
  /** 当前完整 DTO 的副本，包含未在表单中编辑的 last_notebook_pid。 */
  getPreferences(): Preferences;
  /** 主动在线刷新并触发 refresh 回调；失败时保留当前值。 */
  refresh(): Promise<Preferences>;
  /** 异步填充默认笔记本候选（notebookTree 返回后调用，避免渲染前等待）。 */
  setNotebooks(notebooks: readonly PreferencesNotebookOption[]): void;
  destroy(): void;
}

/** 富文本工具元数据：与 Web 端工具栏一致，用于工具栏配置区的图标与文案 */
interface ToolbarToolMeta {
  label: string;
  icon?: string;
  glyph?: string;
  color?: boolean;
  highlight?: boolean;
}

const RICHTEXT_TOOL_META: Record<string, ToolbarToolMeta> = {
  undo: { label: '撤销', icon: 'undo' },
  redo: { label: '重做', icon: 'redo' },
  blocks: { label: '段落样式', icon: 'paragraphStyle' },
  fontfamily: { label: '字体', icon: 'fontFamily' },
  fontsize: { label: '字号', icon: 'fontSize' },
  bold: { label: '加粗', icon: 'bold' },
  italic: { label: '斜体', icon: 'italic' },
  underline: { label: '下划线', icon: 'underline' },
  strikethrough: { label: '删除线', icon: 'strike' },
  superscript: { label: '上标', glyph: 'x²' },
  subscript: { label: '下标', glyph: 'x₂' },
  forecolor: { label: '文字颜色', glyph: 'A', color: true },
  backcolor: { label: '背景色', glyph: 'A', highlight: true },
  removeformat: { label: '清除格式', icon: 'eraser' },
  lealign: { label: '对齐方式', icon: 'alignLeft' },
  bullist: { label: '无序列表', icon: 'list' },
  numlist: { label: '有序列表', icon: 'orderedList' },
  outdent: { label: '减少缩进', icon: 'outdent' },
  indent: { label: '增加缩进', icon: 'indent' },
  lequote: { label: '引用块', icon: 'quote' },
  lecode: { label: '代码块', icon: 'code' },
  hr: { label: '水平线', glyph: '―' },
  link: { label: '插入链接', icon: 'link' },
  unlink: { label: '取消链接', icon: 'unlink' },
  leimage: { label: '上传图片', icon: 'image' },
  leattachment: { label: '上传附件', icon: 'paperclip' },
  table: { label: '表格', icon: 'table' },
  searchreplace: { label: '查找替换', icon: 'search' },
  charmap: { label: '特殊字符', glyph: 'Ω' },
  insertdatetime: { label: '日期时间', icon: 'calendar' },
  nonbreaking: { label: '不间断空格', glyph: '␣' },
  visualblocks: { label: '显示区块', icon: 'grid' },
  preview: { label: '预览', icon: 'eye' },
  fullscreen: { label: '全屏', icon: 'maximize' },
  help: { label: '帮助', icon: 'help' },
};

/**
 * 渲染偏好页：通用（外观 / 笔记列表 / 刷新）或编辑器（编辑行为 / 富文本工具栏）。
 * 先同步渲染完整 shell 骨架，再异步加载数据填充，避免切换时白屏闪烁。
 */
export async function renderPreferences(
  root: HTMLElement,
  options: PreferencesOptions,
): Promise<PreferencesView> {
  clear(root);
  const page = el('section', { class: 'preferences-view', 'aria-label': '个人偏好' });
  const preferenceSection = options.section ?? 'general';
  const isEditor = preferenceSection === 'editor';

  const shell = createAppShell({
    active: 'preferences',
    title: '设置',
    subtitle: isEditor ? '编辑器行为与工具栏' : '偏好保存在本机并跨设备同步',
    nav: createSettingsNav(isEditor ? 'preferences-editor' : 'preferences'),
    mainClass: 'app-main-subtle',
    onNavigate: (path) => navigate(path),
    userMenuItems: sharedUserMenuItems(),
  });
  const container = el('div', { class: 'page-container narrow' });
  shell.main.appendChild(container);
  page.appendChild(shell.element);
  root.appendChild(page);

  // 页头：标题 + 说明 + 保存状态徽章 + 手动保存按钮
  const heading = el('div', { class: 'page-heading' });
  const headingText = el('div', { class: 'page-heading-text' });
  headingText.append(
    el('h2', {}, isEditor ? '编辑器偏好' : '通用偏好'),
    el('p', {}, isEditor
      ? '设置新建笔记的默认编辑方式，以及富文本工具栏的显示内容。'
      : '修改立即在本机生效，并通过后台同步到其他设备。'),
  );
  const statusBadge = el('span', { class: 'badge badge-success', id: 'preference-status' });
  const statusIcon = icon('check', 12);
  const statusText = el('span', {}, isEditor ? '自动保存' : '所有更改已保存');
  statusBadge.append(statusIcon, statusText);
  const saveButton = el('button', { class: 'button button-primary', type: 'button' }, '保存');
  const headingActions = el('div', { class: 'page-actions' });
  headingActions.append(statusBadge, saveButton);
  heading.append(headingText, headingActions);
  container.appendChild(heading);

  const errorBox = el('div', { class: 'error preferences-error', role: 'alert' });

  // ---------- 控件 ----------
  const defaultEditor = selectInput('pref-editor', [
    ['html', '富文本'],
    ['markdown', 'Markdown'],
  ]);
  const notesSort = selectInput('pref-sort', [
    ['updated_desc', '最近更新优先'],
    ['updated_asc', '最早更新优先'],
    ['created_desc', '最近创建优先'],
    ['created_asc', '最早创建优先'],
    ['title_asc', '标题升序'],
    ['title_desc', '标题降序'],
  ]);
  const pageSize = el('input', {
    id: 'pref-page-size',
    class: 'input',
    type: 'number',
    min: '10',
    max: '100',
    step: '1',
    required: 'true',
  });
  const defaultNotebook = el('select', { id: 'pref-notebook', class: 'select' });
  const markdownPreview = switchControl('Markdown 实时预览');
  const iconSize = el('input', {
    id: 'toolbar-size',
    type: 'range',
    min: '8',
    max: '24',
    step: '1',
  });
  iconSize.style.width = '100%';
  const iconSizeHint = el('p', {}, '14px');

  // 主题三选一卡片
  const themeButtons = new Map<PreferenceTheme, HTMLButtonElement>();
  const themeOptions = el('div', { class: 'theme-options' });
  const themeDefs: Array<[PreferenceTheme, string, string]> = [
    ['light', '浅色', ''],
    ['dark', '深色', 'dark'],
    ['system', '跟随系统', 'system'],
  ];
  for (const [value, label, previewClass] of themeDefs) {
    const button = el('button', {
      class: 'theme-option',
      type: 'button',
      'aria-pressed': 'false',
    }) as HTMLButtonElement;
    button.append(
      el('span', { class: `theme-preview${previewClass ? ` ${previewClass}` : ''}` }),
      el('strong', {}, label),
    );
    button.addEventListener('click', () => {
      void save('theme', value);
    });
    themeButtons.set(value, button);
    themeOptions.appendChild(button);
  }

  // 工具栏配置：有序按钮清单 + 可添加工具 + 排序操作
  let toolbarItems: string[] = [];
  const selectedTools = new Set<number>();
  const enabledBox = el('div', { class: 'toolbar-config', 'data-pool': 'enabled' });
  const availableBox = el('div', { class: 'toolbar-config toolbar-config-available', 'data-pool': 'available' });
  const enabledCount = el('p', { class: 'field-hint' });

  const moveLeft = el('button', { class: 'button button-small', type: 'button' });
  moveLeft.append(icon('arrowLeft', 13), document.createTextNode('左移'));
  const moveRight = el('button', { class: 'button button-small', type: 'button' });
  moveRight.append(document.createTextNode('右移'), icon('arrowRight', 13));
  const removeTool = el('button', { class: 'button button-small danger-text', type: 'button' });
  removeTool.append(icon('close', 13), document.createTextNode('移除'));
  const insertSeparator = el('button', { class: 'button button-small', type: 'button' });
  insertSeparator.append(icon('plus', 13), document.createTextNode('插入分隔线'));
  const resetToolbarHead = el('button', {
    class: 'button button-small button-secondary',
    type: 'button',
  }, '恢复默认');
  const toolbarRow = el('div', { class: 'toolbar-actions' });
  toolbarRow.append(moveLeft, moveRight, removeTool, insertSeparator);

  const refreshButton = el('button', { class: 'button button-secondary', type: 'button' });
  refreshButton.append(icon('sync', 16), document.createTextNode('刷新偏好'));

  // ---------- 卡片组装 ----------
  if (!isEditor) {
    container.appendChild(card(
      { title: '外观', description: '选择适合你工作环境的界面主题。' },
      themeOptions,
    ));
    const listBody = el('div', { class: 'card-body' });
    listBody.append(
      settingRow('默认排序', '应用到全部笔记与笔记本列表。', notesSort, 'pref-sort'),
      settingRow('每页笔记数', '10–100 篇，默认 50 篇。', pageSize, 'pref-page-size'),
      settingRow('默认笔记本', '没有最近浏览位置时，新建笔记优先放入此笔记本。', defaultNotebook, 'pref-notebook'),
    );
    const listCard = el('section', { class: 'content-card' });
    listCard.append(cardHead('笔记列表', '控制默认排列、分页和新建笔记的位置。'), listBody);
    container.appendChild(listCard);

    const refreshCard = el('section', { class: 'content-card' });
    const refreshBody = el('div', { class: 'card-body' });
    refreshBody.appendChild(settingRow(
      '从服务器刷新偏好',
      '本机修改始终优先保存；刷新用于确认其他设备的最新设置。',
      refreshButton,
    ));
    refreshCard.appendChild(refreshBody);
    container.appendChild(refreshCard);
  } else {    const behaviorBody = el('div', { class: 'card-body' });
    behaviorBody.append(
      settingRow('默认编辑器', '新建笔记时优先使用，已有笔记仍保留原类型。', defaultEditor, 'pref-editor'),
      settingRow('Markdown 实时预览', '开启后使用原文与预览双栏布局。', markdownPreview.wrapper, undefined, true),
    );
    const behaviorCard = el('section', { class: 'content-card' });
    behaviorCard.append(
      cardHead('编辑行为', '这些设置会跨设备跟随你的账号。'),
      behaviorBody,
    );
    container.appendChild(behaviorCard);

    // 富文本工具栏卡片：图标大小滑块 + 工具配置区
    const toolbarBody = el('div', { class: 'card-body stack' });
    const sizeRow = settingRow('图标大小', '8–24 px，调整工具栏图标的显示大小。', iconSize, 'toolbar-size');
    sizeRow.style.paddingTop = '0';
    // 当前值实时提示放在滑块右侧
    const sizeControl = sizeRow.querySelector('.setting-row-control');
    sizeControl?.classList.add('range-control');
    iconSizeHint.classList.add('range-value-hint');
    sizeControl?.appendChild(iconSizeHint);
    toolbarBody.appendChild(sizeRow);

    const configWrap = el('div', { class: 'toolbar-config-toolbar' });
    // 已启用工具池：标题 + 计数 + 工具胶囊 + 操作栏
    const enabledField = el('div', { class: 'toolbar-pool' });
    const enabledHead = el('div', { class: 'toolbar-pool-head' });
    const enabledLabel = el('span', { class: 'field-label' }, '已启用工具');
    enabledLabel.appendChild(helpTip('点击选中，拖拽排序；拖到「可添加工具」即移除。'));
    enabledHead.append(enabledLabel, enabledCount);
    enabledField.append(enabledHead, enabledBox, toolbarRow);
    // 可添加工具池：标题 + 工具胶囊
    const availableField = el('div', { class: 'toolbar-pool' });
    const availableHead = el('div', { class: 'toolbar-pool-head' });
    const availableLabel = el('span', { class: 'field-label' }, '可添加工具');
    availableLabel.appendChild(helpTip('点击或拖到「已启用工具」即加入工具栏。'));
    availableHead.appendChild(availableLabel);
    availableField.append(availableHead, availableBox);
    configWrap.append(enabledField, availableField);
    toolbarBody.appendChild(configWrap);

    const toolbarCard = el('section', { class: 'content-card' });
    const toolbarHead = cardHead('富文本工具栏', '调整图标大小与有序按钮清单，常用功能放在前面。');
    toolbarHead.appendChild(resetToolbarHead);
    toolbarCard.append(toolbarHead, toolbarBody);
    container.appendChild(toolbarCard);
  }
  container.appendChild(errorBox);

  let destroyed = false;
  let busy = false;
  let current: Preferences | null = null;
  let notebooks: readonly PreferencesNotebookOption[] = options.notebooks ?? [];

  const showError = (error: unknown): void => {
    const normalized = normalizeError(error);
    // 优先展示后端返回的具体校验原因（如「默认笔记本不存在…」），
    // 避免被 errorText 的 VALIDATION_FAILED 笼统文案「参数校验失败」覆盖
    errorBox.textContent = normalized.message || errorText(normalized);
    options.onError?.(normalized);
  };

  const setStatus = (text: string, ok: boolean): void => {
    statusText.textContent = text;
    statusBadge.classList.toggle('badge-success', ok);
    statusBadge.classList.toggle('badge-warning', !ok);
  };

  const fillForm = (preferences: Preferences): void => {
    defaultEditor.value = preferences.default_editor;
    notesSort.value = preferences.notes_sort;
    pageSize.value = String(preferences.page_size);
    fillNotebookOptions(defaultNotebook, notebooks, preferences.default_notebook_pid);
    markdownPreview.input.checked = preferences.markdown_live_preview;
    iconSize.value = String(preferences.richtext_toolbar_icon_size);
    iconSizeHint.textContent = `${preferences.richtext_toolbar_icon_size}px`;
    for (const [value, button] of themeButtons) {
      const active = preferences.theme === value;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    toolbarItems = normalizeRichToolbarItems(preferences.richtext_toolbar_items);
    selectedTools.clear();
    renderToolbarConfig();
  };

  /** 工具栏配置区渲染：已启用按序排列，未启用进入可添加区 */
  const renderToolbarConfig = (): void => {
    clear(enabledBox);
    clear(availableBox);
    toolbarItems.forEach((name, index) => {
      enabledBox.appendChild(toolButton(name, index, 'enabled'));
    });
    if (toolbarItems.length === 0) {
      enabledBox.appendChild(el('span', { class: 'toolbar-empty' }, '工具栏已清空，从下方「可添加工具」拖入或点击加回。'));
    }
    const available = RICHTEXT_TOOL_NAMES.filter((name) => !toolbarItems.includes(name));
    if (available.length === 0) {
      availableBox.appendChild(el('span', { class: 'toolbar-empty' },
        '全部工具均已加入工具栏；移除后会出现在这里。'));
    } else {
      for (const name of available) {
        const button = toolButton(name, -1, 'available');
        button.addEventListener('click', () => {
          toolbarItems = [...toolbarItems, name];
          renderToolbarConfig();
          void save('richtext_toolbar_items');
        });
        availableBox.appendChild(button);
      }
    }
    enabledCount.textContent = `共 ${toolbarItems.filter((item) => item !== RICHTEXT_TOOL_SEPARATOR).length} 项`;
  };

  function toolButton(name: string, index: number, pool: 'enabled' | 'available'): HTMLButtonElement {
    const button = el('button', {
      class: 'toolbar-tool',
      type: 'button',
      'aria-pressed': String(index >= 0 && selectedTools.has(index)),
      'data-pool': pool,
      'data-index': String(index),
    }) as HTMLButtonElement;
    if (name === RICHTEXT_TOOL_SEPARATOR) {
      button.title = '分隔线';
      button.classList.add('toolbar-tool-separator');
      button.appendChild(el('span', { class: 'toolbar-glyph' }, '｜'));
    } else {
      const meta = RICHTEXT_TOOL_META[name];
      button.title = meta?.label ?? name;
      if (meta?.glyph) {
        const glyph = el('span', { class: 'toolbar-glyph' }, meta.glyph);
        if (meta.color) glyph.classList.add('is-color');
        if (meta.highlight) glyph.classList.add('is-highlight');
        button.appendChild(glyph);
      } else if (meta?.icon) {
        button.appendChild(icon(meta.icon, 14));
      }
    }

    button.draggable = true;
    button.addEventListener('dragstart', (event) => {
      event.dataTransfer?.setData('text/plain', JSON.stringify({ pool, index, name }));
      event.dataTransfer!.effectAllowed = 'move';
      button.classList.add('dragging');
    });
    button.addEventListener('dragend', () => {
      button.classList.remove('dragging');
    });

    if (pool === 'enabled') {
      // 已启用池：点击选中/取消，池内拖拽排序
      button.addEventListener('click', () => {
        if (selectedTools.has(index)) selectedTools.delete(index);
        else selectedTools.add(index);
        renderToolbarConfig();
      });
      button.addEventListener('dragover', (event) => event.preventDefault());
      button.addEventListener('drop', (event) => {
        event.preventDefault();
        const data = parseDragData(event);
        if (!data) return;
        if (data.pool === 'available') {
          // 从可添加池拖入：在当前位置启用该工具
          if (!data.name || toolbarItems.includes(data.name)) return;
          const next = [...toolbarItems];
          next.splice(index, 0, data.name);
          toolbarItems = next;
          selectedTools.clear();
          renderToolbarConfig();
          void save('richtext_toolbar_items');
        } else if (data.pool === 'enabled' && data.index !== index) {
          // 池内拖拽排序
          const from = data.index;
          if (from < 0 || from >= toolbarItems.length) return;
          const next = [...toolbarItems];
          const [moved] = next.splice(from, 1);
          next.splice(index, 0, moved);
          toolbarItems = next;
          selectedTools.clear();
          renderToolbarConfig();
          void save('richtext_toolbar_items');
        }
      });
    } else {
      // 可添加池：点击启用（已在外层绑定），拖到已启用池由 enabledBox 的 drop 处理
      button.addEventListener('dragover', (event) => event.preventDefault());
    }
    return button;
  }

  /** 解析拖拽数据：{ pool, index, name } */
  function parseDragData(event: DragEvent): { pool: 'enabled' | 'available'; index: number; name?: string } | null {
    const raw = event.dataTransfer?.getData('text/plain');
    if (!raw) return null;
    try {
      const data = JSON.parse(raw);
      if (data.pool === 'enabled' || data.pool === 'available') {
        return { pool: data.pool, index: Number(data.index), name: data.name };
      }
    } catch { /* ignore */ }
    return null;
  }

  // 已启用池整体 drop：从可添加池拖入时追加到末尾
  enabledBox.addEventListener('dragover', (event) => {
    event.preventDefault();
    enabledBox.classList.add('drag-over');
  });
  enabledBox.addEventListener('dragleave', () => enabledBox.classList.remove('drag-over'));
  enabledBox.addEventListener('drop', (event) => {
    event.preventDefault();
    enabledBox.classList.remove('drag-over');
    const data = parseDragData(event);
    if (!data || data.pool !== 'available' || !data.name) return;
    if (toolbarItems.includes(data.name)) return;
    toolbarItems = [...toolbarItems, data.name];
    selectedTools.clear();
    renderToolbarConfig();
    void save('richtext_toolbar_items');
  });

  // 可添加池整体 drop：从已启用池拖入时移除该工具
  availableBox.addEventListener('dragover', (event) => {
    event.preventDefault();
    availableBox.classList.add('drag-over');
  });
  availableBox.addEventListener('dragleave', () => availableBox.classList.remove('drag-over'));
  availableBox.addEventListener('drop', (event) => {
    event.preventDefault();
    availableBox.classList.remove('drag-over');
    const data = parseDragData(event);
    if (!data || data.pool !== 'enabled') return;
    if (data.index < 0 || data.index >= toolbarItems.length) return;
    toolbarItems = toolbarItems.filter((_, i) => i !== data.index);
    selectedTools.clear();
    renderToolbarConfig();
    void save('richtext_toolbar_items');
  });

  /** 选中项整体左移 / 右移一位，保持相对顺序 */
  const moveSelected = (offset: number): void => {
    if (selectedTools.size === 0) return;
    const next = [...toolbarItems];
    const indexes = [...selectedTools].sort((a, b) => (offset < 0 ? a - b : b - a));
    const moved = new Set<number>();
    for (const index of indexes) {
      const target = index + offset;
      if (target < 0 || target >= next.length || selectedTools.has(target)) continue;
      [next[index], next[target]] = [next[target], next[index]];
      moved.add(target);
    }
    toolbarItems = next;
    selectedTools.clear();
    for (const index of moved) selectedTools.add(index);
    renderToolbarConfig();
    void save('richtext_toolbar_items');
  };
  moveLeft.addEventListener('click', () => moveSelected(-1));
  moveRight.addEventListener('click', () => moveSelected(1));
  removeTool.addEventListener('click', () => {
    if (selectedTools.size === 0) return;
    toolbarItems = toolbarItems.filter((_, index) => !selectedTools.has(index));
    selectedTools.clear();
    renderToolbarConfig();
    void save('richtext_toolbar_items');
  });
  insertSeparator.addEventListener('click', () => {
    const next = [...toolbarItems];
    const at = selectedTools.size > 0 ? Math.max(...selectedTools) + 1 : next.length;
    next.splice(at, 0, RICHTEXT_TOOL_SEPARATOR);
    toolbarItems = next;
    selectedTools.clear();
    renderToolbarConfig();
    void save('richtext_toolbar_items');
  });
  const resetToolbarToDefault = (): void => {
    iconSize.value = '12';
    iconSizeHint.textContent = '12px';
    toolbarItems = [...DEFAULT_RICHTEXT_TOOLBAR_ITEMS];
    selectedTools.clear();
    renderToolbarConfig();
    void save('richtext_toolbar_items');
  };
  resetToolbarHead.addEventListener('click', resetToolbarToDefault);

  const readInput = (): SavePreferencesInput => {
    // 两页字段分开渲染：通用页无图标大小/工具栏控件，编辑器页无分页控件。
    // 未渲染的字段回退用 current 现值，避免读空控件得到非法值导致整页保存失败。
    // save/refresh 入口已保证 current 非空，此处断言。
    const cur = current!;
    const parsedPageSize = isEditor ? cur.page_size : Number(pageSize.value);
    if (!Number.isInteger(parsedPageSize) || parsedPageSize < 10 || parsedPageSize > 100) {
      throw validationError('每页笔记数必须是 10 到 100 的整数');
    }
    const parsedIconSize = isEditor ? Number(iconSize.value) : cur.richtext_toolbar_icon_size;
    if (!Number.isInteger(parsedIconSize) || parsedIconSize < 8 || parsedIconSize > 24) {
      throw validationError('工具栏图标大小必须是 8 到 24 的整数');
    }
    // 工具栏清单只在编辑器页编辑；通用页沿用后端缓存值，两页都归一化过滤非法项
    const items = isEditor ? toolbarItems : normalizeRichToolbarItems(cur.richtext_toolbar_items);
    if (items.some((item) => item !== RICHTEXT_TOOL_SEPARATOR && !RICHTEXT_TOOL_NAMES.includes(item))) {
      throw validationError('工具栏包含未知工具名，请从可用工具名列表中选择');
    }
    const activeTheme = [...themeButtons.entries()].find(([, button]) => button.classList.contains('active'));
    return {
      default_editor: isEditor ? defaultEditor.value as DefaultEditor : cur.default_editor,
      theme: (activeTheme?.[0] ?? cur.theme) as PreferenceTheme,
      notes_sort: isEditor ? cur.notes_sort : notesSort.value as PreferenceNotesSort,
      page_size: parsedPageSize,
      default_notebook_pid: isEditor ? cur.default_notebook_pid : (defaultNotebook.value || null),
      markdown_live_preview: isEditor ? markdownPreview.input.checked : cur.markdown_live_preview,
      richtext_toolbar_icon_size: parsedIconSize,
      richtext_toolbar_items: [...items],
    };
  };

  const setBusy = (value: boolean): void => {
    busy = value;
    for (const control of [defaultEditor, notesSort, pageSize, defaultNotebook, markdownPreview.input, iconSize, refreshButton, saveButton]) {
      control.disabled = value;
    }
    for (const button of themeButtons.values()) button.disabled = value;
  };

  const applyChange = async (preferences: Preferences, changed: PreferenceChange): Promise<void> => {
    try {
      await options.onChange(copyPreferences(preferences), changed);
    } catch (error) {
      showError(error);
      setStatus('偏好已保存，但界面应用失败', false);
    }
  };

  const save = async (changed: PreferenceField, themeOverride?: PreferenceTheme): Promise<void> => {
    if (destroyed || busy || !current) return;
    if (themeOverride) {
      for (const [value, button] of themeButtons) {
        button.classList.toggle('active', value === themeOverride);
        button.setAttribute('aria-pressed', String(value === themeOverride));
      }
    }
    let input: SavePreferencesInput;
    try {
      input = readInput();
    } catch (error) {
      showError(error);
      return;
    }

    setBusy(true);
    errorBox.textContent = '';
    setStatus('正在保存…', true);
    let saved: Preferences;
    try {
      saved = await preferencesSave(input);
    } catch (error) {
      if (!destroyed) {
        showError(error);
        setStatus('保存失败，可修改后重试', false);
      }
      setBusy(false);
      return;
    }
    if (destroyed) return;
    current = saved;
    fillForm(saved);
    setStatus('已保存在本机，后台同步中', true);
    await applyChange(saved, changed);
    if (!destroyed) setBusy(false);
  };

  const refresh = async (): Promise<Preferences> => {
    if (destroyed || busy || !current) return copyPreferences(current ?? ({} as Preferences));
    setBusy(true);
    errorBox.textContent = '';
    setStatus('正在从服务器刷新…', true);
    try {
      const refreshed = await preferencesRefresh();
      if (destroyed) return copyPreferences(current!);
      current = refreshed;
      fillForm(refreshed);
      setStatus('偏好已刷新', true);
      await applyChange(refreshed, 'refresh');
    } catch (error) {
      if (!destroyed) {
        showError(error);
        setStatus('刷新失败，继续显示本地偏好', false);
      }
    } finally {
      if (!destroyed) setBusy(false);
    }
    return copyPreferences(current!);
  };

  const bindChange = (control: HTMLElement, changed: PreferenceField): void => {
    control.addEventListener('change', () => {
      void save(changed);
    });
  };
  bindChange(defaultEditor, 'default_editor');
  bindChange(notesSort, 'notes_sort');
  bindChange(pageSize, 'page_size');
  bindChange(defaultNotebook, 'default_notebook_pid');
  bindChange(markdownPreview.input, 'markdown_live_preview');
  bindChange(iconSize, 'richtext_toolbar_icon_size');
  iconSize.addEventListener('input', () => {
    iconSizeHint.textContent = `${iconSize.value}px`;
  });
  refreshButton.addEventListener('click', () => {
    void refresh();
  });
  // 手动保存：以当前最后编辑字段为变更来源触发一次完整保存
  saveButton.addEventListener('click', () => {
    void save(isEditor ? 'default_editor' : 'notes_sort');
  });

  // 异步加载数据并填充表单；shell 已同步渲染完成，避免切换时白屏闪烁
  void (async () => {
    try {
      current = await preferencesGet();
      if (options.refreshOnline) {
        try {
          current = await preferencesRefresh();
        } catch (error) {
          if (!destroyed) {
            showError(error);
            setStatus('在线刷新失败，当前显示本地偏好', false);
          }
        }
      }
      if (destroyed || !current) return;
      fillForm(current);
    } catch (error) {
      if (!destroyed) showError(error);
    }
  })();

  return {
    getPreferences: () => copyPreferences(current ?? ({} as Preferences)),
    refresh,
    setNotebooks: (next) => {
      notebooks = next;
      if (current) fillNotebookOptions(defaultNotebook, notebooks, current.default_notebook_pid);
    },
    destroy: () => {
      destroyed = true;
      page.remove();
    },
  };
}

/** 卡片头：标题（说明收敛为标题右侧 ? 提示），可追加右侧操作按钮 */
function cardHead(title: string, description: string): HTMLElement {
  const head = el('div', { class: 'card-head' });
  const text = el('div', { class: 'card-head-text' });
  const titleEl = el('h3', {}, title);
  if (description) titleEl.appendChild(helpTip(description));
  text.appendChild(titleEl);
  head.appendChild(text);
  return head;
}

/** 单卡片：卡片头 + 内容体 */
function card(head: { title: string; description: string }, body: HTMLElement): HTMLElement {
  const section = el('section', { class: 'content-card' });
  const bodyWrap = el('div', { class: 'card-body' });
  bodyWrap.appendChild(body);
  section.append(cardHead(head.title, head.description), bodyWrap);
  return section;
}

/** 设置行：左侧标签（说明为 label 右侧 ? 提示），右侧控件；toggle 时标签用 strong 并加 toggle-control */
function settingRow(
  label: string,
  hint: string,
  control: HTMLElement,
  controlId?: string,
  toggle = false,
): HTMLElement {
  const row = el('div', { class: 'setting-row' });
  const main = el('div', { class: 'setting-row-main' });
  const labelEl = controlId
    ? el('label', { for: controlId }, label)
    : el('strong', {}, label);
  if (hint) labelEl.appendChild(helpTip(hint));
  main.appendChild(labelEl);
  const wrapper = el('div', { class: `setting-row-control${toggle ? ' toggle-control' : ''}` });
  wrapper.appendChild(control);
  row.append(main, wrapper);
  return row;
}

function switchControl(label: string): { wrapper: HTMLElement; input: HTMLInputElement } {
  const wrapper = el('label', { class: 'switch' });
  const input = el('input', { type: 'checkbox', 'aria-label': label }) as HTMLInputElement;
  wrapper.append(input, el('span', { class: 'switch-track' }));
  return { wrapper, input };
}

function selectInput(id: string, options: readonly (readonly [string, string])[]): HTMLSelectElement {
  const select = el('select', { id, class: 'select' });
  for (const [value, label] of options) {
    select.appendChild(el('option', { value }, label));
  }
  return select;
}

function fillNotebookOptions(
  select: HTMLSelectElement,
  notebooks: readonly PreferencesNotebookOption[],
  selected: string | null,
): void {
  clear(select);
  select.appendChild(el('option', { value: '' }, '不指定'));
  for (const notebook of notebooks) {
    select.appendChild(el('option', { value: notebook.pid }, notebook.title));
  }
  // 当前默认笔记本已删除/不属于本人时，回退为「不指定」，避免把无效 pid 提交导致校验失败
  if (selected && notebooks.some((notebook) => notebook.pid === selected)) {
    select.value = selected;
  } else {
    select.value = '';
  }
}

function copyPreferences(preferences: Preferences): Preferences {
  return {
    ...preferences,
    richtext_toolbar_items: [...preferences.richtext_toolbar_items],
  };
}

function validationError(message: string): ClientError {
  return { code: 'VALIDATION_FAILED', message };
}

function normalizeError(error: unknown): ClientError {
  if (
    error !== null
    && typeof error === 'object'
    && 'code' in error
    && 'message' in error
    && typeof error.code === 'string'
    && typeof error.message === 'string'
  ) {
    return error as ClientError;
  }
  return {
    code: 'INTERNAL',
    message: error instanceof Error ? error.message : '操作失败，请稍后重试',
  };
}
