// IPC 命令注册与参数校验（不写业务逻辑）
// 业务逻辑在 api/auth/db 模块；本文件只做 DTO 定义、参数校验与错误码映射
// 每个命令显式声明入参/出参 DTO，令牌绝不出现在任何返回值中

use serde::{Deserialize, Serialize};
use tauri::{Manager, State};

use crate::error::{ClientError, SerializableError};
use crate::state::AppState;

pub mod account;
pub mod admin;
pub mod desktop;
pub mod export;
pub mod files;
pub mod history;
pub mod import;
pub mod mindmaps;
pub mod notebooks;
pub mod notes;
pub mod preferences;
pub mod search;
pub mod shares;
pub mod share_view;
pub mod sync;
pub mod tags;
pub mod todos;
pub mod trash;

/// 会话状态 DTO（暴露给前端的最小会话信息，绝不含令牌）
#[derive(Debug, Clone, Serialize)]
pub struct SessionInfo {
    pub logged_in: bool,
    pub server_url: String,
    pub user: Option<UserBrief>,
}

/// 用户最简资料（前端展示用）
#[derive(Debug, Clone, Serialize)]
pub struct UserBrief {
    pub pid: String,
    pub username: String,
    pub email: String,
    pub is_admin: bool,
}

/// 服务器配置请求 DTO
#[derive(Debug, Clone, Deserialize)]
pub struct ConfigureServerRequest {
    pub base_url: String,
    /// 地址变化会清空旧服务器数据，必须由用户二次确认
    #[serde(default)]
    pub confirm_clear: bool,
}

/// 登录请求 DTO
#[derive(Debug, Clone, Deserialize)]
pub struct LoginRequest {
    /// 登录标识：邮箱或用户名
    pub email: String,
    pub password: String,
    #[serde(default)]
    pub captcha_id: Option<String>,
    #[serde(default)]
    pub captcha_code: Option<String>,
    /// 6 位 TOTP 动态码（与 recovery_code 二选一）
    #[serde(default)]
    pub totp_code: Option<String>,
    /// 一次性恢复码（与 totp_code 二选一）
    #[serde(default)]
    pub recovery_code: Option<String>,
    /// 客户端稳定设备标识（缺省由服务端生成）
    #[serde(default)]
    pub device_id: Option<String>,
    /// 登录到不同账号时，确认清除原账号本地数据
    #[serde(default)]
    pub confirm_clear: bool,
}

/// 注册请求 DTO
#[derive(Debug, Clone, Deserialize)]
pub struct RegisterRequest {
    pub email: String,
    pub username: String,
    pub password: String,
    #[serde(default)]
    pub confirm_clear: bool,
    /// 本机稳定设备 ID；同一台设备注册登录始终复用
    #[serde(default)]
    pub device_id: Option<String>,
}

/// 找回密码请求 DTO
#[derive(Debug, Clone, Deserialize)]
pub struct ForgotPasswordRequest {
    pub email: String,
}

/// 重置密码请求 DTO（找回密码第二步：携带邮件里的 token 与新密码）
#[derive(Debug, Clone, Deserialize)]
pub struct ResetPasswordRequest {
    pub token: String,
    pub password: String,
}

/// 登录响应中服务端返回的用户资料
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AuthUser {
    pub pid: String,
    pub email: String,
    pub username: String,
    #[serde(default)]
    pub is_admin: bool,
    #[serde(default)]
    pub email_verified: bool,
}

/// 服务端登录/注册响应结构：{ data: { access_token, refresh_token, expires_in, user } }
/// refresh_token 在 TOTP 受限态为空字符串（totp_required=true，需先绑定 2FA）
#[derive(Debug, Clone, Deserialize)]
pub struct AuthResponse {
    pub access_token: String,
    #[serde(default)]
    pub refresh_token: String,
    #[serde(default)]
    pub expires_in: i64,
    #[serde(default)]
    pub token_type: String,
    #[serde(default)]
    pub device_id: Option<String>,
    #[serde(default)]
    pub totp_required: bool,
    #[serde(default)]
    pub user: Option<AuthUser>,
}

