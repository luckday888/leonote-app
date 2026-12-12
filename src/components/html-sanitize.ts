// 笔记 HTML 统一净化：保留桌面文件协议，其他 URI 与标签规则沿用 DOMPurify 默认值

export interface NotePurify {
  sanitize(content: string, config: { ALLOWED_URI_REGEXP: RegExp }): string;
}

// 与 DOMPurify 默认规则一致，仅增加 leonote-file 协议；文件层仍只接受 PID 和缓存目录。
const NOTE_URI_REGEXP = /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|leonote-file):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i;

export function sanitizeNoteHtml(purify: NotePurify, html: string): string {
  return purify.sanitize(html, { ALLOWED_URI_REGEXP: NOTE_URI_REGEXP });
}
