// 账号资料、设备与账号安全动作 API

use serde::{Deserialize, Serialize};

use super::ApiClient;
use crate::error::ClientError;
use crate::files::FileMetadata;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AccountProfile {
    pub pid: String,
    pub email: String,
    #[serde(default)]
    pub email_verified: bool,
    #[serde(default)]
    pub pending_email: Option<String>,
    pub username: String,
    #[serde(default)]
    pub avatar_url: Option<String>,
    #[serde(default)]
    pub storage_quota: i64,
    #[serde(default)]
    pub storage_used: i64,
    #[serde(default)]
    pub is_admin: bool,
    #[serde(default)]
    pub preferences: serde_json::Value,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct DeviceInfo {
    pub device_id: String,
    #[serde(default)]
    pub device_name: String,
    #[serde(default)]
    pub ip: String,
    #[serde(default)]
    pub user_agent: String,
    #[serde(default)]
    pub last_used_at: String,
    #[serde(default)]
    pub active: bool,
    #[serde(default)]
    pub current: bool,
}

#[derive(Debug, Deserialize)]
struct DeviceList {
    devices: Vec<DeviceInfo>,
}

impl ApiClient {
    pub async fn account_profile(&self) -> Result<AccountProfile, ClientError> {
        self.get("/me").await
    }

    pub async fn account_update_profile(
        &self,
        username: Option<&str>,
        avatar_file_pid: Option<Option<&str>>,
    ) -> Result<AccountProfile, ClientError> {
        let mut body = serde_json::Map::new();
        if let Some(username) = username {
            body.insert("username".to_string(), serde_json::json!(username));
        }
        if let Some(avatar) = avatar_file_pid {
            body.insert("avatar_file_pid".to_string(), serde_json::json!(avatar));
        }
        self.put("/me", &body).await
    }

    pub async fn account_upload_avatar(
        &self,
        file_name: &str,
        bytes: Vec<u8>,
        mime: &str,
    ) -> Result<FileMetadata, ClientError> {
        self.upload_multipart("/me/avatar", "file", file_name, bytes, mime, &[])
            .await
    }

    pub async fn account_change_password(
        &self,
        old_password: &str,
        new_password: &str,
    ) -> Result<serde_json::Value, ClientError> {
        self.put(
            "/auth/password",
            &serde_json::json!({
                "old_password": old_password,
                "new_password": new_password,
            }),
        )
        .await
    }

    pub async fn account_resend_verification(&self) -> Result<serde_json::Value, ClientError> {
        self.post("/auth/verify-email/resend", &serde_json::json!({}))
            .await
    }

    pub async fn account_change_email(
        &self,
        new_email: &str,
        password: &str,
    ) -> Result<serde_json::Value, ClientError> {
        self.put(
            "/me/email",
            &serde_json::json!({"new_email": new_email, "password": password}),
        )
        .await
    }

    pub async fn account_confirm_email_change(
        &self,
        token: &str,
    ) -> Result<serde_json::Value, ClientError> {
        self.post_public("/me/email/confirm", &serde_json::json!({"token": token}))
            .await
    }

    pub async fn account_devices(&self) -> Result<Vec<DeviceInfo>, ClientError> {
        Ok(self.get::<DeviceList>("/auth/devices").await?.devices)
    }

    pub async fn account_revoke_device(
        &self,
        device_id: &str,
    ) -> Result<serde_json::Value, ClientError> {
        self.delete(&format!("/auth/devices/{device_id}")).await
    }

    pub async fn account_logout_all(&self) -> Result<serde_json::Value, ClientError> {
        self.post("/auth/logout-all", &serde_json::json!({}))
            .await
    }

    pub async fn account_delete(&self, password: &str) -> Result<serde_json::Value, ClientError> {
        self.delete_with_body("/me", &serde_json::json!({"password": password}))
            .await
    }
}
