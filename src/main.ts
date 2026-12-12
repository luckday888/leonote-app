// 应用入口：初始化会话、挂载路由、主题防闪烁
// 所有数据经 IPC 获取，本文件不直接触网

import { initRouter } from './router';
import { appInit } from './ipc/session';
import { applyTheme } from './core/theme';

// 全局样式（tokens → base → components → shell → auth → workspace）
import './styles/tokens.css';
import './styles/base.css';
import './styles/components.css';
import './styles/shell.css';
import './styles/auth.css';
import './styles/workspace.css';
import './styles/editor-enhancements.css';
import './styles/settings.css';
import './styles/modules.css';
import './styles/save-dialog.css';
import './styles/prototype-tokens.css';
import './styles/prototype.css';
import './styles/web-editor-layout.css';

// 主题防闪烁：在首帧渲染前根据偏好/系统设置 data-theme
applyTheme();

// 初始化会话：读取服务器地址与登录态，随后挂载路由
async function bootstrap(): Promise<void> {
  try {
    const session = await appInit();
    // 路由需要感知登录态以决定首页（登录页 vs 工作台）
    initRouter(session);
  } catch (err) {
    console.error('应用初始化失败', err);
    // 初始化失败仍挂载路由，由各视图处理未配置态
    initRouter({ logged_in: false, server_url: '', user: null });
  }
}

void bootstrap();