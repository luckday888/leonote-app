// 本机设备标识：登录时随请求下发，服务端据此把同一台设备的登录归为一条记录。
// 设备 ID 一旦生成即持久化，保证同一台设备反复登录不会产生多条设备信息。

import { storageGet, storageSet } from './storage';

const DEVICE_ID_KEY = 'leonote.device.id';

/** 生成随机十六进制串，作为设备 ID 的来源 */
function randomHex(length: number): string {
  const bytes = new Uint8Array(Math.ceil(length / 2));
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, length);
}

/**
 * 获取本机设备 ID；首次调用时生成并持久化。
 * 存储不可用时退化为进程内临时 ID，保证登录仍可继续。
 */
let volatileDeviceId: string | null = null;

export function deviceId(): string {
  const stored = storageGet(DEVICE_ID_KEY);
  if (stored) return stored;
  if (volatileDeviceId) return volatileDeviceId;
  const generated = randomHex(32);
  storageSet(DEVICE_ID_KEY, generated);
  // 写入失败（隐私模式等）时退化为进程内 ID，至少本次会话内保持稳定。
  if (!storageGet(DEVICE_ID_KEY)) volatileDeviceId = generated;
  return generated;
}
