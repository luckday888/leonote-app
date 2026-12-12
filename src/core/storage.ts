// 本地偏好存储安全封装：WebView 禁用或拒绝存储时回退默认值，不影响业务界面。

/** 读取字符串；存储不可用或读取被拒绝时返回 null。 */
export function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** 写入字符串；存储不可用、配额不足或写入被拒绝时忽略。 */
export function storageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 本地偏好不能持久化时仍保持当前页面内生效。
  }
}