/// TOTP 探测请求 DTO（登录前按账号探测是否需要动态码）
#[derive(Debug, Clone, Deserialize)]
pub struct TotpProbeRequest {
    pub email: String,
}

/// TOTP 确认请求 DTO
#[derive(Debug, Clone, Deserialize)]
pub struct TotpConfirmRequest {
    pub totp_code: String,
}

/// TOTP 禁用请求 DTO（密码或动态码二选一）
#[derive(Debug, Clone, Deserialize)]
pub struct TotpDisableRequest {
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub totp_code: Option<String>,
}

/// 验证码 DTO：图片 base64 与 captcha_id
#[derive(Debug, Clone, Serialize)]
pub struct CaptchaData {
    pub captcha_id: String,
    /// PNG 字节的 base64 编码（data URI 前缀由前端拼接）
    pub image_base64: String,
}

/// TOTP 状态 DTO（来自 GET /me/totp/status）
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct TotpStatus {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub configured: bool,
    #[serde(default)]
    pub recovery_remaining: i64,
}

/// TOTP 启用响应（POST /me/totp/enable）：密钥与 otpauth URI
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct TotpEnableResult {
    pub secret: String,
    pub otpauth_uri: String,
}

/// TOTP 确认响应（POST /me/totp/confirm）：恢复码仅本次返回
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct TotpConfirmResult {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub recovery_codes: Vec<String>,
    #[serde(default)]
    pub relogin_required: bool,
}

// ---------------------------------------------------------------------------
// 基础命令
// ---------------------------------------------------------------------------

