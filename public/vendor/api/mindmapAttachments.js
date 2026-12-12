// 桌面思维导图附件桥：由 MindmapEditor 注入 Tauri IPC，避免 Web 模块直接触网。
export async function uploadAttachment(file) {
  if (typeof window.__leonoteMindmapUpload !== 'function') {
    throw new Error('桌面附件上传通道未初始化');
  }
  return window.__leonoteMindmapUpload(file);
}

export async function downloadExport(dataUrl, fileName) {
  if (typeof window.__leonoteMindmapExport !== 'function') {
    throw new Error('桌面导图导出通道未初始化');
  }
  return window.__leonoteMindmapExport(dataUrl, fileName);
}

export function openExternal(url) {
  if (typeof window.__leonoteMindmapOpenExternal !== 'function') {
    throw new Error('桌面外链打开通道未初始化');
  }
  return window.__leonoteMindmapOpenExternal(url);
}

export function downloadAttachment(url, name) {
  if (typeof window.__leonoteMindmapDownload !== 'function') {
    throw new Error('桌面附件下载通道未初始化');
  }
  return window.__leonoteMindmapDownload(url, name);
}
