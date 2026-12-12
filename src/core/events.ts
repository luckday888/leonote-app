// Tauri 事件统一订阅入口：typed payload、同步退订、异步注册竞态收口

import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { SyncChangeEvent, SyncConflictEvent, SyncStatus } from '../ipc/sync';

export const SYNC_EVENTS = {
  status: 'sync://status',
  event: 'sync://event',
  conflict: 'sync://conflict',
} as const;

export interface TauriEventPayloads {
  'sync://status': SyncStatus;
  'sync://event': SyncChangeEvent;
  'sync://conflict': SyncConflictEvent;
}

export type TauriEventName = keyof TauriEventPayloads;
export type Unsubscribe = () => void;
export type EventErrorHandler = (error: unknown) => void;

/**
 * 订阅 Tauri 事件并立即返回退订函数。
 * 若 destroy 发生在 listen 异步完成前，注册完成后会立即退订，不泄漏监听。
 */
export function subscribeTauriEvent<K extends TauriEventName>(
  eventName: K,
  handler: (payload: TauriEventPayloads[K]) => void,
  onError?: EventErrorHandler,
): Unsubscribe {
  let active = true;
  let unlisten: UnlistenFn | undefined;

  void listen<TauriEventPayloads[K]>(eventName, (event) => {
    if (active) handler(event.payload);
  }).then((dispose) => {
    if (active) {
      unlisten = dispose;
    } else {
      dispose();
    }
  }).catch((error: unknown) => {
    if (active) onError?.(error);
  });

  return () => {
    if (!active) return;
    active = false;
    unlisten?.();
    unlisten = undefined;
  };
}

export function onSyncStatus(
  handler: (payload: SyncStatus) => void,
  onError?: EventErrorHandler,
): Unsubscribe {
  return subscribeTauriEvent(SYNC_EVENTS.status, handler, onError);
}

export function onSyncEvent(
  handler: (payload: SyncChangeEvent) => void,
  onError?: EventErrorHandler,
): Unsubscribe {
  return subscribeTauriEvent(SYNC_EVENTS.event, handler, onError);
}

export function onSyncConflict(
  handler: (payload: SyncConflictEvent) => void,
  onError?: EventErrorHandler,
): Unsubscribe {
  return subscribeTauriEvent(SYNC_EVENTS.conflict, handler, onError);
}