/// 应用初始化：返回当前会话状态（服务器地址 + keyring 恢复的登录态）
#[tauri::command]
pub async fn app_init(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<SessionInfo, SerializableError> {
    let config = crate::config::load(&app);
    let server_url = config.server.map(|s| s.base_url).unwrap_or_default();

    // 尝试从 keyring 恢复会话；成功后调 /me 取用户资料（重启免登录后左上角正常显示用户名）
    let mut logged_in = false;
    let mut user: Option<UserBrief> = None;
    if !server_url.is_empty() && state.auth.restore().await.unwrap_or(false) {
        logged_in = true;
        // /me 失败（令牌已失效/网络不通）不阻断启动，用户资料后续登录时再填
        if let Ok(me) = state.api.get::<MeProfile>("/me").await {
            let profile = AuthUser {
                pid: me.pid.clone(),
                username: me.username.clone(),
                email: me.email.clone(),
                is_admin: me.is_admin,
                email_verified: false,
            };
            if local_account_differs(&state, &me.pid)? {
                // 本地优先：不自动清库；只登出并要求用户重新登录。
                // 原账号本地数据原样保留，等用户明确切换账号时再处理。
                state.auth.logout().await.map_err(err_to_serializable)?;
                logged_in = false;
                user = None;
            } else {
                initialize_local_account(&state, &profile).await?;
                user = Some(UserBrief {
                    pid: me.pid,
                    username: me.username,
                    email: me.email,
                    is_admin: me.is_admin,
                });
            }
        } else {
            // 网络暂时不可用时沿用上次成功登录的本地资料，避免管理员被降级为未知用户。
            user = cached_user_brief(&state)?;
        }
    }

    Ok(SessionInfo {
        logged_in,
        server_url,
        user,
    })
}

/// /me 端点返回的用户资料（仅取恢复会话所需的字段，其余忽略）
#[derive(Debug, Clone, Deserialize)]
struct MeProfile {
    pid: String,
    username: String,
    email: String,
    #[serde(default)]
    is_admin: bool,
}

/// 配置服务器地址：写入本地配置并更新 API 客户端基址
/// 纯本地写入，连通性校验由 check_server 独立执行（向导中分步调用）
#[tauri::command]
pub async fn configure_server(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    req: ConfigureServerRequest,
) -> Result<SessionInfo, SerializableError> {
    let base_url = validate_server_url(&req.base_url).map_err(|e| e.to_serializable())?;

    let mut config = crate::config::load(&app);
    let previous = config.server.as_ref().map(|server| server.base_url.clone());
    if previous.as_deref() != Some(base_url.as_str()) && previous.is_some() && !req.confirm_clear {
        return Err(SerializableError::new(
            "SERVER_CHANGE_CONFIRM_REQUIRED",
            "更换服务器会先把当前本地数据备份到 backups/ 再重置工作库，请再次确认",
        ));
    }
    if previous.as_deref() != Some(base_url.as_str()) && previous.is_some() {
        state.auth.logout().await.map_err(err_to_serializable)?;
        clear_local_account(&app, &state).await?;
    }
    config.server = Some(crate::config::ServerConfig {
        base_url: base_url.clone(),
    });
    crate::config::save(&app, &config).map_err(|e| e.to_serializable())?;

    // 更新 API 客户端与认证管理器的服务器地址
    state.api.set_base_url(&base_url).await;
    state.auth.set_server_host(crate::state::host_of(&base_url)).await;

    Ok(SessionInfo {
        logged_in: false,
        server_url: base_url,
        user: None,
    })
}

// ---------------------------------------------------------------------------
// 服务器连通性检查
// ---------------------------------------------------------------------------
/// 检查服务器连通性：调 /readyz，成功返回服务器可达
#[tauri::command]
pub async fn check_server(state: State<'_, AppState>) -> Result<bool, SerializableError> {
    state
        .api
        .readyz()
        .await
        .map(|_| true)
        .map_err(|e| e.to_serializable())
}

// ---------------------------------------------------------------------------
// 认证命令
// ---------------------------------------------------------------------------

/// 登录：调 /auth/login，成功后令牌入 keyring（绝不回传前端）
/// 登录标识支持邮箱或用户名；已启用 TOTP 且未携带动态码/恢复码时返回 TOTP_REQUIRED
/// （由服务端返回对应错误码，前端据此展开动态码输入）。
#[tauri::command]
pub async fn login(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    req: LoginRequest,
) -> Result<SessionInfo, SerializableError> {
    let ident = req.email.trim().to_string();
    if ident.is_empty() {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "邮箱或用户名不能为空",
        ));
    }
    if req.password.is_empty() {
        return Err(SerializableError::new("VALIDATION_FAILED", "密码不能为空"));
    }

    let body = serde_json::json!({
        "email": ident,
        "password": req.password,
        "captcha_id": req.captcha_id,
        "captcha_code": req.captcha_code,
        "totp_code": req.totp_code,
        "recovery_code": req.recovery_code,
        "device_id": req.device_id,
    });

    let resp: AuthResponse = state
        .api
        .post_public("/auth/login", &body)
        .await
        .map_err(err_to_serializable)?;

    // TOTP 受限态：totp_required=true 且 refresh_token 为空，未建立正式会话
    // 该状态由服务端判定；正常登录不受影响（totp_required 默认 false）
    // 受限态返回 TOTP_REQUIRED 错误码，前端据此展开动态码输入（管理员强制 2FA 引导场景）
    if resp.totp_required {
        return Err(SerializableError::new(
            "TOTP_REQUIRED",
            "需要输入双重验证动态码",
        ));
    }

    let user = resp
        .user
        .clone()
        .ok_or_else(|| SerializableError::new("INTERNAL", "登录响应缺少用户资料"))?;

    // 不同账号复用本机时必须明确确认，不能静默清除未同步内容
    if local_account_differs(&state, &user.pid)? {
        if !req.confirm_clear {
            return Err(SerializableError::new(
                "ACCOUNT_CHANGE_CONFIRM_REQUIRED",
                "登录不同账号会先把原账号本地数据备份到 backups/ 再重置工作库，请再次确认",
            ));
        }
        state.auth.logout().await.map_err(err_to_serializable)?;
        clear_local_account(&app, &state).await?;
    }

    // 令牌入 keyring 与内存槽；前端只拿到会话信息
    state
        .auth
        .login(crate::auth::TokenPair {
            access: resp.access_token,
            refresh: resp.refresh_token,
        })
        .await
        .map_err(err_to_serializable)?;
    initialize_local_account(&state, &user).await?;

    Ok(SessionInfo {
        logged_in: true,
        server_url: state.api.base_url().await,
        user: Some(UserBrief {
            pid: user.pid,
            username: user.username,
            email: user.email,
            is_admin: user.is_admin,
        }),
    })
}

