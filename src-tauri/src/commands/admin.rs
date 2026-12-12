// 管理后台 IPC：每条命令都以 /me 的实时 is_admin 为权限边界
// 前端隐藏入口只用于体验，不能替代此处的 Rust 校验与服务端 RequireAdmin

use serde::Deserialize;
use tauri::State;

use crate::api::admin::{
    AdminActor, AdminAttachmentType, AdminAuditPage, AdminDatabaseTestRequest as ApiDatabaseTestRequest,
    AdminDatabaseTestResult, AdminDeleteTagsResult,
    AdminDeleteUserResult, AdminMailTestResult, AdminRedisTestRequest as ApiRedisTestRequest,
    AdminRedisTestResult, AdminResetPasswordResult, AdminSecretRevealResult, AdminSettings,
    AdminSettingsGroupSchema, AdminSettingsPatch, AdminSettingsUpdateResult, AdminSystemLogPage,
    AdminTag, AdminTagPage, AdminUser, AdminUserPage,
};
use crate::error::SerializableError;
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct AdminUsersListRequest {
    #[serde(default)]
    pub search: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub cursor: String,
    #[serde(default)]
    pub limit: Option<u32>,
}

#[derive(Debug, Deserialize)]
pub struct AdminUserCreateRequest {
    pub email: String,
    pub username: String,
    pub password: String,
    #[serde(default)]
    pub is_admin: bool,
    #[serde(default)]
    pub storage_quota: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct AdminUserUpdateRequest {
    pub pid: String,
    #[serde(default)]
    pub is_active: Option<bool>,
    #[serde(default)]
    pub is_admin: Option<bool>,
    #[serde(default)]
    pub storage_quota: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct AdminUserPidRequest {
    pub pid: String,
}

#[derive(Debug, Deserialize)]
pub struct AdminResetPasswordRequest {
    pub pid: String,
    pub password: String,
}

#[derive(Debug, Deserialize)]
pub struct AdminSettingsUpdateRequest {
    pub patch: AdminSettingsPatch,
}

#[derive(Debug, Deserialize)]
pub struct AdminMailTestRequest {
    pub to: String,
}

/// Redis 连接测试请求；字段全部可选，缺省项由服务端回退到已保存设置。
#[derive(Debug, Deserialize)]
pub struct AdminRedisTestRequest {
    #[serde(default)]
    pub addr: String,
    #[serde(default)]
    pub username: String,
    /// 留空表示沿用已保存口令，不参与本次测试。
    #[serde(default)]
    pub password: String,
    /// 为空表示不指定，交给服务端回退已保存值。
    #[serde(default)]
    pub db: Option<i64>,
    /// 仅作提示位，服务端不因 false 阻断测试。
    #[serde(default)]
    pub enabled: Option<bool>,
}

/// MySQL 连接测试请求；口令留空表示沿用已保存口令。
#[derive(Debug, Deserialize)]
pub struct AdminDatabaseTestRequest {
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: Option<i64>,
    #[serde(default)]
    pub database: String,
    #[serde(default)]
    pub user: String,
    #[serde(default)]
    pub password: String,
}

/// 敏感设置明文回显请求。
#[derive(Debug, Deserialize)]
pub struct AdminSecretRevealRequest {
    pub key: String,
}

#[derive(Debug, Deserialize)]
pub struct AdminAuditListRequest {
    #[serde(default)]
    pub user_pid: String,
    #[serde(default)]
    pub action: String,
    #[serde(default)]
    pub from: String,
    #[serde(default)]
    pub to: String,
    #[serde(default)]
    pub cursor: String,
    #[serde(default)]
    pub limit: Option<u32>,
    /// 页码分页页号（1 起）；为空时服务端按游标分页。
    #[serde(default)]
    pub page: Option<u32>,
}

#[derive(Debug, Deserialize)]
pub struct AdminTagsListRequest {
    #[serde(default)]
    pub search: String,
    #[serde(default)]
    pub user_pid: String,
    #[serde(default)]
    pub cursor: String,
    #[serde(default)]
    pub limit: Option<u32>,
}

#[derive(Debug, Deserialize)]
pub struct AdminTagCreateRequest {
    pub user_pid: String,
    pub name: String,
}

#[derive(Debug, Deserialize)]
pub struct AdminTagRenameRequest {
    pub pid: String,
    pub name: String,
}

#[derive(Debug, Deserialize)]
pub struct AdminTagsDeleteRequest {
    pub pids: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct AdminSystemLogsListRequest {
    #[serde(default)]
    pub date: String,
    #[serde(default)]
    pub level: String,
    #[serde(default)]
    pub keyword: String,
    #[serde(default)]
    pub cursor: String,
    #[serde(default)]
    pub limit: Option<u32>,
    /// 页码分页页号（1 起）；为空时服务端按游标分页。
    #[serde(default)]
    pub page: Option<u32>,
}

/// 校验当前会话身份；每次调用都回读 /me，避免普通账号利用缓存或伪造前端参数进入后台
async fn require_admin(state: &AppState) -> Result<AdminActor, SerializableError> {
    let actor = state
        .api
        .admin_me()
        .await
        .map_err(|error| error.to_serializable())?;
    if !actor.is_admin {
        return Err(SerializableError::new(
            "FORBIDDEN",
            "仅管理员可访问管理后台",
        ));
    }
    Ok(actor)
}

#[tauri::command]
pub async fn admin_session(
    state: State<'_, AppState>,
) -> Result<AdminActor, SerializableError> {
    require_admin(state.inner()).await
}

#[tauri::command]
pub async fn admin_users_list(
    state: State<'_, AppState>,
    req: AdminUsersListRequest,
) -> Result<AdminUserPage, SerializableError> {
    require_admin(state.inner()).await?;
    if req.search.chars().count() > 100 {
        return Err(validation("搜索关键词不能超过 100 个字符"));
    }
    if !matches!(req.status.as_str(), "" | "active" | "inactive") {
        return Err(validation("用户状态筛选无效"));
    }
    if !matches!(req.role.as_str(), "" | "admin" | "user") {
        return Err(validation("用户角色筛选无效"));
    }
    validate_cursor(&req.cursor)?;
    state
        .api
        .admin_users_list(
            req.search.trim(),
            &req.status,
            &req.role,
            &req.cursor,
            page_limit(req.limit)?,
        )
        .await
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn admin_user_create(
    state: State<'_, AppState>,
    req: AdminUserCreateRequest,
) -> Result<AdminUser, SerializableError> {
    require_admin(state.inner()).await?;
    let email = req.email.trim();
    let username = req.username.trim();
    if email.is_empty() || !email.contains('@') {
        return Err(validation("邮箱格式不正确"));
    }
    if username.is_empty() {
        return Err(validation("用户名不能为空"));
    }
    if req.password.is_empty() {
        return Err(validation("初始密码不能为空"));
    }
    if req.storage_quota.is_some_and(|quota| quota < 0) {
        return Err(validation("存储配额不能为负数"));
    }
    state
        .api
        .admin_user_create(
            email,
            username,
            &req.password,
            req.is_admin,
            req.storage_quota,
        )
        .await
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn admin_user_update(
    state: State<'_, AppState>,
    req: AdminUserUpdateRequest,
) -> Result<AdminUser, SerializableError> {
    require_admin(state.inner()).await?;
    validate_pid(&req.pid)?;
    if req.is_active.is_none() && req.is_admin.is_none() && req.storage_quota.is_none() {
        return Err(validation("至少提供一个更新字段"));
    }
    if req.storage_quota.is_some_and(|quota| quota < 0) {
        return Err(validation("存储配额不能为负数（0 表示不设限）"));
    }
    state
        .api
        .admin_user_update(
            &req.pid,
            req.is_active,
            req.is_admin,
            req.storage_quota,
        )
        .await
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn admin_user_reset_password(
    state: State<'_, AppState>,
    req: AdminResetPasswordRequest,
) -> Result<AdminResetPasswordResult, SerializableError> {
    require_admin(state.inner()).await?;
    validate_pid(&req.pid)?;
    if req.password.is_empty() {
        return Err(validation("新密码不能为空"));
    }
    state
        .api
        .admin_user_reset_password(&req.pid, &req.password)
        .await
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn admin_user_delete(
    state: State<'_, AppState>,
    req: AdminUserPidRequest,
) -> Result<AdminDeleteUserResult, SerializableError> {
    require_admin(state.inner()).await?;
    validate_pid(&req.pid)?;
    state
        .api
        .admin_user_delete(&req.pid)
        .await
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn admin_settings_schema(
    state: State<'_, AppState>,
) -> Result<Vec<AdminSettingsGroupSchema>, SerializableError> {
    require_admin(state.inner()).await?;
    state
        .api
        .admin_settings_schema()
        .await
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn admin_settings_get(
    state: State<'_, AppState>,
) -> Result<AdminSettings, SerializableError> {
    require_admin(state.inner()).await?;
    state
        .api
        .admin_settings_get()
        .await
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn admin_settings_update(
    state: State<'_, AppState>,
    req: AdminSettingsUpdateRequest,
) -> Result<AdminSettingsUpdateResult, SerializableError> {
    require_admin(state.inner()).await?;
    if req.patch.is_empty() || req.patch.values().any(|group| group.is_empty()) {
        return Err(validation("至少提供一个非空设置分组"));
    }
    state
        .api
        .admin_settings_update(&req.patch)
        .await
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn admin_mail_test(
    state: State<'_, AppState>,
    req: AdminMailTestRequest,
) -> Result<AdminMailTestResult, SerializableError> {
    require_admin(state.inner()).await?;
    let to = req.to.trim();
    if to.is_empty() || !to.contains('@') || to.chars().any(char::is_whitespace) {
        return Err(validation("收件邮箱格式不正确"));
    }
    state
        .api
        .admin_mail_test(to)
        .await
        .map_err(|error| error.to_serializable())
}

/// 附件类型规则库清单；只读数据源，供管理后台渲染附件类型多选开关。
#[tauri::command]
pub async fn admin_attachment_types(
    state: State<'_, AppState>,
) -> Result<Vec<AdminAttachmentType>, SerializableError> {
    require_admin(state.inner()).await?;
    state
        .api
        .admin_attachment_types()
        .await
        .map_err(|error| error.to_serializable())
}

/// 测试 Redis 连通性；按草稿与已保存设置合成目标配置，不写任何设置。
#[tauri::command]
pub async fn admin_redis_test(
    state: State<'_, AppState>,
    req: AdminRedisTestRequest,
) -> Result<AdminRedisTestResult, SerializableError> {
    require_admin(state.inner()).await?;
    if let Some(db) = req.db {
        if !(0..=15).contains(&db) {
            return Err(validation("Redis 逻辑库编号必须是 0 到 15 之间的整数"));
        }
    }
    let request = ApiRedisTestRequest {
        addr: req.addr.trim().to_string(),
        username: req.username.trim().to_string(),
        password: req.password,
        db: req.db,
        enabled: req.enabled,
    };
    state
        .api
        .admin_redis_test(&request)
        .await
        .map_err(|error| error.to_serializable())
}

/// 测试 MySQL 连通性；按草稿与已保存设置合成目标配置，不写任何设置。
#[tauri::command]
pub async fn admin_database_test(
    state: State<'_, AppState>,
    req: AdminDatabaseTestRequest,
) -> Result<AdminDatabaseTestResult, SerializableError> {
    require_admin(state.inner()).await?;
    if let Some(port) = req.port {
        if !(1..=65535).contains(&port) {
            return Err(validation("MySQL 端口必须是 1 到 65535 之间的整数"));
        }
    }
    let request = ApiDatabaseTestRequest {
        host: req.host.trim().to_string(),
        port: req.port,
        database: req.database.trim().to_string(),
        user: req.user.trim().to_string(),
        password: req.password,
    };
    state
        .api
        .admin_database_test(&request)
        .await
        .map_err(|error| error.to_serializable())
}

/// 回显敏感设置已保存明文；仅管理员可用，服务端写审计。
#[tauri::command]
pub async fn admin_settings_secret_reveal(
    state: State<'_, AppState>,
    req: AdminSecretRevealRequest,
) -> Result<AdminSecretRevealResult, SerializableError> {
    require_admin(state.inner()).await?;
    let key = req.key.trim();
    if key.is_empty() {
        return Err(validation("设置键不能为空"));
    }
    state
        .api
        .admin_secret_reveal(key)
        .await
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn admin_audit_list(
    state: State<'_, AppState>,
    req: AdminAuditListRequest,
) -> Result<AdminAuditPage, SerializableError> {
    require_admin(state.inner()).await?;
    if !req.user_pid.is_empty() {
        validate_pid(&req.user_pid)?;
    }
    if req.action.chars().count() > 64 {
        return Err(validation("动作筛选长度不能超过 64 个字符"));
    }
    validate_cursor(&req.cursor)?;
    validate_page(req.page)?;
    let from = parse_optional_time(&req.from, "起始时间")?;
    let to = parse_optional_time(&req.to, "结束时间")?;
    if let (Some(from), Some(to)) = (from, to) {
        if from >= to {
            return Err(validation("起始时间必须早于结束时间"));
        }
    }
    state
        .api
        .admin_audit_list(
            &req.user_pid,
            req.action.trim(),
            &req.from,
            &req.to,
            &req.cursor,
            log_page_limit(req.limit)?,
            req.page,
        )
        .await
        .map_err(|error| error.to_serializable())
}

/// 查询系统日志；date 为空时服务端取当天，level/keyword 为空表示不过滤。
#[tauri::command]
pub async fn admin_system_logs_list(
    state: State<'_, AppState>,
    req: AdminSystemLogsListRequest,
) -> Result<AdminSystemLogPage, SerializableError> {
    require_admin(state.inner()).await?;
    let date = req.date.trim();
    if !date.is_empty() && !is_log_date(date) {
        return Err(validation("日期格式必须是 YYYY-MM-DD"));
    }
    let level = req.level.trim();
    if !level.is_empty() && !matches!(level, "debug" | "info" | "warn" | "error") {
        return Err(validation("级别非法，允许 debug/info/warn/error"));
    }
    if req.keyword.chars().count() > 128 {
        return Err(validation("关键字长度不能超过 128 个字符"));
    }
    validate_cursor(&req.cursor)?;
    validate_page(req.page)?;
    state
        .api
        .admin_system_logs_list(
            date,
            level,
            req.keyword.trim(),
            &req.cursor,
            log_page_limit(req.limit)?,
            req.page,
        )
        .await
        .map_err(|error| error.to_serializable())
}

/// 校验 YYYY-MM-DD 日期格式；服务端只接受该格式，非法值返回 400。
fn is_log_date(value: &str) -> bool {
    let mut parts = value.split('-');
    let (Some(year), Some(month), Some(day), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return false;
    };
    if year.len() != 4 || month.len() != 2 || day.len() != 2 {
        return false;
    }
    [year, month, day]
        .iter()
        .all(|part| part.chars().all(|c| c.is_ascii_digit()))
}

#[tauri::command]
pub async fn admin_tags_list(
    state: State<'_, AppState>,
    req: AdminTagsListRequest,
) -> Result<AdminTagPage, SerializableError> {
    require_admin(state.inner()).await?;
    if req.search.chars().count() > 100 {
        return Err(validation("搜索关键词不能超过 100 个字符"));
    }
    if !req.user_pid.is_empty() {
        validate_pid(&req.user_pid)?;
    }
    validate_cursor(&req.cursor)?;
    state
        .api
        .admin_tags_list(
            req.search.trim(),
            &req.user_pid,
            &req.cursor,
            page_limit(req.limit)?,
        )
        .await
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn admin_tag_create(
    state: State<'_, AppState>,
    req: AdminTagCreateRequest,
) -> Result<AdminTag, SerializableError> {
    require_admin(state.inner()).await?;
    validate_pid(&req.user_pid)?;
    validate_tag_name(&req.name)?;
    state
        .api
        .admin_tag_create(req.user_pid.trim(), req.name.trim())
        .await
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn admin_tag_rename(
    state: State<'_, AppState>,
    req: AdminTagRenameRequest,
) -> Result<AdminTag, SerializableError> {
    require_admin(state.inner()).await?;
    validate_pid(&req.pid)?;
    validate_tag_name(&req.name)?;
    state
        .api
        .admin_tag_rename(&req.pid, req.name.trim())
        .await
        .map_err(|error| error.to_serializable())
}

#[tauri::command]
pub async fn admin_tags_delete(
    state: State<'_, AppState>,
    req: AdminTagsDeleteRequest,
) -> Result<AdminDeleteTagsResult, SerializableError> {
    require_admin(state.inner()).await?;
    if req.pids.is_empty() {
        return Err(validation("至少提供一个标签"));
    }
    for pid in &req.pids {
        validate_pid(pid)?;
    }
    state
        .api
        .admin_tags_delete(&req.pids)
        .await
        .map_err(|error| error.to_serializable())
}

fn validation(message: &str) -> SerializableError {
    SerializableError::new("VALIDATION_FAILED", message)
}

fn validate_pid(pid: &str) -> Result<(), SerializableError> {
    if pid.len() == 26 && pid.chars().all(|character| character.is_ascii_alphanumeric()) {
        return Ok(());
    }
    Err(validation("对象标识无效"))
}

fn validate_cursor(cursor: &str) -> Result<(), SerializableError> {
    if cursor.len() > 2048 {
        return Err(validation("分页游标长度无效"));
    }
    Ok(())
}

fn page_limit(limit: Option<u32>) -> Result<u32, SerializableError> {
    let limit = limit.unwrap_or(20);
    if !(1..=100).contains(&limit) {
        return Err(validation("每页数量必须在 1 到 100 之间"));
    }
    Ok(limit)
}

/// 日志页每页条数上限：与服务端审计日志、系统日志的单页上限一致。
const LOG_PAGE_LIMIT_MAX: u32 = 200;

/// 日志页每页条数校验；与普通列表不同，允许到 200（对齐后端每页条数下拉最大档）。
fn log_page_limit(limit: Option<u32>) -> Result<u32, SerializableError> {
    let limit = limit.unwrap_or(50);
    if !(1..=LOG_PAGE_LIMIT_MAX).contains(&limit) {
        return Err(validation("每页数量必须在 1 到 200 之间"));
    }
    Ok(limit)
}

/// 页号校验：服务端要求页码为大于 0 的整数，非法值会返回 400。
fn validate_page(page: Option<u32>) -> Result<(), SerializableError> {
    if let Some(page) = page {
        if page < 1 {
            return Err(validation("页号必须是大于 0 的整数"));
        }
    }
    Ok(())
}

fn validate_tag_name(name: &str) -> Result<(), SerializableError> {
    let length = name.trim().chars().count();
    if length == 0 || length > 64 {
        return Err(validation("标签名长度必须在 1 到 64 个字符之间"));
    }
    Ok(())
}

fn parse_optional_time(
    raw: &str,
    label: &str,
) -> Result<Option<chrono::DateTime<chrono::FixedOffset>>, SerializableError> {
    if raw.is_empty() {
        return Ok(None);
    }
    chrono::DateTime::parse_from_rfc3339(raw)
        .map(Some)
        .map_err(|_| validation(&format!("{label}必须是 RFC3339 格式")))
}
