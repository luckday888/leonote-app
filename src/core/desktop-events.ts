// 桌面外壳事件订阅：统一处理异步 listen 与销毁竞态

import { listen, type UnlistenFn } from '@tauri-apps/api/event';

export type DesktopEventName = 'app://new-note' | 'app://sync-now' | 'app://shortcut' | 'app://deep-link' | 'app://notify';

/** app://notify 轻提示载荷：kind 取 success / info / warning / error */
export interface NotifyPayload {
  kind: 'success' | 'info' | 'warning' | 'error';
  title: string;
  body: string;
}

export function onDesktopEvent(
  name: DesktopEventName,
  handler: (payload: unknown) => void,
  onError?: (error: unknown) => void,
): () => void {
  let active = true;
  let unlisten: UnlistenFn | undefined;
  void listen(name, (event) => {
    if (active) handler(event.payload);
  }).then((dispose) => {
    if (active) unlisten = dispose;
    else dispose();
  }).catch((error: unknown) => {
    if (active) onError?.(error);
  });
  return () => {
    active = false;
    unlisten?.();
  };
}