/// 注册：调 /auth/register（注册成功即建立会话，服务端返回令牌）
#[tauri::command]
pub async fn register(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    req: RegisterRequest,
) -> Result<SessionInfo, SerializableError> {
    let email = req.email.trim().to_string();
    let username = req.username.trim().to_string();
    if email.is_empty() {
        return Err(SerializableError::new("VALIDATION_FAILED", "邮箱不能为空"));
    }
    if username.is_empty() {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "用户名不能为空",
        ));
    }
    if req.password.len() < 8 {
        return Err(SerializableError::new("VALIDATION_FAILED", "密码至少 8 位"));
    }

    let body = serde_json::json!({
        "email": email,
        "username": username,
        "password": req.password,
        "device_id": req.device_id,
    });

    // 注册按 ASD 可带 ?grant_type=token；post_public 拼查询串由 URL 构造
    let resp: AuthResponse = state
        .api
        .post_public("/auth/register?grant_type=token", &body)
        .await
        .map_err(err_to_serializable)?;

    let user = resp
        .user
        .clone()
        .ok_or_else(|| SerializableError::new("INTERNAL", "注册响应缺少用户资料"))?;

    if local_account_differs(&state, &user.pid)? {
        if !req.confirm_clear {
            return Err(SerializableError::new(
                "ACCOUNT_CHANGE_CONFIRM_REQUIRED",
                "注册并登录不同账号会先把原账号本地数据备份到 backups/ 再重置工作库，请再次确认",
            ));
        }
        state.auth.logout().await.map_err(err_to_serializable)?;
        clear_local_account(&app, &state).await?;
    }
    state
        .auth
        .login(crate::auth::TokenPair {
            access: resp.access_token,
            refresh: resp.refresh_token,
        })
        .await
        .map_err(err_to_serializable)?;
    initialize_local_account(&state, &user).await?;

    Ok(SessionInfo {
        logged_in: true,
        server_url: state.api.base_url().await,
        user: Some(UserBrief {
            pid: user.pid,
            username: user.username,
            email: user.email,
            is_admin: user.is_admin,
        }),
    })
}

/// 登出：吊销当前设备令牌并清空本地会话
#[tauri::command]
pub async fn logout(state: State<'_, AppState>) -> Result<SessionInfo, SerializableError> {
    // 尽力通知服务端吊销（网络失败不阻断本地登出）
    let _ = state
        .api
        .post::<serde_json::Value, _>("/auth/logout", &serde_json::json!({}))
        .await;
    state.auth.logout().await.map_err(err_to_serializable)?;

    Ok(SessionInfo {
        logged_in: false,
        server_url: state.api.base_url().await,
        user: None,
    })
}

/// 找回密码：调 /auth/forgot-password（无论邮箱是否存在都返回统一成功文案）
#[tauri::command]
pub async fn forgot_password(
    state: State<'_, AppState>,
    req: ForgotPasswordRequest,
) -> Result<(), SerializableError> {
    let email = req.email.trim().to_string();
    if email.is_empty() {
        return Err(SerializableError::new("VALIDATION_FAILED", "邮箱不能为空"));
    }

    state
        .api
        .post_public::<serde_json::Value, _>(
            "/auth/forgot-password",
            &serde_json::json!({ "email": email }),
        )
        .await
        .map_err(err_to_serializable)?;
    Ok(())
}

/// 重置密码（找回密码第二步）：调 /auth/reset-password，携带邮件令牌与新密码
#[tauri::command]
pub async fn reset_password(
    state: State<'_, AppState>,
    req: ResetPasswordRequest,
) -> Result<(), SerializableError> {
    let token = req.token.trim().to_string();
    if token.is_empty() {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "重置令牌不能为空",
        ));
    }
    if req.password.len() < 8 {
        return Err(SerializableError::new("VALIDATION_FAILED", "密码至少 8 位"));
    }

    state
        .api
        .post_public::<serde_json::Value, _>(
            "/auth/reset-password",
            &serde_json::json!({ "token": token, "password": req.password }),
        )
        .await
        .map_err(err_to_serializable)?;
    Ok(())
}

