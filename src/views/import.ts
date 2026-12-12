// Markdown/HTML 批量导入视图：原生文件选择、可选图片、部分失败报告与复制

import { clear, el } from '../core/dom';
import { errorText } from '../core/messages';
import { createAppShell, sharedUserMenuItems } from '../components/app-shell';
import { icon } from '../components/icons';
import { navigate } from '../router';
import type { ClientError } from '../ipc/client';
import { notebookTree } from '../ipc/notebooks';
import {
  importLocalDocuments,
  type FailedImportImage,
  type ImportDocumentsResult,
  type ImportFileSelection,
  type SkippedImportFile,
} from '../ipc/import';

export interface ImportViewOptions {
  /** 固定目标笔记本；未传时从当前账号笔记本树中选择。 */
  notebookPid?: string;
  onComplete?: (result: ImportDocumentsResult) => void;
}

const DOCUMENT_EXTENSIONS = ['.md', '.markdown', '.html', '.htm'];
const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp'];

/** 导入流程三步：选择文档 → 确认选项 → 查看结果 */
type ImportStep = 'select' | 'confirm' | 'result';

export function renderImport(root: HTMLElement, options: ImportViewOptions = {}): void {
  clear(root);
  const page = el('section', { class: 'import-view' });

  const stepper = el('div', { class: 'stepper' });
  const stepNodes = new Map<ImportStep, HTMLElement>();
  const stepLabels: Array<[ImportStep, string]> = [
    ['select', '选择文档'],
    ['confirm', '确认选项'],
    ['result', '查看结果'],
  ];
  for (const [id, label] of stepLabels) {
    const step = el('div', { class: 'step', 'data-step': id });
    step.appendChild(el('span', { class: 'step-number' }, String(stepLabels.findIndex(([key]) => key === id) + 1)));
    step.appendChild(el('span', { class: 'step-label' }, label));
    stepNodes.set(id, step);
    stepper.appendChild(step);
  }

  const form = el('form', { class: 'import-form' });
  const notebookSelect = el('select', { class: 'select import-notebook-select', required: 'true' });
  notebookSelect.appendChild(el('option', { value: '' }, '正在加载笔记本…'));
  notebookSelect.disabled = true;

  const documentInput = el('input', {
    type: 'file', multiple: 'true', accept: DOCUMENT_EXTENSIONS.join(','), class: 'import-document-input',
  });
  const folderInput = el('input', { type: 'file', multiple: 'true', class: 'import-folder-input' });
  // 非标准但 Chromium WebView 支持；用于保留目录内文档和图片的相对路径。
  folderInput.setAttribute('webkitdirectory', '');
  const assetInput = el('input', {
    type: 'file', multiple: 'true', accept: 'image/png,image/jpeg,image/gif,image/webp', class: 'import-asset-input',
  });
  const importImages = el('input', { type: 'checkbox', class: 'import-images-checkbox' });
  importImages.checked = true;
  const selectionSummary = el('p', { class: 'import-selection-summary muted' }, '尚未选择文档');
  const fileList = el('div', { class: 'import-selection' });
  const status = el('p', { class: 'import-status', role: 'status' });
  const error = el('p', { class: 'field-error', role: 'alert' });
  const submit = el('button', { type: 'submit', class: 'button button-primary' }, '确认选项');
  const back = el('button', { type: 'button', class: 'button button-secondary' }, '返回修改');
  const clearSelection = el('button', { type: 'button', class: 'button button-secondary' }, '清空选择');
  const confirmation = el('div', { class: 'import-confirmation', hidden: 'true' });
  const report = el('div', { class: 'import-report', 'aria-live': 'polite' });

  let documents: ImportFileSelection[] = [];
  let assets: ImportFileSelection[] = [];
  let notebooksReady = false;
  let step: ImportStep = 'select';

  const setStep = (next: ImportStep): void => {
    step = next;
    const order = stepLabels.map(([id]) => id);
    const current = order.indexOf(next);
    for (const [id, node] of stepNodes) {
      const index = order.indexOf(id);
      node.classList.toggle('active', index === current);
      node.classList.toggle('done', index < current);
    }
    form.hidden = next !== 'select' && next !== 'confirm';
    report.hidden = next !== 'result';
    const selecting = next === 'select';
    for (const field of [documentsField, folderField, notebookField, imageToggle, assetsField]) {
      field.hidden = !selecting;
    }
    fileList.hidden = !selecting;
    selectionSummary.hidden = !selecting;
    clearSelection.hidden = !selecting;
    confirmation.hidden = next !== 'confirm';
    back.hidden = next !== 'confirm';
    if (next === 'confirm') renderConfirmation();
    submit.textContent = selecting ? '下一步：确认选项' : '开始导入';
  };

  const updateSummary = (): void => {
    selectionSummary.textContent = `已选择 ${documents.length} 个文档、${assets.length} 个图片资源`;
    submit.disabled = documents.length === 0 || !notebooksReady || !notebookSelect.value;
    assetInput.disabled = !importImages.checked;
    renderFileList();
  };

  const renderFileList = (): void => {
    clear(fileList);
    if (documents.length === 0) return;
    for (const selection of documents) {
      const row = el('div', { class: 'file-row' });
      row.appendChild(icon('fileText', 18));
      const main = el('div', { class: 'file-row-main' });
      main.append(
        el('strong', {}, selection.relativePath || selection.file.name),
        el('small', {}, `${formatBytes(selection.file.size)} · ${selection.file.type || '未知类型'}`),
      );
      row.appendChild(main);
      fileList.appendChild(row);
    }
  };

  const renderConfirmation = (): void => {
    clear(confirmation);
    const notebookName = notebookSelect.selectedOptions[0]?.textContent ?? '未选择';
    confirmation.appendChild(el('h2', {}, '确认导入选项'));
    confirmation.appendChild(el('p', {}, `目标笔记本：${notebookName}`));
    confirmation.appendChild(el('p', {}, importImages.checked
      ? `图片导入：启用，已选择 ${assets.length} 个补充图片资源`
      : '图片导入：停用，保留文档中的本地图片原始引用'));
    const list = el('ul', { class: 'import-confirmation-files' });
    for (const selection of documents) {
      list.appendChild(el('li', {}, selection.relativePath || selection.file.name));
    }
    confirmation.appendChild(list);
  };

  const addDocuments = (selections: ImportFileSelection[]): void => {
    documents = uniqueSelections([...documents, ...selections]);
    updateSummary();
  };
  const addAssets = (selections: ImportFileSelection[]): void => {
    assets = uniqueSelections([...assets, ...selections]);
    updateSummary();
  };

  documentInput.addEventListener('change', () => {
    addDocuments(fileSelections(documentInput.files));
    documentInput.value = '';
  });
  assetInput.addEventListener('change', () => {
    addAssets(fileSelections(assetInput.files).filter(({ file }) => isImage(file)));
    assetInput.value = '';
  });
  folderInput.addEventListener('change', () => {
    const selected = fileSelections(folderInput.files);
    addDocuments(selected.filter(({ file }) => isDocument(file)));
    addAssets(selected.filter(({ file }) => isImage(file)));
    folderInput.value = '';
  });
  importImages.addEventListener('change', updateSummary);
  notebookSelect.addEventListener('change', updateSummary);
  back.addEventListener('click', () => setStep('select'));
  clearSelection.addEventListener('click', () => {
    documents = [];
    assets = [];
    clear(report);
    error.textContent = '';
    updateSummary();
  });

  const notebookField = el('label', { class: 'field' });
  notebookField.append(el('span', { class: 'field-label' }, '目标笔记本'), notebookSelect);
  const documentsField = el('label', { class: 'field' });
  documentsField.append(
    el('span', { class: 'field-label' }, 'Markdown / HTML 文档（可多选）'),
    documentInput,
  );
  const folderField = el('label', { class: 'field' });
  folderField.append(
    el('span', { class: 'field-label' }, '或选择整个导入文件夹（保留图片相对目录）'),
    folderInput,
  );
  const assetsField = el('label', { class: 'field' });
  assetsField.append(
    el('span', { class: 'field-label' }, '补充选择图片（单文件图片仅保留文件名）'),
    assetInput,
  );
  const imageToggle = el('label', { class: 'import-images-toggle' });
  imageToggle.append(importImages, document.createTextNode(' 导入文档引用的本地图片'));
  const actions = el('div', { class: 'import-actions' });
  actions.append(submit, back, clearSelection);
  form.append(
    documentsField,
    folderField,
    fileList,
    notebookField,
    imageToggle,
    assetsField,
    selectionSummary,
    confirmation,
    actions,
    status,
    error,
  );

  const container = el('div', { class: 'page-container' });
  const heading = el('div', { class: 'page-heading' });
  const headingText = el('div', { class: 'page-heading-text' });
  headingText.append(
    el('h2', {}, '导入笔记'),
    el('p', {}, '支持 Markdown、HTML 批量导入。单次最多 50 个文档、200 张图片，总大小不超过 64MB。'),
  );
  heading.appendChild(headingText);
  container.append(heading, stepper, form, report);

  const shell = createAppShell({
    active: 'import',
    title: '导入笔记',
    subtitle: '选择文档 → 确认选项 → 查看结果',
    mainClass: 'app-main-subtle',
    onNavigate: (path) => navigate(path),
    userMenuItems: sharedUserMenuItems(),
  });
  shell.main.appendChild(container);
  page.appendChild(shell.element);
  root.appendChild(page);
  setStep('select');

  void notebookTree()
    .then(({ notebooks }) => {
      clear(notebookSelect);
      notebookSelect.appendChild(el('option', { value: '' }, '请选择目标笔记本'));
      for (const notebook of notebooks) {
        notebookSelect.appendChild(el('option', { value: notebook.pid }, notebook.title || '未命名笔记本'));
      }
      if (options.notebookPid && notebooks.some((notebook) => notebook.pid === options.notebookPid)) {
        notebookSelect.value = options.notebookPid;
        notebookSelect.disabled = true;
      } else {
        notebookSelect.disabled = notebooks.length === 0;
      }
      if (notebooks.length === 0) error.textContent = '暂无可用笔记本，请先创建笔记本';
      notebooksReady = notebooks.length > 0;
      updateSummary();
    })
    .catch((reason: unknown) => {
      clear(notebookSelect);
      notebookSelect.appendChild(el('option', { value: '' }, '笔记本加载失败'));
      notebookSelect.disabled = true;
      notebooksReady = false;
      error.textContent = errorText(asClientError(reason));
      updateSummary();
    });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    error.textContent = '';
    clear(report);
    if (!notebookSelect.value) {
      error.textContent = '请选择目标笔记本';
      return;
    }
    if (documents.length === 0 || documents.length > 50) {
      error.textContent = '一次须选择 1 到 50 个 Markdown/HTML 文档';
      return;
    }
    if (importImages.checked && assets.length > 200) {
      error.textContent = '一次最多携带 200 个图片资源';
      return;
    }
    // 第一步只做校验与跳转，实际导入在确认步骤执行
    if (step === 'select') {
      setStep('confirm');
      return;
    }
    submit.disabled = true;
    back.disabled = true;
    clearSelection.disabled = true;
    status.textContent = '正在读取文件并导入，请稍候…';
    void importLocalDocuments({
      notebookPid: notebookSelect.value,
      importImages: importImages.checked,
      documents,
      assets,
    }).then((result) => {
      status.textContent = '';
      renderImportReport(report, result);
      setStep('result');
      options.onComplete?.(result);
    }).catch((reason: unknown) => {
      status.textContent = '';
      error.textContent = errorText(asClientError(reason));
    }).finally(() => {
      back.disabled = false;
      clearSelection.disabled = false;
      updateSummary();
    });
  });

  updateSummary();
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function fileSelections(files: FileList | null): ImportFileSelection[] {
  return Array.from(files ?? []).map((file) => ({
    file,
    relativePath: file.webkitRelativePath || file.name,
  }));
}

