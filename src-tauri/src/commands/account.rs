// 账号资料、设备、邮箱与注销 IPC

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::api::account::{AccountProfile, DeviceInfo};
use crate::error::SerializableError;
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct UpdateUsernameRequest {
    pub username: String,
}

#[derive(Debug, Deserialize)]
pub struct UploadAvatarRequest {
    pub file_name: String,
    pub mime: String,
    pub bytes: Vec<u8>,
}

#[derive(Debug, Deserialize)]
pub struct ChangePasswordRequest {
    pub old_password: String,
    pub new_password: String,
}

#[derive(Debug, Deserialize)]
pub struct ChangeEmailRequest {
    pub new_email: String,
    pub password: String,
}

#[derive(Debug, Deserialize)]
pub struct TokenRequest {
    pub token: String,
}

#[derive(Debug, Deserialize)]
pub struct RevokeDeviceRequest {
    pub device_id: String,
    #[serde(default)]
    pub current: bool,
}

#[derive(Debug, Deserialize)]
pub struct DeleteAccountRequest {
    pub password: String,
    pub confirmation: String,
}

#[derive(Debug, Serialize)]
pub struct AccountActionResult {
    pub relogin_required: bool,
    pub deleted: bool,
}

#[tauri::command]
pub async fn account_profile(state: State<'_, AppState>) -> Result<AccountProfile, SerializableError> {
    state
        .api
        .account_profile()
        .await
        .map(local_profile)
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn account_update_username(
    state: State<'_, AppState>,
    req: UpdateUsernameRequest,
) -> Result<AccountProfile, SerializableError> {
    let username = req.username.trim();
    if username.is_empty() || username.chars().count() > 64 {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "昵称长度必须为 1 到 64 字",
        ));
    }
    let profile = state
        .api
        .account_update_profile(Some(username), None)
        .await
        .map_err(|error| error.to_serializable())?;
    state
        .sync
        .store()
        .with_connection(|conn| {
            crate::db::user_upsert(
                conn,
                &crate::db::UserRecord {
                    pid: profile.pid.clone(),
                    username: profile.username.clone(),
                    email: profile.email.clone(),
                    avatar_url: profile.avatar_url.clone(),
                    is_admin: profile.is_admin,
                    is_self: true,
                },
            )?;
            crate::db::user_set_current(conn, &profile.pid)
        })
        .map_err(|error| error.to_serializable())?;
    Ok(local_profile(profile))
}

#[tauri::command]
pub async fn account_upload_avatar(
    state: State<'_, AppState>,
    req: UploadAvatarRequest,
) -> Result<AccountProfile, SerializableError> {
    if req.bytes.is_empty() || req.bytes.len() > 2 * 1024 * 1024 {
        return Err(SerializableError::new("FILE_TOO_LARGE", "头像不能超过 2MB"));
    }
    if !matches!(
        req.mime.as_str(),
        "image/jpeg" | "image/png" | "image/gif" | "image/webp"
    ) {
        return Err(SerializableError::new(
            "FILE_TYPE_REJECTED",
            "头像图片类型不被允许",
        ));
    }
    let uploaded = state
        .api
        .account_upload_avatar(&req.file_name, req.bytes, &req.mime)
        .await
        .map_err(|error| error.to_serializable())?;
    state
        .api
        .account_update_profile(None, Some(Some(&uploaded.pid)))
        .await
        .map(local_profile)
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn account_clear_avatar(
    state: State<'_, AppState>,
) -> Result<AccountProfile, SerializableError> {
    state
        .api
        .account_update_profile(None, Some(None))
        .await
        .map(local_profile)
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn account_change_password(
    state: State<'_, AppState>,
    req: ChangePasswordRequest,
) -> Result<AccountActionResult, SerializableError> {
    if req.old_password.is_empty() || req.new_password.len() < 8 {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "原密码不能为空，新密码至少 8 位",
        ));
    }
    state
        .api
        .account_change_password(&req.old_password, &req.new_password)
        .await
        .map_err(|error| error.to_serializable())?;
    // 改密只失效令牌，同账号离线缓存继续保留
    state.auth.logout().await.map_err(|error| error.to_serializable())?;
    Ok(AccountActionResult {
        relogin_required: true,
        deleted: false,
    })
}

#[tauri::command]
pub async fn account_resend_verification(
    state: State<'_, AppState>,
) -> Result<(), SerializableError> {
    state
        .api
        .account_resend_verification()
        .await
        .map(|_| ())
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn account_change_email(
    state: State<'_, AppState>,
    req: ChangeEmailRequest,
) -> Result<(), SerializableError> {
    let email = req.new_email.trim();
    if email.len() > 254 || !email.contains('@') || req.password.is_empty() {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "请输入有效新邮箱和当前密码",
        ));
    }
    state
        .api
        .account_change_email(email, &req.password)
        .await
        .map(|_| ())
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn account_confirm_email_change(
    state: State<'_, AppState>,
    req: TokenRequest,
) -> Result<AccountActionResult, SerializableError> {
    if req.token.trim().is_empty() {
        return Err(SerializableError::new("VALIDATION_FAILED", "确认令牌不能为空"));
    }
    state
        .api
        .account_confirm_email_change(req.token.trim())
        .await
        .map_err(|error| error.to_serializable())?;
    state.auth.logout().await.map_err(|error| error.to_serializable())?;
    Ok(AccountActionResult {
        relogin_required: true,
        deleted: false,
    })
}

#[tauri::command]
pub async fn account_devices(state: State<'_, AppState>) -> Result<Vec<DeviceInfo>, SerializableError> {
    state
        .api
        .account_devices()
        .await
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn account_revoke_device(
    state: State<'_, AppState>,
    req: RevokeDeviceRequest,
) -> Result<AccountActionResult, SerializableError> {
    if req.device_id.is_empty()
        || req.device_id.len() > 128
        || !req
            .device_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    {
        return Err(SerializableError::new("VALIDATION_FAILED", "设备标识无效"));
    }
    state
        .api
        .account_revoke_device(&req.device_id)
        .await
        .map_err(|error| error.to_serializable())?;
    if req.current {
        state.auth.logout().await.map_err(|error| error.to_serializable())?;
    }
    Ok(AccountActionResult {
        relogin_required: req.current,
        deleted: false,
    })
}

#[tauri::command]
pub async fn account_logout_all(
    state: State<'_, AppState>,
) -> Result<AccountActionResult, SerializableError> {
    state
        .api
        .account_logout_all()
        .await
        .map_err(|error| error.to_serializable())?;
    state.auth.logout().await.map_err(|error| error.to_serializable())?;
    Ok(AccountActionResult {
        relogin_required: true,
        deleted: false,
    })
}

#[tauri::command]
pub async fn account_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    req: DeleteAccountRequest,
) -> Result<AccountActionResult, SerializableError> {
    if req.password.is_empty() || req.confirmation != "注销账号" {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "请输入当前密码和“注销账号”确认文字",
        ));
    }
    state
        .api
        .account_delete(&req.password)
        .await
        .map_err(|error| error.to_serializable())?;
    state.auth.logout().await.map_err(|error| error.to_serializable())?;
    super::clear_local_account(&app, &state).await?;
    Ok(AccountActionResult {
        relogin_required: true,
        deleted: true,
    })
}

fn local_profile(mut profile: AccountProfile) -> AccountProfile {
    if let Some(url) = profile.avatar_url.clone() {
        if let Some(pid) = url.strip_prefix("/api/v1/files/") {
            if crate::files::validate_pid(pid).is_ok() {
                profile.avatar_url = Some(format!("leonote-file:///{pid}"));
            }
        }
    }
    profile
}