/// TOTP 探测：登录前按账号探测是否需要动态码（不泄露账号存在性）
#[tauri::command]
pub async fn totp_probe(
    state: State<'_, AppState>,
    req: TotpProbeRequest,
) -> Result<bool, SerializableError> {
    let ident = req.email.trim().to_string();
    if ident.is_empty() {
        return Ok(false);
    }
    #[derive(Deserialize)]
    struct ProbeResp {
        totp_required: bool,
    }
    let resp: ProbeResp = state
        .api
        .post_public("/auth/totp-probe", &serde_json::json!({ "email": ident }))
        .await
        .map_err(err_to_serializable)?;
    Ok(resp.totp_required)
}

/// 查询当前用户 TOTP 状态（需登录）
#[tauri::command]
pub async fn totp_status(state: State<'_, AppState>) -> Result<TotpStatus, SerializableError> {
    state
        .api
        .get::<TotpStatus>("/me/totp/status")
        .await
        .map_err(err_to_serializable)
}

/// 启用 TOTP：生成待确认密钥与 otpauth URI（需登录）
#[tauri::command]
pub async fn totp_enable(
    state: State<'_, AppState>,
) -> Result<TotpEnableResult, SerializableError> {
    state
        .api
        .post::<TotpEnableResult, _>("/me/totp/enable", &serde_json::json!({}))
        .await
        .map_err(err_to_serializable)
}

/// 确认 TOTP：录入动态码验证通过后启用，一次性返回恢复码（需登录）
#[tauri::command]
pub async fn totp_confirm(
    state: State<'_, AppState>,
    req: TotpConfirmRequest,
) -> Result<TotpConfirmResult, SerializableError> {
    let code = req.totp_code.trim().to_string();
    if code.is_empty() {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "动态码不能为空",
        ));
    }
    state
        .api
        .post::<TotpConfirmResult, _>(
            "/me/totp/confirm",
            &serde_json::json!({ "totp_code": code }),
        )
        .await
        .map_err(err_to_serializable)
}

/// 禁用 TOTP：密码或动态码二选一（需登录）
#[tauri::command]
pub async fn totp_disable(
    state: State<'_, AppState>,
    req: TotpDisableRequest,
) -> Result<serde_json::Value, SerializableError> {
    if req.password.is_none() && req.totp_code.is_none() {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "请提供当前密码或动态码",
        ));
    }
    state
        .api
        .post::<serde_json::Value, _>(
            "/me/totp/disable",
            &serde_json::json!({
                "password": req.password,
                "totp_code": req.totp_code,
            }),
        )
        .await
        .map_err(err_to_serializable)
}

/// 获取图形验证码：透传图片字节（base64）与 captcha_id；UI 只显示不存储
#[tauri::command]
pub async fn get_captcha(state: State<'_, AppState>) -> Result<CaptchaData, SerializableError> {
    let (bytes, headers) = state
        .api
        .get_public_bytes_with_headers("/auth/captcha")
        .await
        .map_err(err_to_serializable)?;

    // captcha_id 约定在响应头 X-Captcha-Id；若服务端放在 JSON 中则联调时调整
    let captcha_id = headers
        .get("x-captcha-id")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();

    Ok(CaptchaData {
        captcha_id,
        image_base64: base64_encode(&bytes),
    })
}

// ---------------------------------------------------------------------------
// 本地账号隔离与错误映射
// ---------------------------------------------------------------------------

fn cached_user_brief(state: &AppState) -> Result<Option<UserBrief>, SerializableError> {
    state
        .sync
        .store()
        .with_connection(|conn| {
            let Some(pid) = crate::db::meta_get(conn, "current_user_pid")? else {
                return Ok(None);
            };
            Ok(crate::db::user_get(conn, &pid)?.map(|cached| UserBrief {
                pid: cached.pid,
                username: cached.username,
                email: cached.email,
                is_admin: cached.is_admin,
            }))
        })
        .map_err(|error| error.to_serializable())
}

