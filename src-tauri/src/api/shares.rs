// 分享管理与收到的分享 API

use serde::{Deserialize, Serialize};

use super::ApiClient;
use crate::error::ClientError;

/// 分享记录，链接 URL 仅在创建时一次性返回
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Share {
    #[serde(default)]
    pub pid: String,
    #[serde(default)]
    pub target_type: String,
    #[serde(default)]
    pub target_pid: String,
    #[serde(default)]
    pub target_title: String,
    #[serde(default)]
    pub share_type: String,
    #[serde(default)]
    pub to_email: Option<String>,
    #[serde(default)]
    pub permission: String,
    #[serde(default)]
    pub password_protected: bool,
    #[serde(default)]
    pub expires_at: Option<String>,
    #[serde(default)]
    pub revoked_at: Option<String>,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub url: Option<String>,
}

/// 收到的分享，不含可吊销的分享 PID
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ReceivedShare {
    pub target_type: String,
    pub target_pid: String,
    pub target_title: String,
    pub permission: String,
    pub owner_email: String,
    #[serde(default)]
    pub expires_at: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
struct ShareList {
    shares: Vec<Share>,
}

#[derive(Debug, Deserialize)]
struct ReceivedShareList {
    shares: Vec<ReceivedShare>,
}

/// 创建分享请求
#[derive(Debug, Clone)]
pub struct CreateShare {
    pub target_type: String,
    pub target_pid: String,
    pub share_type: String,
    pub password: Option<String>,
    pub expires_at: Option<String>,
    pub to_email: Option<String>,
    pub permission: Option<String>,
}

/// 更新分享请求，空字符串表示清除密码或过期时间
#[derive(Debug, Clone)]
pub struct UpdateShare {
    pub permission: Option<String>,
    pub expires_at: Option<String>,
    pub password: Option<String>,
}

/// 分享吊销结果
#[derive(Debug, Deserialize, Serialize)]
pub struct RevokeShareResult {
    pub revoked: bool,
}

impl ApiClient {
    /// 获取我发起的全部分享
    pub async fn shares_list(&self) -> Result<Vec<Share>, ClientError> {
        Ok(self.get::<ShareList>("/shares").await?.shares)
    }

    /// 获取共享给我的有效笔记和笔记本
    pub async fn shares_received(&self) -> Result<Vec<ReceivedShare>, ClientError> {
        Ok(self
            .get::<ReceivedShareList>("/shares/received")
            .await?
            .shares)
    }

    /// 创建链接或指定用户分享
    pub async fn share_create(&self, input: &CreateShare) -> Result<Share, ClientError> {
        let mut share: Share = self
            .post(
                "/shares",
                &serde_json::json!({
                    "target_type": input.target_type,
                    "target_pid": input.target_pid,
                    "share_type": input.share_type,
                    "password": input.password,
                    "expires_at": input.expires_at,
                    "to_email": input.to_email,
                    "permission": input.permission,
                }),
            )
            .await?;
        // 服务端创建接口只返回 PID、URL、密码标记和过期时间，缺状态与类型。
        // 客户端按完整分享记录渲染列表，这里用请求参数补齐缺失字段。
        if share.target_type.is_empty() {
            share.target_type = input.target_type.clone();
        }
        if share.target_pid.is_empty() {
            share.target_pid = input.target_pid.clone();
        }
        if share.share_type.is_empty() {
            share.share_type = input.share_type.clone();
        }
        if share.to_email.is_none() {
            share.to_email = input.to_email.clone();
        }
        if share.permission.is_empty() {
            share.permission = input.permission.clone().unwrap_or_else(|| "read".to_string());
        }
        if share.status.is_empty() {
            share.status = "active".to_string();
        }
        Ok(share)
    }

    /// 更新分享权限、过期或密码
    pub async fn share_update(&self, pid: &str, input: &UpdateShare) -> Result<Share, ClientError> {
        self.put(
            &format!("/shares/{pid}"),
            &serde_json::json!({
                "permission": input.permission,
                "expires_at": input.expires_at,
                "password": input.password,
            }),
        )
        .await
    }

    /// 吊销分享
    pub async fn share_revoke(&self, pid: &str) -> Result<RevokeShareResult, ClientError> {
        self.delete(&format!("/shares/{pid}")).await
    }
}
