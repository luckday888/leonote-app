// 文件 IPC：pid 协议地址与图片上传

import { call } from './client';
import { pickSavePath } from '../components/save-dialog';

export interface FileMetadata {
  pid: string;
  kind: string;
  original_name: string;
  url: string;
  mime: string;
  size_bytes: number;
  width_px?: number | null;
  height_px?: number | null;
  note_pid?: string | null;
}

export function fileUrl(pid: string): Promise<string> {
  return call<string>('file_url', { req: { pid } });
}

export async function uploadAttachment(file: File, notePid: string): Promise<FileMetadata> {
  const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
  return call<FileMetadata>('upload_attachment', {
    req: { file_name: file.name, mime: file.type, bytes, note_pid: notePid },
  });
}

export async function uploadAvatar(file: File): Promise<FileMetadata> {
  const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
  return call<FileMetadata>('upload_avatar', {
    req: { file_name: file.name, mime: file.type, bytes },
  });
}

export async function downloadFile(pid: string, suggestedName: string): Promise<{ bytes: number; destination: string } | null> {
  const destination = await pickSavePath({
    title: '下载文件',
    fileName: suggestedName,
    filter: '附件',
  });
  if (!destination) return null;
  return call('download_file', { req: { pid, destination } });
}

export async function uploadImage(file: File, notePid?: string): Promise<FileMetadata> {
  const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
  return call<FileMetadata>('upload_image', {
    req: {
      file_name: file.name,
      mime: file.type,
      bytes,
      note_pid: notePid ?? null,
    },
  });
}