fn local_account_differs(state: &AppState, next_user_pid: &str) -> Result<bool, SerializableError> {
    state
        .sync
        .store()
        .with_connection(|conn| {
            Ok(crate::db::meta_get(conn, "current_user_pid")?
                .map(|current| current != next_user_pid)
                .unwrap_or(false))
        })
        .map_err(|error| error.to_serializable())
}

/// 清库前把当前本地库与待上传附件归档到 app_data_dir/backups/。
/// 任一步失败都返回 Err，调用方不会继续清库（fail-safe）。
fn backup_local_account_before_clear(
    app: &tauri::AppHandle,
    state: &AppState,
) -> Result<String, SerializableError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| ClientError::Storage(format!("获取数据目录失败：{e}")).to_serializable())?;
    let backups = dir.join("backups");
    std::fs::create_dir_all(&backups)
        .map_err(|e| ClientError::Storage(format!("创建备份目录失败：{e}")).to_serializable())?;

    let src = dir.join(crate::db::DB_FILE);
    if !src.is_file() {
        return Err(ClientError::Storage("本地数据库文件不存在，已取消清库".to_string()).to_serializable());
    }

    let ts = chrono::Utc::now().format("%Y%m%d-%H%M%S%3f").to_string();

    // 持连接锁做 checkpoint + 复制，避免复制过程中其他本地命令继续写入。
    let (safe_pid, db_backup) = state
        .sync
        .store()
        .with_connection(|conn| {
            // busy != 0 说明未能完成 checkpoint，不做半库备份，直接中止清库。
            let busy: i64 = conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get(0))?;
            if busy != 0 {
                return Err(ClientError::Storage(
                    "数据库正忙，无法完成 WAL 检查点，已取消清库".to_string(),
                ));
            }
            let pid = crate::db::meta_get(conn, "current_user_pid")?
                .unwrap_or_else(|| "unknown".to_string());
            let safe_pid: String = pid
                .chars()
                .map(|c| {
                    if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' }
                })
                .collect();
            let dst = backups.join(format!("leonote-backup-{safe_pid}-{ts}.db"));
            std::fs::copy(&src, &dst)
                .map_err(|e| ClientError::Storage(format!("备份本地数据库失败：{e}")))?;
            Ok((safe_pid, dst))
        })
        .map_err(|error| error.to_serializable())?;

    // clear_local_data 会删除 pending/ 里的待上传附件本体；
    // 同盘 rename 到备份目录，零拷贝保住未同步附件。
    let pending = dir.join(crate::files::PENDING_DIR);
    if pending.is_dir() {
        let pending_dst = backups.join(format!("leonote-backup-{safe_pid}-{ts}-pending"));
        std::fs::rename(&pending, &pending_dst)
            .map_err(|e| ClientError::Storage(format!("备份待上传附件失败：{e}")).to_serializable())?;
    }

    Ok(db_backup.to_string_lossy().into_owned())
}

async fn clear_local_account(
    app: &tauri::AppHandle,
    state: &AppState,
) -> Result<(), SerializableError> {
    // 先暂停同步，再备份；备份失败即中止，绝不进入清库。
    let _guard = state.sync.pause().await;
    let backup = backup_local_account_before_clear(app, state)?;
    log::warn!("已备份原账号本地数据：{}", backup);

    state
        .sync
        .store()
        .clear_account_data()
        .map_err(|error| error.to_serializable())?;
    crate::files::clear_local_data(app).map_err(|error| error.to_serializable())
}

async fn initialize_local_account(
    state: &AppState,
    user: &AuthUser,
) -> Result<(), SerializableError> {
    let base_url = state.api.base_url().await;
    state
        .sync
        .store()
        .with_connection(|conn| {
            crate::db::user_upsert(
                conn,
                &crate::db::UserRecord {
                    pid: user.pid.clone(),
                    username: user.username.clone(),
                    email: user.email.clone(),
                    avatar_url: None,
                    is_admin: user.is_admin,
                    is_self: true,
                },
            )?;
            crate::db::user_set_current(conn, &user.pid)?;
            crate::db::meta_set(conn, "current_user_pid", &user.pid)?;
            crate::db::meta_set(conn, "server_base_url", &base_url)?;
            Ok(())
        })
        .map_err(|error| error.to_serializable())
}