function uniqueSelections(selections: ImportFileSelection[]): ImportFileSelection[] {
  const seen = new Set<string>();
  return selections.filter((selection) => {
    const key = `${selection.relativePath ?? selection.file.name}\n${selection.file.size}\n${selection.file.lastModified}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function isDocument(file: File): boolean {
  const name = file.name.toLowerCase();
  return DOCUMENT_EXTENSIONS.some((extension) => name.endsWith(extension));
}

function isImage(file: File): boolean {
  if (['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.type)) return true;
  const name = file.name.toLowerCase();
  return IMAGE_EXTENSIONS.some((extension) => name.endsWith(extension));
}

function renderImportReport(container: HTMLElement, result: ImportDocumentsResult): void {
  clear(container);
  container.appendChild(el('h2', {}, '导入结果'));
  const summary = el('p', { class: 'import-result-summary' },
    `成功 ${result.imported.length} 篇，跳过 ${result.skipped.length} 个文档，失败图片 ${result.failed_images.length} 张。`);
  container.appendChild(summary);
  if (result.ignored_local_images > 0) {
    container.appendChild(el('p', { class: 'muted' },
      `未启用图片导入，已保留 ${result.ignored_local_images} 处本地图片原始引用。`));
  }
  if (result.imported.length > 0) {
    const importedList = el('ul', { class: 'imported-note-list' });
    for (const note of result.imported) {
      importedList.appendChild(el('li', {}, `已导入：${note.title || '无标题'}（${note.pid}）`));
    }
    container.appendChild(importedList);
  }
  if (result.skipped.length > 0) {
    container.appendChild(el('h3', {}, '未导入文档'));
    const skippedList = el('ul', { class: 'import-skipped-list' });
    for (const skipped of result.skipped) {
      skippedList.appendChild(el('li', {}, `${skipped.filename}：${skipReason(skipped)}`));
    }
    container.appendChild(skippedList);
  }
  if (result.failed_images.length > 0) {
    container.appendChild(el('h3', {}, `失败图片（${result.failed_images.length}）`));
    const failedList = el('ul', { class: 'import-failed-image-list' });
    for (const failed of result.failed_images) {
      failedList.appendChild(el('li', {}, `${failed.url}：${imageFailureReason(failed)}`));
    }
    container.appendChild(failedList);
  }

  const failureText = failureReportText(result);
  if (failureText) {
    const copyArea = el('textarea', {
      class: 'import-failure-copy', readonly: 'true', 'aria-label': '可复制失败列表',
    });
    copyArea.value = failureText;
    const copyButton = el('button', { type: 'button' }, '复制失败列表');
    const copyStatus = el('span', { class: 'muted', role: 'status' });
    copyButton.addEventListener('click', () => {
      void copyText(failureText, copyArea).then((copied) => {
        copyStatus.textContent = copied ? '已复制' : '已选中失败列表，请按 Ctrl+C 复制';
        if (!copied) copyArea.select();
      });
    });
    container.append(copyArea, copyButton, copyStatus);
  }
}

function failureReportText(result: ImportDocumentsResult): string {
  const lines = [
    ...result.skipped.map((item) => `文档 ${item.filename}：${skipReason(item)}`),
    ...result.failed_images.map((item) => `图片 ${item.url}：${imageFailureReason(item)}`),
  ];
  return lines.join('\n');
}

function skipReason(item: SkippedImportFile): string {
  const messages: Record<string, string> = {
    unsupported_type: '不支持的文件类型',
    invalid_encoding: '不是合法 UTF-8 编码',
    empty_file: '文件内容为空',
    too_large: '文件超过大小限制',
  };
  return messages[item.reason] ?? item.reason;
}

function imageFailureReason(item: FailedImportImage): string {
  const messages: Record<string, string> = {
    file_not_found: '未找到同批图片或路径越出导入目录',
    too_large: '图片超过大小限制',
    file_type_rejected: '图片类型不被允许',
    image_upload_failed: '图片上传失败',
  };
  return messages[item.reason] ?? item.reason;
}

async function copyText(text: string, fallback: HTMLTextAreaElement): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 非安全上下文或权限拒绝时使用选中文本的手动复制方案。
  }
  fallback.focus();
  fallback.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  }
}

function asClientError(reason: unknown): ClientError {
  if (reason && typeof reason === 'object' && 'code' in reason && 'message' in reason) {
    const candidate = reason as { code?: unknown; message?: unknown };
    return {
      code: typeof candidate.code === 'string' ? candidate.code : 'INTERNAL',
      message: typeof candidate.message === 'string' ? candidate.message : '未知错误',
    };
  }
  return { code: 'INTERNAL', message: reason instanceof Error ? reason.message : '未知错误' };
}
