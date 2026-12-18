// 认证相关 IPC 封装：登录/注册/登出/找回/重置密码/验证码/TOTP/服务器配置
import { call } from './client';
import type { SessionInfo, UserBrief } from './session';

export type { SessionInfo, UserBrief };

/** 登录参数（登录标识支持邮箱或用户名） */
export interface LoginParams {
  email: string;
  password: string;
  captcha_id?: string;
  captcha_code?: string;
  totp_code?: string;
  recovery_code?: string;
  device_id?: string;
  confirm_clear?: boolean;
}

/** 注册参数 */
export interface RegisterParams {
  email: string;
  username: string;
  password: string;
  confirm_clear?: boolean;
  /** 本机稳定设备 ID；同一台设备注册登录始终复用 */
  device_id?: string;
}

/** 验证码数据 */
export interface CaptchaData {
  captcha_id: string;
  image_base64: string;
}

/** TOTP 状态 */
export interface TotpStatus {
  enabled: boolean;
  configured: boolean;
  recovery_remaining: number;
}

/** TOTP 启用结果（密钥与 otpauth URI） */
export interface TotpEnableResult {
  secret: string;
  otpauth_uri: string;
}

/** TOTP 确认结果（恢复码仅本次返回） */
export interface TotpConfirmResult {
  enabled: boolean;
  recovery_codes: string[];
  relogin_required: boolean;
}

/** 登录 */
export function login(params: LoginParams): Promise<SessionInfo> {
  return call<SessionInfo>('login', { req: params });
}

/** 注册 */
export function register(params: RegisterParams): Promise<SessionInfo> {
  return call<SessionInfo>('register', { req: params });
}

/** 登出 */
export function logout(): Promise<SessionInfo> {
  return call<SessionInfo>('logout');
}

/** 找回密码（统一成功文案，不泄露账号是否存在） */
export function forgotPassword(email: string): Promise<void> {
  return call<void>('forgot_password', { req: { email } });
}

/** 重置密码（找回密码第二步） */
export function resetPassword(token: string, password: string): Promise<void> {
  return call<void>('reset_password', { req: { token, password } });
}

/** 获取图形验证码 */
export function getCaptcha(): Promise<CaptchaData> {
  return call<CaptchaData>('get_captcha');
}

/** 检查服务器连通性（/readyz） */
export function checkServer(): Promise<boolean> {
  return call<boolean>('check_server');
}

/** TOTP 探测：登录前按账号探测是否需要动态码 */
export function totpProbe(email: string): Promise<boolean> {
  return call<boolean>('totp_probe', { req: { email } });
}

/** 查询当前用户 TOTP 状态 */
export function totpStatus(): Promise<TotpStatus> {
  return call<TotpStatus>('totp_status');
}

/** 启用 TOTP：生成待确认密钥与 otpauth URI */
export function totpEnable(): Promise<TotpEnableResult> {
  return call<TotpEnableResult>('totp_enable');
}

/** 确认 TOTP：录入动态码，一次性返回恢复码 */
export function totpConfirm(totp_code: string): Promise<TotpConfirmResult> {
  return call<TotpConfirmResult>('totp_confirm', { req: { totp_code } });
}

/** 禁用 TOTP：密码或动态码二选一 */
export function totpDisable(opts: { password?: string; totp_code?: string }): Promise<unknown> {
  return call<unknown>('totp_disable', { req: opts });
}