// ---------------------------------------------------------------------------
// 校验辅助与错误映射
// ---------------------------------------------------------------------------

/// 服务器地址校验：默认要求 https；http 仅允许 localhost / 私网段（编码规范 3.6）
fn validate_server_url(raw: &str) -> Result<String, ClientError> {
    let url = raw.trim().trim_end_matches('/').to_string();
    if url.is_empty() {
        return Err(ClientError::Auth("服务器地址不能为空".to_string()));
    }

    if url.starts_with("https://") {
        return Ok(url);
    }

    if let Some(rest) = url.strip_prefix("http://") {
        let host = rest.split('/').next().unwrap_or("");
        let host_part = host.split(':').next().unwrap_or("");
        if host_part == "localhost" || is_private_ipv4(host_part) {
            return Ok(url);
        }
        return Err(ClientError::Auth(
            "HTTP 仅允许 localhost 或局域网地址；公网地址请使用 HTTPS".to_string(),
        ));
    }

    Err(ClientError::Auth(
        "地址必须以 https:// 或 http:// 开头".to_string(),
    ))
}

/// 判断是否私网 IPv4（10.x / 172.16-31.x / 192.168.x / 127.x）
fn is_private_ipv4(host: &str) -> bool {
    let parts: Vec<&str> = host.split('.').collect();
    if parts.len() != 4 {
        return false;
    }
    let octets: Option<Vec<u8>> = parts.iter().map(|p| p.parse::<u8>().ok()).collect();
    match octets {
        Some(o) if o.len() == 4 => {
            matches!(
                (o[0], o[1]),
                (10, _) | (127, _) | (192, 168) | (172, 16..=31) | (169, 254)
            )
        }
        _ => false,
    }
}

/// 错误转可序列化错误（IPC 边界统一返回 { code, message, fields, retry_after }）
fn err_to_serializable(e: ClientError) -> SerializableError {
    e.to_serializable()
}

/// 极简 base64 标准编码（验证码图片转 data URI 用；避免为此引入额外依赖）
fn base64_encode(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b = [
            chunk[0],
            chunk.get(1).copied().unwrap_or(0),
            chunk.get(2).copied().unwrap_or(0),
        ];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | (b[2] as u32);
        out.push(TABLE[(n >> 18) as usize & 63] as char);
        out.push(TABLE[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            TABLE[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn server_url_requires_https_for_public() {
        assert!(validate_server_url("https://notes.example.com").is_ok());
        assert!(validate_server_url("http://evil.com").is_err());
        assert!(validate_server_url("ftp://x").is_err());
        assert!(validate_server_url("").is_err());
    }

    #[test]
    fn server_url_allows_http_on_private_net() {
        assert!(validate_server_url("http://localhost:8080").is_ok());
        assert!(validate_server_url("http://192.168.2.210").is_ok());
        assert!(validate_server_url("http://10.0.0.1").is_ok());
        assert!(validate_server_url("http://172.16.5.4").is_ok());
        // 非私网 http 拒绝
        assert!(validate_server_url("http://8.8.8.8").is_err());
    }

    #[test]
    fn base64_encoding_matches_known_vectors() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foob"), "Zm9vYg==");
        assert_eq!(base64_encode(b"fooba"), "Zm9vYmE=");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn private_ip_detection() {
        assert!(is_private_ipv4("192.168.1.1"));
        assert!(is_private_ipv4("10.0.0.1"));
        assert!(is_private_ipv4("172.16.0.1"));
        assert!(is_private_ipv4("172.31.255.255"));
        assert!(!is_private_ipv4("172.32.0.1"));
        assert!(!is_private_ipv4("11.0.0.1"));
        assert!(!is_private_ipv4("abc"));
    }
}
