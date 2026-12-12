// 本地文档导入 IPC：File 字节经数组跨 IPC，绝对本机路径不进入请求或上传表单

import { call } from './client';

export interface ImportFileSelection {
  file: File;
  /** 可选逻辑相对路径；文件夹选择默认使用 webkitRelativePath 保留文档与图片的相对关系。 */
  relativePath?: string;
}

export interface ImportedNote {
  pid: string;
  title: string;
}

export type ImportSkipReason = 'unsupported_type' | 'invalid_encoding' | 'empty_file' | 'too_large';
export type ImportImageFailureReason = 'file_not_found' | 'too_large' | 'file_type_rejected' | 'image_upload_failed';

export interface SkippedImportFile {
  filename: string;
  reason: ImportSkipReason | string;
}

export interface FailedImportImage {
  url: string;
  reason: ImportImageFailureReason | string;
}

export interface ImportDocumentsResult {
  imported: ImportedNote[];
  skipped: SkippedImportFile[];
  ignored_local_images: number;
  failed_images: FailedImportImage[];
}

interface ImportDocumentPayload {
  file_name: string;
  relative_path: string;
  bytes: number[];
}

interface ImportAssetPayload extends ImportDocumentPayload {
  mime: string;
}

/**
 * 上传所选 Markdown/HTML 与同批图片。
 * File 对象来自原生 DOM 文件/目录选择器；只发送文件名、webkitRelativePath 和字节，
 * 不发送也不让 Rust 读取绝对路径。相对路径由 Rust 再次拒绝盘符、绝对路径和 .. 段。
 */
export async function importLocalDocuments(input: {
  notebookPid: string;
  importImages: boolean;
  documents: ImportFileSelection[];
  assets?: ImportFileSelection[];
}): Promise<ImportDocumentsResult> {
  const files = await Promise.all(input.documents.map((selection) => documentPayload(selection)));
  const assets = input.importImages
    ? await Promise.all((input.assets ?? []).map((selection) => assetPayload(selection)))
    : [];
  return call<ImportDocumentsResult>('import_documents', {
    req: {
      notebook_pid: input.notebookPid,
      import_images: input.importImages,
      files,
      assets,
    },
  });
}

async function documentPayload(selection: ImportFileSelection): Promise<ImportDocumentPayload> {
  return {
    file_name: selection.file.name,
    relative_path: selectionPath(selection),
    bytes: await fileBytes(selection.file),
  };
}

async function assetPayload(selection: ImportFileSelection): Promise<ImportAssetPayload> {
  return {
    ...(await documentPayload(selection)),
    mime: selection.file.type || 'application/octet-stream',
  };
}

async function fileBytes(file: File): Promise<number[]> {
  return Array.from(new Uint8Array(await file.arrayBuffer()));
}

function selectionPath(selection: ImportFileSelection): string {
  return (selection.relativePath || selection.file.webkitRelativePath || selection.file.name)
    .replace(/\\/g, '/')
    .replace(/^\.\//, '');
}
