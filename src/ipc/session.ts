// 会话相关 IPC 封装：app_init / configure_server
import { call } from './client';

/** 用户最简资料 */
export interface UserBrief {
  pid: string;
  username: string;
  email: string;
  is_admin: boolean;
}

/** 会话状态（不含任何令牌） */
export interface SessionInfo {
  logged_in: boolean;
  server_url: string;
  user: UserBrief | null;
}

/** 应用初始化：读取服务器地址与登录态 */
export function appInit(): Promise<SessionInfo> {
  return call<SessionInfo>('app_init');
}

/** 配置服务器地址 */
export function configureServer(base_url: string, confirm_clear = false): Promise<SessionInfo> {
  return call<SessionInfo>('configure_server', { req: { base_url, confirm_clear } });
}