// 主题管理：亮/暗/跟随系统，首屏防闪烁
// 主题来源优先用户偏好，未登录时回退系统偏好

import { storageGet, storageSet } from './storage';

const THEME_KEY = 'leonote.ui.theme';

/** 应用主题：light / dark / system */
export type Theme = 'light' | 'dark' | 'system';

/** 监听器句柄（避免重复注册） */
let mediaQuery: MediaQueryList | null = null;
let mediaListener: ((e: MediaQueryListEvent) => void) | null = null;

/** 设置 <html data-theme> 为实际生效的亮/暗值（system 时读取系统） */
export function applyTheme(theme?: Theme): void {
  const t = theme ?? getStoredTheme();
  const effective = t === 'system' ? systemTheme() : t;
  document.documentElement.setAttribute('data-theme', effective);
  watchSystemTheme(t);
}

/** 读取本地存储的主题偏好，默认 system */
export function getStoredTheme(): Theme {
  const v = storageGet(THEME_KEY);
  return v === 'light' || v === 'dark' || v === 'system' ? v : 'system';
}

/** 持久化主题偏好并立即应用 */
export function setTheme(theme: Theme): void {
  storageSet(THEME_KEY, theme);
  applyTheme(theme);
}

/** 系统当前是深色还是浅色 */
export function systemTheme(): 'light' | 'dark' {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/** 主题为 system 时跟随系统变化实时切换；否则解除监听 */
function watchSystemTheme(theme: Theme): void {
  if (theme !== 'system') {
    if (mediaQuery && mediaListener) {
      mediaQuery.removeEventListener('change', mediaListener);
    }
    mediaQuery = null;
    mediaListener = null;
    return;
  }

  if (!mediaQuery) {
    mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    mediaListener = (e: MediaQueryListEvent) => {
      // 用户偏好仍为 system 时才跟随系统实时切换
      if (getStoredTheme() === 'system') {
        document.documentElement.setAttribute('data-theme', e.matches ? 'dark' : 'light');
      }
    };
    mediaQuery.addEventListener('change', mediaListener);
  }
}
