// 主题偏好同步：把切换后的主题写入服务端偏好，避免回笔记页时被旧偏好覆盖
// 偏好保存是本地事务 + 后台同步，离线也不阻塞 UI

import { preferencesGet, preferencesSave } from '../ipc/preferences';
import type { Theme } from './theme';

/** 读取完整偏好后仅改 theme 字段保存；失败静默（下次切主题会重试同步） */
export function saveThemePreference(theme: Theme): void {
  void preferencesGet()
    .then((prefs) => preferencesSave({ ...prefs, theme }))
    .catch(() => {});
}
