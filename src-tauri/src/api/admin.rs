// 管理后台 API：用户、站点设置、审计日志与跨属主标签
// 所有路径均需管理员权限；权限校验位于 commands/admin.rs，本模块只负责 HTTP 契约

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{query_path, ApiClient};
use crate::error::ClientError;

/// 当前登录管理员资料（来自 GET /me）
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AdminActor {
    pub pid: String,
    pub username: String,
    pub email: String,
    #[serde(default)]
    pub is_admin: bool,
}

/// 管理端用户 DTO，与服务端 UserView 一致
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AdminUser {
    pub pid: String,
    pub email: String,
    pub username: String,
    pub is_admin: bool,
    pub is_active: bool,
    #[serde(default)]
    pub email_verified: bool,
    pub storage_quota: i64,
    #[serde(default)]
    pub storage_used: i64,
    #[serde(default)]
    pub last_login_at: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AdminUserPage {
    #[serde(default)]
    pub users: Vec<AdminUser>,
    #[serde(default)]
    pub has_more: bool,
    #[serde(default)]
    pub next_cursor: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AdminResetPasswordResult {
    pub ok: bool,
    #[serde(default)]
    pub relogin_required: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AdminDeleteUserResult {
    pub deleted: bool,
}

/// 设置保持服务端原始类型，不在客户端复制一份易漂移的键注册表
pub type AdminSettingValue = Value;
pub type AdminSettingsGroup = std::collections::BTreeMap<String, AdminSettingValue>;
pub type AdminSettings = std::collections::BTreeMap<String, AdminSettingsGroup>;
pub type AdminSettingsPatch = AdminSettings;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AdminSettingsUpdateResult {
    pub settings: AdminSettings,
    /// 服务端从上传白名单剔除的扩展名（由提交值与回读值差异还原）
    pub rejected_extensions: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AdminSettingField {
    pub key: String,
    pub group: String,
    pub label: String,
    #[serde(rename = "type")]
    pub field_type: String,
    #[serde(default)]
    pub default: String,
    #[serde(default)]
    pub sensitive: bool,
    #[serde(default)]
    pub has_range: bool,
    #[serde(default)]
    pub min: i64,
    #[serde(default)]
    pub max: i64,
    #[serde(default, rename = "enum")]
    pub enum_values: Vec<String>,
    #[serde(default)]
    pub suggest_min: i64,
    #[serde(default)]
    pub suggest_max: i64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AdminSettingsGroupSchema {
    pub group: String,
    pub title: String,
    #[serde(default)]
    pub fields: Vec<AdminSettingField>,
}

/// 附件类型规则库条目；与服务端 fileup 规则库对齐。
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AdminAttachmentType {
    /// 扩展名（小写，不含点）。
    pub ext: String,
    /// 规则的 MIME 类型。
    #[serde(default)]
    pub mime: String,
    /// 分类标识（document/archive/media 等）。
    #[serde(default)]
    pub category: String,
    /// 中文展示名。
    #[serde(default)]
    pub label: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AdminMailTestResult {
    pub sent: bool,
}

/// Redis 连接测试请求；字段全部可选，缺省项由服务端回退到已保存设置。
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct AdminRedisTestRequest {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub addr: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub username: String,
    /// 留空表示沿用已保存口令，不参与本次测试。
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub password: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub db: Option<i64>,
    /// 仅作提示位，服务端不因 false 阻断测试。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
}

/// Redis 连接测试结果；服务端仅回传是否连通，不回显任何敏感值。
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AdminRedisTestResult {
    pub ok: bool,
}

/// MySQL 连接测试请求；口令留空表示沿用已保存口令。
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct AdminDatabaseTestRequest {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub host: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub port: Option<i64>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub database: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub user: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub password: String,
}

/// MySQL 连接测试结果；服务端仅回传是否连通。
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AdminDatabaseTestResult {
    pub ok: bool,
}

/// 敏感设置明文回显结果；仅管理员可读，服务端写审计。
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AdminSecretRevealResult {
    pub value: String,
}

/// 审计日志 DTO；detail 在前端展示前还会再次脱敏
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AdminAuditLog {
    pub pid: String,
    #[serde(default)]
    pub user_pid: String,
    pub action: String,
    #[serde(default)]
    pub target: String,
    #[serde(default)]
    pub ip: String,
    #[serde(default)]
    pub detail: String,
    pub created_at: String,
}

/// 审计日志分页结果；page 参数为空时走游标分页，total 为 0。
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AdminAuditPage {
    #[serde(default)]
    pub logs: Vec<AdminAuditLog>,
    #[serde(default)]
    pub has_more: bool,
    #[serde(default)]
    pub next_cursor: String,
    /// 过滤命中的总条数，仅页码分页时由服务端下发。
    #[serde(default)]
    pub total: i64,
    /// 当前页号，仅页码分页时由服务端下发。
    #[serde(default)]
    pub page: i32,
}

/// 跨属主标签 DTO
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AdminTag {
    pub pid: String,
    pub name: String,
    #[serde(default)]
    pub usage_count: i64,
    #[serde(default)]
    pub user_email: String,
    #[serde(default)]
    pub username: String,
    pub user_pid: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AdminTagPage {
    #[serde(default)]
    pub tags: Vec<AdminTag>,
    #[serde(default)]
    pub has_more: bool,
    #[serde(default)]
    pub next_cursor: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AdminDeleteTagsResult {
    pub deleted: i64,
}

/// 系统日志单条记录；与服务端 syslog.Record 对齐。
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AdminSystemLog {
    pub time: String,
    pub level: String,
    pub message: String,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub fields: std::collections::HashMap<String, String>,
}

/// 系统日志分页结果；page 参数为空时走游标分页，total 为 0。
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AdminSystemLogPage {
    #[serde(default)]
    pub logs: Vec<AdminSystemLog>,
    #[serde(default)]
    pub has_more: bool,
    #[serde(default)]
    pub next_cursor: String,
    /// 过滤命中的总条数，仅页码分页时由服务端下发。
    #[serde(default)]
    pub total: i64,
    /// 当前页号，仅页码分页时由服务端下发。
    #[serde(default)]
    pub page: i32,
}

impl ApiClient {
    pub async fn admin_me(&self) -> Result<AdminActor, ClientError> {
        self.get("/me").await
    }

    pub async fn admin_users_list(
        &self,
        search: &str,
        status: &str,
        role: &str,
        cursor: &str,
        limit: u32,
    ) -> Result<AdminUserPage, ClientError> {
        let params = page_params(
            &[("search", search), ("status", status), ("role", role)],
            cursor,
            limit,
            None,
        );
        self.get(&query_path("/admin/users", &params)?).await
    }

    pub async fn admin_user_create(
        &self,
        email: &str,
        username: &str,
        password: &str,
        is_admin: bool,
        storage_quota: Option<i64>,
    ) -> Result<AdminUser, ClientError> {
        let mut body = serde_json::json!({
            "email": email,
            "username": username,
            "password": password,
            "is_admin": is_admin,
        });
        if let Some(quota) = storage_quota {
            body["storage_quota"] = Value::from(quota);
        }
        self.post("/admin/users", &body).await
    }

    pub async fn admin_user_update(
        &self,
        pid: &str,
        is_active: Option<bool>,
        is_admin: Option<bool>,
        storage_quota: Option<i64>,
    ) -> Result<AdminUser, ClientError> {
        let mut body = serde_json::Map::new();
        if let Some(value) = is_active {
            body.insert("is_active".to_string(), Value::from(value));
        }
        if let Some(value) = is_admin {
            body.insert("is_admin".to_string(), Value::from(value));
        }
        if let Some(value) = storage_quota {
            body.insert("storage_quota".to_string(), Value::from(value));
        }
        self.patch(&format!("/admin/users/{pid}"), &body).await
    }

    pub async fn admin_user_reset_password(
        &self,
        pid: &str,
        password: &str,
    ) -> Result<AdminResetPasswordResult, ClientError> {
        self.post(
            &format!("/admin/users/{pid}/reset-password"),
            &serde_json::json!({ "password": password }),
        )
        .await
    }

    pub async fn admin_user_delete(
        &self,
        pid: &str,
    ) -> Result<AdminDeleteUserResult, ClientError> {
        self.delete(&format!("/admin/users/{pid}")).await
    }

    pub async fn admin_settings_schema(
        &self,
    ) -> Result<Vec<AdminSettingsGroupSchema>, ClientError> {
        self.get("/admin/settings/schema").await
    }

    pub async fn admin_settings_get(&self) -> Result<AdminSettings, ClientError> {
        self.get("/admin/settings").await
    }

    pub async fn admin_settings_update(
        &self,
        patch: &AdminSettingsPatch,
    ) -> Result<AdminSettingsUpdateResult, ClientError> {
        // 共享 ApiClient 的 PUT 只解包 data；这里根据服务端回读值还原其兄弟字段
        // rejected_extensions，避免为单个端点改动共享网络封装。
        let settings: AdminSettings = self.put("/admin/settings", patch).await?;
        let rejected_extensions = rejected_upload_extensions(patch, &settings);
        Ok(AdminSettingsUpdateResult {
            settings,
            rejected_extensions,
        })
    }

    pub async fn admin_mail_test(&self, to: &str) -> Result<AdminMailTestResult, ClientError> {
        self.post("/admin/settings/mail/test", &serde_json::json!({ "to": to }))
            .await
    }

    /// 测试 Redis 连通性；按请求草稿与已保存设置合成目标配置，不写任何设置。
    pub async fn admin_redis_test(
        &self,
        req: &AdminRedisTestRequest,
    ) -> Result<AdminRedisTestResult, ClientError> {
        self.post("/admin/settings/redis/test", req).await
    }

    /// 测试 MySQL 连通性；按请求草稿与已保存设置合成目标配置，不写任何设置。
    pub async fn admin_database_test(
        &self,
        req: &AdminDatabaseTestRequest,
    ) -> Result<AdminDatabaseTestResult, ClientError> {
        self.post("/admin/settings/database/test", req).await
    }

    /// 回显敏感设置已保存明文；仅管理员可用，服务端写审计。
    pub async fn admin_secret_reveal(&self, key: &str) -> Result<AdminSecretRevealResult, ClientError> {
        self.post("/admin/settings/secret/reveal", &serde_json::json!({ "key": key }))
            .await
    }

    /// 附件类型规则库清单；只读，供管理后台渲染附件类型多选开关。
    pub async fn admin_attachment_types(&self) -> Result<Vec<AdminAttachmentType>, ClientError> {
        self.get("/admin/attachment-types").await
    }

    pub async fn admin_audit_list(
        &self,
        user_pid: &str,
        action: &str,
        from: &str,
        to: &str,
        cursor: &str,
        limit: u32,
        page: Option<u32>,
    ) -> Result<AdminAuditPage, ClientError> {
        let params = page_params(
            &[
                ("user_pid", user_pid),
                ("action", action),
                ("from", from),
                ("to", to),
            ],
            cursor,
            limit,
            page,
        );
        self.get(&query_path("/admin/audit-logs", &params)?).await
    }

    pub async fn admin_tags_list(
        &self,
        search: &str,
        user_pid: &str,
        cursor: &str,
        limit: u32,
    ) -> Result<AdminTagPage, ClientError> {
        let params = page_params(
            &[("search", search), ("user_pid", user_pid)],
            cursor,
            limit,
            None,
        );
        self.get(&query_path("/admin/tags", &params)?).await
    }

    /// 创建标签；user_pid 为属主 public_id。
    pub async fn admin_tag_create(&self, user_pid: &str, name: &str) -> Result<AdminTag, ClientError> {
        self.post(
            "/admin/tags",
            &serde_json::json!({ "user_pid": user_pid, "name": name }),
        )
        .await
    }

    pub async fn admin_tag_rename(&self, pid: &str, name: &str) -> Result<AdminTag, ClientError> {
        self.patch(
            &format!("/admin/tags/{pid}"),
            &serde_json::json!({ "name": name }),
        )
        .await
    }

    pub async fn admin_tags_delete(
        &self,
        pids: &[String],
    ) -> Result<AdminDeleteTagsResult, ClientError> {
        self.post(
            "/admin/tags/batch-delete",
            &serde_json::json!({ "pids": pids }),
        )
        .await
    }

    /// 查询系统日志；date 为空时服务端取当天，level/keyword 为空表示不过滤。
    pub async fn admin_system_logs_list(
        &self,
        date: &str,
        level: &str,
        keyword: &str,
        cursor: &str,
        limit: u32,
        page: Option<u32>,
    ) -> Result<AdminSystemLogPage, ClientError> {
        let params = page_params(
            &[("date", date), ("level", level), ("keyword", keyword)],
            cursor,
            limit,
            page,
        );
        self.get(&query_path("/admin/system-logs", &params)?).await
    }
}

/// 组装分页查询参数。
///
/// page 为 Some 时传页码分页参数，服务端返回 total 与 page；
/// page 为 None 时沿用游标分页，行为与页码模式互不影响。
fn page_params(
    filters: &[(&str, &str)],
    cursor: &str,
    limit: u32,
    page: Option<u32>,
) -> Vec<(String, String)> {
    let mut params = filters
        .iter()
        .filter(|(_, value)| !value.is_empty())
        .map(|(key, value)| ((*key).to_string(), (*value).to_string()))
        .collect::<Vec<_>>();
    params.push(("limit".to_string(), limit.to_string()));
    if let Some(page) = page {
        params.push(("page".to_string(), page.to_string()));
    } else if !cursor.is_empty() {
        params.push(("cursor".to_string(), cursor.to_string()));
    }
    params
}

/// 还原因硬黑名单或附件规则库不支持而被服务端剔除的白名单项
fn rejected_upload_extensions(
    submitted: &AdminSettingsPatch,
    saved: &AdminSettings,
) -> Vec<String> {
    const KEYS: [&str; 2] = [
        "upload.allowed_extensions",
        "upload.allowed_attachment_types",
    ];
    let mut rejected = Vec::new();
    let mut seen = BTreeSet::new();
    let Some(group) = submitted.get("filesecurity") else {
        return rejected;
    };
    for key in KEYS {
        let Some(raw) = group.get(key).and_then(Value::as_str) else {
            continue;
        };
        let saved_value = saved
            .get("filesecurity")
            .and_then(|values| values.get(key));
        let kept = extension_set(saved_value);
        for ext in raw.split(',').filter_map(normalize_extension) {
            if !kept.contains(&ext) && seen.insert(ext.clone()) {
                rejected.push(ext);
            }
        }
    }
    rejected
}

fn extension_set(value: Option<&Value>) -> BTreeSet<String> {
    match value {
        Some(Value::String(raw)) => raw.split(',').filter_map(normalize_extension).collect(),
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(Value::as_str)
            .filter_map(normalize_extension)
            .collect(),
        _ => BTreeSet::new(),
    }
}

fn normalize_extension(raw: &str) -> Option<String> {
    let ext = raw.trim().trim_start_matches('.').to_lowercase();
    if ext.is_empty() { None } else { Some(ext) }
}
