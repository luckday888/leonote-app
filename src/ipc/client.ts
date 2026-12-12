// IPC 客户端：唯一调用 Tauri invoke 的模块
// 封装错误解包、错误码统一；其余模块一律经此获取数据，禁止直接 invoke
import { invoke } from '@tauri-apps/api/core';

/** IPC 统一错误结构（对应 Rust 侧 SerializableError） */
export interface ClientError {
  code: string;
  message: string;
  fields?: Record<string, string>;
  retry_after?: number;
}

/** 解析 invoke 抛出的错误为 ClientError；未知结构回退为内部错误 */
function parseError(err: unknown): ClientError {
  if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
    const e = err as { code?: unknown; message?: unknown; fields?: unknown; retry_after?: unknown };
    return {
      code: typeof e.code === 'string' ? e.code : 'INTERNAL',
      message: typeof e.message === 'string' ? e.message : '未知错误',
      fields: e.fields as Record<string, string> | undefined,
      retry_after: typeof e.retry_after === 'number' ? e.retry_after : undefined,
    };
  }
  return { code: 'INTERNAL', message: '未知错误' };
}

/** 调用 IPC 命令并解包；成功返回数据，失败抛出 ClientError */
export async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    throw parseError(err);
  }
}