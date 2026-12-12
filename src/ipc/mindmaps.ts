// 思维导图 IPC：本地优先命令与实时附件命令的类型化薄封装

import { call } from './client';
import { pickSavePath } from '../components/save-dialog';

export interface MindmapNode {
  data: {
    text: string;
    [key: string]: unknown;
  };
  children?: MindmapNode[];
  [key: string]: unknown;
}

export interface MindmapData {
  root: MindmapNode;
  layout?: string;
  theme?: {
    template?: string;
    config?: Record<string, unknown>;
    [key: string]: unknown;
  };
  view?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface MindmapFolder {
  pid: string;
  parent_pid: string | null;
  owner_pid: string;
  title: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
}

export interface MindmapFolderTree {
  folders: MindmapFolder[];
}

export interface Mindmap {
  pid: string;
  folder_pid: string | null;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface MindmapList {
  mindmaps: Mindmap[];
}

export interface MindmapDetail {
  pid: string;
  folder_pid: string | null;
  title: string;
  data: MindmapData;
  thumbnail: string;
  created_at: string;
  updated_at: string;
}

export interface MindmapAttachment {
  pid: string;
  name: string;
  size: number;
  mime: string;
  url: string;
}

/** 导图运行期配置；服务端实时读站点设置下发。 */
export interface MindmapClientConfig {
  /** 导入文件前端预检上限（字节）；<=0 表示不限制。 */
  import_file_max_bytes: number;
  /** 画布撤销历史栈深度；<=0 表示用库默认值。 */
  max_history_count: number;
  /** 单导图 data 上限（字节）；<=0 表示不限制。 */
  data_max_bytes: number;
}

export interface SaveMindmapInput {
  pid: string;
  title: string;
  folderPid?: string;
  data: string;
  thumbnail?: string;
}

export function defaultMindmapData(): MindmapData {
  return {
    root: { data: { text: '中心主题' }, children: [] },
    layout: 'logicalStructure',
    theme: { template: 'default', config: {} },
  };
}

export function mindmapFolderTree(): Promise<MindmapFolderTree> {
  return call<MindmapFolderTree>('mindmap_folder_tree');
}

export function mindmapFolderGet(pid: string): Promise<MindmapFolder> {
  return call<MindmapFolder>('mindmap_folder_get', { req: { pid } });
}

export function mindmapFolderCreate(
  title: string,
  parentPid?: string,
  sortOrder = 0,
): Promise<MindmapFolder> {
  return call<MindmapFolder>('mindmap_folder_create', {
    req: { title, parent_pid: parentPid ?? null, sort_order: sortOrder },
  });
}

export function mindmapFolderUpdate(
  pid: string,
  input: { title?: string; sortOrder?: number },
): Promise<MindmapFolder> {
  return call<MindmapFolder>('mindmap_folder_update', {
    req: { pid, title: input.title ?? null, sort_order: input.sortOrder ?? null },
  });
}

export function mindmapFolderMove(pid: string, parentPid?: string): Promise<MindmapFolder> {
  return call<MindmapFolder>('mindmap_folder_move', {
    req: { pid, parent_pid: parentPid ?? null },
  });
}

export function mindmapFolderDelete(pid: string): Promise<{ deleted: boolean }> {
  return call<{ deleted: boolean }>('mindmap_folder_delete', { req: { pid } });
}

/** 复制导图文件夹子树；targetPid 缺省表示复制到顶级。 */
export function mindmapFolderCopy(pid: string, targetPid?: string): Promise<MindmapFolder> {
  return call<MindmapFolder>('mindmap_folder_copy', {
    req: { pid, target_pid: targetPid ?? null },
  });
}

/** folderPid 缺省为全部，空串为仅未分类，普通 pid 默认包含全部子孙文件夹。 */
export function mindmapsList(folderPid?: string, includeSub = true): Promise<MindmapList> {
  return call<MindmapList>('mindmaps_list', {
    req: { folder_pid: folderPid ?? null, include_sub: includeSub },
  });
}

export function mindmapCreate(input: {
  title: string;
  folderPid?: string;
  data?: string;
  thumbnail?: string;
}): Promise<MindmapDetail> {
  return call<MindmapDetail>('mindmap_create', {
    req: {
      title: input.title,
      folder_pid: input.folderPid ?? null,
      data: input.data ?? JSON.stringify(defaultMindmapData()),
      thumbnail: input.thumbnail ?? '',
    },
  });
}

export function mindmapGet(pid: string): Promise<MindmapDetail> {
  return call<MindmapDetail>('mindmap_get', { req: { pid } });
}

/** 导图运行期配置；服务端实时读站点设置，取不到时由编辑器回落到库默认值。 */
export function mindmapClientConfig(): Promise<MindmapClientConfig> {
  return call<MindmapClientConfig>('mindmap_client_config');
}

export function mindmapSave(input: SaveMindmapInput): Promise<MindmapDetail> {
  return call<MindmapDetail>('mindmap_save', {
    req: {
      pid: input.pid,
      title: input.title,
      folder_pid: input.folderPid ?? null,
      data: input.data,
      thumbnail: input.thumbnail ?? '',
    },
  });
}

export function mindmapDelete(pid: string): Promise<{ deleted: boolean }> {
  return call<{ deleted: boolean }>('mindmap_delete', { req: { pid } });
}

/** 实时 multipart 上传；该命令不进入同步队列，离线时会直接失败。 */
export async function mindmapAttachmentUpload(file: File): Promise<MindmapAttachment> {
  const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
  return call<MindmapAttachment>('mindmap_attachment_upload', {
    req: { file_name: file.name, mime: file.type, bytes },
  });
}

export async function mindmapAttachmentDownload(
  pid: string,
  suggestedName: string,
): Promise<{ bytes: number; destination: string } | null> {
  const destination = await pickSavePath({
    title: '下载导图附件',
    fileName: suggestedName,
    filter: '附件',
  });
  if (!destination) return null;
  return call<{ bytes: number; destination: string }>('mindmap_attachment_download', {
    req: { pid, destination },
  });
}

export async function mindmapExportWrite(
  dataUrl: string,
  suggestedName: string,
): Promise<{ bytes: number; destination: string } | null> {
  const destination = await pickSavePath({
    title: '导出思维导图',
    fileName: suggestedName,
    filter: suggestedName.split('.').pop()?.toUpperCase() ?? '文件',
  });
  if (!destination) return null;
  return call<{ bytes: number; destination: string }>('mindmap_export_write', {
    req: { destination, data_url: dataUrl },
  });
}

/** 将前端打包好的 ZIP 字节流写入用户选择的绝对路径 */
export async function mindmapExportWriteZip(
  bytes: Uint8Array,
  suggestedName: string,
): Promise<{ bytes: number; destination: string } | null> {
  const destination = await pickSavePath({
    title: '批量导出思维导图',
    fileName: suggestedName,
    filter: 'ZIP',
  });
  if (!destination) return null;
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return call<{ bytes: number; destination: string }>('mindmap_export_write_zip', {
    req: { destination, data_base64: btoa(binary) },
  });
}
