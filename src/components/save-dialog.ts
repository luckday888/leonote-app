// 保存路径选择：打开居中的 GTK 系统级文件保存对话框。

import { desktopSaveFile } from '../ipc/desktop';

export interface SaveLocation {
  directory: string;
  suggestions: string[];
}

export interface SavePathRequest {
  title?: string;
  /** 默认文件名，含扩展名。 */
  fileName: string;
  /** 文件类型说明，仅用于展示。 */
  filter?: string;
}

/** 打开系统保存对话框；用户取消返回 null。 */
export async function pickSavePath(request: SavePathRequest): Promise<string | null> {
  return desktopSaveFile({
    title: request.title ?? '保存文件',
    fileName: sanitizeFileName(request.fileName),
    filter: request.filter,
  });
}

/** 清理文件名中的路径分隔符与控制字符。 */
export function sanitizeFileName(value: string): string {
  const cleaned = value.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  return cleaned.slice(0, 180) || '未命名文件';
}
