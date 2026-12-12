// 分享 IPC：目标、类型、权限与过期时间校验

use serde::Deserialize;
use tauri::State;

use crate::api::shares::{CreateShare, ReceivedShare, RevokeShareResult, Share, UpdateShare};
use crate::error::SerializableError;
use crate::state::AppState;

/// 创建分享请求
#[derive(Debug, Deserialize)]
pub struct CreateShareRequest {
    pub target_type: String,
    pub target_pid: String,
    pub share_type: String,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub expires_at: Option<String>,
    #[serde(default)]
    pub to_email: Option<String>,
    #[serde(default)]
    pub permission: Option<String>,
}

/// 更新分享请求
#[derive(Debug, Deserialize)]
pub struct UpdateShareRequest {
    pub pid: String,
    #[serde(default)]
    pub permission: Option<String>,
    #[serde(default)]
    pub expires_at: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
}

/// 分享 PID 请求
#[derive(Debug, Deserialize)]
pub struct SharePidRequest {
    pub pid: String,
}

/// 我发起的分享列表
#[tauri::command]
pub async fn shares_list(state: State<'_, AppState>) -> Result<Vec<Share>, SerializableError> {
    state
        .api
        .shares_list()
        .await
        .map_err(|e| e.to_serializable())
}

/// 收到的分享列表：服务端为准并整表刷新本地缓存；服务端不可达时回退本地缓存。
/// 这样离线重进该页仍有内容可渲染，而不是只剩一句错误提示。
#[tauri::command]
pub async fn shares_received(
    state: State<'_, AppState>,
) -> Result<Vec<ReceivedShare>, SerializableError> {
    let cached = state
        .sync
        .store()
        .with_connection(|conn| crate::db::received_shares_list(conn))
        .map_err(|e| e.to_serializable())?;

    match state.api.shares_received().await {
        Ok(shares) => {
            // 服务端成功：整表刷新本地缓存后返回服务端事实
            let local: Vec<crate::db::LocalReceivedShare> = shares
                .iter()
                .map(|share| crate::db::LocalReceivedShare {
                    target_type: share.target_type.clone(),
                    target_pid: share.target_pid.clone(),
                    target_title: share.target_title.clone(),
                    permission: share.permission.clone(),
                    owner_email: share.owner_email.clone(),
                    created_at: share.created_at.clone(),
                })
                .collect();
            if let Err(error) = state
                .sync
                .store()
                .with_connection(|conn| crate::db::received_shares_replace(conn, &local))
            {
                // 缓存写失败不回退：服务端数据仍然有效，只是离线能力缺失
                eprintln!("[shares] 写入本地收到的分享缓存失败: {error}");
            } else {
                log::info!("[shares] 已刷新本地收到的分享缓存：{} 条", local.len());
            }
            Ok(shares)
        }
        Err(error) => {
            // 服务端不可达：回退本地缓存；本地也没有内容才报错
            if cached.is_empty() {
                return Err(error.to_serializable());
            }
            log::info!(
                "[shares] 服务端不可达，回退本地收到的分享缓存：{} 条",
                cached.len()
            );
            Ok(cached
                .into_iter()
                .map(|share| ReceivedShare {
                    target_type: share.target_type,
                    target_pid: share.target_pid,
                    target_title: share.target_title,
                    permission: share.permission,
                    owner_email: share.owner_email,
                    expires_at: None,
                    created_at: share.created_at,
                })
                .collect())
        }
    }
}

/// 创建分享
#[tauri::command]
pub async fn share_create(
    state: State<'_, AppState>,
    req: CreateShareRequest,
) -> Result<Share, SerializableError> {
    if !matches!(req.target_type.as_str(), "note" | "notebook") {
        return Err(SerializableError::new(
            "VALIDATION_FAILED",
            "分享目标类型无效",
        ));
    }
    if !matches!(req.share_type.as_str(), "link" | "user") {
        return Err(SerializableError::new("VALIDATION_FAILED", "分享类型无效"));
    }
    crate::files::validate_pid(&req.target_pid).map_err(|e| e.to_serializable())?;
    validate_permission(req.permission.as_deref())?;
    validate_expiry(req.expires_at.as_deref())?;
    if req.share_type == "user" {
        let email = req.to_email.as_deref().unwrap_or("").trim();
        if email.is_empty() || !email.contains('@') {
            return Err(SerializableError::new(
                "VALIDATION_FAILED",
                "被授权邮箱无效",
            ));
        }
    }
    state
        .api
        .share_create(&CreateShare {
            target_type: req.target_type,
            target_pid: req.target_pid,
            share_type: req.share_type,
            password: req.password,
            expires_at: req.expires_at,
            to_email: req.to_email,
            permission: req.permission,
        })
        .await
        .map_err(|e| e.to_serializable())
}

/// 更新分享
#[tauri::command]
pub async fn share_update(
    state: State<'_, AppState>,
    req: UpdateShareRequest,
) -> Result<Share, SerializableError> {
    crate::files::validate_pid(&req.pid).map_err(|e| e.to_serializable())?;
    validate_permission(req.permission.as_deref())?;
    validate_expiry(req.expires_at.as_deref())?;
    state
        .api
        .share_update(
            &req.pid,
            &UpdateShare {
                permission: req.permission,
                expires_at: req.expires_at,
                password: req.password,
            },
        )
        .await
        .map_err(|e| e.to_serializable())
}

/// 吊销分享
#[tauri::command]
pub async fn share_revoke(
    state: State<'_, AppState>,
    req: SharePidRequest,
) -> Result<RevokeShareResult, SerializableError> {
    crate::files::validate_pid(&req.pid).map_err(|e| e.to_serializable())?;
    state
        .api
        .share_revoke(&req.pid)
        .await
        .map_err(|e| e.to_serializable())
}

fn validate_permission(permission: Option<&str>) -> Result<(), SerializableError> {
    if let Some(value) = permission {
        if !matches!(value, "read" | "write") {
            return Err(SerializableError::new("VALIDATION_FAILED", "分享权限无效"));
        }
    }
    Ok(())
}

fn validate_expiry(expiry: Option<&str>) -> Result<(), SerializableError> {
    if let Some(value) = expiry.filter(|value| !value.is_empty()) {
        chrono::DateTime::parse_from_rfc3339(value)
            .map_err(|_| SerializableError::new("VALIDATION_FAILED", "过期时间格式无效"))?;
    }
    Ok(())
}
