// 富文本工具定义：与 Web 端 richtext-toolbar.js 及服务端偏好白名单保持一致

export const RICHTEXT_TOOL_SEPARATOR = '|';

export const DEFAULT_RICHTEXT_TOOLBAR_ITEMS: readonly string[] = [
  'undo', 'redo', '|',
  'blocks', 'fontfamily', 'fontsize',
  'bold', 'italic', 'underline', 'strikethrough', 'superscript', 'subscript',
  'forecolor', 'backcolor', 'removeformat',
  'lealign',
  'bullist', 'numlist', 'outdent', 'indent',
  'lequote', 'lecode', 'hr',
  'link', 'unlink', 'leimage', 'leattachment', 'table',
  'searchreplace', 'charmap', 'insertdatetime', 'nonbreaking',
  'visualblocks', 'preview', 'fullscreen', 'help',
];

export const RICHTEXT_TOOL_NAMES: readonly string[] = DEFAULT_RICHTEXT_TOOLBAR_ITEMS
  .filter((item) => item !== RICHTEXT_TOOL_SEPARATOR);

const TOOL_NAMES = new Set(RICHTEXT_TOOL_NAMES);

/** 归一化用户工具清单；null/undefined 回退默认，空数组表示用户主动清空 */
export function normalizeRichToolbarItems(items?: readonly string[] | null): string[] {
  if (!items) return [...DEFAULT_RICHTEXT_TOOLBAR_ITEMS];
  return items.filter((item) => item === RICHTEXT_TOOL_SEPARATOR || TOOL_NAMES.has(item));
}

/** 生成 TinyMCE 工具串，折叠连续分隔符并去掉首尾空分组 */
export function buildRichToolbarString(items?: readonly string[] | null): string {
  const output: string[] = [];
  for (const item of normalizeRichToolbarItems(items)) {
    if (item === RICHTEXT_TOOL_SEPARATOR) {
      if (output.length > 0 && output[output.length - 1] !== RICHTEXT_TOOL_SEPARATOR) output.push(item);
    } else {
      output.push(item);
    }
  }
  while (output[output.length - 1] === RICHTEXT_TOOL_SEPARATOR) output.pop();
  return output.join(' ');
}

export function clampRichToolbarIconSize(value?: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 12;
  return Math.min(24, Math.max(8, Math.round(parsed)));
}
